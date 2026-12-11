// Threads: segments. `nextSegment` is the one place a segment starts after the first; `/clear`
// and `/compact` (`command`) go through it, with the owner's decision about unsaved work.
import type { SpaceRef } from "@polvo/kernel";
import {
  getActiveRun,
  getAgent,
  getSession,
  getWorkspace,
  listQueuedMessages,
  listSessionFolders,
  listSessionRuns,
  recordNativeCompaction,
  replaceSessionFolders,
  startSegmentWithFolders,
  updateSession,
} from "@polvo/db";
import type { Session, Thread } from "@polvo/db";
import { isWorkspaceError } from "@polvo/workspaces";

import { EngineError, isEngineError } from "../core/errors.js";
import { deferred } from "../core/util.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import type { ThreadsCtx } from "./ctx.js";
import { key, refOf, threadOf } from "./ctx.js";
import type { CommandResult, NextSegment, ThreadCommand } from "./types.js";

/**
 * Ends the current segment and opens the next. The one place a segment starts after the first.
 * Call under the thread's mutex.
 */
export async function nextSegment(
  c: ThreadsCtx,
  space: SpaceRef,
  thread: Thread,
  p: NextSegment,
): Promise<CommandResult> {
  const rt = await c.spaces.resolve(space);
  const s = thread.currentSessionId ? await getSession(space, thread.currentSessionId) : null;
  const { current, busy } = { current: s, busy: s ? await getActiveRun(space, s.id) : null };
  if (busy) return { ok: false, reason: "busy", runId: busy.id };
  if (current && c.runs.isActive(current.id)) return { ok: false, reason: "busy", runId: null };
  const by = p.by ?? { userId: rt.owner.userId };
  if (current && p.reason === "new" && !p.pin && p.workspaceId === undefined && !p.decision) {
    // /new on a segment nothing has happened in: it already is the new conversation.
    const empty =
      (await listSessionRuns(space, current.id)).length === 0 &&
      (await listQueuedMessages(space, current.id)).length === 0;
    // (A segment seeded by a compaction is not that: it continues the old conversation.)
    if (empty && !current.summary)
      return { ok: true, ref: refOf(thread.id, current), carried: !!current.checkoutPath };
  }

  if (p.workspaceId) {
    const id = p.workspaceId;
    const workspace = await getWorkspace(space, id);
    if (!workspace || workspace.archivedAt)
      throw new EngineError("workspace_unavailable", "That workspace does not exist.");
  }
  const sameWorkspace =
    p.workspaceId === undefined || p.workspaceId === (current?.workspaceId ?? null);

  let carry = false;
  let discarded = false;
  const ref = current ? checkoutRefOf(c.spaces, rt, current) : null;
  if (current && ref) {
    let state: Awaited<ReturnType<typeof c.workspaces.carryCheckout>> | null = null;
    try {
      state = await c.workspaces.carryCheckout(ref);
    } catch (err) {
      if (isWorkspaceError(err, "busy") || isEngineError(err, "busy"))
        return { ok: false, reason: "busy", runId: null };
      // The folder is gone or unreadable: there is nothing to carry and nothing to lose track of.
      c.log.warn({ sessionId: current.id, err }, "could not read the checkout");
    }
    if (state) {
      carry = sameWorkspace && !p.fresh;
      if (!state.clean && !p.keepWork) {
        if (p.decision === "commit") {
          await c.actions.commitRef(space, rt, current, ref, {
            message: p.commitMessage ?? "",
            by,
          });
        } else if (p.decision === "discard") {
          await c.actions.discardRef(space, current, ref, { confirm: true, by });
          discarded = true;
        } else {
          const st = await c.workspaces.status(ref);
          return {
            ok: false,
            reason: "unsaved_work",
            files: st.stat.files.length,
            additions: st.stat.ins,
            deletions: st.stat.del,
            appCommits: st.appCommits,
            options: ["commit", "discard"],
          };
        }
      } else if (p.decision === "discard" && !p.keepWork) {
        await c.actions.discardRef(space, current, ref, { confirm: true, by });
        discarded = true;
      }
      if (discarded) carry = false;
    }
  } else if (current?.checkoutPath && !current.workspaceId) {
    // A scratch folder has no git to hold its files, so it simply continues unless discarded.
    if (p.decision === "discard" && !p.keepWork) {
      await c.actions.discard(space, current.id, { confirm: true, by });
      discarded = true;
    } else carry = sameWorkspace && !p.fresh;
  }

  const next = await startSegmentWithFolders(
    space,
    thread.id,
    {
      reason: p.reason,
      ...(p.summary !== undefined ? { summary: p.summary } : {}),
      ...(p.compactionCard ? { compactionCard: p.compactionCard } : {}),
      ...(p.workspaceId !== undefined ? { workspaceId: p.workspaceId } : {}),
      ...(p.pin
        ? {
            harness: p.pin.harness,
            model: p.pin.model,
            pickedBy: p.pin.pickedBy as "owner" | "router" | "fallback" | "agent_default" | null,
            pickReason: p.pin.pickReason,
          }
        : {}),
    },
    // The extra folders always come along: the question above is about the default folder only,
    // and their work is never lost to a segment change.
    { fromSessionId: current?.id ?? null, carry },
  );
  if (!next) throw new EngineError("not_found", "That thread does not exist.");
  const opened = current && p.reason !== "clear" ? await inheritPick(space, current, next, sameWorkspace) : next;
  c.events.emit("session.changed", { spaceId: space.id, sessionId: next.id, threadId: thread.id });
  await c.presence.refresh(space, thread.id);
  return { ok: true, ref: refOf(thread.id, opened), carried: carry && !!opened.checkoutPath };
}

