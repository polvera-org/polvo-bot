// Loaders: read what a DTO needs from the space, then map it. Shared by the routes that answer
// threads, sessions, transcripts and agents.
import type { Engine } from "@polvo/engine";
import {
  countOtherThreads,
  getAgentWithGrants,
  getActiveRun,
  getAgent,
  getAutomationRun,
  getChildByThread,
  getCurrentSegment,
  getSegment,
  firstContextTokens,
  firstContextTokensAfter,
  lastContextTokens,
  getSession,
  getThread,
  getWorkspace,
  listAgentWorkspaceIds,
  listAgents,
  listAllAgentWorkspaceIds,
  listLeadsWithOpenChildren,
  listNodeRuns,
  listSessionMessages,
  listSessionRuns,
  listSessionWorkspaces,
  listThreads,
  listWorkspaces,
  getAutomation,
  getSessionsByIds,
  lastClearTimes,
  lastOwnerMessageTimes,
  pageThread,
} from "@polvo/db";
import type { Session, Thread, ThreadListItem, Workspace } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { INTERNAL_EVENT_TYPES, INTERNAL_NOTICE_CODES, childNoteCardSchema, compactionCardSchema, isTerminalRunState } from "@polvo/shared";
import type {
  AgentDtoOutput as AgentDto,
  ApprovalDto,
  RunDto,
  RunEvent,
  SessionDetail,
  SessionDto,
  ThreadDtoOutput as ThreadDto,
  ThreadDividerReason,
  ThreadItem,
  ThreadTranscript,
} from "@polvo/shared";

import type { Market } from "../market/service.js";
import { callCardOf } from "./calls.js";
import { agentDto, approvalDto, automationRunDto, iso, messageDto, runDto, sessionDto, threadDto } from "./map.js";
import type { AttachmentUrl, ThreadFacts } from "./map.js";

/** `/api/threads/:threadId/attachments/:id?space=`: an `<img>` cannot send the space header. */
export const attachmentUrlFor =
  (space: SpaceRef, threadId: string | null): AttachmentUrl =>
  (id) =>
    threadId
      ? `/api/threads/${threadId}/attachments/${id}?space=${space.id}`
      : `/api/attachments/${id}?space=${space.id}`;

/** What a chat's DTO adds to its row: its `children` row (a child chat), its other chats (a default chat). */
async function chatFacts(
  space: SpaceRef,
  thread: Thread,
): Promise<{ child: ThreadFacts["child"]; otherChats: number }> {
  const row = thread.parentThreadId ? await getChildByThread(space, thread.id) : null;
  return {
    child: row ? { id: row.id, kind: row.kind as NonNullable<ThreadFacts["child"]>["kind"], state: row.state as NonNullable<ThreadFacts["child"]>["state"] } : null,
    otherChats: thread.isDefault && thread.agentId ? await countOtherThreads(space, thread.agentId) : 0,
  };
}

/**
 * The sidebar: per agent the default chat (with `otherChats`) and five other chats that are not
 * archived and not children, the ones the owner last wrote in, plus any other such chat that is busy
 * (its agent's row and Home face read the list, #486). Those other chats are listed in that
 * order (last owner message, newest first; never written in: after them, newest created first),
 * in the places the same agent's other chats held by activity; then routines; a deleted agent's default chat is
 * archived with it but stays readable, so it is listed, marked, when it has messages (one with
 * none has nothing to read; `GET /api/threads/:id` still finds it). Newest activity first.
 */
export async function loadThreads(space: SpaceRef): Promise<ThreadDto[]> {
  const items = (await listThreads(space, { limit: 500, includeArchived: true })).filter((i) =>
    i.agent?.deletedAt ? i.thread.lastMessageAt !== null : !i.thread.archivedAt,
  );
  return mapThreadItems(space, items, true);
}

/**
 * An agent's other chats ranked by the owner's last message, newest first; a chat never written
 * in after those, newest created first. They take the places the agent's other chats held, so the
 * rest of the list keeps its order.
 */
