import { sha256Hex } from "@polvo/base/node";

import { getPrQuality, listPrEscapedDefects, mergePrStaticDelta, recordPrEscapedDefect, upsertPrQuality } from "@polvo/db";
import type { PrQualityInput } from "@polvo/db";
import type { Redactor, SpaceRef } from "@polvo/kernel";
import { DEFAULT_QUALITY_MAX_PR_MICROUSD, DEFAULT_QUALITY_MODEL, DEFAULT_QUALITY_PROVIDER } from "@polvo/router";
import {
  canonicalRubricJson,
  PR_QUALITY_RUBRIC_V1,
  PR_QUALITY_RUBRIC_VERSION,
  prRubricScoresSchema,
  prStaticDeltaSchema,
  type prStaticUploadSchema,
  type PrStaticDelta,
} from "@polvo/shared";
import type { z } from "zod";
import { KeyedMutex } from "@polvo/workspaces";

import { ApiError, conflict } from "../http/errors.js";
import type { GitHubWorkService } from "../plugins/registry.js";
import { escapedDefects } from "./escaped-defects.js";
import { baselineOf, mergedPull, unverifiedBaseline, type Merge } from "./provenance.js";

const identity = {
  rubricVersion: PR_QUALITY_RUBRIC_VERSION,
  rubricSha256: sha256Hex(canonicalRubricJson(PR_QUALITY_RUBRIC_V1)),
  judgeModel: DEFAULT_QUALITY_MODEL,
  judgeProvider: DEFAULT_QUALITY_PROVIDER,
};

type JudgeResult = Pick<PrQualityInput, "state" | "skipReason" | "rubricScores" | "costMicrousd" | "diffTruncated">;
interface FixtureJudge {
  checkBudget(space: SpaceRef, merge: Merge, estimateMicrousd: number): Promise<boolean>;
  score(space: SpaceRef, merge: Merge, diff: string, maxMicrousd: number): Promise<JudgeResult>;
}

interface Options {
  github(): GitHubWorkService | null;
  staticDelta?(space: SpaceRef, merge: Merge): Promise<PrStaticDelta | null>;
  blame?: Parameters<typeof escapedDefects>[4];
  judge?: FixtureJudge;
  redactor: Pick<Redactor, "redactJson">;
}

function skipped(merge: Merge): PrQualityInput {
  return {
    ...merge, ...identity, state: "skipped", skipReason: null,
    errorMessage: merge.baseSha ? "Rubric scoring is unavailable pending calibration approval." : unverifiedBaseline,
    staticDelta: null, rubricScores: null, costMicrousd: 0, diffTruncated: false, scoredAt: null,
  };
}

type Patch = Awaited<ReturnType<GitHubWorkService["pullDiff"]>>["items"][number];

function completePatch({ patch, additions, deletions }: Patch): boolean {
  if (!patch?.startsWith("@@ ")) return false;
  const lines = patch.split("\n");
  return lines.filter((line) => line.startsWith("+")).length === additions &&
    lines.filter((line) => line.startsWith("-")).length === deletions;
}

// Older callers can have written a delta before the baseline was classified.
function visibleQuality<T extends { baseSha: string; staticDelta: PrStaticDelta | null }>(row: T | null) {
  return row && !row.baseSha ? { ...row, staticDelta: null } : row;
}