/**
 * The owner's folder pick goes on with the chat (workspace-composer plan 3.2): the extras and
 * their targets always, the main folder's target when the main folder stays. `/clear` starts from
 * the agent's folders again, so it does not come here.
 */
async function inheritPick(
  space: SpaceRef,
  from: Session,
  next: Session,
  sameWorkspace: boolean,
): Promise<Session> {
  let out = next;
  if (sameWorkspace && from.baseBranch !== null)
    out = (await updateSession(space, next.id, { baseBranch: from.baseBranch })) ?? out;
  if (from.foldersPickedAt) {
    const picked = await listSessionFolders(space, from.id);
    await replaceSessionFolders(
      space,
      next.id,
      picked.map((f) => ({ workspaceId: f.workspaceId, baseBranch: f.baseBranch })),
    );
    out = (await getSession(space, next.id)) ?? out;
  }
  return out;
}

/**
 * Why the engine compacts and the harness does not, for the divider. A harness that compacts by
 * itself but not on request (crabagent until its ACP hook lands) says so.
 */
function whyNotNative(c: ThreadsCtx, space: SpaceRef, s: Session): string {
  const harness = s.harness ? c.deps.registry(space.id).harness(s.harness) : undefined;
  const name = harness?.name ?? "This harness";
  if (harness?.capabilities.manualCompact === true)
    return "Compacted by Polvo (there is no earlier conversation to compact natively).";
  return harness?.capabilities.compaction === "self"
    ? `Compacted by Polvo (${name} does not support manual compaction yet).`
    : `Compacted by Polvo (${name} does not support native compaction).`;
}

/**
 * `/compact` by hand. Nothing said yet: nothing to summarise, the segment stays. A harness that
 * compacts on request does it in place: same segment, same conversation, a divider of numbers.
 * When it cannot, or fails, the engine opens a new segment with a summary and says why.
 */
