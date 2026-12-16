// Finding the chat a thread route acts on, in the caller's space: any chat to read, and a live chat
// (not archived, not a deleted agent's) to act in. Shared by the thread route files.
import { getAgent, getThread } from "@polvo/db";
import type { Thread } from "@polvo/db";
import type { FastifyRequest } from "fastify";

import { spaceOf } from "../../http/context.js";
import { conflict, notFound } from "../../http/errors.js";

/**
 * A chat to read: any chat that exists, archived or not. A merged child's chat is archived and
 * opened from its lead's chat; a deleted agent's chats are archived with it and stay readable.
 */
export async function mustThread(req: FastifyRequest, id: string): Promise<Thread> {
  const t = await getThread(spaceOf(req), id);
  if (!t) throw notFound("That chat");
  return t;
}

export const AGENT_DELETED = "This agent was deleted. Its chat stays here to read, but takes no new messages.";

/** True when the chat's agent was deleted (its chats are archived with it). */
export async function agentGone(req: FastifyRequest, t: Thread): Promise<boolean> {
  if (!t.agentId) return false;
  const agentId = t.agentId;
  const agent = await getAgent(spaceOf(req), agentId);
  return !agent || Boolean(agent.deletedAt);
}

/** A chat to act in: not archived, and not a deleted agent's. */
export async function mustLiveThread(req: FastifyRequest, id: string): Promise<Thread> {
  const t = await mustThread(req, id);
  if (t.archivedAt) {
    if (await agentGone(req, t)) throw conflict(AGENT_DELETED, { reason: "agent_deleted" });
    throw conflict("This chat is archived. Unarchive it to write in it.", { reason: "archived" });
  }
  return t;
}
