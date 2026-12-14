// Threads: compaction by the engine. A run that left the context nearly full marks the thread as
// compacting before it ends; after it, the segment is summarised into a new one, then what waited
// starts.
import type { SpaceRef } from "@polvo/kernel";
import { getSession, lastContextTokens } from "@polvo/db";
import type { Session } from "@polvo/db";

import { deferred } from "../core/util.js";
import type { EngineRuns, FinishedRun } from "../runs/index.js";
import type { ThreadsCtx } from "./ctx.js";
import { key, threadOf } from "./ctx.js";
import type { CommandResult, SendResult } from "./types.js";

/** Called by the runner just before a run's terminal event is written. Synchronous. */
export function beforeRunEnds(
  c: ThreadsCtx,
  info: Parameters<NonNullable<Parameters<EngineRuns["setHooks"]>[0]["beforeEnd"]>>[0],
): void {
  const { threadId, harness, contextTokens, contextLimitTokens, chatBound, end } = info;
  if (!threadId || !harness || harness.capabilities.compaction !== "engine") return;
  if (end.endReason === "shutdown" || end.endReason === "restart") return;
  // Nearly full: as the harness reports it, or, for a resumed chat it cannot see into, past the
  // runner's bound.
  const full =
    chatBound ||
    (!!contextTokens &&
      !!contextLimitTokens &&
      contextTokens / contextLimitTokens >= c.config.compactAt);
  if (!full) return;
  if (c.state.compacting.has(threadId)) return;
  c.state.compacting.set(threadId, deferred<void>());
  c.presence.setBusy(threadId, true);
}

/**
 * The notice a card carries, in plain words: why the engine compacted instead of the harness, and
 * why the note is not the harness's own. Null when neither applies.
 */
export function fallbackNotice(why: string | null, summaryReason: string | null): string | null {
  const first = why ? `Compacted by Polvo instead of the harness (${why}).` : "";
  const second = summaryReason ? `${summaryReason[0]!.toUpperCase()}${summaryReason.slice(1)}.` : "";
  return [first, second].filter(Boolean).join(" ") || null;
}

/** A new segment seeded with a summary of `session`, same folder and pick. Under the thread lock. */
export async function compactSegment(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  session: Session,
  o: {
    by?: { userId: string } | undefined;
    /**
     * Why the engine compacts instead of the harness, and what asked for it; the card carries
     * both (#498: never silent). Absent: an automatic compaction whose harness is not known.
     */
    fallback?: { reason: string; trigger: "auto" | "manual" } | undefined;
  } = {},
): Promise<CommandResult | null> {
  const { by, fallback } = o;
  // Read before the summary: the new segment's numbers compare with it (decision: the divider).
  const tokensBefore = await lastContextTokens(space, session.id).catch(() => null); // ignore: card shows no number
  const { summary, source, fallbackReason } = await c.runs.summarize(space, session.id, {
    tokensBefore,
  });
  const thread = await threadOf(space, threadId);
  // Only if the segment is still the current one (a /new may have come first).
  if (thread.currentSessionId !== session.id) return null;
  const fresh = (await getSession(space, session.id)) ?? session;
  return c.ops.nextSegment(space, thread, {
    reason: "compact",
    summary,
    keepWork: true,
    compactionCard: {
      kind: "compaction",
      path: "engine",
      trigger: fallback?.trigger ?? "auto",
      tokensBefore,
      tokensAfter: null,
      summarySource: source,
      fallbackNotice: fallbackNotice(fallback?.reason ?? null, fallbackReason),
    },
    ...(by ? { by } : {}),
    ...(fresh.harness
      ? {
          pin: {
            harness: fresh.harness,
            model: fresh.model,
            pickedBy: fresh.pickedBy,
            pickReason: fresh.pickReason,
          },
        }
      : {}),
  });
}

export async function compact(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  session: Session,
): Promise<void> {
  try {
    // Only a harness the engine compacts for gets here (`beforeRunEnds`): the card says so.
    const harness = session.harness ? c.deps.registry(space.id).harness(session.harness) : undefined;
    const result = await compactSegment(c, space, threadId, session, {
      ...(harness
        ? { fallback: { reason: `${harness.name} does not support native compaction`, trigger: "auto" } }
        : {}),
    });
    if (result && !result.ok)
      c.log.warn({ threadId, reason: result.reason }, "compaction could not open a segment");
  } catch (err) {
    c.log.error({ threadId, err }, "compaction failed");
  }
}

/** After every run of a thread: compact if the context is nearly full, then start what was waiting. */
export async function afterRun(c: ThreadsCtx, info: FinishedRun): Promise<void> {
  const { space, threadId, session } = info;
  if (!threadId) return;
  await c.locks.run(key(space, threadId), async () => {
    const pending = c.state.compacting.get(threadId);
    if (pending) {
      try {
        await compact(c, space, threadId, session);
      } finally {
        c.state.compacting.delete(threadId);
        c.presence.setBusy(threadId, false);
        pending.resolve();
        await c.presence.refresh(space, threadId);
      }
    }
    if (info.outcome.endReason === "shutdown") return;
    let next: SendResult | null = null;
    try {
      next = await c.ops.startNext(space, threadId, (m) => c.state.liveQueued.has(m.id));
    } catch (err) {
      c.log.error({ threadId, err }, "could not start a queued message");
    }
    if (next) return;
    // Started while the mutex is held, not awaited: each listener runs up to its first await
    // before the chat's next run can start.
    for (const fn of [...c.idleListeners])
      c.tasks.spawn(
        async () => fn(info),
        (err) => c.log.error({ threadId, err }, "an idle listener failed"),
      );
  });
}
