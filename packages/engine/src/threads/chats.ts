// Threads: many chats. A chat that is not the default one is made, renamed, archived, brought
// back and deleted here. A voice call is deleted here too: the same walk and the same files, from
// the call's session instead of a chat's segments.
import { rm } from "node:fs/promises";
import path from "node:path";

import type { SpaceRef, ThreadRef } from "@polvo/kernel";
import {
  DEFAULT_PROTECTOR,
  createChatThread,
  deleteCallSession,
  deleteChatThread,
  getActiveRun,
  getAgent,
  getCurrentSegment,
  listChildren,
  setThreadArchived,
  setThreadTitle,
} from "@polvo/db";
import type { CallDeleteFacts, ChatDeleteFacts, DeletedChats, Session } from "@polvo/db";
import type { CheckoutRef } from "@polvo/workspaces";

import type { SpaceRuntime } from "../core/context.js";
import { EngineError, pausedError } from "../core/errors.js";
import { removeRunDir } from "../runs/run-dir.js";
import { checkoutRefOf, extraCheckoutRefOf } from "../sessions/workdir.js";
import type { ThreadsCtx } from "./ctx.js";
import { key, refOf, threadOf } from "./ctx.js";
import type { ChatCreate } from "./types.js";

export async function create(
  c: ThreadsCtx,
  space: SpaceRef,
  agentId: string,
  o: ChatCreate = {},
): Promise<ThreadRef> {
  const origin = o.origin ?? "owner";
  if ((origin === "channel") !== Boolean(o.originKey))
    throw new EngineError(
      "invalid",
      "A conversation key is given for a chat a channel made, and only then.",
    );
  if ((origin === "child") !== Boolean(o.parentThreadId))
    throw new EngineError("invalid", "A lead's chat is given for a child chat, and only then.");
  const title = (o.title ?? "").trim().slice(0, 120);
  const workspaceId = o.workspaceId;
  const { thread: row, segment } = await createChatThread(
    space,
    {
      agentId,
      title,
      origin,
      originKey: o.originKey ?? null,
      parentThreadId: o.parentThreadId ?? null,
      protectedBy: o.protectedBy ?? null,
      workspaceId,
    },
    ({ agent, workspace, parent }) => {
      if (!agent) throw new EngineError("not_found", "That agent does not exist.");
      if (agent.deletedAt) throw new EngineError("agent_deleted", "This agent was deleted.");
      if (agent.pausedAt) throw pausedError(agent.name);
      if (workspaceId && (!workspace || workspace.archivedAt))
        throw new EngineError("workspace_unavailable", "That workspace does not exist.");
      if (o.parentThreadId && (!parent || parent.kind !== "agent"))
        throw new EngineError("not_found", "That lead chat does not exist.");
    },
  );
  const thread = refOf(row.id, segment);
  c.presence.changed(space, thread.threadId);
  return thread;
}

export async function rename(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  title: string,
): Promise<void> {
  const clean = title.trim();
  if (!clean || clean.length > 120)
    throw new EngineError("invalid", "A chat's title has 1 to 120 characters.");
  await c.locks.run(key(space, threadId), async () => {
    const thread = await threadOf(space, threadId);
    if (thread.kind !== "agent")
      throw new EngineError("not_a_chat", "A routine's thread is named after its routine.");
    if (thread.isDefault)
      throw new EngineError("default_chat", "The agent's main chat is named after the agent.");
    await setThreadTitle(space, threadId, clean);
  });
  c.presence.changed(space, threadId);
}

export async function archive(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  o: { host?: boolean } = {},
): Promise<void> {
  if (c.state.compacting.has(threadId))
    throw new EngineError("busy", "This chat is being summarised. Try again in a moment.");
  const done = await c.locks.run(key(space, threadId), async () => {
    const thread = await threadOf(space, threadId);
    if (thread.archivedAt) return false;
    if (thread.kind !== "agent")
      throw new EngineError("not_a_chat", "A routine's thread cannot be archived.");
    if (thread.isDefault)
      throw new EngineError("default_chat", "The agent's main chat cannot be archived.");
    if (thread.parentThreadId && !o.host)
      throw new EngineError(
        "child_chat",
        "A child chat is closed by its lead: stop or merge it from the lead's chat.",
      );
    const s = await getCurrentSegment(space, threadId);
    const { open, active, current } = {
      open: await listChildren(space, threadId, { open: true }),
      active: s ? await getActiveRun(space, s.id) : null,
      current: s,
    };
    if (open.length > 0)
      throw new EngineError("lead_chat", "Stop or merge this chat's children first.");
    if (active || c.state.compacting.has(threadId) || (current && c.runs.isActive(current.id)))
      throw new EngineError("busy", "The agent is working in this chat. Stop it first.", {
        runId: active?.id ?? null,
      });
    await setThreadArchived(space, threadId, true);
    return true;
  });
  if (done) c.presence.changed(space, threadId);
}

