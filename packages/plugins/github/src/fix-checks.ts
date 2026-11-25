// A fix's checks run (github-autofix design §2.1): the repo's declared commands in the sandbox on
// the reviewed head (the baseline, cached per head in `gh_checks`) and on the fix commit, with one
// fresh re-run of what passed before and failed with it. `fix.ts` drives; the pure parts (steps,
// comparison, cache) are in `checks.ts`. The sandbox gets the pull request's base, so the copy's
// git can say what the change changed (a check such as `pnpm check:changed` needs that), and the
// pull request's cache (turbo, the pnpm store), so a later batch reuses what an earlier one built.
// A later try runs only the commands the last one failed (github-loop design §2.4); when they all
// pass, a confirm batch runs the rest, so a fix only lands with every command green on its commit.
import type { GhRun } from "@polvo/db/github";
import { Sandbox, type NodeRunContext } from "@polvo/kernel";
import type { GithubFixNodeConfig } from "@polvo/shared";

import {
  cachedBaseline,
  checkResultSchema,
  checksOutcome,
  failsTheSame,
  mechanicalOnly,
  sameFailure,
  stepName,
  type CheckFailure,
  checkBaseOf,
  compareChecks,
  flakyRerunLength,
  knownBaseline,
  runBatch,
  sandboxCacheKey,
  saveBaseline,
  type Batch,
  type CheckBase,
  type CheckResult,
  type CheckRow,
} from "./checks.js";
import { ciOf } from "./ci.js";
import { PLUGIN_ID, shortError } from "./common.js";
import { redactorOf, withApi, type Scope } from "./scope.js";

/** What the checks read of a fix, or of a base sync (`sync.ts`), in progress. */
export interface ChecksScope {
  s: Scope;
  ctx: NodeRunContext<Pick<GithubFixNodeConfig, "checks">>;
  /** The pull request and the head the baseline runs on. */
  review: Pick<GhRun, "fullName" | "prNumber" | "headSha">;
}

/** The pull request's base as GitHub has it now, or null (logged) when it cannot be read. */
async function baseOf(f: ChecksScope): Promise<CheckBase | null> {
  try {
    const pull = await withApi(f.s, (api) => api.pull(f.review.fullName, f.review.prNumber));
    return checkBaseOf(pull.base);
  } catch (err) {
    f.ctx.log.warn({ err, repo: f.review.fullName, pr: f.review.prNumber }, "github: could not read the pull request's base; the checks run without it");
    return null;
  }
}

export type Checks =
  | { kind: "ran"; rows: CheckRow[] }
  | { kind: "none" }
  | { kind: "dev_mode" }
  | { kind: "failed"; message: string };

/**
 * The repo's declared checks (`config.checks`) on the reviewed head (cached per head) and on the
 * fix commit, with one fresh re-run of what passed before and failed with the fix. `only`: indices
 * into `config.checks` to run first (a later try: what the last one failed); the rest run only
 * when those all pass. The rows are in declared order, one per command that ran.
 */
