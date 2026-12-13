import { sha256Hex } from "@polvo/base/node";
import type { EvalRubric, EvalSection, EvalSubject } from "@polvo/base";
import {
  getEvalResult,
  listEvalDefectLinks,
  mergeEvalStaticDelta,
  recordEvalDefectLink,
  upsertEvalResult,
} from "@polvo/db";
import type { EvalResultInput, EvalResultRow } from "@polvo/db";
import type { EvalBlame, EvalSubjectSource, Redactor, SpaceRef } from "@polvo/kernel";
import { DEFAULT_QUALITY_MAX_PR_MICROUSD, DEFAULT_QUALITY_MODEL, DEFAULT_QUALITY_PROVIDER } from "@polvo/router";
import {
  canonicalRubricJson,
  evalRubric,
  rubricScoresSchemaFor,
  staticDeltaSchema,
  type evalStaticUploadSchema,
  type StaticDelta,
} from "@polvo/shared";
import { KeyedMutex } from "@polvo/workspaces";
import type { z } from "zod";

import { ApiError, conflict, invalid, notFound } from "../http/errors.js";
import { bareStatic, blamedLines, remoteStatic, type ReadGit, type Versioned } from "./static.js";

export interface EvalTarget {
  rubricId: string;
  source: string;
  ref: string;
}

type JudgeResult = Pick<EvalResultInput, "state" | "skipReason" | "rubricScores" | "costMicrousd" | "contentTruncated">;
export interface FixtureJudge {
  checkBudget(space: SpaceRef, subject: EvalSubject, estimateMicrousd: number): Promise<boolean>;
  score(
    space: SpaceRef,
    subject: EvalSubject,
    content: { sections: EvalSection[]; redact: string[] },
    maxMicrousd: number,
  ): Promise<JudgeResult>;
}

interface Options {
  source(id: string): EvalSubjectSource | null;
  /** A ready local mirror of `repository` (a source's `repository()` answer), if any. */
  mirror?(space: SpaceRef, repository: string): Promise<ReadGit | null>;
  judge?: FixtureJudge;
  redactor: Pick<Redactor, "redactJson">;
}

const UNVERIFIED_BASELINE =
  "Static analysis is unavailable because the source could not verify the baseline of this subject. This includes a merge of several commits that is stored as one, such as some squash merges.";

const hasBase = (subject: EvalSubject): subject is EvalSubject & Versioned => subject.baseVersion !== null;

/** Older callers can have written a delta before the baseline was classified. */
function visible<T extends { baseVersion: string | null; staticDelta: StaticDelta | null }>(row: T | null) {
  return row && !row.baseVersion ? { ...row, staticDelta: null } : row;
}