function byOwnerMessage(items: ThreadListItem[], owners: Map<string, Date>): ThreadListItem[] {
  const other = (i: ThreadListItem) =>
    i.thread.kind === "agent" && !i.thread.isDefault && i.thread.agentId !== null;
  const rank = (a: ThreadListItem, b: ThreadListItem) => {
    const x = owners.get(a.thread.id)?.getTime();
    const y = owners.get(b.thread.id)?.getTime();
    if (x !== undefined && y !== undefined && x !== y) return y - x;
    if (x !== undefined && y === undefined) return -1;
    if (x === undefined && y !== undefined) return 1;
    return b.thread.createdAt.getTime() - a.thread.createdAt.getTime() || (a.thread.id < b.thread.id ? 1 : -1);
  };
  const sorted = new Map<string, ThreadListItem[]>();
  for (const i of items) if (other(i)) sorted.set(i.thread.agentId!, [...(sorted.get(i.thread.agentId!) ?? []), i]);
  for (const list of sorted.values()) list.sort(rank);
  return items.map((i) => (other(i) ? sorted.get(i.thread.agentId!)!.shift()! : i));
}

/** One agent's chats as DTOs, in the order given. */
export async function loadAgentThreads(
  space: SpaceRef,
  agent: { id: string; name: string; slug: string; avatarSeed: string | null; deletedAt: Date | null },
  threads: Thread[],
): Promise<ThreadDto[]> {
  return mapThreadItems(
    space,
    threads.map((thread) => ({ thread, agent, automation: null })),
  );
}

async function mapThreadItems(
  space: SpaceRef,
  listed: ThreadListItem[],
  ownerOrder = false,
): Promise<ThreadDto[]> {
  const workspaces = new Map((await listWorkspaces(space, { includeArchived: true })).map((w) => [w.id, w]));
  const agents = new Map((await listAgents(space, { includeDeleted: true })).map((a) => [a.id, a]));
  const extras = await listAllAgentWorkspaceIds(space);
  const sessionIds = listed.map((i) => i.thread.currentSessionId).filter((v): v is string => v !== null);
  const segments = new Map((await getSessionsByIds(space, sessionIds)).map((s) => [s.id, s]));
  const owners = await lastOwnerMessageTimes(space, listed.map((i) => i.thread.id));
  const items = ownerOrder ? byOwnerMessage(listed, owners) : listed;
  const clears = await lastClearTimes(space, items.map((i) => i.thread.id));
  const leads = await listLeadsWithOpenChildren(space, items.map((i) => i.thread.id));
  const out: ThreadDto[] = [];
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
        clearedAt: clears.get(i.thread.id) ?? null,
        openChildren: leads.has(i.thread.id),
        ...(await chatFacts(space, i.thread)),
      }),
    );
  }
  return out;
}

export async function loadThread(space: SpaceRef, thread: Thread): Promise<ThreadDto> {
  const segment = await getCurrentSegment(space, thread.id);
  const agent = thread.agentId ? await getAgent(space, thread.agentId) : null;
  const workspaces = new Map<string, Workspace>();
  const wsId = segment ? segment.workspaceId : (agent?.defaultWorkspaceId ?? null);
  const extraWorkspaceIds = agent ? await listAgentWorkspaceIds(space, agent.id) : [];
  for (const id of [wsId, ...extraWorkspaceIds]) {
    if (!id) continue;
    const w = await getWorkspace(space, id);
    if (w) workspaces.set(w.id, w);
  }
  let title = agent?.name ?? thread.title;
  if (thread.automationId) {
    title = (await getAutomation(space, thread.automationId))?.name ?? title;
  }
  const owners = await lastOwnerMessageTimes(space, [thread.id]);
  return threadDto({
    thread,
    agentDeleted: Boolean(agent?.deletedAt),
    title,
    segment,
    defaultWorkspaceId: agent?.defaultWorkspaceId ?? null,
    extraWorkspaceIds,
    workspaces,
    lastOwnerMessageAt: owners.get(thread.id) ?? null,
    clearedAt: (await lastClearTimes(space, [thread.id])).get(thread.id) ?? null,
    openChildren: (await listLeadsWithOpenChildren(space, [thread.id])).has(thread.id),
    ...(await chatFacts(space, thread)),
  });
}

