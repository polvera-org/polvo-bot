// `GitHubWork` (agent's computer design 8.4): what the host's work watcher asks GitHub about a
// chat's branch, through the plugin's own connection (the bot account's token, `withApi`), never
// the run's broker. Reads only. The token stays inside `withApi`; what comes back is GitHub's
// untrusted text, cut to the fields the Work strip shows.
import { serviceKey, type SpaceRef } from "@polvo/kernel";

import type { GhPull } from "./api.js";
import { FAILED, orNull } from "./ci.js";
import { GitHubOff } from "./control.js";
import { readScorecard, type ScorecardEvidence, type ScorecardReadOptions } from "./scorecard.js";
import type { ScorecardCandidate } from "./scorecard-api.js";
import { botUserId, withApi, type Scope } from "./scope.js";

/** A pull request as the Work strip shows it. */
export interface WorkPull {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  title: string;
  base: string;
  headSha: string;
  /** The author's numeric id; null when GitHub did not say. */
  authorId: number | null;
}

/** The checks on one commit. `unknown`: the token may not read them. */
export interface WorkChecks {
  state: "passing" | "failing" | "running" | "none" | "unknown";
  /** A failing check's page, when there is one. */
  url: string | null;
}

declare module "@polvo/kernel" {
  interface KernelEvents {
    "github.pull.closed": { spaceId: string; repo: string; prNumber: number };
  }
}

export interface GitHubWorkService {
  scorecardEvidence?(space: SpaceRef, candidates: readonly ScorecardCandidate[],
    options: ScorecardReadOptions): Promise<ScorecardEvidence>;
  mergeFiles(space: SpaceRef, repo: string, base: string, head: string): Promise<{
    filename: string; previous_filename?: string | undefined; status: "added" | "modified" | "removed" | "renamed" | "changed";
  }[] | null>;
  sourceFile(space: SpaceRef, repo: string, sha: string, path: string): Promise<string | null>;
  mergeParents(space: SpaceRef, repo: string, sha: string): Promise<string[] | null>;
  pullDetail(space: SpaceRef, repo: string, number: number): Promise<GhPull>;
  pullDiff(space: SpaceRef, repo: string, number: number): Promise<{
    items: { filename: string; patch?: string | undefined; status: string; additions: number; deletions: number }[];
    truncated: boolean;
  }>;
  linkedIssues(space: SpaceRef, repo: string, number: number): Promise<{
    number: number;
    body: string;
    createdAt: string;
    repository: { nameWithOwner: string };
  }[] | null>;
  commitPulls(space: SpaceRef, repo: string, sha: string): Promise<{ items: GhPull[]; truncated: boolean }>;
  /** The bot account's numeric id, or null before the token was ever checked. */
  botId(space: SpaceRef): Promise<number | null>;
  /** The branch's head on GitHub, or null when it has no such branch. */
  branchHead(space: SpaceRef, fullName: string, branch: string): Promise<string | null>;
  /** Pull requests from this branch of this repository, any state, newest first (at most 10). */
  pullsByHead(space: SpaceRef, fullName: string, branch: string): Promise<WorkPull[]>;
  /** The check runs and commit statuses on `sha`, as one state. Never throws for a 403 or 404. */
  checks(space: SpaceRef, fullName: string, sha: string): Promise<WorkChecks>;
}

export const GitHubWork = serviceKey<GitHubWorkService>("github-work");

export function workPullOf(p: GhPull): WorkPull {
  const merged = p.merged === true || (typeof p.merged_at === "string" && p.merged_at !== "");
  return {
    number: p.number,
    url: p.html_url,
    state: merged ? "merged" : p.state === "open" ? "open" : "closed",
    draft: p.draft,
    title: p.title.slice(0, 256),
    base: p.base.ref,
    headSha: p.head.sha,
    authorId: p.user?.id ?? null,
  };
}

/**
 * One state from check runs and statuses, `null` for a list that could not be read. Red wins; a
 * list that could not be read makes the rest `unknown` (it may hide a failure); then anything
 * still going is `running`; nothing at all is `none`.
 */
export function checksStateOf(
  runs: { status: string; conclusion?: string | null | undefined; html_url?: string | null | undefined }[] | null,
  statuses: { state: string; target_url?: string | null | undefined }[] | null,
): WorkChecks {
  const failedRun = runs?.find((r) => r.status === "completed" && FAILED.has(r.conclusion ?? ""));
  const failedStatus = statuses?.find((s) => s.state === "failure" || s.state === "error");
  if (failedRun || failedStatus)
    return { state: "failing", url: failedRun?.html_url ?? failedStatus?.target_url ?? null };
  if (runs === null || statuses === null) return { state: "unknown", url: null };
  if (runs.some((r) => r.status !== "completed") || statuses.some((s) => s.state === "pending"))
    return { state: "running", url: null };
  return { state: runs.length + statuses.length > 0 ? "passing" : "none", url: null };
}

export function createWork(scopes: Map<string, Scope>) {
  const scope = (space: SpaceRef): Scope => {
    const s = scopes.get(space.id);
    if (!s) throw new GitHubOff();
    return s;
  };
  const qualityRead = <T>(space: SpaceRef, read: Parameters<typeof withApi<T>>[1]) =>
    withApi(scope(space), read, AbortSignal.timeout(15_000));
  return {
    scorecardEvidence: (space, candidates, options) => readScorecard(scopes.get(space.id), candidates, options),
    // Async, so a space with the plugin off rejects with GitHubOff rather than throwing.
    botId: async (space) => botUserId(scope(space)),
    branchHead: async (space, fullName, branch) =>
      withApi(scope(space), (api) => api.branchHead(fullName, branch)),
    async pullsByHead(space, fullName, branch) {
      const pulls = await withApi(scope(space), (api) => api.pullsByHead(fullName, branch));
      // `head` filters by owner and branch; a fork's branch of the same name is not this one.
      const same = (name: string | undefined) => (name ?? fullName).toLowerCase() === fullName.toLowerCase();
      return pulls.filter((p) => p.head.ref === branch && same(p.head.repo?.full_name)).map(workPullOf);
    },
    mergeFiles: async (space, repo, base, head) => qualityRead(space, (api) => api.mergeFiles(repo, base, head)),
    sourceFile: async (space, repo, sha, path) => qualityRead(space, (api) => api.sourceFile(repo, sha, path)),
    mergeParents: async (space, repo, sha) => qualityRead(space, (api) => api.mergeParents(repo, sha)),
    pullDetail: async (space, repo, number) => qualityRead(space, (api) => api.qualityPull(repo, number)),
    pullDiff: async (space, repo, number) => qualityRead(space, (api) => api.qualityFiles(repo, number)),
    linkedIssues: async (space, repo, number) => qualityRead(space, (api) => api.linkedIssues(repo, number)),
    commitPulls: async (space, repo, sha) => qualityRead(space, (api) => api.commitPulls(repo, sha)),
    async checks(space, fullName, sha) {
      const s = scope(space);
      // CI's one reader (`ci.ts`): a list the token may not read is null, logged.
      const runs = await withApi(s, (api) => orNull(s, api.checkRuns(fullName, sha), { source: "check runs", repo: fullName, sha }));
      const statuses = await withApi(s, (api) => orNull(s, api.statuses(fullName, sha), { source: "statuses", repo: fullName, sha }));
      return checksStateOf(runs, statuses);
    },
  } satisfies GitHubWorkService;
}
