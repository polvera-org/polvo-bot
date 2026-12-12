import type {
  PrEscapedDefect,
  PrQualityRecord,
  PrRubricScores,
  PrStaticDelta,
} from "@polvo/shared";

import { bool, json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import { assign, insertInto, int, newId, now, setExcluded, table, where } from "./rows.js";

export type PrQualityRow = Omit<
  PrQualityRecord,
  "mergedAt" | "scoredAt" | "createdAt" | "updatedAt"
> & {
  mergedAt: Date;
  scoredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
export type PrQualityInput = Omit<PrQualityRow, "id" | "createdAt" | "updatedAt">;
export type PrEscapedDefectRow = Omit<PrEscapedDefect, "detectedAt"> & { detectedAt: Date };
export type PrEscapedDefectInput = Omit<PrEscapedDefectRow, "id" | "detectedAt">;

const quality = table<PrQualityRow>("pr_quality", {
  id: "id",
  fullName: "full_name",
  prNumber: ["pr_number", int],
  mergeSha: "merge_sha",
  baseSha: "base_sha",
  headSha: "head_sha",
  mergedAt: ["merged_at", ts],
  state: "state",
  skipReason: "skip_reason",
  errorMessage: "error_message",
  rubricVersion: "rubric_version",
  rubricSha256: "rubric_sha256",
  judgeModel: "judge_model",
  judgeProvider: "judge_provider",
  diffTruncated: ["diff_truncated", bool],
  staticDelta: ["static_delta", nullable(json<PrStaticDelta>())],
  rubricScores: ["rubric_scores", nullable(json<PrRubricScores>())],
  costMicrousd: ["cost_microusd", int],
  scoredAt: ["scored_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

const defects = table<PrEscapedDefectRow>("pr_escaped_defects", {
  id: "id",
  introducedRepo: "introduced_repo",
  introducedPrNumber: ["introduced_pr_number", int],
  defectKind: "defect_kind",
  defectRef: "defect_ref",
  defectUrl: "defect_url",
  tier: "tier",
  confidence: "confidence",
  evidence: "evidence",
  detectedAt: ["detected_at", ts],
});

type PrQualityKey = Pick<PrQualityRow, "fullName" | "prNumber" | "rubricVersion">;
type ReadPrQuality = {
  fullName?: string;
  prNumbers?: readonly number[];
  since?: Date;
  until?: Date;
  limit?: number;
};
type ReadPrEscapedDefects = {
  introducedRepo?: string;
  introducedPrNumbers?: readonly number[];
  since?: Date;
  limit?: number;
};

function readLimit(limit = 100): number {
  return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 0;
}

/** Pass the confirmed merge SHA to read only a score for that merge. */
export function getPrQuality(
  db: Db,
  fullName: string,
  prNumber: number,
  rubricVersion?: string,
  mergeSha?: string,
) {
  return quality.one(
    db,
    sql`SELECT * FROM ${quality.ref}
    ${where(
      sql`full_name = ${fullName} AND pr_number = ${prNumber}`,
      rubricVersion !== undefined && sql`rubric_version = ${rubricVersion}`,
      mergeSha !== undefined && sql`merge_sha = ${mergeSha}`,
    )}
    ORDER BY length(rubric_version) DESC, rubric_version DESC LIMIT 1`,
  );
}

export function listPrQuality(db: Db, q: ReadPrQuality = {}) {
  return quality.all(
    db,
    sql`SELECT * FROM ${quality.ref}
    ${where(
      q.fullName !== undefined && sql`full_name = ${q.fullName}`,
      q.prNumbers !== undefined && sql`pr_number IN ${sql.in(q.prNumbers)}`,
      q.since !== undefined && sql`merged_at >= ${ts.enc(q.since, db.kind)}`,
      q.until !== undefined && sql`merged_at < ${ts.enc(q.until, db.kind)}`,
    )}
    ORDER BY merged_at DESC, full_name, pr_number, rubric_version DESC
    LIMIT ${readLimit(q.limit)}`,
  );
}

/** Keep any stored static delta for this merge. A scorer can only fill a missing delta. */
export async function upsertPrQuality(db: Db, input: PrQualityInput): Promise<PrQualityRow> {
  const { fullName, prNumber, rubricVersion, ...values } = input;
  const updatedAt = now();
  const patch = { ...values, updatedAt };
  const scoreColumns = quality.columns(patch).filter((column) => column !== "static_delta");
  const row = await quality.one(
    db,
    sql`
    ${insertInto(db, quality, { ...patch, id: newId(), fullName, prNumber, rubricVersion, createdAt: updatedAt })}
    ON CONFLICT (full_name, pr_number, rubric_version) DO UPDATE
    SET ${setExcluded(scoreColumns)},
      static_delta = CASE
        WHEN ${quality.ref}.merge_sha = excluded.merge_sha
          THEN COALESCE(${quality.ref}.static_delta, excluded.static_delta)
        ELSE excluded.static_delta
      END
    RETURNING *`,
  );
  if (!row) throw new Error("PR quality upsert returned no row");
  return row;
}

/** Replace the static delta only if the row still describes the confirmed merge. */
export function mergePrStaticDelta(
  db: Db,
  q: PrQualityKey & { staticDelta: PrStaticDelta; mergeSha: string },
) {
  const patch = { staticDelta: q.staticDelta, updatedAt: now() };
  return quality.one(
    db,
    sql`UPDATE ${quality.ref} SET ${assign(db, quality, patch, "id")}
    WHERE full_name = ${q.fullName} AND pr_number = ${q.prNumber}
      AND rubric_version = ${q.rubricVersion} AND merge_sha = ${q.mergeSha}
    RETURNING *`,
  );
}

/** The first sighting owns the evidence and timestamp. A duplicate returns null. */
export function recordPrEscapedDefect(db: Db, input: PrEscapedDefectInput) {
  return defects.one(
    db,
    sql`
    ${insertInto(db, defects, { ...input, id: newId(), detectedAt: now() })}
    ON CONFLICT (introduced_repo, introduced_pr_number, defect_kind, defect_ref) DO NOTHING
    RETURNING *`,
  );
}

export function listPrEscapedDefects(db: Db, q: ReadPrEscapedDefects = {}) {
  return defects.all(
    db,
    sql`SELECT * FROM ${defects.ref}
    ${where(
      q.introducedRepo !== undefined && sql`introduced_repo = ${q.introducedRepo}`,
      q.introducedPrNumbers !== undefined &&
        sql`introduced_pr_number IN ${sql.in(q.introducedPrNumbers)}`,
      q.since !== undefined && sql`detected_at >= ${ts.enc(q.since, db.kind)}`,
    )}
    ORDER BY detected_at DESC, introduced_repo, introduced_pr_number, defect_kind, defect_ref
    LIMIT ${readLimit(q.limit)}`,
  );
}
