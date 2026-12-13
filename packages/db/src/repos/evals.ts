import type { EvalDefectLink, EvalResultRecord, RubricScores, StaticDelta } from "@polvo/shared";

import { bool, json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import { assign, insertInto, int, newId, now, setExcluded, table, where } from "./rows.js";

export type EvalResultRow = Omit<
  EvalResultRecord,
  "subjectAt" | "scoredAt" | "createdAt" | "updatedAt"
> & {
  subjectAt: Date;
  scoredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
export type EvalResultInput = Omit<EvalResultRow, "id" | "createdAt" | "updatedAt">;
export type EvalResultKey = Pick<
  EvalResultRow,
  "source" | "subjectRef" | "subjectVersion" | "rubricId" | "rubricVersion"
>;
export type EvalDefectLinkRow = Omit<EvalDefectLink, "detectedAt"> & { detectedAt: Date };
export type EvalDefectLinkInput = Omit<EvalDefectLinkRow, "id" | "detectedAt">;

const results = table<EvalResultRow>("eval_results", {
  id: "id",
  source: "source",
  subjectRef: "subject_ref",
  subjectVersion: "subject_version",
  baseVersion: "base_version",
  subjectAt: ["subject_at", ts],
  subjectMeta: ["subject_meta", json<EvalResultRow["subjectMeta"]>()],
  rubricId: "rubric_id",
  rubricVersion: "rubric_version",
  rubricSha256: "rubric_sha256",
  state: "state",
  skipReason: "skip_reason",
  errorMessage: "error_message",
  judgeModel: "judge_model",
  judgeProvider: "judge_provider",
  contentTruncated: ["content_truncated", bool],
  staticDelta: ["static_delta", nullable(json<StaticDelta>())],
  rubricScores: ["rubric_scores", nullable(json<RubricScores>())],
  costMicrousd: ["cost_microusd", int],
  scoredAt: ["scored_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

const links = table<EvalDefectLinkRow>("eval_defect_links", {
  id: "id",
  source: "source",
  subjectRef: "subject_ref",
  defectKind: "defect_kind",
  defectRef: "defect_ref",
  defectUrl: "defect_url",
  tier: "tier",
  confidence: "confidence",
  evidence: "evidence",
  detectedAt: ["detected_at", ts],
});

type ReadEvalResults = {
  source?: string;
  subjectRefs?: readonly string[];
  rubricId?: string;
  since?: Date;
  until?: Date;
  limit?: number;
};
type ReadEvalDefectLinks = {
  source?: string;
  subjectRefs?: readonly string[];
  since?: Date;
  limit?: number;
};

function readLimit(limit = 100): number {
  return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 0;
}

/** The newest subject version (or the given one), then the newest rubric version. */
export function getEvalResult(
  db: Db,
  q: {
    source: string;
    subjectRef: string;
    rubricId: string;
    rubricVersion?: string;
    subjectVersion?: string;
  },
) {
  return results.one(
    db,
    sql`SELECT * FROM ${results.ref}
    ${where(
      sql`source = ${q.source} AND subject_ref = ${q.subjectRef} AND rubric_id = ${q.rubricId}`,
      q.rubricVersion !== undefined && sql`rubric_version = ${q.rubricVersion}`,
      q.subjectVersion !== undefined && sql`subject_version = ${q.subjectVersion}`,
    )}
    ORDER BY subject_at DESC, length(rubric_version) DESC, rubric_version DESC, updated_at DESC
    LIMIT 1`,
  );
}

export function listEvalResults(db: Db, q: ReadEvalResults = {}) {
  return results.all(
    db,
    sql`SELECT * FROM ${results.ref}
    ${where(
      q.source !== undefined && sql`source = ${q.source}`,
      q.subjectRefs !== undefined && sql`subject_ref IN ${sql.in(q.subjectRefs)}`,
      q.rubricId !== undefined && sql`rubric_id = ${q.rubricId}`,
      q.since !== undefined && sql`subject_at >= ${ts.enc(q.since, db.kind)}`,
      q.until !== undefined && sql`subject_at < ${ts.enc(q.until, db.kind)}`,
    )}
    ORDER BY subject_at DESC, source, subject_ref, subject_version, rubric_id, rubric_version DESC
    LIMIT ${readLimit(q.limit)}`,
  );
}

/** Keep any stored static delta. A scorer can only fill a missing one. */
export async function upsertEvalResult(db: Db, input: EvalResultInput): Promise<EvalResultRow> {
  const { source, subjectRef, subjectVersion, rubricId, rubricVersion, ...values } = input;
  const updatedAt = now();
  const patch = { ...values, updatedAt };
  const scoreColumns = results.columns(patch).filter((column) => column !== "static_delta");
  const row = await results.one(
    db,
    sql`
    ${insertInto(db, results, { ...patch, id: newId(), source, subjectRef, subjectVersion, rubricId, rubricVersion, createdAt: updatedAt })}
    ON CONFLICT (source, subject_ref, subject_version, rubric_id, rubric_version) DO UPDATE
    SET ${setExcluded(scoreColumns)},
      static_delta = COALESCE(${results.ref}.static_delta, excluded.static_delta)
    RETURNING *`,
  );
  if (!row) throw new Error("Eval result upsert returned no row");
  return row;
}

/** Replace the static delta of one exact row. Null when there is no such row. */
export function mergeEvalStaticDelta(db: Db, q: EvalResultKey & { staticDelta: StaticDelta }) {
  const patch = { staticDelta: q.staticDelta, updatedAt: now() };
  return results.one(
    db,
    sql`UPDATE ${results.ref} SET ${assign(db, results, patch, "id")}
    WHERE source = ${q.source} AND subject_ref = ${q.subjectRef}
      AND subject_version = ${q.subjectVersion} AND rubric_id = ${q.rubricId}
      AND rubric_version = ${q.rubricVersion}
    RETURNING *`,
  );
}

/** The first sighting owns the evidence and timestamp. A duplicate returns null. */
export function recordEvalDefectLink(db: Db, input: EvalDefectLinkInput) {
  return links.one(
    db,
    sql`
    ${insertInto(db, links, { ...input, id: newId(), detectedAt: now() })}
    ON CONFLICT (source, subject_ref, defect_kind, defect_ref) DO NOTHING
    RETURNING *`,
  );
}

export function listEvalDefectLinks(db: Db, q: ReadEvalDefectLinks = {}) {
  return links.all(
    db,
    sql`SELECT * FROM ${links.ref}
    ${where(
      q.source !== undefined && sql`source = ${q.source}`,
      q.subjectRefs !== undefined && sql`subject_ref IN ${sql.in(q.subjectRefs)}`,
      q.since !== undefined && sql`detected_at >= ${ts.enc(q.since, db.kind)}`,
    )}
    ORDER BY detected_at DESC, source, subject_ref, defect_kind, defect_ref
    LIMIT ${readLimit(q.limit)}`,
  );
}
