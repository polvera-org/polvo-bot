// Threads: many chats. A chat that is not the default one is made, renamed, archived and brought
// back here.
import type { SpaceRef, ThreadRef } from "@polvo/kernel";
import {
  createChatThread,
  getActiveRun,
  getAgent,
  getCurrentSegment,
  listChildren,
  setThreadArchived,
  setThreadTitle,
} from "@polvo/db";

import { EngineError, pausedError } from "../core/errors.js";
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
