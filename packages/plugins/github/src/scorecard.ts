import type { GithubApi } from "./api.js";
import { scorecardCandidate } from "./scorecard-api.js";
import type {
  ScorecardCandidate,
  ScorecardCommit,
  ScorecardFact,
  ScorecardIncomplete,
  ScorecardSize,
} from "./scorecard-api.js";
import { withApi, type Scope } from "./scope.js";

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

const unknown = { status: "unknown" } as const;
const unavailable = { status: "unavailable" } as const;
const truncated = { status: "incomplete", reason: "truncated" } as const;
const MAX_PR_COMMITS = 250;

class ReadBound extends Error {
  constructor(readonly result: ScorecardIncomplete) {
    super(result.reason);
  }
}

class ReadBudget {
  reads = 0;
  readonly signal: AbortSignal;
  private readonly deadline: AbortSignal;
  private readonly maxReads: number;

  constructor(private readonly options: ScorecardReadOptions) {
    const ms = Number.isFinite(options.deadlineAt) ? options.deadlineAt - Date.now() : 0;
    this.deadline =
      ms > 0 ? AbortSignal.timeout(Math.ceil(Math.min(ms, 5_000))) : AbortSignal.abort();
    this.signal = options.signal ? AbortSignal.any([options.signal, this.deadline]) : this.deadline;
    this.maxReads = Number.isSafeInteger(options.maxReads)
      ? Math.max(0, Math.min(100, options.maxReads))
      : 0;
  }

  stopped(): ScorecardIncomplete | null {
    if (this.options.signal?.aborted) return { status: "incomplete", reason: "cancelled" };
    if (this.deadline.aborted) return { status: "incomplete", reason: "deadline" };
    return null;
  }

  async read<T>(fn: () => Promise<T>): Promise<T> {
    const bound =
      this.stopped() ??
      (this.reads >= this.maxReads ? { status: "incomplete", reason: "budget" } : null);
    if (bound) throw new ReadBound(bound);
    this.reads++;
    const value = await fn();
    const stopped = this.stopped();
    if (stopped) throw new ReadBound(stopped);
    return value;
  }

  failure(error: unknown): ScorecardIncomplete | null {
    return error instanceof ReadBound ? error.result : this.stopped();
  }
}

/** Require a complete commit graph from the verified PR head with a unique first commit. */
function firstOf(
  commits: ScorecardCommit[],
  head: string,
): ScorecardFact<{ sha: string; at: string }> {
  const bySha = new Map(commits.map((c, index) => [c.sha, { commit: c, index }]));
  if (bySha.size !== commits.length || commits.at(-1)?.sha !== head) return unknown;
  const ancestors = new Set<string>();
  const pending = [head];
  let first: ScorecardCommit | undefined;
  for (const sha of pending) {
    if (ancestors.has(sha)) continue;
    ancestors.add(sha);
    const { commit: c, index } = bySha.get(sha)!;
    const parents = c.parents.flatMap((p) => bySha.get(p.sha) ?? []);
    if (parents.some((p) => p.index >= index)) return unknown;
    if (parents.length) pending.push(...parents.map((p) => p.commit.sha));
    else {
      if (first) return unknown;
      first = c;
    }
  }
  if (!first || ancestors.size !== commits.length || first !== commits[0]) return unknown;
  return { status: "verified", value: { sha: first.sha, at: first.commit.committer.date } };
}

async function firstCommit(
  api: GithubApi,
  budget: ReadBudget,
  { repo, number, headSha }: Pick<Merged, "repo" | "number" | "headSha">,
  count: number | null | undefined,
): Promise<ScorecardFact<{ sha: string; at: string }>> {
  if (count == null) return unknown;
  if (count > MAX_PR_COMMITS) return truncated;
  const commits: ScorecardCommit[] = [];
  for (let page = 1; page <= Math.ceil(count / 100); page++) {
    const answer = await budget.read(() => api.scorecardCommitPage(repo, number, page));
    commits.push(...answer.commits);
    if (!answer.more) return commits.length === count ? firstOf(commits, headSha) : truncated;
    if (commits.length >= count || answer.commits.length !== 100) return truncated;
  }
  return truncated;
}