export async function unarchive(c: ThreadsCtx, space: SpaceRef, threadId: string): Promise<void> {
  const done = await c.locks.run(key(space, threadId), async () => {
    const thread = await threadOf(space, threadId);
    if (!thread.archivedAt) return false;
    if (thread.parentThreadId)
      throw new EngineError("child_chat", "A child chat is closed by its lead and stays archived.");
    const agentId = thread.agentId;
    const agent = agentId ? await getAgent(space, agentId) : null;
    if (thread.kind === "agent" && (!agent || agent.deletedAt))
      throw new EngineError("agent_deleted", "This agent was deleted. Its chat stays archived.");
    await setThreadArchived(space, threadId, false);
    return true;
  });
  if (done) c.presence.changed(space, threadId);
}

/** `EngineError.detail.reason` of a delete refused because a plugin keeps the chat. */
export const PROTECTED_CHAT_REFUSAL = "protected";

/**
 * Refuses what may not be deleted; read inside the delete's transaction. Once the chat's agent is
 * deleted (`agentDeleted`), nothing keeps the chat: its main chat and a chat a plugin kept go too,
 * and its open children were closed just before (`orphanChatDeleting`). A child still open then
 * (one that could not be closed) refuses with `lead_chat`, as it does for a live agent's chat.
 */
function refuseDelete(c: ThreadsCtx, f: ChatDeleteFacts, agentDeleted: boolean): void {
  const { thread } = f;
  if (thread.kind !== "agent")
    throw new EngineError("not_a_chat", "A routine's thread goes when its routine is deleted.");
  if (!agentDeleted && (thread.isDefault || thread.protectedBy === DEFAULT_PROTECTOR))
    throw new EngineError("default_chat", "The agent's main chat cannot be deleted.");
  if (!agentDeleted && thread.protectedBy)
    throw new EngineError("refused", "This chat belongs to a plugin and cannot be deleted.", {
      reason: PROTECTED_CHAT_REFUSAL,
      by: thread.protectedBy,
    });
  if (thread.parentThreadId || thread.origin === "child")
    throw new EngineError("child_chat", "A child chat goes when its lead's chat is deleted.");
  if (f.openChildren > 0)
    throw new EngineError("lead_chat", "Stop or merge this chat's children first.");
  if (f.activeRunId || f.tree.some((t) => c.state.compacting.has(t.id)))
    throw new EngineError("busy", "The agent is working in this chat. Stop it first.", {
      runId: f.activeRunId,
    });
}

/** True when the chat is an agent's chat and that agent was deleted. Throws `not_found`. */
async function chatAgentDeleted(space: SpaceRef, threadId: string): Promise<boolean> {
  const thread = await threadOf(space, threadId);
  if (thread.kind !== "agent" || !thread.agentId) return false;
  return Boolean((await getAgent(space, thread.agentId))?.deletedAt);
}

/** True when `p` is inside one of `roots` (never a root itself). */
const inside = (p: string, roots: string[]): boolean =>
  roots.some((r) => p.startsWith(path.resolve(r) + path.sep));

/**
 * A deleted chat's or call's files, best-effort: each session's checkout (and its branch in the
 * mirror) or scratch folder, each extra-folder checkout, and the folders of its runs. Only paths
 * inside the space's checkouts and scratch roots are touched. A failure is logged and skipped.
 */
async function removeChatFiles(
  c: ThreadsCtx,
  rt: SpaceRuntime,
  gone: DeletedChats & { sessions: Session[] },
): Promise<void> {
  const paths = c.spaces.paths(rt);
  const roots = [paths.checkoutsRoot, paths.scratchRoot];
  const seen = new Set<string>();
  const drop = async (at: string | null, ref: CheckoutRef | null) => {
    if (!at) return;
    const where = path.resolve(at);
    if (seen.has(where)) return;
    seen.add(where);
    if (!inside(where, roots)) {
      c.log.warn({ path: where }, "a deleted chat's folder is outside the space's roots: left");
      return;
    }
    try {
      if (ref) await c.workspaces.discard(ref, { force: true });
      else await c.workspaces.removeDirectory({ path: where, runAs: rt.runAs });
      c.redactor.forgetDotenv(at);
    } catch (err) {
      c.log.warn({ err, path: where }, "could not remove a deleted chat's folder");
    }
  };
  for (const s of gone.sessions) await drop(s.checkoutPath, checkoutRefOf(c.spaces, rt, s));
  for (const f of gone.folders) await drop(f.checkoutPath, extraCheckoutRefOf(c.spaces, rt, f));
  for (const runId of gone.runIds)
    await removeRunDir(paths.runDir(runId), rt.runAs, c.config.isolation === "users", {
      removeDirectory: (o) => c.workspaces.removeDirectory(o),
      left: (name, code) =>
        c.log.warn({ runId, name, code }, "a deleted chat's run folder entry could not be removed"),
    });
}

