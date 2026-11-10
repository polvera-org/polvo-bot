import {
  isTerminalRunState,
  threadResetInput,
  type RunEvent,
  type ThreadDto,
  type ThreadItem,
  type ThreadPreview,
  type ThreadState,
  type ThreadTranscript,
} from "@polvo/shared";

import { conflict, notFound, parse, route, type MockContext } from "../http";
import {
  strip,
  T,
  type AgentRow,
  type AutomationRow,
  type AutomationRunRow,
  type EventRow,
  type MessageRow,
  type RunRow,
  type SessionRow,
  type ThreadRow,
} from "../types";
import { activeRun, newSession, sendPrompt } from "./chat";
import { inSpace } from "./util";

/**
 * Threads: the one conversation with each agent, and the place each routine posts its runs.
 *
 * A thread row only stores what cannot be derived (the current segment, what is hidden by
 * `/clear`, when the owner last looked, dividers). The last line, the unread count and the state
 * are worked out from sessions, runs and events on every read, so they are never stale.
 */

/**
 * Every agent has a thread, and so does every automation that is switched on. Rows are created
 * the first time the list is read after an agent or automation appears, and dropped with it, so
 * the agents and automations domains never need to know threads exist.
 */
export function ensureThreads(ctx: MockContext): ThreadRow[] {
  const spaceId = ctx.space();
  const table = ctx.db.table<ThreadRow>(T.threads);
  const agents = new Map(inSpace<AgentRow>(ctx, T.agents).map((a) => [a.id, a]));
  const automations = new Map(inSpace<AutomationRow>(ctx, T.automations).map((a) => [a.id, a]));
  table.removeWhere(
    (t) =>
      t.spaceId === spaceId &&
      (t.kind === "agent" ? !agents.has(t.agentId ?? "") : !automations.has(t.automationId ?? "")),
  );
  const rows = table.where((t) => t.spaceId === spaceId);
  const blank = (kind: ThreadRow["kind"], createdAt: string) => ({
    id: ctx.uuid(),
    spaceId,
    kind,
    currentSessionId: null,
    segmentIndex: 0,
    visibleFrom: 0,
    readAt: ctx.now(),
    marks: [],
    createdAt,
  });
  for (const agent of agents.values()) {
    if (rows.some((t) => t.agentId === agent.id)) continue;
    rows.push(
      table.insert({ ...blank("agent", agent.createdAt), agentId: agent.id, automationId: null }),
    );
  }
  for (const automation of automations.values()) {
    if (!automation.enabled || rows.some((t) => t.automationId === automation.id)) continue;
    rows.push(
      table.insert({
        ...blank("routine", automation.createdAt),
        agentId: null,
        automationId: automation.id,
      }),
    );
  }
  return rows;
}

function threadOf(ctx: MockContext): ThreadRow {
  const row = ensureThreads(ctx).find((t) => t.id === ctx.params.id);
  if (!row) throw notFound("Thread");
  return row;
}

/** Sessions of the thread the owner can still see, oldest segment first. */
function visibleSessions(ctx: MockContext, row: ThreadRow): SessionRow[] {
  return ctx.db
    .table<SessionRow>(T.sessions)
    .where((s) => s.threadId === row.id && s.segmentIndex >= row.visibleFrom)
    .sort((a, b) => a.segmentIndex - b.segmentIndex);
}

/** Markdown and line breaks out, so a preview is one plain line. */
export function oneLine(text: string, max = 140): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_#>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

/** The last thing the agent said in a run: the text of its final message. */
function lastText(events: RunEvent[]): string {
  let id: string | null = null;
  let text = "";
  for (const e of events) {
    if (e.type !== "text.delta") continue;
    if (e.messageId !== id) {
      id = e.messageId;
      text = "";
    }
    text += e.text;
  }
  return text;
}

const STATE: Record<SessionRow["status"], ThreadState> = {
  idle: "idle",
  archived: "idle",
  running: "working",
  awaiting_approval: "waiting_approval",
  error: "error",
};

const runsOfRoutine = (ctx: MockContext, automationId: string) =>
  ctx.db
    .table<AutomationRunRow>(T.automationRuns)
    .where((r) => r.automationId === automationId)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));

/** One line for a routine run: what the last node that said something said. */
export function runSummary(run: AutomationRunRow): string | null {
  const failed = run.nodes.find((n) => n.error);
  if (failed?.error) return failed.error;
  return [...run.nodes].reverse().find((n) => n.summary)?.summary ?? null;
}

