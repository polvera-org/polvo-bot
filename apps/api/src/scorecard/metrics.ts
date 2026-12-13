import type { EvalDefectLinkRow, EvalResultRow } from "@polvo/db";
import { getEvalResult, listEvalDefectLinks, listScorecardRunIntervals } from "@polvo/db";
import type { GhRun } from "@polvo/db/github";
import { listGhRuns } from "@polvo/db/github";
import type { SpaceRef } from "@polvo/kernel";
import { githubFindingsSchema, isoDate, PR_QUALITY_RUBRIC } from "@polvo/shared";

import type { Attributed } from "./evidence.js";

const LOCAL_LIMIT = 100;

export interface Bounds {
  from: Date;
  to: Date;
}
type RunInterval = Awaited<ReturnType<typeof listScorecardRunIntervals>>[number];

type Ledger = Pick<
  GhRun,
  | "kind"
  | "state"
  | "source"
  | "finishedAt"
  | "reviewUrl"
  | "delivered"
  | "findings"
  | "reviewRunId"
  | "fixPrUrl"
>;

export interface LocalMetrics {
  runs: RunInterval[] | null;
  ledger: Ledger[];
  quality: EvalResultRow | null;
  defects: EvalDefectLinkRow[];
}

export async function readLocalMetrics(
  space: SpaceRef,
  { claim, merge }: Attributed,
  bounds: Bounds | null,
): Promise<LocalMetrics> {
  const { repo, number, mergeSha, subject } = merge;
  const [runs, ledger, quality, defects] = await Promise.all([
    bounds
      ? listScorecardRunIntervals(space, {
          agentId: claim.agentId,
          sessionIds: claim.sessionIds,
          ...bounds,
        })
      : null,
    listGhRuns(space, { fullName: repo, prNumber: number, limit: LOCAL_LIMIT + 1 }),
    getEvalResult(space, {
      source: subject.source,
      subjectRef: subject.ref,
      rubricId: PR_QUALITY_RUBRIC.id,
      subjectVersion: mergeSha,
    }),
    listEvalDefectLinks(space, {
      source: subject.source,
      subjectRefs: [subject.ref],
      limit: LOCAL_LIMIT + 1,
    }),
  ]);
  return { runs, ledger, quality, defects };
}

export function startedOf({ claim, merge }: Attributed): Date | null {
  const raw =
    claim.spawnedAt ??
    (merge.firstCommit.status === "verified" &&
    isoDate.safeParse(merge.firstCommit.value.at).success
      ? new Date(merge.firstCommit.value.at)
      : null);
  return raw && Number.isFinite(raw.getTime()) && raw.getTime() <= Date.parse(merge.createdAt)
    ? raw
    : null;
}

function durationOf(runs: RunInterval[] | null | undefined, bounds: Bounds | null): number | null {
  if (!runs?.length || runs.length > LOCAL_LIMIT || !bounds) return null;
  const intervals = new Map<string, { start: number; end: number }>();
  for (const run of runs) {
    const start = run.startedAt?.getTime();
    const end = run.finishedAt?.getTime();
    if (
      start === undefined ||
      end === undefined ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start > end
    )
      return null;
    const old = intervals.get(run.id);
    if (old && (old.start !== start || old.end !== end)) return null;
    intervals.set(run.id, { start, end });
  }
  let total = 0;
  for (const { start, end } of intervals.values()) {
    total += Math.max(
      0,
      Math.min(end, bounds.to.getTime()) - Math.max(start, bounds.from.getTime()),
    );
  }
  return total;
}

function reviewsOf(ledger: Ledger[] | undefined, merge: Attributed["merge"]) {
  const unknown = {
    postedRounds: null,
    deliveredFindings: null,
    ownerRequests: null,
    veroRequests: null,
  };
  if (!ledger?.length || ledger.length > LOCAL_LIMIT) return unknown;
  const posts = new Set<string>();
  const fixes = new Set<string>();
  let unproven = false;
  let postsUnproven = false;
  const mergedAt = Date.parse(merge.mergedAt);
  const reviewPrefix = `https://github.com/${merge.repo}/pull/${merge.number}#pullrequestreview-`;
  for (const row of ledger) {
    if (row.kind !== "review" && row.kind !== "fix") continue;
    if (!row.finishedAt || row.finishedAt.getTime() > mergedAt) continue;
    if (
      row.kind === "review" &&
      row.source === "automation" &&
      (row.state === "posted" || (row.state === "escalated" && row.reviewUrl))
    ) {
      const url = row.reviewUrl?.toLowerCase();
      if (url?.startsWith(reviewPrefix) && /^[1-9][0-9]*$/.test(url.slice(reviewPrefix.length)))
        posts.add(url);
      else postsUnproven = true;
    }
    if (row.kind !== "fix" || !["landed", "stacked"].includes(row.delivered ?? "")) continue;
    const parsed = githubFindingsSchema.safeParse(row.findings);
    if (!parsed.success || !row.reviewRunId || (row.delivered === "stacked" && !row.fixPrUrl)) {
      unproven = true;
      continue;
    }
    for (const finding of parsed.data.findings) {
      fixes.add(JSON.stringify([finding.path, finding.line, finding.title]));
    }
  }
  return {
    ...unknown,
    postedRounds: postsUnproven ? null : posts.size,
    deliveredFindings: unproven ? null : fixes.size,
  };
}

export function metricsOf(item: Attributed, started: Date | null, local: LocalMetrics | null) {
  const { merge } = item;
  const createdAt = Date.parse(merge.createdAt);
  const mergedAt = new Date(merge.mergedAt);
  const bounds = started ? { from: started, to: mergedAt } : null;
  const quality = local?.quality;
  const sameMerge =
    quality?.subjectVersion === merge.mergeSha &&
    quality.source === merge.subject.source &&
    quality.subjectRef === merge.subject.ref;
  const defects = local?.defects.slice(0, LOCAL_LIMIT) ?? null;
  return {
    speed: {
      startedAt: started?.toISOString() ?? null,
      startToOpenMs: started ? createdAt - started.getTime() : null,
      openToMergeMs: mergedAt.getTime() - createdAt,
      runMs: durationOf(local?.runs, bounds),
    },
    reviews: reviewsOf(local?.ledger, merge),
    quality:
      sameMerge && (quality.staticDelta || quality.rubricScores)
        ? {
            staticDelta: quality.staticDelta,
            rubricScores: quality.rubricScores,
            rubricVersion: quality.rubricVersion,
            rubricSha256: quality.rubricSha256,
          }
        : null,
    escapedDefects:
      defects?.map((defect) => ({ ...defect, detectedAt: defect.detectedAt.toISOString() })) ??
      null,
    partial:
      !local ||
      (local.runs?.length ?? 0) > LOCAL_LIMIT ||
      local.ledger.length > LOCAL_LIMIT ||
      local.defects.length > LOCAL_LIMIT,
  };
}
