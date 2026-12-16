import {
  agentThreadsQuery,
  attachmentCreateInput,
  threadCreateInput,
  type AgentThreadsPage,
  isTerminalRunState,
  MAIN_AGENT_REF,
  MAX_ATTACHMENT_BYTES,
  threadPageQuery,
  threadResetInput,
  threadSettingsInput,
  type AttachmentDto,
  type RunEvent,
  type SegmentReason,
  type ThreadDto,
  type ThreadItem,
  type ThreadPreview,
  type ThreadState,
  type ThreadTranscript,
  type ThreadWorkspaceDto,
  type UnsavedWorkDetails,
  type WorkDecision,
  type WorkspaceFolderPick,
  MAX_PICKED_FOLDERS,
} from "@polvo/shared";

import { attachmentPreviewOf, detectMediaType, safeAttachmentName } from "@polvo/base";

import { conflict, HttpError, invalid, notFound, parse, route, type MockContext } from "../http";
import { APPROVALS, type ApprovalRow } from "../player";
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
  type WorkspaceRow,
} from "../types";
import { callItemsOf, carryMockCalls } from "./calls";
import {
  activeRun,
  ATTACHMENTS,
  ensureApprovals,
  installQueue,
  moveQueue,
  newSession,
  sendPrompt,
  type AttachmentRow,
} from "./chat";
import { childOfThread, notesOf, openChildren } from "./orchestration";
import { enabledPlugins } from "./plugins";
import { behindOf, isPlainFolder, mainAgentIdOf } from "./settings";
import { getInSpace, inSpace } from "./util";

/**
 * Threads: the one conversation with each agent, and the place each routine posts its runs.
 *
 * A thread row only stores what cannot be derived (the current segment, what is hidden by
 * `/clear`, when the owner last looked, dividers). The last line, the unread count and the state
 * are worked out from sessions, runs and events on every read, so they are never stale.
 */

/**
 * What only the mock keeps on a thread, next to the shared row: when `/clear` hid the history,
 * and what the owner chose for the segment that has not started yet.
 */
export type ThreadRowX = ThreadRow & {
  clearedAt?: string | null;
  next?: {
    reason?: SegmentReason;
    harness?: string;
    model?: string;
    /** `undefined`: the agent's default. */
    workspaceId?: string | null;
  } | null;
  /**
   * The composer's pick (`PATCH` with `folders`, or a program with no model: Auto). What the real
   * API keeps on the segment (`session_folders`, `sessions.base_branch`); the mock keeps it here.
   */
  pick?: { folders?: WorkspaceFolderPick[]; auto?: boolean };
};

/**
 * Every agent has a thread, and so does every automation that is switched on. Rows are created
 * the first time the list is read after an agent or automation appears, and dropped with it, so
 * the agents and automations domains never need to know threads exist.
 */