/** The session as the DTO: its workspace, active run and whether an approval waits. */
export async function loadSessionDto(
  space: SpaceRef,
  session: Session,
  pendingSessionIds: Set<string>,
): Promise<SessionDto> {
  const workspace = session.workspaceId ? await getWorkspace(space, session.workspaceId) : null;
  const activeRun = await getActiveRun(space, session.id);
  const folders = [];
  for (const row of await listSessionWorkspaces(space, session.id)) {
    const w = await getWorkspace(space, row.workspaceId);
    folders.push({ row, name: w?.name ?? "" });
  }
  return sessionDto(session, { workspace, activeRun, waiting: pendingSessionIds.has(session.id), folders });
}

export async function pendingSessions(engine: Engine, space: SpaceRef): Promise<Set<string>> {
  const pending = await engine.approvals.list(space, { status: "pending", limit: 500 });
  return new Set(pending.map((a) => a.sessionId).filter((v): v is string => typeof v === "string"));
}

/** Internal diagnostics stay in the run log, off the screen. */
export function isVisibleEvent(e: { type: string; code?: unknown }): boolean {
  if ((INTERNAL_EVENT_TYPES as readonly string[]).includes(e.type)) return false;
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
  space: SpaceRef,
  engine: Engine,
  session: Session,
): Promise<SessionDetail> {
  const pending = await pendingSessions(engine, space);
  const url = attachmentUrlFor(space, session.threadId);
  const msgs = (await listSessionMessages(space, session.id)).filter((m) => m.status !== "cancelled");
  const runs = (await listSessionRuns(space, session.id)).map(runDto);
  const active = await getActiveRun(space, session.id);
  return {
    session: await loadSessionDto(space, session, pending),
    messages: msgs.filter((m) => (m.card as { kind?: string } | null)?.kind !== "compaction").map((m) => messageDto(m, url)),
    runs,
    events: await finishedEvents(engine, space, runs),
    activeRun: active ? runDto(active) : null,
  };
}

const DIVIDER: Record<string, Exclude<ThreadDividerReason, "handover"> | undefined> = {
  new: "new",
  compact: "compact",
  workspace_changed: "workspace-changed",
};

/** A context size a divider may show: a report of 0 (a refused turn, a quota notice) is no count. */
const counted = (n: number | null | undefined): number | null => (n != null && n > 0 ? n : null);

/** One page of a thread's scroll (`GET /threads/:id/messages`). */

