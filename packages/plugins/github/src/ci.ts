// GitHub CI as input and gate (github-loop design §3.1). What the PR's head looks like on GitHub:
// its Actions runs first (the token's Actions read), check runs and commit statuses as a
// supplement (a fine-grained token may not read check runs). `unknown` when the workflow runs
// could not be read (or nothing could): the review loop needs the token's Actions: Read, and a
// head whose runs it cannot see is never green, red or without CI, whatever the statuses say.
// Check runs or statuses that could not be read while the runs were are kept (`unread`): the state
// is what the rest says, and the ready comment and the Review page say what was not read. A head whose
// failed jobs GitHub never started (no runner, no step: an account whose Actions billing failed) is
// `not_run`, not red: there is nothing to re-run until someone pays and re-runs.
import { ghRepoHasCi } from "@polvo/db/github";
import { z } from "zod";

import { isGithubError, type GhActionsJob, type GhActionsRun, type GhCheckRun, type GithubApi, type GithubError } from "./api.js";
import { learnFromForbidden } from "./connection.js";
import { CI_NOT_RUN, ciUnreadableWords } from "./loop.js";
import { readFailed, type ReadAt } from "./reads.js";
import { learnOrLog, withApi, type Scope } from "./scope.js";

/** One failed CI job (or a failed check run or status from outside Actions: `jobId` null). */
export interface CiJob {
  name: string;
  /** The Actions workflow run; 0 for a check run or status from outside Actions. */
  runId: number;
  jobId: number | null;
  conclusion: string | null;
  url: string;
  /** The run's attempt (2 after a re-run). */
  attempt: number;
  /** GitHub never started it (`neverStarted`): it failed without running anything. */
  notStarted?: boolean;
}

export type CiStateName = "pending" | "green" | "red" | "not_run" | "none" | "unknown";

export interface CiState {
  /**
   * `pending`: something still runs (or is queued). `red`: everything finished and something
   * failed. `not_run`: everything finished, and every failed job is one GitHub never started
   * (`neverStarted`). `green`: everything finished and nothing failed. `none`: the head has no CI
   * at all. `unknown`: the workflow runs could not be read (or no source could), so nothing is
   * said of the head: check runs and statuses alone never make it green, red or `none`.
   */
  state: CiStateName;
  /** Failed jobs known so far (also while `pending`; while `unknown`, the failed checks and statuses that were read). */
  failed: CiJob[];
  /** Some workflow run of this head is on its second attempt or later. */
  reran: boolean;
  /** Finished jobs, checks and statuses counted, for the ready line. */
  total: number;
  /** The sources the token could not read, e.g. `actions runs: 403 (actions=read)`. */
  unreadable?: string[];
  /** The same, for the owner: which source, and whether GitHub refused the token (403). */
  unread?: CiUnread[];
}

/** A CI source, as the owner reads its name. */
export type CiSource = "workflow runs" | "check runs" | "commit statuses";

/**
 * A CI source that could not be read. `denied`: GitHub refused it (403: the token has no access);
 * else it failed another way (401, 404). `needs`: on the workflow runs only, when the 403's
 * `x-accepted-github-permissions` named Actions: the one proof that Actions: Read is what is missing.
 */
export interface CiUnread {
  source: CiSource;
  denied: boolean;
  needs?: "actions" | undefined;
}

/** Conclusions that make a finished run, job or check red. */
export const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);

/** How long the CI watch waits between reads of a pending head: 30 s, 60 s, 2 min, then 5 min. */
export const CI_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;
export { CI_UNREADABLE_RETRY_MS } from "./loop.js";

/**
 * How long a red head waits for its pull request's first review before `ci_failed` gives up on it
 * (the fix needs a review id): 3 hours, 36 reads at the backoff's last step. A review that never
 * comes (the daily review limit refused it) would otherwise keep the head read for ever.
 */
export const CI_REVIEW_WAIT_MS = 3 * 60 * 60_000;