export function createQuality(options: Options) {
  const locks = new KeyedMutex();
  const lock = (space: SpaceRef, repo: string, number: number) =>
    JSON.stringify([space.id, repo.toLowerCase(), number, identity.rubricVersion]);

  function github() {
    const api = options.github();
    if (!api) throw new ApiError("service_unavailable", "The GitHub connection is unavailable.");
    return api;
  }

  async function confirmed(api: GitHubWorkService, space: SpaceRef, repo: string, number: number) {
    try {
      const pull = await api.pullDetail(space, repo, number);
      const merge = mergedPull(repo, number, pull);
      if (!merge) return { pull, merge };
      const parents = await api.mergeParents(space, merge.fullName, merge.mergeSha).catch(() => {
        // ignore: Confirmed merge provenance is sufficient for Tier 1 even without commit metadata.
        return null;
      });
      return { pull, merge: { ...merge, baseSha: baselineOf(merge.mergeSha, parents, pull.commits) } };
    } catch {
      // ignore: GitHub errors can contain upstream text that does not belong in the API response or logs.
      throw new ApiError("upstream_error", "GitHub could not confirm this pull request.");
    }
  }

  const sanitizeStatic = (delta: PrStaticDelta) =>
    prStaticDeltaSchema.parse(options.redactor.redactJson(delta));

  async function scoreFixture(judge: FixtureJudge, api: GitHubWorkService, space: SpaceRef, merge: Merge, row: PrQualityInput, files: number | undefined) {
    try {
      if (!(await judge.checkBudget(space, merge, DEFAULT_QUALITY_MAX_PR_MICROUSD))) {
        row.skipReason = "budget";
        row.errorMessage = null;
        return;
      }
      const snapshot = await api.pullDiff(space, row.fullName, row.prNumber);
      if (snapshot.truncated || snapshot.items.length !== files || snapshot.items.length > 300 ||
          snapshot.items.some((file) => !completePatch(file))) {
        row.diffTruncated = true;
        row.errorMessage = "GitHub did not provide a complete diff.";
        return;
      }
      const diff = snapshot.items.map(({ filename, patch }) => `${filename}\n${patch ?? ""}`).join("\n");
      if (Buffer.byteLength(diff) > 256 * 1024) {
        row.diffTruncated = true;
        row.errorMessage = "The diff exceeded the fixture size limit.";
        return;
      }
      if (!diff) {
        row.skipReason = "empty_diff";
        row.errorMessage = null;
        return;
      }
      const result = await judge.score(space, merge, diff, DEFAULT_QUALITY_MAX_PR_MICROUSD);
      const { state, skipReason, rubricScores, costMicrousd, diffTruncated } = result;
      if (!Number.isSafeInteger(costMicrousd) || costMicrousd < 0 || costMicrousd > DEFAULT_QUALITY_MAX_PR_MICROUSD)
        throw new Error("Invalid fixture spend.");
      const scores = rubricScores === null ? null : prRubricScoresSchema.parse(rubricScores);
      Object.assign(row, {
        state, skipReason, costMicrousd, diffTruncated,
        rubricScores: scores === null ? null : prRubricScoresSchema.parse(options.redactor.redactJson(scores)),
        errorMessage: null, scoredAt: new Date(),
      });
    } catch {
      // ignore: Keep fixture failures generic, including their persisted form.
      row.state = "failed";
      row.errorMessage = "Rubric scoring failed.";
    }
  }

  return {
    async read(space: SpaceRef, repo: string, number: number) {
      const fullName = repo.toLowerCase();
      const [quality, defects] = await Promise.all([
        getPrQuality(space, fullName, number, identity.rubricVersion),
        listPrEscapedDefects(space, { introducedRepo: fullName, introducedPrNumbers: [number] }),
      ]);
      return { quality: visibleQuality(quality), escapedDefects: defects };
    },
    score(space: SpaceRef, repo: string, number: number, { force = false, automatic = false, signal }: { force?: boolean; automatic?: boolean; signal?: AbortSignal } = {}) {
      return locks.run(lock(space, repo, number), async () => {
        if (signal?.aborted) return null;
        const api = github();
        const { pull, merge } = await confirmed(api, space, repo, number);
        if (!merge || signal?.aborted) return null;
        const previous = await getPrQuality(space, merge.fullName, number, identity.rubricVersion);
        if (previous?.mergeSha === merge.mergeSha && previous.baseSha === merge.baseSha && previous.rubricSha256 === identity.rubricSha256 &&
            previous.state !== "pending" && (!force || automatic)) return visibleQuality(previous);

        const row = skipped(merge);
        const delta = merge.baseSha ? await options.staticDelta?.(space, merge) : null;
        if (signal?.aborted) return null;
        if (delta) row.staticDelta = sanitizeStatic(delta);
        if (merge.baseSha && options.judge && !automatic) await scoreFixture(options.judge, api, space, merge, row, pull.changed_files);

        const defects = await escapedDefects(api, space, merge, pull, options.blame);
        if (signal?.aborted) return null;
        const current = (await confirmed(api, space, repo, number)).merge;
        if (!current || JSON.stringify(current) !== JSON.stringify(merge))
          throw conflict("The merge context changed. Try again.");
        if (signal?.aborted) return null;
        const recorded = await getPrQuality(space, merge.fullName, number, identity.rubricVersion);
        if (recorded?.mergeSha !== previous?.mergeSha && recorded?.mergeSha !== merge.mergeSha)
          throw conflict("The recorded merge changed. Try again.");
        for (const defect of defects) {
          if (signal?.aborted) return null;
          await recordPrEscapedDefect(space, defect);
        }
        if (signal?.aborted) return null;
        return visibleQuality(await upsertPrQuality(space, row));
      });
    },
    upload(space: SpaceRef, repo: string, number: number, { baseSha, mergeSha, staticDelta }: z.infer<typeof prStaticUploadSchema>) {
      return locks.run(lock(space, repo, number), async () => {
        const { merge } = await confirmed(github(), space, repo, number);
        if (!merge || merge.mergeSha !== mergeSha) throw conflict("Static results must match the confirmed merge.");
        if (!merge.baseSha) throw conflict(unverifiedBaseline);
        if (merge.baseSha !== baseSha) throw conflict("Static results must match the verified merge baseline.");
        const key = { fullName: merge.fullName, prNumber: number, rubricVersion: identity.rubricVersion, mergeSha };
        const previous = await getPrQuality(space, merge.fullName, number, identity.rubricVersion);
        staticDelta = sanitizeStatic(staticDelta);
        if (!previous) return upsertPrQuality(space, { ...skipped(merge), state: "pending", staticDelta });
        if (previous.baseSha !== baseSha) throw conflict("The recorded baseline changed. Refresh it before uploading static results.");
        const updated = await mergePrStaticDelta(space, { ...key, staticDelta });
        if (!updated) throw conflict("The recorded merge changed. Refresh it before uploading static results.");
        return updated;
      });
    },
  };
}

export type QualityService = ReturnType<typeof createQuality>;