export async function runChecks(f: ChecksScope, sessionId: string, fixSha: string, only?: readonly number[]): Promise<Checks> {
  const { s, ctx, review } = f;
  const commands = ctx.config.checks;
  const sandbox = ctx.services.maybe(Sandbox);
  const ready = sandbox ? sandbox.available() : null;
  // Only a development install (isolation none) opens a draft without checks (R-07); an isolated
  // install with no sandbox users is a setup fault and says so.
  if (ready && !ready.ok && ready.kind === "development") return { kind: "dev_mode" };
  if (commands.length === 0) return { kind: "none" };
  if (!sandbox || !ready || !ready.ok)
    return {
      kind: "failed",
      message: `The checks could not run: ${ready && !ready.ok ? ready.reason : "this install has no sandbox."} Nothing was pushed.`,
    };
  const redact = redactorOf(ctx.services);
  const base = await baseOf(f);
  const cacheKey = sandboxCacheKey(review.fullName, review.prNumber);
  const batch = (rev: string, cmds: readonly string[]) =>
    runBatch(sandbox, s, { pluginId: PLUGIN_ID, sessionId, rev, base, cacheKey, commands: cmds, signal: ctx.signal, redact, holdTimeout: ctx.holdTimeout });
  const stopped = { kind: "failed", message: "The checks were stopped before they finished; nothing was pushed." } as const;
  // A killed step (out of memory) is the sandbox's failure, not the check's or the fix's.
  const killed = {
    kind: "failed",
    message: "A check was killed before it finished (out of memory, or stopped by the system). That says nothing about the fix; nothing was pushed.",
  } as const;
  const cut = (b: Batch): Checks => (ctx.signal.aborted || !b.killed ? stopped : killed);
  try {
    // The baseline: once per head and command list. One the 30-minute bound cut short, with a
    // killed step, or whose install failed, is unknown (review M2): never cached, never compared.
    // It runs once more; still unknown, nothing is pushed rather than calling a check "already
    // failing".
    let baseline = await cachedBaseline(s, { fullName: review.fullName, headSha: review.headSha, commands });
    for (let i = 0; !baseline && i < 2; i++) {
      const ran = await batch(review.headSha, commands);
      if (ctx.signal.aborted) return stopped;
      if (ran.aborted || !knownBaseline(ran.results)) continue;
      baseline = ran.results;
      await saveBaseline(s, { fullName: review.fullName, headSha: review.headSha, commands, results: baseline });
    }
    if (!baseline)
      return {
        kind: "failed",
        message: "The checks could not run on the reviewed commit: the install failed or was cut short, twice. Without them a failure cannot be told apart from one the fix caused, so nothing was pushed.",
      };
    const known = baseline;
    /** The commands at `idx` (declared order) on the fix commit, compared with the baseline. */
    const judge = async (idx: number[]): Promise<{ rows: CheckRow[]; order: number[] } | Checks> => {
      const cmds = idx.map((i) => commands[i]!);
      const before = [known[0]!, ...idx.map((i) => known[i + 1]!)];
      const fix = await batch(fixSha, cmds);
      if (ctx.signal.aborted || fix.aborted) return cut(fix);
      // Flaky: what passed before and failed with the fix runs once more, in a fresh batch, with
      // every step before it (an earlier check may build what it reads).
      const rerun = flakyRerunLength(before, fix.results);
      let second: CheckResult[] | null = null;
      if (rerun > 0) {
        const again = await batch(fixSha, cmds.slice(0, rerun - 1));
        if (ctx.signal.aborted || again.aborted) return cut(again);
        second = again.results;
      }
      return { rows: compareChecks(before, fix.results, second), order: idx };
    };
    const all = commands.map((_, i) => i);
    const first = only?.length ? all.filter((i) => only.includes(i)) : all;
    const ran = await judge(first);
    if ("kind" in ran) return ran;
    const rest = all.filter((i) => !first.includes(i));
    if (!rest.length || !ran.rows.every((r) => r.verdict === "fine" || r.verdict === "repaired" || r.verdict === "flaky"))
      return { kind: "ran", rows: ran.rows };
    // The retried commands pass: the rest must pass on this commit too before anything lands.
    const confirm = await judge(rest);
    if ("kind" in confirm) return confirm;
    return { kind: "ran", rows: mergeRows(ran, confirm) };
  } catch (err) {
    return { kind: "failed", message: `The checks could not run: ${shortError(err)} Nothing was pushed.` };
  }
}

/** Two batches' rows as one table: the install of the later batch, then each command in declared order. */
function mergeRows(a: { rows: CheckRow[]; order: number[] }, b: { rows: CheckRow[]; order: number[] }): CheckRow[] {
  const byIndex = new Map<number, CheckRow>();
  a.order.forEach((i, k) => byIndex.set(i, a.rows[k + 1]!));
  b.order.forEach((i, k) => byIndex.set(i, b.rows[k + 1]!));
  return [b.rows[0]!, ...[...byIndex.keys()].sort((x, y) => x - y).map((i) => byIndex.get(i)!)];
}

// --- between tries (github-loop design §2.3–2.5) ---------------------------------------------

/** Commands in words, for the ledger and comments: the owner's own text, never output. */
export const names = (rows: Pick<CheckRow, "command" | "install">[]) =>
  rows.map((r) => (r.install ? stepName(r) : `\`${r.command.slice(0, 120)}\``)).join(", ");

/**
 * The model of try `attempt` (design §2.5): `retryModel` for a later try whose failures are all
 * type or lint errors (`mechanicalOnly`), when it is set; else `model` (absent: the agent's).
 */