export async function compactNow(
  c: ThreadsCtx,
  space: SpaceRef,
  thread: Thread,
  by: { userId: string },
): Promise<CommandResult> {
  const s = thread.currentSessionId ? await getSession(space, thread.currentSessionId) : null;
  const { current, busy, said } = {
    current: s,
    busy: s ? await getActiveRun(space, s.id) : null,
    said: s ? (await listSessionRuns(space, s.id)).length > 0 : false,
  };
  if (busy) return { ok: false, reason: "busy", runId: busy.id };
  if (current && c.runs.isActive(current.id)) return { ok: false, reason: "busy", runId: null };
  if (!current) return nextSegment(c, space, thread, { reason: "new", by });
  if (!said) return { ok: true, ref: refOf(thread.id, current), carried: !!current.checkoutPath };
  // Shown as `compacting` at once; a message sent meanwhile waits for the new segment.
  const pending = deferred<void>();
  c.state.compacting.set(thread.id, pending);
  c.presence.setBusy(thread.id, true);
  await c.presence.refresh(space, thread.id);
  try {
    const harness = current.harness ? c.deps.registry(space.id).harness(current.harness) : undefined;
    const native =
      harness?.capabilities.manualCompact === true &&
      harness.capabilities.resume === true &&
      current.conversationId !== null;
    let failed: string | null = null;
    if (native) {
      const done = await c.runs.compactNative(space, current.id);
      if (done.ok) {
        const ref = refOf(thread.id, current);
        // Nothing to compact: nothing to show.
        if (done.noop) return { ok: true, ref, carried: !!current.checkoutPath };
        await recordNativeCompaction(space, current.id, {
          kind: "compaction",
          path: "native",
          trigger: "manual",
          tokensBefore: done.tokensBefore,
          tokensAfter: done.tokensAfter,
          ...(done.tokensAfterEstimated ? { tokensAfterEstimated: true } : {}),
        });
        c.events.emit("session.changed", { spaceId: space.id, sessionId: current.id, threadId: thread.id });
        return { ok: true, ref, carried: !!current.checkoutPath };
      }
      failed = done.reason;
    }
    return (
      (await c.ops.compactSegment(space, thread.id, current, {
        trigger: "manual",
        by,
        fallbackPrefix:
          failed !== null
            ? `Native compaction failed (${failed}); compacted by Polvo instead.`
            : whyNotNative(c, space, current),
      })) ?? {
        ok: false,
        reason: "busy",
        runId: null,
      }
    );
  } finally {
    c.state.compacting.delete(thread.id);
    c.presence.setBusy(thread.id, false);
    pending.resolve();
    await c.presence.refresh(space, thread.id);
    // What was sent meanwhile waited; the thread is free again.
    try {
      await c.ops.startNext(space, thread.id, (m) => c.state.liveQueued.has(m.id));
    } catch (err) {
      c.log.error({ threadId: thread.id, err }, "could not start a queued message");
    }
  }
}

/**
 * A fresh conversation (/clear) starts in the agent's default folder as it is now (null:
 * scratch), not in the folder the last one used. Undefined: it already is there, or no agent.
 */
export async function freshFolder(
  space: SpaceRef,
  thread: Thread,
): Promise<string | null | undefined> {
  const agentId = thread.agentId;
  if (!agentId) return undefined;
  const agent = await getAgent(space, agentId);
  if (!agent || agent.deletedAt) return undefined;
  const current = thread.currentSessionId ? await getSession(space, thread.currentSessionId) : null;
  const want = agent.defaultWorkspaceId ?? null;
  if (want) {
    const ws = await getWorkspace(space, want);
    if (!ws || ws.archivedAt) return undefined;
  }
  return (current?.workspaceId ?? null) === want ? undefined : want;
}

export async function command(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  cmd: ThreadCommand,
): Promise<CommandResult> {
  if (c.state.compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
  return c.locks.run(key(space, threadId), async () => {
    const thread = await threadOf(space, threadId);
    if (c.state.compacting.has(threadId)) return { ok: false, reason: "busy", runId: null };
    if (cmd.kind === "compact") return compactNow(c, space, thread, cmd.by);
    // A child chat keeps its copy: /clear carries the folder as a compaction does.
    if (thread.parentThreadId)
      return nextSegment(c, space, thread, { reason: cmd.kind, by: cmd.by, keepWork: true });
    const folder = await freshFolder(space, thread);
    const result = await nextSegment(c, space, thread, {
      reason: cmd.kind,
      by: cmd.by,
      ...(folder !== undefined ? { workspaceId: folder } : {}),
      ...(cmd.decision ? { decision: cmd.decision } : {}),
      ...(cmd.commitMessage !== undefined ? { commitMessage: cmd.commitMessage } : {}),
    });
    return result;
  });
}