export async function loadTranscript(
  space: SpaceRef,
  engine: Engine,
  thread: Thread,
  page: { before?: string; limit: number },
): Promise<ThreadTranscript> {
  const before = page.before === undefined ? undefined : Number(page.before);
  const newest = before === undefined;
  const p = await pageThread(space, thread.id, {
    ...(before !== undefined && Number.isFinite(before) ? { before } : {}),
    limit: page.limit,
  });
  const url = attachmentUrlFor(space, thread.id);
  const segmentOf = new Map(p.segments.map((s) => [s.id, s]));
  const items: ThreadItem[] = [];
  const runs: RunDto[] = [];
  let lastSegment: number | null = null;
  const dividerOf = async (seg: Session): Promise<ThreadItem | null> => {
    const plain = DIVIDER[seg.startedReason ?? ""];
    if (!plain) return null;
    const segmentIndex = seg.segmentIndex ?? 0;
    const prev = seg.threadId && segmentIndex > 0 ? await getSegment(space, seg.threadId, segmentIndex - 1) : null;
    // A switch of harness, model or start folder that carried a note over: the chat goes on. The
    // divider names only what moved; a note with nothing moved (a new target that kept the work on
    // the old branch) is the plain divider, not a switch.
    if (plain !== "compact" && seg.summary) {
      const programMoved = !prev || prev.harness !== seg.harness || prev.model !== seg.model;
      const folderMoved = prev ? prev.workspaceId !== seg.workspaceId : plain === "workspace-changed";
      const moved = folderMoved && seg.workspaceId ? await getWorkspace(space, seg.workspaceId) : null;
      const handover = {
        harness: programMoved ? seg.harness : null,
        model: programMoved ? seg.model : null,
        workspaceName: moved?.name ?? null,
      };
      if (programMoved || moved)
        return { kind: "divider", id: `divider-${seg.id}`, at: iso(seg.createdAt), segmentIndex, reason: "handover", handover };
    }
    const reason: ThreadDividerReason = plain;
    const base = { kind: "divider" as const, id: `divider-${seg.id}`, at: iso(seg.createdAt), segmentIndex, reason };
    if (reason !== "compact") return base;
    // A segment with no card is a pre-card compaction: the numbers come from the runs around it,
    // and stay null where the harness never reported them.
    return {
      ...base,
      compaction: {
        tokensBefore: counted(prev ? await lastContextTokens(space, prev.id) : null),
        tokensAfter: counted(await firstContextTokens(space, seg.id)),
      },
    };
  };
  for (const it of p.items) {
    const seg = segmentOf.get(it.sessionId);
    const segmentIndex = seg?.segmentIndex ?? 0;
    const cardHere = it.kind === "message" ? compactionCardSchema.safeParse(it.message.card) : null;
    // A compaction that has its card gets the divider from the card, not a second one from the boundary.
    if (lastSegment !== null && segmentIndex !== lastSegment && seg && !(cardHere?.success && seg.startedReason === "compact")) {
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
    if (card?.kind === "compaction") {
      // A silent record, never a message: the divider it draws carries the numbers.
      if (cardHere?.success) {
        const c = cardHere.data;
        const reported = counted(c.tokensAfter);
        const tokensAfter =
          reported ??
          counted(
            c.path === "native"
              ? await firstContextTokensAfter(space, m.sessionId, it.seq)
              : await firstContextTokens(space, m.sessionId),
          );
        items.push({
          kind: "divider",
          id: m.id,
          at: iso(m.createdAt),
          segmentIndex,
          reason: "compact",
          compaction: {
            tokensBefore: counted(c.tokensBefore),
            tokensAfter,
            // The estimate is the card's: a count read from the next run is exact.
            ...(reported !== null && c.tokensAfterEstimated ? { tokensAfterEstimated: true } : {}),
            path: c.path,
            trigger: c.trigger,
            ...(c.summarySource ? { summarySource: c.summarySource } : {}),
            ...(c.fallbackNotice ? { fallbackNotice: c.fallbackNotice } : {}),
          },
        });
      }
      continue;
    }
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
    if (card?.kind === "call") {
      // A voice call that ended (`call-write-up.ts`): a card of its own when it parses.
      const call = callCardOf(m.card);
      if (call) {
        items.push({
          kind: "call",
          id: m.id,
          at: iso(m.createdAt),
          segmentIndex,
          agentId: m.authorRef ?? thread.agentId ?? "",
          text: m.text,
          card: call,
          gone: !(await getSession(space, call.callSessionId)),
        });
        continue;
      }
    }
    if (card?.kind === "automation_run" && card.automationRunId) {
      const run = await getAutomationRun(space, card.automationRunId);
      if (run) {
        const nodes = await listNodeRuns(space, run.id);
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
    const current = await getCurrentSegment(space, thread.id);
    const pending = await engine.approvals.list(space, { status: "pending", threadId: thread.id });
    approvals = pending.map(approvalDto);
    // A segment nothing was said in yet still shows where it began (a compaction, at once).
    if (current && lastSegment !== null && (current.segmentIndex ?? 0) !== lastSegment) {
      const divider = await dividerOf(current);
      if (divider) items.push(divider);
    }
    if (current) {
      const active = await getActiveRun(space, current.id);
      activeRun = active ? runDto(active) : null;
      session = await loadSessionDto(space, current, new Set(pending.map((a) => a.sessionId ?? "")));
    }
  }
  const fresh = (await getThread(space, thread.id)) ?? thread;
  return {
    thread: await loadThread(space, fresh),
    items,
    runs,
    events: await finishedEvents(engine, space, runs),
    prevCursor: p.nextBefore === null ? null : String(p.nextBefore),
    activeRun,
    session,
    approvals,
  };
}

/** An agent with its grants, as the wire carries it; null when it is missing or deleted. */
export async function loadAgentDto(space: SpaceRef, id: string, market: Market): Promise<AgentDto | null> {
  const g = await getAgentWithGrants(space, id);
  if (!g || g.agent.deletedAt) return null;
  return agentDto(g.agent, g, { updateAvailable: market.updateAvailable("agent", g.agent) });
}

export { getSession };
