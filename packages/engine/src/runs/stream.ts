// What the harness's event stream does to a run: its transcript, its turn and context counts, its
// cost (the meter and the usage line), and the cost checkpoints rolled up to every ancestor.
import { clip } from "@polvo/base";
import type { HarnessEvent } from "@polvo/kernel";
import { addDelegatedCost, checkpointRunUsage, updateSession } from "@polvo/db";

import { isSubscription } from "../budget/index.js";
import { MAX_ANSWER } from "./ctx.js";
import type { Active, RunCtx, RunOps } from "./ctx.js";

// A memory bound only, twice the answer's: `finalize` redacts the text whole and cuts it to
// `MAX_ANSWER` after, so this cut, before redaction, falls past anything that is kept.
const MAX_LAST_TEXT = 2 * MAX_ANSWER;

// A fall of the reported context taken for a compaction the harness did not report (#554): from
// at least 50k tokens, to under half, and by at least 30k.
export const DROP_MIN_BEFORE = 50_000;
export const DROP_RATIO = 0.5;
export const DROP_MIN_FALL = 30_000;

/** True when a context report falling from `before` to `after` is taken for a compaction. */
export function isCompactionDrop(before: number | null, after: number): boolean {
  return (
    before !== null &&
    before >= DROP_MIN_BEFORE &&
    after < before * DROP_RATIO &&
    before - after >= DROP_MIN_FALL
  );
}