function routineDto(ctx: MockContext, row: ThreadRow, automation: AutomationRow): ThreadDto {
  const runs = runsOfRoutine(ctx, automation.id);
  const last = runs[runs.length - 1];
  const at = (r: AutomationRunRow) => r.finishedAt ?? r.startedAt;
  const busy = runs.some((r) => r.status === "running" || r.status === "queued");
  const agentIds = automation.nodes
    .map((n) => n.config.agentId)
    .filter((v): v is string => typeof v === "string");
  const lastMessage: ThreadPreview | null = last
    ? {
        text:
          last.status === "failed"
            ? `Didn't finish: ${runSummary(last) ?? "something went wrong"}`
            : (runSummary(last) ?? "Ran"),
        at: at(last),
        from: "routine",
      }
    : null;
  return {
    id: row.id,
    kind: "routine",
    agentId: agentIds[0] ?? null,
    automationId: automation.id,
    title: automation.name,
    lastMessage,
    unreadCount: runs.filter((r) => r.finishedAt !== null && at(r) > row.readAt).length,
    state: busy ? "working" : last?.status === "failed" ? "error" : "idle",
    segment: {
      index: 0,
      sessionId: null,
      harness: null,
      model: null,
      pickedBy: null,
      workspaceId: null,
      branch: null,
    },
    createdAt: row.createdAt,
    updatedAt: lastMessage?.at ?? row.createdAt,
  };
}