/**
 * A finished job GitHub never started: no runner took it and no step ran ("List jobs for a
 * workflow run": `runner_id` null or 0, `runner_name` empty, `steps` empty). Seen live when the
 * account's Actions billing failed: every job failed within seconds, nothing in the code to fix.
 * Only on that evidence: a job without these fields counts as one that ran.
 */
export const neverStarted = (j: Pick<GhActionsJob, "steps" | "runner_id" | "runner_name">): boolean =>
  Array.isArray(j.steps) && j.steps.length === 0 && j.runner_id !== undefined && !j.runner_id && !j.runner_name;

/**
 * The wait after a read that found CI still pending: the step after the last wait (`ci_next_at`
 * less `ci_checked_at` of the same head), the first step for a head not read before.
 */
export function ciBackoff(last: { checkedAt: Date | null; nextAt: Date | null } | null): number {
  if (!last?.checkedAt || !last.nextAt) return CI_BACKOFF_MS[0];
  const waited = last.nextAt.getTime() - last.checkedAt.getTime();
  return CI_BACKOFF_MS.find((ms) => ms > waited) ?? CI_BACKOFF_MS[CI_BACKOFF_MS.length - 1]!;
}

/** A list the token may not read: 401, 403 (no permission) or 404 (no access). */
export const unreadable = (err: unknown): err is GithubError =>
  isGithubError(err) && (err.kind === "forbidden" || err.kind === "not_found" || err.kind === "unauthorized");

/**
 * `p`, or null when the token may not read it (`unreadable`); anything else is thrown. Every null
 * is logged (`readFailed`). A 403's accepted permissions are learned first (`withApi` only learns
 * from what is thrown out of it), and with `why` what failed is noted for `CiState.unreadable`.
 */
export async function orNull<T>(
  s: Scope,
  p: Promise<T>,
  at: ReadAt,
  why?: { label: string; out: string[]; source?: CiSource; unread?: CiUnread[] },
): Promise<T | null> {
  try {
    return await p;
  } catch (err) {
    if (!unreadable(err)) throw err;
    readFailed(s, err, at);
    if (err.kind === "forbidden" && err.acceptedPermissions) await learnOrLog(s, err.acceptedPermissions);
    why?.out.push(`${why.label}: ${err.status ?? err.kind}${err.acceptedPermissions ? ` (${err.acceptedPermissions})` : ""}`);
    if (why?.source) {
      const named = why.source === "workflow runs" && learnFromForbidden(err.acceptedPermissions).some((p) => p.permission === "actions");
      why.unread?.push({ source: why.source, denied: err.kind === "forbidden", ...(named ? { needs: "actions" as const } : {}) });
    }
    return null;
  }
}

/** The latest run of each workflow and event: a re-run or a newer push replaces the older one. */
export function latestRuns(runs: GhActionsRun[]): GhActionsRun[] {
  const latest = new Map<string, GhActionsRun>();
  for (const r of runs) {
    const key = `${r.workflow_id ?? r.name ?? r.id}:${r.event ?? ""}`;
    const had = latest.get(key);
    if (!had || r.id > had.id) latest.set(key, r);
  }
  return [...latest.values()].sort((a, b) => a.id - b.id);
}

const isActions = (c: GhCheckRun) => c.app?.slug === "github-actions";

/**
 * One state from what could be read (`null`: unreadable). Actions runs stand for their own check
 * runs, so those are skipped when the runs were read. `failedJobs` are the failed jobs of the
 * finished failed runs, read by the caller. Runs that could not be read make it `unknown`, whatever
 * the check runs and statuses say: only the Actions jobs tell a job GitHub never started from a red
 * one, and an empty list of statuses is no proof of a head without CI. `failed` and `total` still
 * count what was read.
 */