async function optional<T>(
  budget: ReadBudget,
  read: () => Promise<ScorecardFact<T>>,
): Promise<ScorecardFact<T>> {
  try {
    return await read();
  } catch (error) {
    return budget.failure(error) ?? unknown;
  }
}

type Pull = Awaited<ReturnType<GithubApi["scorecardPull"]>>;
type Merged = Extract<ScorecardPullEvidence, { status: "merged" }>;
type VerifiedPull =
  | Exclude<ScorecardPullEvidence, Merged | ScorecardIncomplete>
  | Omit<Merged, "firstCommit" | "size">;

function verifyPull(key: ScorecardCandidate, p: Pull): VerifiedPull {
  if (
    p.number !== key.number ||
    p.base.repo.full_name.toLowerCase() !== key.repo ||
    p.head.repo.full_name.toLowerCase() !== key.headRepo ||
    p.head.ref !== key.headRef
  )
    return unavailable;
  if (!p.merged && p.merged_at === null) return { status: "not_merged" };
  if (
    !p.merged ||
    p.state !== "closed" ||
    !p.merged_at ||
    !p.merge_commit_sha ||
    Date.parse(p.merged_at) < Date.parse(p.created_at)
  )
    return unavailable;
  return {
    ...key,
    status: "merged",
    headSha: p.head.sha,
    mergeSha: p.merge_commit_sha,
    createdAt: p.created_at,
    mergedAt: p.merged_at,
  };
}

async function fromGitHub(
  api: GithubApi,
  candidates: readonly ScorecardCandidate[],
  budget: ReadBudget,
  projectId: string | null | undefined,
): Promise<ScorecardPullEvidence[]> {
  const results: ScorecardPullEvidence[] = [];
  const counts: (number | null | undefined)[] = [];
  const checked = new Map<string, Pull>();
  // Verify every merge this budget can cover before spending reads on optional evidence.
  for (const candidate of candidates) {
    const parsed = scorecardCandidate.safeParse(candidate);
    if (!parsed.success) {
      results.push(unavailable);
      continue;
    }
    const key = {
      ...parsed.data,
      repo: parsed.data.repo.toLowerCase(),
      headRepo: parsed.data.headRepo.toLowerCase(),
    };
    const id = `${key.repo}#${key.number}`;
    try {
      const p =
        checked.get(id) ?? (await budget.read(() => api.scorecardPull(key.repo, key.number)));
      checked.set(id, p);
      const result = verifyPull(key, p);
      counts[results.length] = p.commits;
      results.push(
        result.status === "merged" ? { ...result, firstCommit: unknown, size: unknown } : result,
      );
    } catch (error) {
      results.push(budget.failure(error) ?? unavailable);
    }
  }
  const enriched = new Map<string, Merged>();
  for (const [i, result] of results.entries()) {
    if (result.status !== "merged") continue;
    const { repo, number } = result;
    const id = `${repo}#${number}`;
    const cached = enriched.get(id);
    if (cached) {
      results[i] = cached;
      continue;
    }
    const facts = {
      ...result,
      firstCommit: await optional(budget, () => firstCommit(api, budget, result, counts[i])),
      size: projectId
        ? await optional(budget, () =>
            budget.read(() => api.scorecardSize(repo, number, projectId)),
          )
        : unknown,
    };
    results[i] = facts;
    enriched.set(id, facts);
  }
  return results;
}

export async function readScorecard(
  scope: Scope | undefined,
  candidates: readonly ScorecardCandidate[],
  options: ScorecardReadOptions,
): Promise<ScorecardEvidence> {
  const budget = new ReadBudget(options);
  if (!candidates.length) return { reads: 0, results: [] };
  const stopped = budget.stopped();
  if (stopped || !scope) return { reads: 0, results: candidates.map(() => stopped ?? unavailable) };
  try {
    const results = await withApi(
      scope,
      (api) => fromGitHub(api, candidates, budget, options.projectId),
      budget.signal,
    );
    return { reads: budget.reads, results };
  } catch (error) {
    const result = budget.failure(error) ?? unavailable;
    return { reads: budget.reads, results: candidates.map(() => result) };
  }
}
