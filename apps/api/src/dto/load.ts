// Loaders: read what a DTO needs from the space, then map it. Shared by the routes that answer
// threads, sessions and transcripts.
import type { Engine } from "@polvo/engine";
import {
  countOtherThreads,
  getActiveRun,
  getAgent,
  getAutomationRun,
  getChildByThread,
  getCurrentSegment,
  getSegment,
  lastContextTokens,
  getSession,
  getThread,
  getWorkspace,
  listAgentWorkspaceIds,
  listAgents,
  listAllAgentWorkspaceIds,
  listNodeRuns,
  listSessionMessages,
  listSessionRuns,
  listSessionWorkspaces,
  listThreads,
  listWorkspaces,
  messages as messagesTable,
  pageThread,
  sessions as sessionsTable,
} from "@polvo/db";
import type { Session, TenantDb, Thread, ThreadListItem, Workspace } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { INTERNAL_NOTICE_CODES, childNoteCardSchema, isTerminalRunState } from "@polvo/shared";
import type {
  ApprovalDto,
  RunDto,
  RunEvent,
  SessionDetail,
  SessionDto,
  ThreadDtoOutput as ThreadDto,
  ThreadItem,
  ThreadTranscript,
} from "@polvo/shared";
import { and, eq, inArray, sql } from "drizzle-orm";

import { approvalDto, automationRunDto, iso, messageDto, runDto, sessionDto, threadDto } from "./map.js";
import type { AttachmentUrl, ThreadFacts } from "./map.js";

/** `/api/threads/:threadId/attachments/:id?space=`: an `<img>` cannot send the space header. */
export const attachmentUrlFor =
  (space: SpaceRef, threadId: string | null): AttachmentUrl =>
  (id) =>
    threadId
      ? `/api/threads/${threadId}/attachments/${id}?space=${space.id}`
      : `/api/attachments/${id}?space=${space.id}`;

async function lastOwnerMessages(db: TenantDb, threadIds: string[]): Promise<Map<string, Date>> {
  if (threadIds.length === 0) return new Map();
  const rows = await db
    .select({ threadId: messagesTable.threadId, at: sql<Date>`max(${messagesTable.createdAt})` })
    .from(messagesTable)
    .where(and(inArray(messagesTable.threadId, threadIds), eq(messagesTable.authorKind, "owner")))
    .groupBy(messagesTable.threadId);
  return new Map(rows.filter((r) => r.threadId).map((r) => [r.threadId!, new Date(r.at)]));
}

/** What a chat's DTO adds to its row: its `children` row (a child chat), its other chats (a default chat). */
async function chatFacts(
  db: TenantDb,
  thread: Thread,
): Promise<{ child: ThreadFacts["child"]; otherChats: number }> {
  const row = thread.parentThreadId ? await getChildByThread(db, thread.id) : null;
  return {
    child: row ? { id: row.id, kind: row.kind as NonNullable<ThreadFacts["child"]>["kind"], state: row.state as NonNullable<ThreadFacts["child"]>["state"] } : null,
    otherChats: thread.isDefault && thread.agentId ? await countOtherThreads(db, thread.agentId) : 0,
  };
}

/**
 * The sidebar: per agent the default chat (with `otherChats`) and its five newest other chats
 * that are not archived and not children; then routines; a deleted agent's default chat is
 * archived with it but stays readable, so it is listed, marked. Newest activity first.
 */
export async function loadThreads(db: TenantDb): Promise<ThreadDto[]> {
  const items = (await listThreads(db, { limit: 500, includeArchived: true })).filter(
    (i) => !i.thread.archivedAt || Boolean(i.agent?.deletedAt),
  );
  return mapThreadItems(db, items);
}

/** One agent's chats as DTOs, in the order given. */
export async function loadAgentThreads(
  db: TenantDb,
  agent: { id: string; name: string; slug: string; avatarSeed: string | null; deletedAt: Date | null },
  threads: Thread[],
): Promise<ThreadDto[]> {
  return mapThreadItems(
    db,
    threads.map((thread) => ({ thread, agent, automation: null })),
  );
}