function agentDto(ctx: MockContext, row: ThreadRow, agent: AgentRow): ThreadDto {
  const sessions = visibleSessions(ctx, row);
  const ids = new Set(sessions.map((s) => s.id));
  const current = row.currentSessionId
    ? ctx.db.table<SessionRow>(T.sessions).get(row.currentSessionId)
    : undefined;
  const runs = ctx.db.table<RunRow>(T.runs).where((r) => ids.has(r.sessionId));
  const lastPrompt = ctx.db
    .table<MessageRow>(T.messages)
    .where((m) => ids.has(m.sessionId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .pop();

  let lastMessage: ThreadPreview | null = null;
  if (lastPrompt) {
    lastMessage = { text: oneLine(lastPrompt.text), at: lastPrompt.createdAt, from: "owner" };
    const run = runs.find((r) => r.id === lastPrompt.runId);
    if (run && isTerminalRunState(run.status)) {
      const events = ctx.db
        .table<EventRow>(T.events)
        .where((e) => e.event.runId === run.id)
        .map((e) => e.event)
        .sort((a, b) => a.seq - b.seq);
      const said =
        run.status === "failed"
          ? "Couldn't finish that."
          : run.status === "canceled"
            ? "Stopped."
            : oneLine(lastText(events));
      if (said)
        lastMessage = { text: said, at: run.finishedAt ?? lastPrompt.createdAt, from: "agent" };
    }
  }
  // A run that is queued counts as working already, before its session says so.
  const active = current
    ? runs.find((r) => r.sessionId === current.id && !isTerminalRunState(r.status))
    : undefined;
  const state: ThreadState = active
    ? active.status === "awaiting_approval"
      ? "waiting_approval"
      : "working"
    : current
      ? STATE[current.status] === "error"
        ? "error"
        : "idle"
      : "idle";
  const busyAt = state === "idle" ? null : (current?.updatedAt ?? null);
  const updatedAt = [lastMessage?.at, busyAt, row.createdAt]
    .filter((v): v is string => typeof v === "string")
    .sort()
    .pop();

  return {
    id: row.id,
    kind: "agent",
    agentId: agent.id,
    automationId: null,
    title: agent.name,
    lastMessage,
    unreadCount: runs.filter(
      (r) =>
        isTerminalRunState(r.status) &&
        r.status !== "canceled" &&
        (r.finishedAt ?? "") > row.readAt,
    ).length,
    state,
    segment: current
      ? {
          index: row.segmentIndex,
          sessionId: current.id,
          harness: current.harness,
          model: current.model,
          pickedBy: current.pickedBy,
          workspaceId: current.workspaceId,
          branch: current.branch,
        }
      : {
          index: row.segmentIndex,
          sessionId: null,
          harness: agent.harness,
          model: agent.model,
          pickedBy: agent.harness ? "owner" : null,
          workspaceId: agent.defaultWorkspaceId,
          branch: null,
        },
    createdAt: row.createdAt,
    updatedAt: updatedAt ?? row.createdAt,
  };
}

function toDto(ctx: MockContext, row: ThreadRow): ThreadDto | null {
  if (row.kind === "routine") {
    const automation = ctx.db.table<AutomationRow>(T.automations).get(row.automationId ?? "");
    return automation ? routineDto(ctx, row, automation) : null;
  }
  const agent = ctx.db.table<AgentRow>(T.agents).get(row.agentId ?? "");
  return agent ? agentDto(ctx, row, agent) : null;
}

function dtoOf(ctx: MockContext, row: ThreadRow): ThreadDto {
  const dto = toDto(ctx, row);
  if (!dto) throw notFound("Thread");
  return dto;
}

function transcript(ctx: MockContext, row: ThreadRow): ThreadTranscript {
  const thread = dtoOf(ctx, row);
  if (row.kind === "routine") {
    const items: ThreadItem[] = runsOfRoutine(ctx, row.automationId ?? "").map((run) => ({
      kind: "routine_run",
      id: run.id,
      at: run.startedAt,
      segmentIndex: 0,
      run: strip(run),
      summary: runSummary(run),
    }));
    return { thread, items, runs: [], events: [], activeRun: null, session: null };
  }

  const sessions = visibleSessions(ctx, row);
  const segmentOf = new Map(sessions.map((s) => [s.id, s.segmentIndex]));
  const runs = ctx.db
    .table<RunRow>(T.runs)
    .where((r) => segmentOf.has(r.sessionId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const active = runs.find((r) => !isTerminalRunState(r.status)) ?? null;
  const finished = new Set(runs.filter((r) => r !== active).map((r) => r.id));
  const events = ctx.db
    .table<EventRow>(T.events)
    .where((e) => finished.has(e.event.runId))
    .map((e) => e.event)
    .sort((a, b) => (a.runId === b.runId ? a.seq - b.seq : 0));

  const items: ThreadItem[] = ctx.db
    .table<MessageRow>(T.messages)
    .where((m) => segmentOf.has(m.sessionId))
    .map((m) => ({
      kind: "message" as const,
      id: m.id,
      at: m.createdAt,
      segmentIndex: segmentOf.get(m.sessionId) ?? 0,
      message: strip(m),
    }));
  for (const mark of row.marks) {
    // A "new conversation" line above the first visible segment would divide nothing.
    const shown =
      mark.reason === "new"
        ? mark.segmentIndex > row.visibleFrom
        : mark.segmentIndex >= row.visibleFrom;
    if (shown) items.push({ kind: "divider", ...mark });
  }
  // A divider that shares its timestamp with a message opens the segment, so it goes first.
  const rank = (i: ThreadItem) => (i.kind === "divider" ? 0 : 1);
  items.sort((a, b) => a.at.localeCompare(b.at) || rank(a) - rank(b));

  const current = sessions.find((s) => s.id === row.currentSessionId);
  return {
    thread,
    items,
    runs: runs.map(strip),
    events,
    activeRun: active ? strip(active) : null,
    session: current ? strip(current) : null,
  };
}

/** Newest activity first; a thread nobody wrote in sorts by when it was created. */
const byActivity = (a: ThreadDto, b: ThreadDto) => b.updatedAt.localeCompare(a.updatedAt);

export const routes = [
  route("GET", "/threads", (ctx) => ({
    items: ensureThreads(ctx)
      .map((row) => toDto(ctx, row))
      .filter((t): t is ThreadDto => t !== null)
      .sort(byActivity),
  })),

  route("GET", "/threads/:id", (ctx) => dtoOf(ctx, threadOf(ctx))),

  route("GET", "/threads/:id/messages", (ctx) => transcript(ctx, threadOf(ctx))),

  route(
    "POST",
    "/threads/:id/messages",
    (ctx) => {
      const row = threadOf(ctx);
      if (row.kind !== "agent") throw conflict("A routine thread only shows its runs");
      const agent = ctx.db.table<AgentRow>(T.agents).get(row.agentId ?? "");
      if (!agent) throw notFound("Agent");
      let session = row.currentSessionId
        ? ctx.db.table<SessionRow>(T.sessions).get(row.currentSessionId)
        : undefined;
      // The first prompt of a segment opens its session; the router pins harness and model then.
      session ??= newSession(ctx, {
        agent,
        workspaceId: agent.defaultWorkspaceId,
        threadId: row.id,
        segmentIndex: row.segmentIndex,
      });
      ctx.db.table<ThreadRow>(T.threads).update(row.id, { currentSessionId: session.id });
      return sendPrompt(ctx, session, ctx.body);
    },
    201,
  ),

  /**
   * `/new` and `/clear`: end the current segment and start a fresh one with no carried context.
   * `new` keeps the earlier messages above a divider; `clear` also hides them. Refused while a
   * run is going, and while the old segment still has uncommitted changes.
   */
  route("POST", "/threads/:id/reset", (ctx) => {
    const row = threadOf(ctx);
    if (row.kind !== "agent") throw conflict("A routine thread can't be reset");
    const { mode } = parse(threadResetInput, ctx.body);
    const current = row.currentSessionId
      ? ctx.db.table<SessionRow>(T.sessions).get(row.currentSessionId)
      : undefined;
    if (current && activeRun(ctx, current.id))
      throw conflict("The agent is still working. Stop it or wait, then try again.");
    if (current?.changes === "uncommitted")
      throw conflict("There are changes that are not saved yet. Commit or discard them first.");
    // Nothing was said in this segment yet: there is nothing to end.
    const next = current ? row.segmentIndex + 1 : row.segmentIndex;
    const marks =
      current && mode === "new"
        ? [
            ...row.marks,
            { id: ctx.uuid(), at: ctx.now(), segmentIndex: next, reason: "new" as const },
          ]
        : row.marks;
    const updated = ctx.db.table<ThreadRow>(T.threads).update(row.id, {
      currentSessionId: null,
      segmentIndex: next,
      visibleFrom: mode === "clear" ? next : row.visibleFrom,
      marks,
      readAt: ctx.now(),
    });
    return dtoOf(ctx, updated ?? row);
  }),

  /** The owner opened the thread: nothing in it is unread any more. */
  route("POST", "/threads/:id/read", (ctx) => {
    const row = threadOf(ctx);
    const updated = ctx.db.table<ThreadRow>(T.threads).update(row.id, { readAt: ctx.now() });
    return dtoOf(ctx, updated ?? row);
  }),
];
