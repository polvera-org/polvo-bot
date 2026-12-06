// The host's guard on a fix commit (#256), as a step of `finish` (`fix.ts`): right after the commit
// and before the checks (they cost sandbox time; this is free), the fix commit's own patch is read
// (`ManagedWorkspaces.fixPatch`) and `fixGuard` says what it removed. A fix that removes a test or
// a permission check gets another try told what it removed; on the last try, or when the patch is
// too large to read whole, nothing is delivered in any mode, and one comment on the pull request
// says why in host words, with paths and counts only.
import { ManagedWorkspaces } from "@polvo/kernel";

import { PLUGIN_ID, shortError } from "./common.js";
import { sayStopped, type FixScope } from "./deliver.js";
import { fixGuard, guardCounts, guardDetails, guardPrompt } from "./fix-guard.js";
import { buildFixPr } from "./markdown.js";
import { redactorOf } from "./scope.js";

export type GuardStep<R> =
  | { kind: "pass" }
  /** Another try started: what `retry` answered. */
  | { kind: "retried"; result: R }
  /** Nothing is delivered: the ledger's message (the pull request was told already). */
  | { kind: "stop"; message: string };

/**
 * The guard on the fix commit of `sessionId`, on try `attempt` of the node's `attempts`. `retry`
 * starts the next try with `guardPrompt`'s block; null when it cannot (paused, no budget), and the
 * fix stops as on its last try.
 */
export async function guardFix<R>(
  f: FixScope,
  o: {
    ledgerId: string;
    sessionId: string;
    attempt: number;
    retry: (block: string) => Promise<R | null>;
  },
): Promise<GuardStep<R>> {
  const { s, ctx, review } = f;
  // Posted on GitHub: host words, paths and counts, never a title or a name read from the diff.
  const say = async (said: string, logged: string) => {
    const body = buildFixPr({
      prNumber: review.prNumber,
      reviewUrl: review.reviewUrl,
      findings: f.findings,
      checks: { kind: "stopped" },
      ledgerId: o.ledgerId,
      redact: redactorOf(ctx.services),
      stopped: said,
    });
    await sayStopped(f, o.ledgerId, body);
    return `${logged} Nothing was pushed.`;
  };
  let read: { patch: string; truncated: boolean };
  try {
    read = await ctx.services
      .get(ManagedWorkspaces)
      .fixPatch(s.space, { pluginId: PLUGIN_ID, sessionId: o.sessionId });
  } catch (err) {
    // The node's own stop comment says the fix could not be added (`sayFixStop`).
    return {
      kind: "stop",
      message: `The fix could not be read before its checks: ${shortError(err)}`,
    };
  }
  if (read.truncated) {
    const why = "The fix is too large to check for removed tests or permission checks.";
    return { kind: "stop", message: await say(why, why) };
  }
  const removed = fixGuard(read.patch);
  if (!removed.length) return { kind: "pass" };
  if (o.attempt < ctx.config.attempts) {
    const result = await o.retry(guardPrompt(removed));
    if (result !== null) return { kind: "retried", result };
  }
  const tries = `try ${o.attempt} of ${ctx.config.attempts}`;
  const message = await say(
    `The fix removed tests or permission checks, which a fix may not do (${tries}): ${guardCounts(removed)}.`,
    `The fix removed what a fix may not remove (${tries}): ${guardDetails(removed)}.`,
  );
  return { kind: "stop", message };
}