export function foldCi(o: {
  runs: GhActionsRun[] | null;
  failedJobs: CiJob[];
  checkRuns: GhCheckRun[] | null;
  statuses: { state: string; context?: string | undefined; target_url?: string | null | undefined }[] | null;
}): CiState {
  const runs = o.runs ? latestRuns(o.runs) : [];
  const checks = (o.checkRuns ?? []).filter((c) => o.runs === null || !isActions(c));
  const statuses = o.statuses ?? [];
  const failed: CiJob[] = [...o.failedJobs];
  // A failed run whose jobs could not be read still counts, as itself.
  for (const r of runs)
    if (r.status === "completed" && FAILED.has(r.conclusion ?? "") && !failed.some((j) => j.runId === r.id))
      failed.push({ name: r.name ?? `run ${r.id}`, runId: r.id, jobId: null, conclusion: r.conclusion ?? null, url: r.html_url, attempt: r.run_attempt ?? 1 });
  for (const c of checks)
    if (c.status === "completed" && FAILED.has(c.conclusion ?? ""))
      failed.push({ name: c.name ?? "check", runId: 0, jobId: null, conclusion: c.conclusion ?? null, url: c.html_url ?? "", attempt: 1 });
  for (const st of statuses)
    if (st.state === "failure" || st.state === "error")
      failed.push({ name: st.context ?? "status", runId: 0, jobId: null, conclusion: st.state, url: st.target_url ?? "", attempt: 1 });
  const reran = runs.some((r) => (r.run_attempt ?? 1) > 1);
  const running =
    runs.some((r) => r.status !== "completed") ||
    checks.some((c) => c.status !== "completed") ||
    statuses.some((st) => st.state === "pending");
  const total = runs.length + checks.length + statuses.length;
  if (o.runs === null) return { state: "unknown", failed, reran, total };
  if (running) return { state: "pending", failed, reran, total };
  // Red only when something failed for real: jobs GitHub never started are `not_run`.
  if (failed.length) return { state: failed.every((j) => j.notStarted) ? "not_run" : "red", failed, reran, total };
  return { state: total > 0 ? "green" : "none", failed, reran, total };
}

/** The failed jobs of the finished failed runs; a run whose jobs cannot be read is left to `foldCi`. */
async function failedJobsOf(s: Scope, api: GithubApi, at: Omit<ReadAt, "source">, runs: GhActionsRun[]): Promise<CiJob[]> {
  const out: CiJob[] = [];
  for (const r of runs) {
    if (r.status !== "completed" || !FAILED.has(r.conclusion ?? "")) continue;
    const jobs = await orNull(s, api.runJobs(at.repo, r.id), { ...at, source: "failed jobs" });
    for (const j of jobs ?? [])
      if (j.status === "completed" && FAILED.has(j.conclusion ?? ""))
        out.push({
          name: j.name,
          runId: r.id,
          jobId: j.id,
          conclusion: j.conclusion ?? null,
          url: j.html_url ?? r.html_url,
          attempt: j.run_attempt ?? r.run_attempt ?? 1,
          ...(neverStarted(j) ? { notStarted: true } : {}),
        });
  }
  return out;
}

/**
 * GitHub CI on `sha`, as one state. Never throws for a 403 or 404; a rate limit does. `pr`: the pull
 * request whose head it is, for the log line of a source that could not be read.
 */
export async function ciOf(s: Scope, fullName: string, sha: string, pr?: number): Promise<CiState> {
  return withApi(s, async (api) => {
    const out: string[] = [];
    const unread: CiUnread[] = [];
    const why = (label: string, source: CiSource) => ({ label, out, source, unread });
    const at = { repo: fullName, sha, ...(pr !== undefined ? { pr } : {}) };
    const all = await orNull(s, api.actionsRuns(fullName, sha), { ...at, source: "workflow runs" }, why("actions runs", "workflow runs"));
    const runs = all ? latestRuns(all.filter((r) => r.head_sha.toLowerCase() === sha.toLowerCase())) : null;
    const failedJobs = runs ? await failedJobsOf(s, api, at, runs) : [];
    const checkRuns = await orNull(s, api.checkRuns(fullName, sha), { ...at, source: "check runs" }, why("check runs", "check runs"));
    const statuses = await orNull(s, api.statuses(fullName, sha), { ...at, source: "statuses" }, why("commit statuses", "commit statuses"));
    const ci = foldCi({ runs, failedJobs, checkRuns, statuses });
    return out.length ? { ...ci, unreadable: out, unread } : ci;
  });
}