export function createEvals(options: Options) {
  const locks = new KeyedMutex();

  function resolve(target: EvalTarget) {
    const rubric = evalRubric(target.rubricId);
    if (!rubric) throw notFound("Rubric");
    const source = options.source(target.source);
    if (!source) throw notFound("Eval source");
    const ref = source.canonicalRef(target.ref);
    if (!ref) throw invalid("The source does not recognise this subject reference.");
    const identity = {
      rubricId: rubric.id,
      rubricVersion: rubric.version,
      rubricSha256: sha256Hex(canonicalRubricJson(rubric.anchors)),
    };
    return { rubric, source, ref, identity };
  }

  async function confirmed(source: EvalSubjectSource, space: SpaceRef, ref: string) {
    try {
      return await source.confirm(space, ref);
    } catch {
      // ignore: Source errors can contain upstream text that does not belong in the API response or logs.
      throw new ApiError("upstream_error", "The source could not confirm this subject.");
    }
  }

  const sanitizeStatic = (delta: StaticDelta) => staticDeltaSchema.parse(options.redactor.redactJson(delta));

  const lockOf = (space: SpaceRef, source: string, ref: string, rubricId: string, rubricVersion: string) =>
    JSON.stringify([space.id, source, ref, rubricId, rubricVersion]);

  function skipped(subject: EvalSubject, ref: string, identity: ReturnType<typeof resolve>["identity"]): EvalResultInput {
    return {
      ...identity,
      source: subject.source,
      subjectRef: ref,
      subjectVersion: subject.version,
      baseVersion: subject.baseVersion,
      subjectAt: subject.at,
      subjectMeta: subject.meta,
      judgeModel: DEFAULT_QUALITY_MODEL,
      judgeProvider: DEFAULT_QUALITY_PROVIDER,
      state: "skipped",
      skipReason: null,
      errorMessage: subject.baseVersion ? "Rubric scoring is unavailable pending calibration approval." : UNVERIFIED_BASELINE,
      staticDelta: null,
      rubricScores: null,
      costMicrousd: 0,
      contentTruncated: false,
      scoredAt: null,
    };
  }

  async function staticOf(space: SpaceRef, source: EvalSubjectSource, subject: EvalSubject & Versioned) {
    try {
      const repository = source.repository?.(subject);
      const read = repository ? await options.mirror?.(space, repository) : null;
      if (read) {
        const measured = await bareStatic(read, subject);
        if (measured) return measured;
      }
    } catch {
      // ignore: The exact objects may be absent from the local mirror.
    }
    return remoteStatic(source, space, subject).catch(() => {
      // ignore: Unreadable or incomplete snapshot data leaves static measurements unavailable.
      return null;
    });
  }

  async function scoreFixture(
    judge: FixtureJudge,
    rubric: EvalRubric,
    source: EvalSubjectSource,
    space: SpaceRef,
    subject: EvalSubject,
    row: EvalResultInput,
  ) {
    try {
      if (!(await judge.checkBudget(space, subject, DEFAULT_QUALITY_MAX_PR_MICROUSD))) {
        row.skipReason = "budget";
        row.errorMessage = null;
        return;
      }
      const content = await source.content(space, subject);
      if (content.status === "incomplete") {
        row.contentTruncated = true;
        row.errorMessage = content.message;
        return;
      }
      if (content.status === "empty") {
        row.skipReason = "empty_content";
        row.errorMessage = null;
        return;
      }
      const result = await judge.score(space, subject, content, DEFAULT_QUALITY_MAX_PR_MICROUSD);
      const { state, skipReason, rubricScores, costMicrousd, contentTruncated } = result;
      if (!Number.isSafeInteger(costMicrousd) || costMicrousd < 0 || costMicrousd > DEFAULT_QUALITY_MAX_PR_MICROUSD)
        throw new Error("Invalid fixture spend.");
      const schema = rubricScoresSchemaFor(rubric);
      const scores = rubricScores === null ? null : schema.parse(rubricScores);
      Object.assign(row, {
        state, skipReason, costMicrousd, contentTruncated,
        rubricScores: scores === null ? null : schema.parse(options.redactor.redactJson(scores)),
        errorMessage: null, scoredAt: new Date(),
      });
    } catch {
      // ignore: Keep fixture failures generic, including their persisted form.
      row.state = "failed";
      row.errorMessage = "Rubric scoring failed.";
    }
  }

  function blameOf(space: SpaceRef, source: EvalSubjectSource, subject: EvalSubject): EvalBlame | undefined {
    const repository = source.repository?.(subject);
    if (!repository || !options.mirror || !hasBase(subject)) return undefined;
    return async (expectedFiles) => {
      const read = await options.mirror!(space, repository);
      return read ? blamedLines(read, subject, expectedFiles) : null;
    };
  }

  return {
    async read(space: SpaceRef, target: EvalTarget) {
      const { source, ref, identity } = resolve(target);
      const [result, defectLinks] = await Promise.all([
        getEvalResult(space, { source: source.id, subjectRef: ref, rubricId: identity.rubricId, rubricVersion: identity.rubricVersion }),
        listEvalDefectLinks(space, { source: source.id, subjectRefs: [ref] }),
      ]);
      return { result: visible(result), defectLinks };
    },

    /** Null when the subject is not ready. */
    async score(
      space: SpaceRef,
      target: EvalTarget,
      { force = false, automatic = false, signal }: { force?: boolean; automatic?: boolean; signal?: AbortSignal } = {},
    ): Promise<EvalResultRow | null> {
      const { rubric, source, ref, identity } = resolve(target);
      const latest = () =>
        getEvalResult(space, { source: source.id, subjectRef: ref, rubricId: rubric.id, rubricVersion: rubric.version });
      return locks.run(lockOf(space, source.id, ref, rubric.id, rubric.version), async () => {
        if (signal?.aborted) return null;
        const subject = await confirmed(source, space, ref);
        if (!subject || signal?.aborted) return null;
        if (subject.kind !== rubric.subjectKind) throw invalid("The rubric does not apply to this subject.");
        const previous = await latest();
        if (previous?.subjectVersion === subject.version && previous.baseVersion === subject.baseVersion &&
            canonicalRubricJson(previous.subjectMeta) === canonicalRubricJson(subject.meta) &&
            previous.rubricSha256 === identity.rubricSha256 && previous.state !== "pending" &&
            (!force || automatic)) return visible(previous);

        const row = skipped(subject, ref, identity);
        const delta = hasBase(subject) ? await staticOf(space, source, subject) : null;
        if (signal?.aborted) return null;
        if (delta) row.staticDelta = sanitizeStatic(delta);
        if (subject.baseVersion && options.judge && !automatic) await scoreFixture(options.judge, rubric, source, space, subject, row);

        const links = await source.defectLinks(space, subject, blameOf(space, source, subject));
        if (signal?.aborted) return null;
        const current = await confirmed(source, space, ref);
        if (!current || canonicalRubricJson(current) !== canonicalRubricJson(subject))
          throw conflict("The subject changed. Try again.");
        if (signal?.aborted) return null;
        const recorded = await latest();
        if (recorded?.subjectVersion !== previous?.subjectVersion && recorded?.subjectVersion !== subject.version)
          throw conflict("The recorded subject changed. Try again.");
        for (const link of links) {
          if (signal?.aborted) return null;
          await recordEvalDefectLink(space, { ...link, source: source.id });
        }
        if (signal?.aborted) return null;
        return visible(await upsertEvalResult(space, row));
      });
    },

    async upload(space: SpaceRef, target: EvalTarget, body: z.infer<typeof evalStaticUploadSchema>): Promise<EvalResultRow> {
      const { rubric, source, ref, identity } = resolve(target);
      return locks.run(lockOf(space, source.id, ref, rubric.id, rubric.version), async () => {
        const subject = await confirmed(source, space, ref);
        if (!subject || subject.version !== body.subjectVersion)
          throw conflict("Static results must match the confirmed subject.");
        if (!subject.baseVersion) throw conflict(UNVERIFIED_BASELINE);
        if (subject.baseVersion !== body.baseVersion) throw conflict("Static results must match the verified baseline.");
        const previous = await getEvalResult(space, {
          source: source.id, subjectRef: ref, rubricId: rubric.id, rubricVersion: rubric.version,
        });
        const staticDelta = sanitizeStatic(body.staticDelta);
        if (!previous) return upsertEvalResult(space, { ...skipped(subject, ref, identity), state: "pending", staticDelta });
        if (previous.baseVersion !== body.baseVersion)
          throw conflict("The recorded baseline changed. Refresh it before uploading static results.");
        const updated = await mergeEvalStaticDelta(space, {
          source: source.id, subjectRef: ref, subjectVersion: subject.version,
          rubricId: rubric.id, rubricVersion: rubric.version, staticDelta,
        });
        if (!updated) throw conflict("The recorded subject changed. Refresh it before uploading static results.");
        return updated;
      });
    },
  };
}

export type EvalsService = ReturnType<typeof createEvals>;
