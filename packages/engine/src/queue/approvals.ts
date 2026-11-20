// The queue's `approval` entries: every pending approval, wherever it shows (design 2.9). The
// chat list's "needs you" reads the same rows (a thread with a pending approval is `waiting`), so
// the pill and the queue agree. Decided at `POST /api/approvals/:id/decision`.
import type { SpaceRef } from "@polvo/kernel";
import { getAgent, getAutomation, getChildByThread, getThread } from "@polvo/db";
import type { TenantDb, Thread } from "@polvo/db";

import type { ApprovalView, EngineApprovals } from "../approvals/index.js";
import { inSpace } from "../core/context.js";
import { chatTitle } from "../orchestration/service.js";
import type { QueueEntry, QueueFrom, QueueSource } from "./types.js";

/** Where an approval comes from, and the app path that shows it. */
export interface ApprovalOrigin {
  from: QueueFrom;
  link: string;
}

/**
 * A run waits on its tool call's approval (it is cancelled when the run ends, so a pending one
 * holds a live run), and an automation step waits on its own.
 */
export const approvalBlocks = (a: Pick<ApprovalView, "runId" | "origin">): boolean =>
  a.runId !== null || a.origin.kind === "automation";

export function approvalEntry(a: ApprovalView, o: ApprovalOrigin): QueueEntry {
  return {
    id: `approval:${a.id}`,
    kind: "approval",
    sourceId: a.id,
    title: a.action,
    from: o.from,
    asks: a.summary,
    details: a.details ?? [],
    actions: ["approve", "deny", "open"],
    link: o.link,
    blocking: approvalBlocks(a),
    problem: null,
    since: new Date(a.createdAt),
    expiresAt: new Date(a.expiresAt),
    state: "waiting",
  };
}

const nameOf = async (
  db: TenantDb,
  id: string | null,
  get: typeof getAgent | typeof getAutomation,
) => (id ? ((await get(db, id))?.name ?? null) : null);

/** An automation step's approval: named after the automation, linked to its run. */
async function automationOrigin(
  db: TenantDb,
  origin: { automationId: string; automationRunId: string },
  thread: Thread | null,
): Promise<ApprovalOrigin> {
  const { automationId, automationRunId } = origin;
  const name = await nameOf(db, automationId || null, getAutomation);
  return {
    from: {
      kind: "automation",
      threadId: thread?.id ?? null,
      agentId: null,
      label: name ?? thread?.title ?? "",
    },
    link:
      automationId && automationRunId
        ? `/automations/${automationId}/runs/${automationRunId}`
        : thread
          ? `/chat/${thread.id}`
          : "/review",
  };
}

/** A run's or a chat's approval: named after the chat it shows in. */
async function chatOrigin(
  db: TenantDb,
  agentId: string | null,
  thread: Thread,
): Promise<ApprovalOrigin> {
  const link = `/chat/${thread.id}`;
  if (thread.kind === "routine") {
    const name = await nameOf(db, thread.automationId, getAutomation);
    return {
      from: { kind: "routine", threadId: thread.id, agentId, label: name ?? thread.title },
      link,
    };
  }
  const owner = await nameOf(db, thread.agentId, getAgent);
  const child = await getChildByThread(db, thread.id);
  return {
    from: {
      kind: child ? "child" : "chat",
      threadId: thread.id,
      agentId,
      label: chatTitle(thread, owner ?? ""),
    },
    link,
  };
}

async function originOf(db: TenantDb, a: ApprovalView): Promise<ApprovalOrigin> {
  const thread = a.threadId ? await getThread(db, a.threadId) : null;
  if (a.origin.kind === "automation") return automationOrigin(db, a.origin, thread);
  const agentId = a.agentId ?? thread?.agentId ?? null;
  if (thread) return chatOrigin(db, agentId, thread);
  const label = (await nameOf(db, agentId, getAgent)) ?? "";
  return { from: { kind: "chat", threadId: null, agentId, label }, link: "/review" };
}

/** Pending approvals, oldest first (the order `approvals.list` gives for `pending`). */
export function approvalSource(approvals: Pick<EngineApprovals, "list">): QueueSource {
  return {
    name: "approvals",
    async entries(space: SpaceRef) {
      const pending = await approvals.list(space, { status: "pending" });
      if (pending.length === 0) return [];
      return inSpace(space, async (db) => {
        const out: QueueEntry[] = [];
        for (const a of pending) out.push(approvalEntry(a, await originOf(db, a)));
        return out;
      });
    },
  };
}