export function createStreamOps(
  c: RunCtx,
): Pick<RunOps, "onEvent" | "closeMessage" | "emitUsage" | "checkpoint"> {
  const { deps, log } = c;
  const { tasks } = c.r;
  const { config } = deps;
  const { active } = c.state;
  function closeMessage(a: Active): void {
    if (a.openMessage === null) return;
    a.log.append({ type: "text.done", messageId: a.openMessage });
    a.openMessage = null;
  }

  function onEvent(a: Active, ev: HarnessEvent): void {
    a.estimator?.observe(ev);
    // Once the end is decided only cost still matters: the child is being stopped.
    const live = !a.ending;
    let forceUsage = false;
    switch (ev.kind) {
      case "conversation":
        if (a.session.conversationId !== ev.id) {
          a.session = { ...a.session, conversationId: ev.id };
          if (a.holdConversation) break;
          const sessionId = a.session.id;
          tasks.spawn(
            () => updateSession(a.space, sessionId, { conversationId: ev.id }),
            (err) =>
              log.error({ spaceId: a.space.id, runId: a.run.id, err }, "could not store the conversation id"),
          );
        }
        break;
      case "text": {
        if (!live) break;
        if (a.openMessage !== null && a.openMessage !== ev.messageId) closeMessage(a);
        if (ev.delta) {
          if (a.openMessage !== ev.messageId) a.lastText = "";
          a.deltaSeen.add(ev.messageId);
          a.openMessage = ev.messageId;
          a.lastText = clip(a.lastText + ev.text, MAX_LAST_TEXT);
          a.log.append({ type: "text.delta", messageId: ev.messageId, text: ev.text });
        } else {
          // The whole message. If its deltas were already streamed, this only closes it.
          if (!a.deltaSeen.has(ev.messageId)) {
            a.lastText = clip(ev.text, MAX_LAST_TEXT);
            a.log.append({ type: "text.delta", messageId: ev.messageId, text: ev.text });
          }
          a.openMessage = ev.messageId;
          closeMessage(a);
        }
        break;
      }
      case "tool":
        // The harness's echo of an app tool call: the proxy already wrote that call (5.3).
        if (!live || ev.origin === "app") break;
        // What a call learned after its start (its input, often) patches its row: it neither
        // ends the call nor closes the message being written. The RunLog bounds and redacts it.
        if (ev.phase === "update") {
          a.log.append({
            type: "tool.updated",
            toolCallId: ev.callId,
            summary: ev.summary,
            ...(ev.input !== undefined ? { input: ev.input } : {}),
            ...(ev.stepKind ? { kind: ev.stepKind } : {}),
            ...(ev.diff ? { diff: ev.diff } : {}),
          });
          break;
        }
        closeMessage(a);
        if (ev.phase === "start")
          a.log.append({
            type: "tool.started",
            toolCallId: ev.callId,
            name: ev.name,
            origin: "harness",
            summary: ev.summary,
            ...(ev.input !== undefined ? { input: ev.input } : {}),
            ...(ev.stepKind ? { kind: ev.stepKind } : {}),
            ...(ev.diff ? { diff: ev.diff } : {}),
          });
        else
          a.log.append({
            type: "tool.finished",
            toolCallId: ev.callId,
            name: ev.name,
            ok: ev.ok ?? true,
            summary: ev.summary,
            ...(ev.output
              ? {
                  output: {
                    text: ev.output.text,
                    truncated: false,
                    ...(ev.output.exitCode !== undefined ? { exitCode: ev.output.exitCode } : {}),
                  },
                }
              : {}),
          });
        break;
      case "turn":
        a.turns = Math.max(a.turns, ev.n);
        if (live && ev.n > a.limits.maxTurns)
          c.ops.end(a, {
            state: "capped",
            endReason: "turns",
            error: `This run reached its limit of ${a.limits.maxTurns} turns.`,
          });
        break;
      case "context": {
        // A harness that compacts without saying (Antigravity): its report falls by more than a
        // turn could account for. Once per run, and never against a fresh conversation (its
        // `priorContextTokens` is null and it has no report of its own yet).
        const before = a.contextTokens ?? a.priorContextTokens ?? null;
        if (
          live &&
          !a.sawCompacted &&
          a.harness?.capabilities.compaction === "self" &&
          a.harness.capabilities.compactionDropDetect === true &&
          isCompactionDrop(before, ev.usedTokens)
        ) {
          a.sawCompacted = true;
          a.dropReported = true;
          a.log.append({
            type: "context.compacted",
            trigger: "auto",
            preTokens: before!,
            postTokens: ev.usedTokens,
          });
        }
        a.contextTokensBefore = before;
        a.contextTokens = ev.usedTokens;
        if (ev.limitTokens !== null) a.contextLimit = ev.limitTokens;
        // The report after a `compacted` without `postTokens` is the size after it: stored now,
        // not when the usage throttle allows.
        if (a.awaitingPostContext) {
          a.awaitingPostContext = false;
          forceUsage = true;
        }
        break;
      }
      case "compacted": {
        a.sawCompacted = true;
        // The drop already showed this compaction, with both counts.
        if (!live || a.dropReported) break;
        // The last report may already be the size after (Codex reports it inside the compaction):
        // then the one before it is the size before.
        const lastIsAfter = ev.postTokens !== undefined && a.contextTokens === ev.postTokens;
        const preTokens =
          ev.preTokens ??
          (lastIsAfter ? a.contextTokensBefore : a.contextTokens) ??
          a.priorContextTokens ??
          undefined;
        a.log.append({
          type: "context.compacted",
          trigger: ev.trigger,
          ...(preTokens !== undefined ? { preTokens } : {}),
          ...(ev.postTokens !== undefined ? { postTokens: ev.postTokens } : {}),
          ...(ev.postTokensEstimated ? { postTokensEstimated: true } : {}),
        });
        // A size after ends the wait an earlier compaction left: it is the size now.
        a.awaitingPostContext = ev.postTokens === undefined;
        if (ev.postTokens !== undefined) a.contextTokens = ev.postTokens;
        break;
      }
      case "result":
        a.resultOk = ev.ok;
        a.resultText = ev.text;
        if (ev.numTurns !== undefined) a.turns = Math.max(a.turns, ev.numTurns);
        break;
      case "error":
        if (ev.fatal) {
          a.fatal = ev.message;
          // A refusal would refuse a fresh attempt too: it is final, and shown as it is.
          if (ev.retry === false) a.refused = true;
          // A resumed run with nothing said yet may start over fresh: its error waits until then.
          if (live && a.resumed && !a.log.hasOutput && !a.refused) a.heldFatal = ev.message;
          else if (live) a.log.append({ type: "error", message: ev.message });
        } else if (live) {
          a.log.append({ type: "notice", code: "harness_note", message: ev.message });
        }
        break;
      case "usage": {
        if (!a.estimator || a.log.ended) break;
        const { mode, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = ev;
        a.usageRequestN = (a.usageRequestN ?? 0) + 1;
        a.log.append({
          type: "usage.request",
          requestIndex: a.usageRequestN,
          mode,
          inputTokens,
          outputTokens,
          ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
          costMicrousd: a.estimator.priceUsage(ev),
          estimated: true,
          // As in `emitUsage`: the size before a compaction is not this request's (#633).
          ...(a.contextTokens !== null && !a.awaitingPostContext ? { contextTokens: a.contextTokens } : {}),
        });
        break;
      }
      case "cost":
        break;
    }
    if (a.estimator && a.meter) {
      const snap = a.estimator.snapshot();
      a.turns = Math.max(a.turns, snap.turns);
      // A subscription run's own tokens are not billed: only real money reaches its meter.
      a.meter.setOwn(isSubscription(a.billing) ? 0 : snap.costMicrousd, snap.estimated, snap.tier);
    }
    emitUsage(a, forceUsage);
  }

  function emitUsage(a: Active, force: boolean): void {
    if (!a.estimator || !a.meter || a.log.ended) return;
    const at = Date.now();
    if (!force && at - a.lastUsageAt < config.usageEveryMs) return;
    const snap = a.estimator.snapshot();
    const state = a.meter.state();
    // After a `compacted` without `postTokens`, the last report is the size before it: none is
    // given until the harness reports the size after, or it would be read as that (#633).
    const contextTokens = a.awaitingPostContext ? null : a.contextTokens;
    const body = {
      type: "usage" as const,
      turns: a.turns,
      costMicrousd: state.spentMicrousd,
      estimated: snap.estimated,
      ...(isSubscription(a.billing) ? { apiEquivalentMicrousd: snap.costMicrousd } : {}),
      ...(snap.inputTokens > 0 || snap.outputTokens > 0
        ? { inputTokens: snap.inputTokens, outputTokens: snap.outputTokens }
        : {}),
      ...(snap.cacheReadTokens > 0 ? { cacheReadTokens: snap.cacheReadTokens } : {}),
      ...(snap.cacheWriteTokens > 0 ? { cacheWriteTokens: snap.cacheWriteTokens } : {}),
      ...(contextTokens !== null ? { contextTokens } : {}),
      ...(contextTokens !== null && a.contextLimit ? { contextLimitTokens: a.contextLimit } : {}),
    };
    const key = JSON.stringify(body);
    if (key === a.lastUsageKey) return;
    if (!force && state.spentMicrousd === 0 && a.turns === 0 && contextTokens === null) return;
    a.lastUsageKey = key;
    a.lastUsageAt = at;
    a.log.append(body);
  }

  /**
   * Stores the cost so far and rolls what changed up to every ancestor (DEL-5): down too, when a
   * better figure replaced the engine's guess.
   */
  async function checkpoint(a: Active): Promise<void> {
    if (!a.estimator || !a.meter) return;
    const snap = a.estimator.snapshot();
    const state = a.meter.state();
    const mine = state.ownMicrousd + state.toolMicrousd;
    const delta = mine - a.rolled;
    a.rolled = mine;
    await checkpointRunUsage(a.space, a.run.id, {
      turns: a.turns,
      costMicrousd: state.ownMicrousd,
      costEstimated: snap.estimated,
      ...(isSubscription(a.billing) ? { apiEquivMicrousd: snap.costMicrousd } : {}),
      inputTokens: snap.inputTokens,
      outputTokens: snap.outputTokens,
    });
    if (delta !== 0 && a.run.parentRunId) await addDelegatedCost(a.space, a.run.id, delta);
    if (delta !== 0) {
      let up = a.run.parentRunId;
      while (up) {
        const ancestor = active.get(up);
        if (!ancestor) break;
        ancestor.meter?.addDelegated(delta);
        up = ancestor.run.parentRunId;
      }
    }
  }

  return { onEvent, closeMessage, emitUsage, checkpoint };
}