const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * What could not be read, in words: "[auto-fix] could not read the check runs: the GitHub token has
 * no access to them." for a refusal, "[auto-fix] could not read the check runs." for another failure.
 * Empty when everything was read.
 */
export function unreadWords(unread: readonly CiUnread[] | undefined): string {
  const names = (denied: boolean) => [...new Set((unread ?? []).filter((u) => u.denied === denied).map((u) => `the ${u.source}`))];
  const denied = names(true);
  const failed = names(false);
  return [
    ...(denied.length ? [`[auto-fix] could not read ${andList(denied)}: the GitHub token has no access to them.`] : []),
    ...(failed.length ? [`[auto-fix] could not read ${andList(failed)}.`] : []),
  ].join(" ");
}

/**
 * The ready comment's CI line (github-loop design §3.3). A source that could not be read is named:
 * the state is what the others said, and "none" is only none found. `unknown` is never ready; its
 * line says what the loop waits for (`ciUnreadableWords`: the permission only when GitHub named
 * it), then what else was not read.
 */
export function ciReadyLine(ci: CiState): string {
  const unread = unreadWords(ci.unread);
  const tail = unread ? ` ${unread}` : "";
  if (ci.state === "green") return `CI: green (${ci.total} job${ci.total === 1 ? "" : "s"}).${tail}`;
  if (ci.state === "none") return unread ? `CI: none found on this head.${tail}` : "CI: none on this head.";
  if (ci.state === "not_run") return `CI: not run. ${CI_NOT_RUN}${tail}`;
  if (ci.state === "unknown") {
    const others = unreadWords(ci.unread?.filter((u) => u.source !== "workflow runs"));
    return `CI: unknown. ${ciUnreadableWords(ci.unread)}${others ? ` ${others}` : ""}`;
  }
  return `CI: ${ci.state}.${tail}`;
}

// `needs` is optional: a row kept before it was recorded parses, and says nothing of the permission.
const ciUnreadSchema = z.array(
  z.object({ source: z.enum(["workflow runs", "check runs", "commit statuses"]), denied: z.boolean(), needs: z.literal("actions").optional() }),
);

/** `gh_prs.ci_unread` read back: what could not be read on `ci_sha`; [] when nothing (or not recorded). */
export function storedUnread(value: unknown): CiUnread[] {
  const parsed = ciUnreadSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** What `gh_prs.ci_unread` keeps of a read: null when every source was read. */
export const unreadToStore = (ci: CiState): CiUnread[] | null => (ci.unread?.length ? ci.unread : null);

/**
 * How long after a head was first seen `none` is not believed, in a repo whose pull requests have
 * had CI: GitHub may not have queued the head's workflows yet, and a head called ready before
 * they start would be ready with no CI at all.
 */
export const CI_NONE_GRACE_MS = 3 * 60_000;

/**
 * `none` read as `pending` while the head is younger than `CI_NONE_GRACE_MS` in a repo that has
 * CI (`repoHasCi`); anything else as read. After the grace a head with no CI is one with no CI
 * (path filters, a docs-only change).
 */
export function ciWithGrace(ci: CiState, o: { seenAt: Date | null; now: Date; repoHasCi: boolean }): CiState {
  if (ci.state !== "none" || !o.repoHasCi || !o.seenAt) return ci;
  return o.now.getTime() - o.seenAt.getTime() < CI_NONE_GRACE_MS ? { ...ci, state: "pending" } : ci;
}

/** `ciOf` for a pull request's head first seen at `seenAt`, with the grace on `none` (`ciWithGrace`). */
export async function ciOfHead(s: Scope, fullName: string, sha: string, seenAt: Date | null, pr?: number): Promise<CiState> {
  const ci = await ciOf(s, fullName, sha, pr);
  if (ci.state !== "none") return ci;
  const repoHasCi = await ghRepoHasCi(s.space, fullName);
  return ciWithGrace(ci, { seenAt, now: s.deps.now(), repoHasCi });
}

/** Is CI on the head as ready needs it: green, or no CI at all. */
export const ciLetsReady = (ci: CiState): boolean => ci.state === "green" || ci.state === "none";
