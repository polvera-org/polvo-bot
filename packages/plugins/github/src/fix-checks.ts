// A fix's checks run (github-autofix design §2.1): the repo's declared commands in the sandbox on
// the reviewed head (the baseline, cached per head in `gh_checks`) and on the fix commit, with one
// fresh re-run of what passed before and failed with it. `fix.ts` drives; the pure parts (steps,
// comparison, cache) are in `checks.ts`. The sandbox gets the pull request's base, so the copy's
// git can say what the change changed (a check such as `pnpm check:changed` needs that), and the
// pull request's cache (turbo, the pnpm store), so a later batch reuses what an earlier one built.
// A later try runs only the commands the last one failed (github-loop design §2.4); when they all
// pass, a confirm batch runs the rest, so a fix only lands with every command green on its commit.
import { Sandbox } from "@polvo/kernel";

import {
  cachedBaseline,
  checkBaseOf,
  compareChecks,
  flakyRerunLength,
  knownBaseline,
  runBatch,
  sandboxCacheKey,
  saveBaseline,
  type CheckBase,
  type CheckResult,
  type CheckRow,
} from "./checks.js";
import type { FixScope } from "./deliver.js";
import { errorText, PLUGIN_ID } from "./review.js";
import { redactorOf, withApi } from "./scope.js";

/** The pull request's base as GitHub has it now, or null (logged) when it cannot be read. */
async function baseOf(f: FixScope): Promise<CheckBase | null> {
  try {
    const pull = await withApi(f.s, (api) => api.pull(f.review.fullName, f.review.prNumber));
    return checkBaseOf(pull.base);
  } catch (err) {
    f.ctx.log.warn({ err: errorText(err) }, "github: could not read the pull request's base; the checks run without it");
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
export async function runChecks(f: FixScope, sessionId: string, fixSha: string, only?: readonly number[]): Promise<Checks> {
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
    runBatch(sandbox, s, { pluginId: PLUGIN_ID, sessionId, rev, base, cacheKey, commands: cmds, signal: ctx.signal, redact });
  const stopped = { kind: "failed", message: "The checks were stopped before they finished; nothing was pushed." } as const;
  try {
    // The baseline: once per head and command list. One the 30-minute bound cut short, or whose
    // install failed, is unknown (review M2): never cached, never compared. It runs once more;
    // still unknown, nothing is pushed rather than calling a check "already failing".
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
    const judge = async (idx: number[]): Promise<{ rows: CheckRow[]; order: number[] } | null> => {
      const cmds = idx.map((i) => commands[i]!);
      const before = [known[0]!, ...idx.map((i) => known[i + 1]!)];
      const fix = await batch(fixSha, cmds);
      if (ctx.signal.aborted || fix.aborted) return null;
      // Flaky: what passed before and failed with the fix runs once more, in a fresh batch, with
      // every step before it (an earlier check may build what it reads).
      const rerun = flakyRerunLength(before, fix.results);
      let second: CheckResult[] | null = null;
      if (rerun > 0) {
        const again = await batch(fixSha, cmds.slice(0, rerun - 1));
        if (ctx.signal.aborted || again.aborted) return null;
        second = again.results;
      }
      return { rows: compareChecks(before, fix.results, second), order: idx };
    };
    const all = commands.map((_, i) => i);
    const first = only?.length ? all.filter((i) => only.includes(i)) : all;
    const ran = await judge(first);
    if (!ran) return stopped;
    const rest = all.filter((i) => !first.includes(i));
    if (!rest.length || !ran.rows.every((r) => r.verdict === "fine" || r.verdict === "repaired" || r.verdict === "flaky"))
      return { kind: "ran", rows: ran.rows };
    // The retried commands pass: the rest must pass on this commit too before anything lands.
    const confirm = await judge(rest);
    if (!confirm) return stopped;
    return { kind: "ran", rows: mergeRows(ran, confirm) };
  } catch (err) {
    return { kind: "failed", message: `The checks could not run: ${errorText(err)} Nothing was pushed.` };
  }
}

/** Two batches' rows as one table: the install of the later batch, then each command in declared order. */
function mergeRows(a: { rows: CheckRow[]; order: number[] }, b: { rows: CheckRow[]; order: number[] }): CheckRow[] {
  const byIndex = new Map<number, CheckRow>();
  a.order.forEach((i, k) => byIndex.set(i, a.rows[k + 1]!));
  b.order.forEach((i, k) => byIndex.set(i, b.rows[k + 1]!));
  return [b.rows[0]!, ...[...byIndex.keys()].sort((x, y) => x - y).map((i) => byIndex.get(i)!)];
}
