// The evals contract's pure types (evals seam, #602). They live in base because the judge, the
// kernel point, the shared schemas and the database all need them and base is their only common
// dependency. No runtime dependencies.

export type EvalMetaValue = string | number | boolean | null;
export type EvalSubjectMeta = Readonly<Record<string, EvalMetaValue>>;

/** What identifies one evaluated thing. `ref` is canonical (the source's `canonicalRef`). */
export interface EvalSubjectKey {
  source: string;
  ref: string;
  version: string;
}

/** A confirmed, ready subject. `baseVersion`: the version it is compared against; null when unverified. */
export interface EvalSubject extends EvalSubjectKey {
  /** E.g. "code_change"; must equal the rubric's subjectKind. */
  kind: string;
  /** When this version came to be (a PR: merged_at). */
  at: Date;
  baseVersion: string | null;
  /** Source-only facts (GitHub: { headSha }). */
  meta: EvalSubjectMeta;
}

export interface EvalDiffStat {
  path: string;
  additions: number;
  deletions: number;
  binary?: boolean;
}
/** One labelled block of judge input. `trusted: false` text is scrubbed and tag-escaped by the judge. */
export interface EvalSection {
  label: string;
  text: string;
  trusted: boolean;
  diffStats?: EvalDiffStat[];
}
export interface EvalSectionSpec {
  label: string;
  format: "text" | "diff";
}

export interface EvalRubricLevel {
  level: number;
  label: string;
  anchor: string;
  example: string;
}
export interface EvalRubricDimension {
  id: string;
  title: string;
  question: string;
  levels: EvalRubricLevel[];
}
/** The hashed part: exactly the rubric JSON file. */
export interface EvalRubricAnchors {
  version: string;
  scale: { min: number; max: number };
  dimensions: EvalRubricDimension[];
}
export interface EvalRubric {
  /** "pr-quality"; the API's :rubric. */
  id: string;
  /** Equal to anchors.version. */
  version: string;
  /** "code_change". */
  subjectKind: string;
  /** System lines before the sections. */
  instructions: readonly string[];
  /** Every one required, rendered in this order. */
  sections: readonly EvalSectionSpec[];
  anchors: EvalRubricAnchors;
}
/** Judge-owned label; a rubric may not use it. */
export const EVAL_TRUNCATION_LABEL = "truncation";
