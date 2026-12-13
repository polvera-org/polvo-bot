// Which GitHub pull request is a confirmed merge, and what it is compared against (evals seam,
// #602). The logic lives here now (it was `apps/api/src/quality/provenance.ts` before the seam
// moved).
import type { EvalSubject } from "@polvo/base";
import { GIT_SHA_RE as fullSha, githubFullName, isoDate } from "@polvo/shared";

import type { GhPull } from "./api.js";

export { fullSha };
export const maxPrNumber = 2_147_483_647;
const REF_RE = /^([^/#]+\/[^/#]+)#([1-9]\d{0,9})$/;

/** The one spelling of a pull request's subject ref: `owner/repo#n`, repository lowercased. */
export const githubSubjectRef = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;

/** `owner/repo#n` (any case) to its canonical form; null when it is not a GitHub pull ref. */
export function canonicalGithubRef(ref: string): string | null {
  const match = REF_RE.exec(ref);
  if (!match) return null;
  const repo = match[1]!.toLowerCase();
  const number = Number(match[2]);
  if (!githubFullName.safeParse(repo).success || number > maxPrNumber) return null;
  return githubSubjectRef(repo, number);
}

/** The repository and number of a ref the plugin made. */
export function splitGithubRef(ref: string): { repo: string; number: number } {
  const canonical = canonicalGithubRef(ref);
  if (!canonical) throw new Error("Not a GitHub pull request ref.");
  const at = canonical.lastIndexOf("#");
  return { repo: canonical.slice(0, at), number: Number(canonical.slice(at + 1)) };
}

/** The merged subject, or null when the pull is not a complete, canonical merge of `repo#number`. Its baseline is not known yet. */
export function mergedPull(repo: string, number: number, pull: GhPull): EvalSubject | null {
  const canonical = pull.base.repo?.full_name.toLowerCase();
  const mergeSha = pull.merge_commit_sha;
  const mergedAt = isoDate.safeParse(pull.merged_at);
  if (pull.state !== "closed" || pull.merged !== true || !mergedAt.success ||
      !canonical || canonical !== repo.toLowerCase() || !githubFullName.safeParse(canonical).success ||
      pull.number !== number || !mergeSha || !fullSha.test(mergeSha) ||
      !fullSha.test(pull.base.sha) || !fullSha.test(pull.head.sha)) return null;
  return {
    source: "github",
    ref: githubSubjectRef(canonical, number),
    version: mergeSha,
    kind: "code_change",
    at: new Date(mergedAt.data),
    baseVersion: null,
    meta: { headSha: pull.head.sha },
  };
}

export const unverifiedBaseline = "Static analysis is unavailable because GitHub could not verify the merge baseline. This includes single-parent merges of multiple PR commits, such as some squash merges.";

/** The first parent for a merge commit or a proven single-commit PR; null when GitHub cannot verify one. */
export function baselineOf(mergeSha: string, parents: string[] | null, commits: number | null | undefined): string | null {
  if (!parents?.length || parents.some((sha) => !fullSha.test(sha) || sha === mergeSha)) return null;
  return parents.length > 1 || commits === 1 ? parents[0]! : null;
}
