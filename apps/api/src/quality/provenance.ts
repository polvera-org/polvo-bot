import { GIT_SHA_RE as fullSha, githubFullName, isoDate } from "@polvo/shared";

import type { GitHubWorkService } from "../plugins/registry.js";

type Pull = Awaited<ReturnType<GitHubWorkService["pullDetail"]>>;

export { fullSha };
export const maxPrNumber = 2_147_483_647;

export function mergedPull(repo: string, number: number, pull: Pull) {
  const canonical = pull.base.repo?.full_name.toLowerCase();
  const mergeSha = pull.merge_commit_sha;
  const mergedAt = isoDate.safeParse(pull.merged_at);
  if (pull.state !== "closed" || pull.merged !== true || !mergedAt.success ||
      !canonical || canonical !== repo.toLowerCase() || !githubFullName.safeParse(canonical).success ||
      pull.number !== number || !mergeSha || !fullSha.test(mergeSha) ||
      !fullSha.test(pull.base.sha) || !fullSha.test(pull.head.sha)) return null;
  return { fullName: canonical, prNumber: number, mergeSha, mergedAt: new Date(mergedAt.data), headSha: pull.head.sha, baseSha: pull.base.sha };
}

export type Merge = NonNullable<ReturnType<typeof mergedPull>>;

export const unverifiedBaseline = "Static analysis is unavailable because GitHub could not verify the merge baseline. This includes single-parent merges of multiple PR commits, such as some squash merges.";

export function baselineOf(mergeSha: string, parents: string[] | null, commits: number | null | undefined): string {
  if (!parents?.length || parents.some((sha) => !fullSha.test(sha) || sha === mergeSha)) return "";
  return parents.length > 1 || commits === 1 ? parents[0]! : "";
}