async function mapThreadItems(db: TenantDb, items: ThreadListItem[]): Promise<ThreadDto[]> {
  const workspaces = new Map((await listWorkspaces(db, { includeArchived: true })).map((w) => [w.id, w]));
  const agents = new Map((await listAgents(db, { includeDeleted: true })).map((a) => [a.id, a]));
  const extras = await listAllAgentWorkspaceIds(db);
  const sessionIds = items.map((i) => i.thread.currentSessionId).filter((v): v is string => v !== null);
  const segments = sessionIds.length
    ? new Map((await db.select().from(sessionsTable).where(inArray(sessionsTable.id, sessionIds))).map((s) => [s.id, s]))
    : new Map<string, Session>();
  const owners = await lastOwnerMessages(db, items.map((i) => i.thread.id));
  const out: ThreadDto[] = [];
  // One client runs one query at a time: sequential, never Promise.all over `db`.
  for (const i of items.filter((x) => !x.automation?.deletedAt)) {
    out.push(
      threadDto({
        thread: i.thread,
        agentDeleted: Boolean(i.agent?.deletedAt),
        title: i.agent?.name ?? i.automation?.name ?? i.thread.title,
        segment: i.thread.currentSessionId ? (segments.get(i.thread.currentSessionId) ?? null) : null,
        defaultWorkspaceId: i.thread.agentId ? (agents.get(i.thread.agentId)?.defaultWorkspaceId ?? null) : null,
        extraWorkspaceIds: i.thread.agentId ? (extras.get(i.thread.agentId) ?? []) : [],
        workspaces,
        lastOwnerMessageAt: owners.get(i.thread.id) ?? null,
        ...(await chatFacts(db, i.thread)),
      }),
    );
  }
  return out;
}

export async function loadThread(db: TenantDb, thread: Thread): Promise<ThreadDto> {
  const segment = await getCurrentSegment(db, thread.id);
  const agent = thread.agentId ? await getAgent(db, thread.agentId) : null;
  const workspaces = new Map<string, Workspace>();
  const wsId = segment ? segment.workspaceId : (agent?.defaultWorkspaceId ?? null);
  const extraWorkspaceIds = agent ? await listAgentWorkspaceIds(db, agent.id) : [];
  for (const id of [wsId, ...extraWorkspaceIds]) {
    if (!id) continue;
    const w = await getWorkspace(db, id);
    if (w) workspaces.set(w.id, w);
  }
  let title = agent?.name ?? thread.title;
  if (thread.automationId) {
    const [row] = await db.execute<{ name: string }>(sql`select name from automations where id = ${thread.automationId}`).then((r) => r.rows);
    title = row?.name ?? title;
  }
  const owners = await lastOwnerMessages(db, [thread.id]);
  return threadDto({
    thread,
    agentDeleted: Boolean(agent?.deletedAt),
    title,
    segment,
    defaultWorkspaceId: agent?.defaultWorkspaceId ?? null,
    extraWorkspaceIds,
    workspaces,
    lastOwnerMessageAt: owners.get(thread.id) ?? null,
    ...(await chatFacts(db, thread)),
  });
}

/** The session as the DTO: its workspace, active run and whether an approval waits. */
export async function loadSessionDto(
  db: TenantDb,
  session: Session,
  pendingSessionIds: Set<string>,
): Promise<SessionDto> {
  const workspace = session.workspaceId ? await getWorkspace(db, session.workspaceId) : null;
  const activeRun = await getActiveRun(db, session.id);
  const folders = [];
  for (const row of await listSessionWorkspaces(db, session.id)) {
    const w = await getWorkspace(db, row.workspaceId);
    folders.push({ row, name: w?.name ?? "" });
  }
  return sessionDto(session, { workspace, activeRun, waiting: pendingSessionIds.has(session.id), folders });
}

export async function pendingSessions(engine: Engine, space: SpaceRef): Promise<Set<string>> {
  const pending = await engine.approvals.list(space, { status: "pending", limit: 500 });
  return new Set(pending.map((a) => a.sessionId).filter((v): v is string => typeof v === "string"));
}

/** False for events the engine keeps for itself (`INTERNAL_NOTICE_CODES`): never sent to the screen. */
export function isVisibleEvent(e: { type: string; code?: unknown }): boolean {
  return !(e.type === "notice" && (INTERNAL_NOTICE_CODES as readonly unknown[]).includes(e.code));
}

/** Every event of the given finished runs, in run order. The active run streams instead. */
async function finishedEvents(engine: Engine, space: SpaceRef, runs: RunDto[]): Promise<RunEvent[]> {
  const out: RunEvent[] = [];
  for (const r of runs) {
    if (!isTerminalRunState(r.status)) continue;
    out.push(...((await engine.hub.read(space, r.id)) as unknown as RunEvent[]).filter(isVisibleEvent));
  }
  return out;
}

export async function loadSessionDetail(
  db: TenantDb,
  engine: Engine,
  space: SpaceRef,
  session: Session,
): Promise<SessionDetail> {
  const pending = await pendingSessions(engine, space);
  const url = attachmentUrlFor(space, session.threadId);
  const msgs = (await listSessionMessages(db, session.id)).filter((m) => m.status !== "cancelled");
  const runs = (await listSessionRuns(db, session.id)).map(runDto);
  const active = await getActiveRun(db, session.id);
  return {
    session: await loadSessionDto(db, session, pending),
    messages: msgs.map((m) => messageDto(m, url)),
    runs,
    events: await finishedEvents(engine, space, runs),
    activeRun: active ? runDto(active) : null,
  };
}