/**
 * The host's copies of the files delivered to deleted chats (`attachments/<hex>/<threadId>/`),
 * best-effort: host-owned, so removed by the host itself, never through a link (`rm` does not
 * follow one). A failure is logged and skipped.
 */
async function removeAttachmentFolders(
  c: ThreadsCtx,
  rt: SpaceRuntime,
  threadIds: string[],
): Promise<void> {
  const paths = c.spaces.paths(rt);
  for (const id of threadIds) {
    const dir = paths.attachments(id);
    if (!inside(dir, [paths.attachmentsRoot])) continue;
    await rm(dir, { recursive: true, force: true }).catch((err: unknown) =>
      c.log.warn({ err, threadId: id }, "could not remove a deleted chat's delivered files"),
    );
  }
}

/**
 * Deletes a chat for good (`EngineThreads.delete`): the rows in one transaction under the chat's
 * lock, then its files after the commit. The harnesses' own stored conversations stay where each
 * harness keeps them; with the sessions gone nothing here resumes them. A deleted agent's lead
 * chat first has its open children closed by the extensions (`orphanChatDeleting`), outside the
 * chat's lock: the closing archives each child chat under that chat's own lock.
 */
export async function remove(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  o: { by: { userId: string } },
): Promise<void> {
  if (c.state.compacting.has(threadId))
    throw new EngineError("busy", "This chat is being summarised. Try again in a moment.");
  const rt = await c.spaces.resolve(space);
  // A deleted agent stays deleted (and leads no new child), so reading it before the lock is safe.
  const agentDeleted = await chatAgentDeleted(space, threadId);
  if (agentDeleted)
    for (const ext of c.extensions()) await ext.orphanChatDeleting?.(space, threadId, o);
  const gone = await c.locks.run(key(space, threadId), async () => {
    const thread = await threadOf(space, threadId);
    if (thread.currentSessionId && c.runs.isActive(thread.currentSessionId))
      throw new EngineError("busy", "The agent is working in this chat. Stop it first.", {
        runId: null,
      });
    return deleteChatThread(space, threadId, (f) => refuseDelete(c, f, agentDeleted));
  });
  if (!gone) throw new EngineError("not_found", "That thread does not exist.");
  await removeChatFiles(c, rt, gone).catch((err: unknown) =>
    c.log.warn({ err, threadId }, "could not remove a deleted chat's files"),
  );
  await removeAttachmentFolders(
    c,
    rt,
    gone.tree.map((t) => t.id),
  );
  await c.audit?.record(space, {
    actor: { kind: "owner", ref: o.by.userId },
    action: "thread.delete",
    target: threadId,
    detail: {
      title: gone.tree[0]?.title ?? "",
      agentId: gone.tree[0]?.agentId ?? null,
      chats: gone.tree.length,
      runs: gone.runIds.length,
    },
  });
  for (const t of gone.tree) c.presence.changed(space, t.id);
}

/** Refuses a call delete while work is going in it; read inside the delete's transaction. */
function refuseCallDelete(c: ThreadsCtx, f: CallDeleteFacts): void {
  if (f.activeRunId || f.sessions.some((s) => c.runs.isActive(s.id)))
    throw new EngineError("busy", "Work started in this call is still going. Stop it first.", {
      runId: f.activeRunId,
    });
}

/**
 * Deletes a voice call for good (`EngineThreads.deleteCall`): its session, its transcript, and
 * the sessions handed off from it with their runs, approvals and folders, in one transaction;
 * then their files after the commit. Throws `not_found` (no such call) and `busy` (a run of
 * the call's work is going).
 */
export async function removeCall(
  c: ThreadsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { by: { userId: string } },
): Promise<void> {
  const rt = await c.spaces.resolve(space);
  const gone = await deleteCallSession(space, sessionId, (f) => refuseCallDelete(c, f));
  if (!gone) throw new EngineError("not_found", "That call does not exist.");
  await removeChatFiles(c, rt, gone).catch((err: unknown) =>
    c.log.warn({ err, sessionId }, "could not remove a deleted call's files"),
  );
  await c.audit?.record(space, {
    actor: { kind: "owner", ref: o.by.userId },
    action: "call.delete",
    target: sessionId,
    detail: {
      agentId: gone.sessions[0]?.agentId ?? null,
      sessions: gone.sessions.length,
      runs: gone.runIds.length,
    },
  });
}