export function modelForTry(
  cfg: Pick<GithubFixNodeConfig, "model" | "retryModel">,
  attempt: number,
  failures: readonly Pick<CheckFailure, "failing">[],
): string | undefined {
  if (attempt >= 2 && cfg.retryModel && failures.length && failures.every((x) => mechanicalOnly(x.failing ?? []))) return cfg.retryModel;
  return cfg.model;
}

/** The last try's rows, as `nextAttempt` saved them in `gh_runs.checks`; [] when none parse. */
export function priorRows(saved: unknown): Pick<CheckRow, "command" | "install" | "verdict" | "fix" | "baseline" | "diff">[] {
  if (!Array.isArray(saved)) return [];
  return saved.flatMap((x: unknown) => {
    const r = x as Partial<CheckRow> | null;
    const fix = checkResultSchema.safeParse(r?.fix);
    const baseline = checkResultSchema.safeParse(r?.baseline);
    if (!r || typeof r.command !== "string" || typeof r.verdict !== "string" || !fix.success || !baseline.success) return [];
    return [{ command: r.command, install: r.install === true, verdict: r.verdict, fix: fix.data, baseline: baseline.data, diff: r.diff ?? null }];
  });
}

/**
 * The commands a later try runs first (design §2.4): what the last try left to fix, as indices
 * into `commands`. Undefined (run everything) when the install was among them or nothing maps.
 */
export function retryIndices(prior: ReturnType<typeof priorRows>, commands: readonly string[], resolve: boolean): number[] | undefined {
  const left = checksOutcome(prior.map((r) => ({ ...r, secondRun: null })), resolve).toFix.filter((r) => !failsTheSame(r));
  if (!left.length || left.some((r) => r.install)) return undefined;
  const idx = [...new Set(left.map((r) => commands.indexOf(r.command)))].filter((i) => i >= 0);
  return idx.length ? idx : undefined;
}

/** A row that failed with this try exactly as it did with the last one (design §2.3). */
export const failedAsBefore = (r: CheckRow, prior: ReturnType<typeof priorRows>) => {
  const last = prior.find((p) => p.command === r.command && p.install === r.install);
  return last !== undefined && sameFailure(last.fix, r.fix);
};

/**
 * What the fix broke, in words: whole commands, and what newly fails in commands that already
 * failed. `ids`: name those (read from check output: the app's ledger only, never GitHub).
 */
export function brokenWords(v: { broken: CheckRow[]; regressed: CheckRow[] }, ids: boolean): string {
  const parts: string[] = [];
  if (v.broken.length) parts.push(`${names(v.broken)} passed before this fix and failed with it`);
  for (const r of v.regressed) {
    const n = r.diff!.newlyFailing;
    const shown = ids ? `: ${n.slice(0, 3).map((x) => `\`${x.slice(0, 120)}\``).join(", ")}${n.length > 3 ? ", …" : ""}` : "";
    parts.push(`${names([r])} already failed, and with this fix ${n.length} more ${n.length === 1 ? "thing fails" : "things fail"} in it${shown}`);
  }
  return parts.join("; ");
}

/**
 * Whether GitHub's CI is green on the reviewed head (the sandbox-environment rule, `markEnv`).
 * Anything else (pending, red, unknown, no CI, or GitHub unreadable) is not green.
 */
export async function headCiGreen(f: ChecksScope): Promise<boolean> {
  const at = { repo: f.review.fullName, pr: f.review.prNumber, sha: f.review.headSha };
  try {
    const ci = await ciOf(f.s, f.review.fullName, f.review.headSha, f.review.prNumber);
    if (ci.state === "unknown")
      f.ctx.log.warn({ ...at, unreadable: ci.unreadable ?? [] }, "github: CI on the head is unreadable; no check counts as sandbox-only");
    return ci.state === "green";
  } catch (err) {
    f.ctx.log.warn({ err, ...at }, "github: could not read CI on the head; no check counts as sandbox-only");
    return false;
  }
}

/**
 * The already failing checks that failed the same way before and after the last try
 * (`failsTheSame`). The first try counts too, shown the failure or not: a check red on the reviewed
 * head that fails the same way with the fix most often cannot run in the sandbox, and three more
 * tries would only spend the budget on it (a live run did exactly that).
 */
export function stuckChecks(alreadyFailing: CheckRow[]): CheckRow[] {
  return alreadyFailing.filter(failsTheSame);
}
