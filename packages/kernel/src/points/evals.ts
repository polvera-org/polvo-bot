// The evals point (evals seam, #602): a source of evaluated subjects (a merged PR, say) and the
// scorecard evidence a source can read. Core owns the contract; a plugin implements it.
import type { EvalSection, EvalSubject } from "@polvo/base";

import { serviceKey, type SpaceRef } from "../kernel.js";

export interface EvalChangedFile {
  path: string;
  before: string | null;
  after: string | null;
}
export type EvalContent =
  /** `redact`: identity strings to erase. */
  | { status: "complete"; sections: EvalSection[]; redact: string[] }
  /** Stored as errorMessage, contentTruncated = true. */
  | { status: "incomplete"; message: string }
  /** Skip reason "empty_content". */
  | { status: "empty" };
export interface EvalDefectLinkInput {
  source: string;
  /** The subject that introduced the defect. */
  subjectRef: string;
  defectKind: "revert" | "fix" | "issue";
  defectRef: string;
  defectUrl: string;
  tier: 1 | 2;
  confidence: "high" | "medium";
  evidence: string;
}
/** Blamed commit per removed line, or null when it could not be read. Bound to one subject by core. */
export type EvalBlame = (expectedFiles?: number) => Promise<(string | null)[] | null>;

export interface EvalSubjectSource {
  /** "github". */
  readonly id: string;
  /** Validates and normalises a ref ("Acme/App#12" -> "acme/app#12"); null when not this source's. */
  canonicalRef(ref: string): string | null;
  /** The ready subject, or null when it is not ready (a PR: not merged). Throws on upstream failure. */
  confirm(space: SpaceRef, ref: string): Promise<EvalSubject | null>;
  content(space: SpaceRef, subject: EvalSubject): Promise<EvalContent>;
  /** Defect links that `subject` (a fix) attributes to earlier subjects of this source. */
  defectLinks(space: SpaceRef, subject: EvalSubject, blame?: EvalBlame): Promise<EvalDefectLinkInput[]>;
  // Code subjects only. Absent: no static analysis and no blame for this source.
  /** The remote a ready local mirror of this subject's repository resolves to (GitHub: "owner/name"). */
  repository?(subject: EvalSubject): string | null;
  /** Files changed between subject.baseVersion and subject.version; null when incomplete. */
  changedFiles?(space: SpaceRef, subject: EvalSubject): Promise<EvalChangedFile[] | null>;
  fileText?(space: SpaceRef, subject: EvalSubject, version: string, path: string): Promise<string | null>;
}
export const evalSourceKey = (id: string) => serviceKey<EvalSubjectSource>(`eval-source:${id}`);

declare module "../kernel.js" {
  interface KernelEvents {
    /** A subject may be ready for evaluation. Core confirms before it scores. */
    "evals.subject.ready": { spaceId: string; source: string; ref: string; kind: string };
  }
}

export interface ScorecardCandidate {
  repo: string;
  number: number;
  headRepo: string;
  headRef: string;
}
export type ScorecardSize = "S" | "M" | "L";
export type ScorecardBound = "budget" | "cancelled" | "deadline" | "truncated";
export type ScorecardIncomplete = { status: "incomplete"; reason: ScorecardBound };
export type ScorecardFact<T> =
  { status: "verified"; value: T } | { status: "unknown" } | ScorecardIncomplete;
export interface ScorecardReadOptions {
  /** Absolute Unix time in milliseconds. The adapter also caps its wall time at five seconds. */
  deadlineAt: number;
  signal?: AbortSignal;
  /** Counts every attempted REST page and GraphQL query, capped at 100. */
  maxReads: number;
  /** Trusted caller configuration, the GitHub node ID of the relevant Project. */
  projectId?: string | null;
}
export type ScorecardPullEvidence =
  | { status: "unavailable" }
  | { status: "not_merged" }
  | ScorecardIncomplete
  | (ScorecardCandidate & {
      status: "merged";
      /** The eval subject key, so core never builds a ref. */
      subject: { source: string; ref: string };
      headSha: string;
      mergeSha: string;
      createdAt: string;
      mergedAt: string;
      firstCommit: ScorecardFact<{ sha: string; at: string }>;
      size: ScorecardFact<ScorecardSize>;
    });
export interface ScorecardEvidence {
  reads: number;
  /** One result per input, in input order. */
  results: ScorecardPullEvidence[];
}
export interface ScorecardEvidenceService {
  read(
    space: SpaceRef,
    candidates: readonly ScorecardCandidate[],
    options: ScorecardReadOptions,
  ): Promise<ScorecardEvidence>;
}
export const ScorecardEvidenceSource = serviceKey<ScorecardEvidenceService>("scorecard-evidence");