export function ensureThreads(ctx: MockContext): ThreadRowX[] {
  installQueue(ctx);
  ensureApprovals(ctx);
  const spaceId = ctx.space();
  const table = ctx.db.table<ThreadRowX>(T.threads);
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
    if (rows.some((t) => t.agentId === agent.id && isDefaultChat(t))) continue;
    rows.push(
      table.insert({
        ...blank("agent", agent.createdAt),
        agentId: agent.id,
        automationId: null,
        isDefault: true,
      }),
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

/** Rows saved before many chats per agent were an agent's one chat: its default. */
export const isDefaultChat = (t: ThreadRow): boolean => t.kind === "agent" && t.isDefault !== false;

function threadOf(ctx: MockContext): ThreadRowX {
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
    .replace(/\|/g, " ")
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

const NO_SEGMENT: ThreadDto["segment"] = {
  index: 0,
  sessionId: null,
  harness: null,
  model: null,
  pickedBy: null,
  workspaceId: null,
  workspaceName: null,
  branch: null,
};

function routineDto(ctx: MockContext, row: ThreadRowX, automation: AutomationRow): ThreadDto {
  const runs = runsOfRoutine(ctx, automation.id);
  const last = runs[runs.length - 1];
  const at = (r: AutomationRunRow) => r.finishedAt ?? r.startedAt;
  const busy = runs.some((r) => r.status === "running" || r.status === "queued");
  // A step that asks the main agent by reference names the space's main agent now (none: no one).
  const agentIds = automation.nodes
    .map((n) => n.config.agentId)
    .map((v) => (v === MAIN_AGENT_REF ? mainAgentIdOf(ctx) : v))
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
    segment: NO_SEGMENT,
    clearedAt: null,
    createdAt: row.createdAt,
    updatedAt: lastMessage?.at ?? row.createdAt,
  };
}

const workspaceName = (ctx: MockContext, id: string | null) =>
  id ? (ctx.db.table<WorkspaceRow>(T.workspaces).get(id)?.name ?? null) : null;

/** The agent's other folders besides `current` (the segment's default), as the real API lists them. */
function extraFoldersOf(ctx: MockContext, agent: AgentRow, current: string | null) {
  const out = (agent.workspaceIds ?? [])
    .filter((id) => id !== current && id !== agent.defaultWorkspaceId)
    .flatMap((id) => {
      const name = workspaceName(ctx, id);
      return name ? [{ workspaceId: id, name }] : [];
    });
  return out.length > 0 ? { extraFolders: out } : {};
}

/** Where the next segment will work, and what it will think with, before its first prompt. */
function upcoming(row: ThreadRowX, agent: AgentRow) {
  const next = row.next ?? {};
  return {
    harness: next.harness ?? agent.harness,
    model: next.model ?? agent.model,
    workspaceId: next.workspaceId === undefined ? agent.defaultWorkspaceId : next.workspaceId,
    pickedBy: next.harness ? ("owner" as const) : agent.harness ? ("owner" as const) : null,
  };
}

function agentDto(ctx: MockContext, row: ThreadRowX, agent: AgentRow): ThreadDto {
  const sessions = visibleSessions(ctx, row);
  const ids = new Set(sessions.map((s) => s.id));
  const current = row.currentSessionId
    ? ctx.db.table<SessionRow>(T.sessions).get(row.currentSessionId)
    : undefined;
  const runs = ctx.db.table<RunRow>(T.runs).where((r) => ids.has(r.sessionId));
  const lastPrompt = ctx.db
    .table<MessageRow>(T.messages)
    .where((m) => ids.has(m.sessionId) && m.status === "sent")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .pop();

  let lastMessage: ThreadPreview | null = null;
  if (lastPrompt) {
    lastMessage = {
      text: oneLine(lastPrompt.text) || "A picture",
      at: lastPrompt.createdAt,
      from: "owner",
    };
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
          : run.status === "cancelled"
            ? "Stopped."
            : run.status === "capped"
              ? "Paused at the spending limit."
              : oneLine(lastText(events));
      if (said)
        lastMessage = { text: said, at: run.finishedAt ?? lastPrompt.createdAt, from: "agent" };
    }
  }
  // A run that is queued counts as working already, before its session says so.
  const active = current
    ? runs.find((r) => r.sessionId === current.id && !isTerminalRunState(r.status))
    : undefined;
  const waiting =
    active !== undefined &&
    ctx.db
      .table<ApprovalRow>(APPROVALS)
      .find((a) => a.runId === active.id && a.status === "pending") !== undefined;
  const state: ThreadState = active
    ? waiting
      ? "waiting_approval"
      : "working"
    : current?.status === "error"
      ? "error"
      : "idle";
  const busyAt = state === "idle" ? null : (current?.updatedAt ?? null);
  const updatedAt = [lastMessage?.at, busyAt, row.createdAt]
    .filter((v): v is string => typeof v === "string")
    .sort()
    .pop();
  const ahead = upcoming(row, agent);

  return {
    id: row.id,
    kind: "agent",
    agentId: agent.id,
    automationId: null,
    title: isDefaultChat(row) ? agent.name : row.title?.trim() || "New chat",
    lastMessage,
    unreadCount: runs.filter(
      (r) =>
        isTerminalRunState(r.status) &&
        r.status !== "cancelled" &&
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
          workspaceName: workspaceName(ctx, current.workspaceId),
          branch: current.branch,
          ...extraFoldersOf(ctx, agent, current.workspaceId),
        }
      : {
          index: row.segmentIndex,
          sessionId: null,
          harness: ahead.harness,
          model: ahead.model,
          pickedBy: ahead.pickedBy,
          workspaceId: ahead.workspaceId,
          workspaceName: workspaceName(ctx, ahead.workspaceId),
          branch: null,
          ...extraFoldersOf(ctx, agent, ahead.workspaceId),
        },
    clearedAt: row.clearedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: updatedAt ?? row.createdAt,
    ...manyChats(ctx, row),
  };
}

/** When the owner last wrote in a chat, as the API's `lastOwnerAt`; null if never. */
function lastOwnerAt(ctx: MockContext, threadId: string): string | null {
  const sessions = new Set(
    ctx.db
      .table<SessionRow>(T.sessions)
      .where((s) => s.threadId === threadId)
      .map((s) => s.id),
  );
  let at: string | null = null;
  for (const m of ctx.db.table<MessageRow>(T.messages).where((m) => m.status === "sent"))
    if (sessions.has(m.sessionId) && m.createdAt > (at ?? "")) at = m.createdAt;
  return at;
}

/** The fields of many chats per agent: where the chat came from, its child, its siblings. */
function manyChats(ctx: MockContext, row: ThreadRowX) {
  const isDefault = isDefaultChat(row);
  return {
    isDefault,
    lastOwnerAt: lastOwnerAt(ctx, row.id),
    origin: row.origin ?? "owner",
    parentThreadId: row.parentThreadId ?? null,
    archived: row.archived === true,
    child: row.origin === "child" ? childOfThread(ctx, row.id) : null,
    // As the server: a live agent's lead chat cannot go while its children are open.
    canDelete:
      !isDefault &&
      row.origin !== "child" &&
      !row.parentThreadId &&
      !row.protectedBy &&
      openChildren(ctx, row.id).length === 0,
    otherChats: isDefault
      ? ctx.db
          .table<ThreadRowX>(T.threads)
          .where(
            (t) =>
              t.agentId === row.agentId &&
              t.kind === "agent" &&
              !isDefaultChat(t) &&
              t.archived !== true &&
              t.origin !== "child",
          ).length
      : 0,
  };
}

function toDto(ctx: MockContext, row: ThreadRowX): ThreadDto | null {
  if (row.kind === "routine") {
    const automation = ctx.db.table<AutomationRow>(T.automations).get(row.automationId ?? "");
    return automation ? routineDto(ctx, row, automation) : null;
  }
  const agent = ctx.db.table<AgentRow>(T.agents).get(row.agentId ?? "");
  return agent ? agentDto(ctx, row, agent) : null;
}

function dtoOf(ctx: MockContext, row: ThreadRowX): ThreadDto {
  const dto = toDto(ctx, row);
  if (!dto) throw notFound("Thread");
  return dto;
}

/** A divider that shares its timestamp with a message opens the segment, so it sorts first. */
const sortKey = (i: ThreadItem) => `${i.at}~${i.kind === "divider" ? 0 : 1}~${i.id}`;

/** Every item of the thread the owner can see, oldest first. */
function allItems(ctx: MockContext, row: ThreadRowX): ThreadItem[] {
  if (row.kind === "routine") {
    return runsOfRoutine(ctx, row.automationId ?? "").map((run) => ({
      kind: "routine_run",
      id: run.id,
      at: run.startedAt,
      segmentIndex: 0,
      run: strip(run),
      summary: runSummary(run),
    }));
  }
  const segmentOf = new Map(visibleSessions(ctx, row).map((s) => [s.id, s.segmentIndex]));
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
    // A divider above the first visible segment would divide nothing.
    if (mark.segmentIndex > row.visibleFrom) items.push({ kind: "divider", ...mark });
  }
  // News about a lead's children: a host message, drawn as a card of its own.
  for (const n of notesOf(ctx, row.id)) {
    if (n.segmentIndex < row.visibleFrom) continue;
    items.push({
      kind: "child_note",
      id: n.id,
      at: n.at,
      segmentIndex: n.segmentIndex,
      text: n.text,
      note: n.note,
    });
  }
  // Voice calls that ended: the hang-up's card (`calls.ts`).
  for (const c of callItemsOf(ctx, row.id)) {
    if (c.segmentIndex < row.visibleFrom) continue;
    items.push({
      kind: "call",
      id: c.id,
      at: c.at,
      segmentIndex: c.segmentIndex,
      agentId: c.agentId,
      text: c.text,
      card: c.card,
      gone: c.gone,
    });
  }
  return items.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
}