const DIVIDER: Record<string, "new" | "compact" | "workspace-changed" | undefined> = {
  new: "new",
  compact: "compact",
  workspace_changed: "workspace-changed",
};

/** One page of a thread's scroll (`GET /threads/:id/messages`). */
export async function loadTranscript(
  db: TenantDb,
  engine: Engine,
  space: SpaceRef,
  thread: Thread,
  page: { before?: string; limit: number },
): Promise<ThreadTranscript> {
  const before = page.before === undefined ? undefined : Number(page.before);
  const newest = before === undefined;
  const p = await pageThread(db, thread.id, {
    ...(before !== undefined && Number.isFinite(before) ? { before } : {}),
    limit: page.limit,
  });
  const url = attachmentUrlFor(space, thread.id);
  const segmentOf = new Map(p.segments.map((s) => [s.id, s]));
  const items: ThreadItem[] = [];
  const runs: RunDto[] = [];
  let lastSegment: number | null = null;
  const dividerOf = async (seg: Session): Promise<ThreadItem | null> => {
    const reason = DIVIDER[seg.startedReason ?? ""];
    if (!reason) return null;
    const segmentIndex = seg.segmentIndex ?? 0;
    const base = { kind: "divider" as const, id: `divider-${seg.id}`, at: iso(seg.createdAt), segmentIndex, reason };
    if (reason !== "compact") return base;
    const prev = seg.threadId && segmentIndex > 0 ? await getSegment(db, seg.threadId, segmentIndex - 1) : null;
    return {
      ...base,
      compaction: {
        tokensBefore: prev ? await lastContextTokens(db, prev.id) : null,
        tokensAfter: seg.summary ? Math.ceil(seg.summary.length / 4) : null,
      },
    };
  };
  for (const it of p.items) {
    const seg = segmentOf.get(it.sessionId);
    const segmentIndex = seg?.segmentIndex ?? 0;
    if (lastSegment !== null && segmentIndex !== lastSegment && seg) {
      const divider = await dividerOf(seg);
      if (divider) items.push(divider);
    }
    lastSegment = segmentIndex;
    if (it.kind === "run") {
      runs.push(runDto(it.run));
      continue;
    }
    const m = it.message;
    if (m.status === "cancelled") continue;
    const card = m.card as { kind?: string; automationRunId?: string } | null;
    if (card?.kind === "child_note") {
      // News for a lead (a child's report, a review decision): a card when it parses, else a message.
      const note = childNoteCardSchema.safeParse(m.card);
      if (note.success) {
        items.push({
          kind: "child_note",
          id: m.id,
          at: iso(m.createdAt),
          segmentIndex,
          text: m.text,
          note: note.data,
          // The lead's answer lives in the run the note woke: without it the answer is never drawn.
          runId: m.runId ?? null,
        });
        continue;
      }
    }
    if (card?.kind === "automation_run" && card.automationRunId) {
      const run = await getAutomationRun(db, card.automationRunId);
      if (run) {
        const nodes = await listNodeRuns(db, run.id);
        items.push({
          kind: "routine_run",
          id: m.id,
          at: iso(m.createdAt),
          segmentIndex,
          run: automationRunDto(run, nodes),
          summary: m.text || null,
        });
        continue;
      }
    }
    items.push({ kind: "message", id: m.id, at: iso(m.createdAt), segmentIndex, message: messageDto(m, url) });
  }

  let activeRun: RunDto | null = null;
  let session: SessionDto | null = null;
  let approvals: ApprovalDto[] = [];
  if (newest) {
    const current = await getCurrentSegment(db, thread.id);
    const pending = await engine.approvals.list(space, { status: "pending", threadId: thread.id });
    approvals = pending.map(approvalDto);
    // A segment nothing was said in yet still shows where it began (a compaction, at once).
    if (current && lastSegment !== null && (current.segmentIndex ?? 0) !== lastSegment) {
      const divider = await dividerOf(current);
      if (divider) items.push(divider);
    }
    if (current) {
      const active = await getActiveRun(db, current.id);
      activeRun = active ? runDto(active) : null;
      session = await loadSessionDto(db, current, new Set(pending.map((a) => a.sessionId ?? "")));
    }
  }
  const fresh = (await getThread(db, thread.id)) ?? thread;
  return {
    thread: await loadThread(db, fresh),
    items,
    runs,
    events: await finishedEvents(engine, space, runs),
    prevCursor: p.nextBefore === null ? null : String(p.nextBefore),
    activeRun,
    session,
    approvals,
  };
}

export { getSession };
