// Threads: switching harness or model (a new segment seeded with the old agent's hand-over note),
// and the kernel's run start in a thread.
import type { SpaceRef, StartRunInput, StartedRun } from "@polvo/kernel";
import {
  ensureCurrentSegment,
  getActiveRun,
  getCurrentSegment,
  getSession,
  listSessionRuns,
} from "@polvo/db";

import { EngineError } from "../core/errors.js";
import type { InternalStart } from "../runs/index.js";
import type { ThreadsCtx } from "./ctx.js";
import { key, threadOf } from "./ctx.js";
import { HANDOVER_ASK_TIMEOUT_MS } from "./types.js";

/** The runner's hand-over note of `sessionId`. Never throws: a switch goes on without one. */
export async function handOverNote(
  c: ThreadsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { askMs?: number },
): Promise<string | null> {
  try {
    return await c.runs.handOver(space, sessionId, o);
  } catch (err) {
    c.log.warn({ sessionId, err }, "could not write a hand-over note");
    return null;
  }
}

/**
 * The hand-over note for switching the thread's current segment to `pick`, made without the
 * thread's lock. Null when the switch would not open a segment (nothing ran, the same pick) or a
 * run is going (the switch is refused as busy). `runs`: how many runs the note has seen.
 */
export async function switchNote(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  pick: { harness: string; model: string | null },
): Promise<{ sessionId: string; runs: number; note: string | null } | null> {
  const session = await getCurrentSegment(space, threadId);
  if (!session) return null;
  if (session.harness === pick.harness && session.model === pick.model) return null;
  return segmentNote(c, space, threadId);
}

/**
 * The hand-over note of the thread's current segment, for any change that opens the next one (a
 * harness or model switch, another start folder), made without the thread's lock. Null when
 * nothing ran in it or a run is going. `runs`: how many runs the note has seen.
 */
export async function segmentNote(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
): Promise<{ sessionId: string; runs: number; note: string | null } | null> {
  const session = await getCurrentSegment(space, threadId);
  if (!session) return null;
  const seen = {
    runs: (await listSessionRuns(space, session.id)).length,
    busy: (await getActiveRun(space, session.id)) !== null,
  };
  if (seen.runs === 0 || seen.busy || c.runs.isActive(session.id)) return null;
  const kept = c.state.handOverNotes.get(session.id);
  if (kept?.runs === seen.runs) return { sessionId: session.id, runs: seen.runs, note: kept.note };
  const asking = c.state.handOverAsks.get(session.id);
  if (asking?.runs === seen.runs)
    return { sessionId: session.id, runs: seen.runs, note: await asking.note };
  const entry = {
    runs: seen.runs,
    note: handOverNote(c, space, session.id, {
      askMs: c.config.handOverAskMs ?? HANDOVER_ASK_TIMEOUT_MS,
    }),
  };
  c.state.handOverAsks.set(session.id, entry);
  try {
    return { sessionId: session.id, runs: seen.runs, note: await entry.note };
  } finally {
    if (c.state.handOverAsks.get(session.id) === entry) c.state.handOverAsks.delete(session.id);
  }
}

export async function startRun(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  input: StartRunInput,
  internal: InternalStart = {},
): Promise<StartedRun> {
  // A summary in flight finishes first, so the run lands in the new segment.
  await c.state.compacting.get(threadId)?.promise;
  return c.locks.run(key(space, threadId), async () => {
    const thread = await threadOf(space, threadId);
    if (thread.kind === "agent" && thread.agentId !== input.agentId)
      throw new EngineError("invalid", "That thread belongs to another agent.");
    let segment = await ensureCurrentSegment(space, threadId);
    if (thread.kind === "routine") {
      // A routine's thread has no agent of its own. A conversation belongs to one agent, so a
      // run by another agent gets a segment of its own.
      const last = (await listSessionRuns(space, segment.id)).at(-1);
      if (last && last.agentId !== input.agentId) {
        const moved = await c.ops.nextSegment(space, thread, { reason: "new", keepWork: true });
        if (!moved.ok) throw new EngineError("busy", "A run is already active in this thread.");
        segment = (await getSession(space, moved.ref.sessionId)) ?? segment;
      }
    }
    return c.runs.startInSession(
      space,
      segment,
      {
        prompt: input.prompt,
        origin: input.origin,
        ...(input.harness ? { harness: input.harness } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      },
      { ...internal, agentId: input.agentId },
    );
  });
}