/** One page of the scroll, newest page first; `before` is the `prevCursor` of the page after. */
function transcript(ctx: MockContext, row: ThreadRowX): ThreadTranscript {
  const q = parse(threadPageQuery, Object.fromEntries(ctx.query));
  if (row.kind === "agent" && row.currentSessionId) moveQueue(ctx, row.currentSessionId);
  const thread = dtoOf(ctx, row);
  const all = allItems(ctx, row);
  let end = all.length;
  if (q.before !== undefined) {
    const before = q.before;
    end = all.findIndex((i) => sortKey(i) >= before);
    if (end === -1) end = all.length;
  }
  const start = Math.max(0, end - q.limit);
  const items = all.slice(start, end);
  const first = items[0];
  const prevCursor = start > 0 && first ? sortKey(first) : null;
  const tail = q.before === undefined;

  const runIds = new Set(
    items.flatMap((i) => (i.kind === "message" && i.message.runId ? [i.message.runId] : [])),
  );
  const runs = ctx.db
    .table<RunRow>(T.runs)
    .where((r) => runIds.has(r.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const active = runs.find((r) => !isTerminalRunState(r.status)) ?? null;
  const finished = new Set(runs.filter((r) => r !== active).map((r) => r.id));
  const events = ctx.db
    .table<EventRow>(T.events)
    .where((e) => finished.has(e.event.runId))
    .map((e) => e.event)
    .sort((a, b) => (a.runId === b.runId ? a.seq - b.seq : a.runId.localeCompare(b.runId)));

  const current = row.currentSessionId
    ? ctx.db.table<SessionRow>(T.sessions).get(row.currentSessionId)
    : undefined;
  return {
    thread,
    items,
    runs: runs.map(strip),
    events,
    prevCursor,
    activeRun: tail && active ? strip(active) : null,
    session: tail && current ? strip(current) : null,
    approvals: tail
      ? ctx.db
          .table<ApprovalRow>(APPROVALS)
          .where((a) => a.threadId === row.id && a.status === "pending")
          .map(strip)
      : [],
  };
}

/** Newest activity first; a thread nobody wrote in sorts by when it was created. */
const byActivity = (a: ThreadDto, b: ThreadDto) => b.updatedAt.localeCompare(a.updatedAt);

function currentSession(ctx: MockContext, row: ThreadRowX): SessionRow | undefined {
  return row.currentSessionId
    ? ctx.db.table<SessionRow>(T.sessions).get(row.currentSessionId)
    : undefined;
}

/** What the newest report of a segment says it changed: the numbers the unsaved-work 409 carries. */
function unsavedOf(ctx: MockContext, session: SessionRow): UnsavedWorkDetails {
  const runs = new Set(
    ctx.db
      .table<RunRow>(T.runs)
      .where((r) => r.sessionId === session.id)
      .map((r) => r.id),
  );
  const report = ctx.db
    .table<EventRow>(T.events)
    .where((e) => runs.has(e.event.runId) && e.event.type === "report")
    .map((e) => e.event)
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(-1);
  const r = report?.type === "report" ? report.report : null;
  return {
    reason: "unsaved_work",
    files: r?.files.length ?? 0,
    additions: r?.additions ?? 0,
    deletions: r?.deletions ?? 0,
    appCommits: 0,
    options: ["commit", "discard"],
  };
}

/**
 * Refuse to end a segment that is busy, or that holds work nobody decided about unless the owner
 * answered (`decision`): the same 409s as the real API, with the same `details`.
 */
function requireRest(ctx: MockContext, current: SessionRow | undefined, decision?: WorkDecision) {
  if (current && activeRun(ctx, current.id))
    throw new HttpError("conflict", "The agent is still working. Stop it or wait, then try again.", {
      reason: "busy",
      runId: activeRun(ctx, current.id)?.id,
    });
  if (current?.changes !== "uncommitted") return;
  if (decision === "commit" || decision === "discard") {
    ctx.db.table<SessionRow>(T.sessions).update(current.id, {
      changes: decision === "commit" ? "committed" : "discarded",
      updatedAt: ctx.now(),
    });
    return;
  }
  if (decision === "carry") return;
  throw new HttpError(
    "conflict",
    "This folder has unsaved work. Commit it, discard it, or carry it over.",
    unsavedOf(ctx, current),
  );
}

/** End the current segment. The next one opens with the owner's next message. */
function endSegment(
  ctx: MockContext,
  row: ThreadRowX,
  reason: SegmentReason,
  next: NonNullable<ThreadRowX["next"]> = {},
  /** Another program or start folder after something was said: the chat goes on from a summary. */
  handover?: ThreadRowX["marks"][number]["handover"],
): ThreadRowX {
  const current = currentSession(ctx, row);
  const now = ctx.now();
  // Nothing was said in this segment yet: there is nothing to end.
  const index = current ? row.segmentIndex + 1 : row.segmentIndex;
  const divider = current && reason !== "clear";
  const patch: Partial<ThreadRowX> = {
    currentSessionId: null,
    segmentIndex: index,
    next: { ...(current ? {} : (row.next ?? {})), ...next, reason },
    readAt: now,
    marks: divider
      ? [
          ...row.marks,
          {
            id: ctx.uuid(),
            at: now,
            segmentIndex: index,
            ...(handover
              ? { reason: "handover" as const, handover }
              : {
                  reason:
                    reason === "workspace-changed" || reason === "compact" ? reason : ("new" as const),
                }),
          },
        ]
      : row.marks,
  };
  if (reason === "clear") {
    patch.visibleFrom = index;
    // Only say "earlier messages hidden" when something is.
    if (current || row.visibleFrom < index) patch.clearedAt = now;
  }
  return ctx.db.table<ThreadRowX>(T.threads).update(row.id, patch) ?? row;
}

const MAX_STORED_PICTURE = 400_000;

/** The first bytes a data URL carries, for the type. */
function dataUrlHead(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1, dataUrl.indexOf(",") + 1 + 12_000);
  try {
    return Uint8Array.from(atob(base64.slice(0, base64.length - (base64.length % 4))), (c) =>
      c.charCodeAt(0),
    );
  } catch {
    return new Uint8Array();
  }
}

/** Bytes a base64 data URL carries. */
function dataUrlBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/**
 * The mock keeps pictures in localStorage, which is small. A big one is drawn again at screen
 * size; where there is no canvas (tests) it is kept as it came.
 */
async function shrink(dataUrl: string): Promise<{ url: string; width: number | null; height: number | null }> {
  // Small pictures are stored as they came. Only a large one is decoded, to be scaled down so the
  // demo data still fits in the browser's storage.
  if (
    dataUrl.length <= MAX_STORED_PICTURE ||
    typeof Image === "undefined" ||
    typeof document === "undefined"
  )
    return { url: dataUrl, width: null, height: null };
  const img = new Image();
  const loaded = await new Promise<boolean>((resolve) => {
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    // jsdom never loads images; do not wait for it.
    setTimeout(() => resolve(false), 1500);
    img.src = dataUrl;
  });
  if (!loaded || !img.naturalWidth) return { url: dataUrl, width: null, height: null };
  const { naturalWidth: w, naturalHeight: h } = img;
  const scale = Math.min(1, 1280 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const g = canvas.getContext("2d");
  if (!g) return { url: dataUrl, width: w, height: h };
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { url: canvas.toDataURL("image/jpeg", 0.82), width: canvas.width, height: canvas.height };
}

/** How many other chats per agent the sidebar list carries. */
const SIDEBAR_CHATS = 5;

/** A chat the owner opened (or a channel made): not a default chat, not a child, not archived. */
const isOtherChat = (t: ThreadRowX) =>
  t.kind === "agent" && !isDefaultChat(t) && t.origin !== "child" && t.archived !== true;

/**
 * `<updatedAt>|<id>` of a chat: the agent chat list's cursor. The DTO's `updatedAt` is the real
 * API's `lastActivityAt`, so this is the same `<lastActivityAt ISO>|<id>` the server pages by.
 */
const cursorOf = (t: ThreadDto) => `${t.updatedAt}|${t.id}`;

/** An archived chat stays readable and takes nothing new (409 `archived`), as on the server. */
function liveThread(row: ThreadRowX): void {
  if (row.archived === true)
    throw new HttpError("conflict", "This chat is archived. Unarchive it to write in it.", {
      reason: "archived",
    });
}

export const routes = [
  /**
   * The sidebar: every default chat and routine, and per agent its five newest other chats
   * (not archived, not children) plus any other one that is busy. Newest activity first.
   */
  route("GET", "/threads", (ctx) => {
    const rows = ensureThreads(ctx);
    const dtos = (list: ThreadRowX[]) =>
      list.map((row) => toDto(ctx, row)).filter((t): t is ThreadDto => t !== null);
    const main = dtos(rows.filter((t) => t.kind === "routine" || isDefaultChat(t)));
    // As the API: each agent's five other chats are the ones the owner last wrote in (never
    // written in: after those, newest created first), not the ones with the newest agent reply.
    const sessionIds = new Map<string, string>();
    for (const s of ctx.db.table<SessionRow>(T.sessions).where(() => true)) if (s.threadId) sessionIds.set(s.id, s.threadId);
    const ownerAt = new Map<string, string>();
    for (const m of ctx.db.table<MessageRow>(T.messages).where((m) => m.status === "sent")) {
      const tid = sessionIds.get(m.sessionId);
      if (tid !== undefined && m.createdAt > (ownerAt.get(tid) ?? "")) ownerAt.set(tid, m.createdAt);
    }
    const byOwner = (a: ThreadDto, b: ThreadDto) => {
      const x = ownerAt.get(a.id);
      const y = ownerAt.get(b.id);
      if (x !== undefined && y !== undefined && x !== y) return y.localeCompare(x);
      if (x !== undefined && y === undefined) return -1;
      if (x === undefined && y !== undefined) return 1;
      return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
    };
    // A busy chat is listed whatever its rank, so its agent's row and Home face show it (#486).
    const others = new Map<string, ThreadDto[]>();
    const ranked = new Map<string, number>();
    for (const t of dtos(rows.filter(isOtherChat)).sort(byOwner)) {
      const list = others.get(t.agentId ?? "") ?? [];
      const rank = (ranked.get(t.agentId ?? "") ?? 0) + 1;
      ranked.set(t.agentId ?? "", rank);
      if (rank <= SIDEBAR_CHATS || (t.state !== "idle" && t.state !== "error")) list.push(t);
      others.set(t.agentId ?? "", list);
    }
    // The rows keep activity order; an agent's other chats take that agent's places in it, ranked
    // by the owner's last message.
    const picked = [...main, ...[...others.values()].flat()].sort(byActivity);
    const slots = new Map<string, ThreadDto[]>();
    for (const [agentId, list] of others) slots.set(agentId, [...list]);
    const otherIds = new Set([...others.values()].flat().map((t) => t.id));
    return {
      items: picked.map((t) => (otherIds.has(t.id) ? (slots.get(t.agentId ?? "")?.shift() ?? t) : t)),
    };
  }),

  /** One agent's chats, newest first, a page at a time. `archived=true`: the archived ones. */
  route("GET", "/agents/:id/threads", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const q = parse(agentThreadsQuery, Object.fromEntries(ctx.query));
    if (q.before !== undefined && !/^[^|]+\|[^|]+$/.test(q.before))
      throw invalid("That page cursor is not valid.");
    const all = ensureThreads(ctx)
      .filter(
        (t) =>
          t.kind === "agent" &&
          t.agentId === agent.id &&
          (t.archived === true) === q.archived &&
          (q.children || t.origin !== "child"),
      )
      .map((row) => dtoOf(ctx, row))
      .sort((a, b) => cursorOf(b).localeCompare(cursorOf(a)));
    const start = q.before === undefined ? all : all.filter((t) => cursorOf(t) < q.before!);
    const page = start.slice(0, q.limit);
    const last = page.at(-1);
    return {
      items: page,
      nextCursor: last && start.length > page.length ? cursorOf(last) : null,
    } satisfies AgentThreadsPage;
  }),

  /**
   * The agent's main chat. The mock makes every main chat as it reads the list (`ensureThreads`);
   * the server makes it here, on first use. Refused for an agent only other agents ask.
   */
  route("POST", "/agents/:id/chat", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    if (agent.directChat === false)
      throw new HttpError(
        "conflict",
        `${agent.name} only takes work from other agents. Message its lead instead.`,
        { reason: "no_direct_chat" },
      );
    const row = ensureThreads(ctx).find((t) => t.agentId === agent.id && isDefaultChat(t));
    if (!row) throw notFound("Thread");
    return dtoOf(ctx, row);
  }),

  /** A new chat with the agent. Its first message opens its first segment. */
  route(
    "POST",
    "/agents/:id/threads",
    (ctx) => {
      const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
      const v = parse(threadCreateInput, ctx.body ?? {});
      ensureThreads(ctx);
      const now = ctx.now();
      const row = ctx.db.table<ThreadRowX>(T.threads).insert({
        id: ctx.uuid(),
        spaceId: agent.spaceId,
        kind: "agent",
        agentId: agent.id,
        automationId: null,
        currentSessionId: null,
        segmentIndex: 0,
        visibleFrom: 0,
        readAt: now,
        marks: [],
        createdAt: now,
        isDefault: false,
        title: v.title ?? null,
        origin: "owner",
        parentThreadId: null,
        archived: false,
      });
      return dtoOf(ctx, row);
    },
    201,
  ),

  route("GET", "/threads/:id", (ctx) => dtoOf(ctx, threadOf(ctx))),

  /**
   * Deletes a chat for good, as the server does: never a main chat, a chat a plugin keeps or a
   * child chat; not while it works or while its children are open. Its segments, messages and
   * runs go too; the closed child chats under it go with it.
   */
  route("DELETE", "/threads/:id", (ctx) => {
    const row = threadOf(ctx);
    const refuse = (reason: string, message: string) =>
      new HttpError("conflict", message, { reason });
    if (row.kind !== "agent")
      throw refuse("not_a_chat", "A routine's thread goes when its routine is deleted.");
    if (isDefaultChat(row)) throw refuse("default_chat", "The agent's main chat cannot be deleted.");
    if (row.protectedBy)
      throw refuse("protected", "This chat belongs to a plugin and cannot be deleted.");
    if (row.origin === "child")
      throw refuse("child_chat", "A child chat goes when its lead's chat is deleted.");
    if (openChildren(ctx, row.id).length > 0)
      throw refuse("lead_chat", "Stop or merge this chat's children first.");
    const table = ctx.db.table<ThreadRowX>(T.threads);
    const doomed = [row, ...table.where((t) => t.parentThreadId === row.id)];
    const sessions = ctx.db
      .table<SessionRow>(T.sessions)
      .where((s) => doomed.some((t) => t.id === s.threadId));
    if (sessions.some((s) => activeRun(ctx, s.id)))
      throw refuse("busy", "The agent is working in this chat. Stop it first.");
    const ids = new Set(sessions.map((s) => s.id));
    ctx.db.table<MessageRow>(T.messages).removeWhere((m) => ids.has(m.sessionId));
    ctx.db.table<RunRow>(T.runs).removeWhere((r) => ids.has(r.sessionId));
    ctx.db.table<SessionRow>(T.sessions).removeWhere((s) => ids.has(s.id));
    table.removeWhere((t) => doomed.some((d) => d.id === t.id));
    return undefined;
  }),

  route("GET", "/threads/:id/messages", (ctx) => transcript(ctx, threadOf(ctx))),

  route(
    "POST",
    "/threads/:id/messages",
    (ctx) => {
      const row = threadOf(ctx);
      if (row.kind !== "agent") throw conflict("A routine thread only shows its runs");
      liveThread(row);
      const agent = ctx.db.table<AgentRow>(T.agents).get(row.agentId ?? "");
      if (!agent) throw notFound("Agent");
      let session = currentSession(ctx, row);
      // The first prompt of a segment opens its session; the router pins harness and model then.
      if (!session) {
        const ahead = upcoming(row, agent);
        session = newSession(ctx, {
          agent,
          workspaceId: ahead.workspaceId,
          ...(row.next?.harness ? { harness: row.next.harness } : {}),
          ...(row.next?.model ? { model: row.next.model } : {}),
          threadId: row.id,
          segmentIndex: row.segmentIndex,
          segmentReason: row.next?.reason ?? null,
        });
        ctx.db
          .table<ThreadRowX>(T.threads)
          .update(row.id, { currentSessionId: session.id, next: null });
      }
      // The calls since the agent's last turn go with this message (the engine's carry).
      carryMockCalls(ctx, row.id);
      return sendPrompt(ctx, session, ctx.body);
    },
    201,
  ),

  /** Take back a message that is still waiting its turn. */
  route("DELETE", "/threads/:id/messages/:messageId", (ctx) => {
    const row = threadOf(ctx);
    liveThread(row);
    const messages = ctx.db.table<MessageRow>(T.messages);
    const message = messages.get(ctx.params.messageId ?? "");
    const session = message
      ? ctx.db.table<SessionRow>(T.sessions).get(message.sessionId)
      : undefined;
    if (!message || session?.threadId !== row.id) throw notFound("Message");
    if (message.status !== "queued") throw conflict("This message was already sent");
    messages.remove(message.id);
    return undefined;
  }),

  /**
   * A file for the next message (#718), any type. The mock takes it as a data URL in JSON; the
   * real API takes multipart. Ids go in `attachmentIds` when the message is sent.
   */
  route(
    "POST",
    "/threads/:id/attachments",
    async (ctx): Promise<AttachmentDto> => {
      const row = threadOf(ctx);
      if (row.kind !== "agent") throw conflict("A routine thread takes no messages");
      liveThread(row);
      const v = parse(attachmentCreateInput, ctx.body);
      const sizeBytes = dataUrlBytes(v.dataUrl);
      if (sizeBytes > MAX_ATTACHMENT_BYTES)
        throw invalid("That file is larger than 50 MB.", {
          reason: "too_large",
          limit: MAX_ATTACHMENT_BYTES,
        });
      const name = safeAttachmentName(v.name);
      const mediaType = detectMediaType(name, dataUrlHead(v.dataUrl));
      const preview = attachmentPreviewOf(mediaType);
      // Pictures are kept (smaller) for the composer and the bubble; other files only when they
      // are small, as the demo's storage is.
      const stored =
        preview === "image"
          ? await shrink(v.dataUrl)
          : {
              url: v.dataUrl.length <= MAX_STORED_PICTURE ? v.dataUrl : "",
              width: null,
              height: null,
            };
      const saved = ctx.db.table<AttachmentRow>(ATTACHMENTS).insert({
        id: ctx.uuid(),
        spaceId: row.spaceId,
        messageId: null,
        name,
        mediaType,
        sizeBytes,
        preview,
        ...stored,
      });
      const { spaceId: _s, messageId: _m, ...dto } = saved;
      return dto;
    },
    201,
  ),

  /** Takes back an upload no message has sent yet. */
  route("DELETE", "/threads/:id/attachments/:attachmentId", (ctx) => {
    const row = threadOf(ctx);
    liveThread(row);
    const table = ctx.db.table<AttachmentRow>(ATTACHMENTS);
    const att = table.get(ctx.params.attachmentId ?? "");
    if (!att || att.spaceId !== row.spaceId) throw notFound("That file");
    if (att.messageId) throw conflict("That file was sent already.");
    table.remove(att.id);
    return undefined;
  }),

  /**
   * `/new` and `/clear`: end the current segment and start a fresh one with no carried context.
   * `new` keeps the earlier messages above a divider; `clear` also hides them. Refused while a
   * run is going, and while the old segment still has changes nobody kept or discarded.
   */
  route("POST", "/threads/:id/reset", (ctx) => {
    const row = threadOf(ctx);
    if (row.kind !== "agent") throw conflict("A routine thread can't be reset");
    liveThread(row);
    const { mode, decision } = parse(threadResetInput, ctx.body);
    // A compaction keeps the folder whatever its state, as the server does.
    if (mode === "compact") return dtoOf(ctx, endSegment(ctx, row, "compact"));
    requireRest(ctx, currentSession(ctx, row), decision);
    return dtoOf(ctx, endSegment(ctx, row, mode));
  }),

  /**
   * What the conversation thinks with and where it works. Another model of the same program
   * applies from the next message. Another program or another workspace starts a new
   * conversation, with a divider.
   */
  route("PATCH", "/threads/:id", (ctx) => {
    const row = threadOf(ctx);
    if (row.kind !== "agent") throw conflict("A routine thread has no settings here");
    const agent = ctx.db.table<AgentRow>(T.agents).get(row.agentId ?? "");
    if (!agent) throw notFound("Agent");
    const { title, archived, folders, ...v } = parse(threadSettingsInput, ctx.body);
    // The whole folder set: its first folder is where the agent works, as `workspaceId` says.
    if (folders !== undefined) v.workspaceId = folders[0]?.workspaceId ?? null;
    const table = ctx.db.table<ThreadRowX>(T.threads);
    if (title !== undefined || archived !== undefined) {
      // A chat's own name and whether it is archived, in the real API's order: unarchive first,
      // then the changes (refused while archived), archive last. Never for a default chat.
      const refuse = (reason: string, message: string) =>
        new HttpError("conflict", message, { reason });
      if (isDefaultChat(row))
        throw refuse("default_chat", "An agent's main chat keeps its name and is never archived.");
      if (archived === false && row.archived === true) {
        if (row.origin === "child")
          throw refuse("child_chat", "A child chat is closed by its lead and stays archived.");
        table.update(row.id, { archived: false });
      }
      const changes = title !== undefined || Object.values(v).some((x) => x !== undefined);
      if (changes && table.get(row.id)?.archived === true)
        throw refuse("archived", "This chat is archived. Unarchive it to change it.");
      if (title !== undefined) table.update(row.id, { title });
      if (archived === true && row.archived !== true) {
        if (row.origin === "child")
          throw refuse("child_chat", "A child's chat is archived when its lead merges or stops it.");
        if (openChildren(ctx, row.id).length > 0)
          throw refuse("lead_chat", "Stop or merge this chat's children first.");
        const current = currentSession(ctx, row);
        if (current && activeRun(ctx, current.id))
          throw refuse("busy", "It is still working. Stop it or wait, then archive it.");
        table.update(row.id, { archived: true });
      }
      if (Object.values(v).every((x) => x === undefined))
        return dtoOf(ctx, table.get(row.id) ?? row);
    } else if (row.archived === true) {
      liveThread(row);
    }
    if (v.harness && !enabledPlugins(ctx).has(v.harness))
      throw invalid("That program is not switched on in this space");
    if (v.workspaceId && !ctx.db.table<WorkspaceRow>(T.workspaces).get(v.workspaceId))
      throw notFound("Workspace");
    for (const f of folders ?? [])
      if (!ctx.db.table<WorkspaceRow>(T.workspaces).get(f.workspaceId)) throw notFound("Workspace");
    if (folders !== undefined) table.update(row.id, { pick: { ...row.pick, folders } });
    // A program with no model: Auto, the agent picks per task.
    if (v.harness !== undefined)
      table.update(row.id, { pick: { ...table.get(row.id)?.pick, auto: v.model === undefined } });
    const current = currentSession(ctx, row);
    if (!current) {
      // Nothing said yet in this segment: remember the choice for its first prompt.
      const { decision: _decision, commitMessage: _message, ...choice } = v;
      const next = { ...(row.next ?? {}), ...choice };
      return dtoOf(ctx, table.update(row.id, { next }) ?? row);
    }
    const moved = v.workspaceId !== undefined && v.workspaceId !== current.workspaceId;
    const switched = v.harness !== undefined && v.harness !== current.harness;
    if (moved || switched) {
      requireRest(ctx, current, v.decision);
      return dtoOf(
        ctx,
        endSegment(
          ctx,
          row,
          moved ? "workspace-changed" : "new",
          {
            harness: v.harness ?? current.harness,
            model: v.model ?? (switched ? undefined : current.model),
            workspaceId: v.workspaceId === undefined ? current.workspaceId : v.workspaceId,
          },
          {
            harness: v.harness ?? current.harness,
            model: v.model ?? (switched ? null : current.model),
            workspaceName: moved && v.workspaceId
              ? (ctx.db.table<WorkspaceRow>(T.workspaces).get(v.workspaceId)?.name ?? null)
              : null,
          },
        ),
      );
    }
    if (v.model !== undefined && v.model !== current.model) {
      if (activeRun(ctx, current.id))
        throw conflict("The agent is still working. Change this when it is done.");
      ctx.db
        .table<SessionRow>(T.sessions)
        .update(current.id, { model: v.model, pickedBy: "owner", updatedAt: ctx.now() });
    }
    return dtoOf(ctx, row);
  }),

  /**
   * What the composer's strip shows: the program and model, and each folder of the chat with its
   * branch and how far it is from its base. The demo's folders are level with their default base;
   * another base is a few commits ahead of them (`behindOf`).
   */
  route("GET", "/threads/:id/workspace", (ctx): ThreadWorkspaceDto => {
    const row = threadOf(ctx);
    if (row.kind !== "agent") throw conflict("A routine thread has no workspace");
    const agent = ctx.db.table<AgentRow>(T.agents).get(row.agentId ?? "");
    if (!agent) throw notFound("Agent");
    const { segment } = dtoOf(ctx, row);
    const current = currentSession(ctx, row);
    const picked: WorkspaceFolderPick[] =
      row.pick?.folders ??
      (segment.workspaceId
        ? [
            { workspaceId: segment.workspaceId },
            ...(segment.extraFolders ?? []).map((f) => ({ workspaceId: f.workspaceId })),
          ]
        : []);
    const folders = picked.flatMap((p, i): ThreadWorkspaceDto["folders"] => {
      const ws = ctx.db.table<WorkspaceRow>(T.workspaces).get(p.workspaceId);
      if (!ws) return [];
      const plain = isPlainFolder(ws);
      const base = plain ? null : (p.baseBranch ?? ws.defaultBranch);
      const branch = plain ? null : i === 0 ? (current?.branch ?? null) : (segment.branch ?? null);
      return [
        {
          workspaceId: ws.id,
          name: ws.name,
          kind: plain ? "plain" : "git",
          primary: i === 0,
          baseBranch: base,
          defaultBaseBranch: plain ? null : ws.defaultBranch,
          branch,
          remoteBranch: null,
          behind: plain || !branch ? null : behindOf(ws, base),
          ahead: plain || !branch ? null : 0,
          changes: i === 0 ? (current?.changes ?? "none") : "none",
          status: ws.status === "cloning" ? "cloning" : ws.status === "ready" ? "ready" : "failed",
        },
      ];
    });
    return {
      harness: segment.harness,
      model: row.pick?.auto ? null : segment.model,
      folders,
      agentDefaults: [
        ...(agent.defaultWorkspaceId ? [agent.defaultWorkspaceId] : []),
        ...(agent.workspaceIds ?? []).filter((id) => id !== agent.defaultWorkspaceId),
      ],
      maxFolders: MAX_PICKED_FOLDERS,
    };
  }),

  /** The owner opened the thread: nothing in it is unread any more. */
  route("POST", "/threads/:id/read", (ctx) => {
    const row = threadOf(ctx);
    const updated = ctx.db.table<ThreadRowX>(T.threads).update(row.id, { readAt: ctx.now() });
    return dtoOf(ctx, updated ?? row);
  }),
];
