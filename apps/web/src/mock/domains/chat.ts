import {
  approvalDecisionInput,
  commitInput,
  isTerminalRunState,
  messageCreateInput,
  PAGE_NAME_RE,
  pullRequestInput,
  runImageType,
  sessionCreateInput,
  sessionPatchInput,
  type ApprovalDto,
  type AttachmentDto,
  type RunEventBody,
  type SegmentReason,
  type SessionDetail,
} from "@polvo/shared";

import { conflict, HttpError, invalid, notFound, parse, route, type MockContext } from "../http";
import { screenshotSvg } from "../pictures";
import { APPROVAL_TTL_MS, APPROVALS, type ApprovalRow, type Step } from "../player";
import { buildHelperScript, buildScript, helperFails, pickScript, type ScriptKind } from "../scripts";
import {
  strip,
  T,
  type AgentRow,
  type BudgetRow,
  type DiffRow,
  type EdgeRow,
  type EventRow,
  type MessageRow,
  type PageRow,
  type PlaybackRow,
  type RunRow,
  type SessionRow,
  type WorkspaceRow,
} from "../types";
import { enabledPlugins } from "./plugins";
import { byNewest, getInSpace, items, slugify } from "./util";

const NEW_TITLE = "New chat";

/** What the handlers and the queue need of the server; a request context has all of it. */
export type Svc = Pick<MockContext, "db" | "player" | "uuid" | "now" | "space">;

/** Pictures the owner attached, before and after they are sent. `id` is the attachment id. */
export const ATTACHMENTS = "attachments";
export type AttachmentRow = AttachmentDto & { spaceId: string; messageId: string | null };

/** What only the mock keeps on a session: why its segment began (the kernel stores it too). */
export type SessionRowX = SessionRow & { segmentReason?: SegmentReason | null };

const branchFor = (title: string, id: string) =>
  `agent/${
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 30) || "session"
  }-${id.slice(0, 4)}`;

function sessionOf(ctx: MockContext): SessionRow {
  return getInSpace<SessionRow>(ctx, T.sessions, ctx.params.id ?? "", "Session");
}

export function activeRun(svc: Pick<Svc, "db">, sessionId: string): RunRow | null {
  return (
    svc.db
      .table<RunRow>(T.runs)
      .find((r) => r.sessionId === sessionId && !isTerminalRunState(r.status)) ?? null
  );
}

/** A workspace added by address has somewhere to push to; a local folder may not. */
const canPush = (w: WorkspaceRow | undefined) => w?.source.kind === "clone";

export function newSession(
  svc: Svc,
  v: {
    agent: AgentRow;
    workspaceId: string | null;
    harness?: string;
    model?: string;
    title?: string;
    pickedBy?: SessionRow["pickedBy"];
    parentSessionId?: string | null;
    /** The thread this session is a segment of, and its position in it. */
    threadId?: string | null;
    segmentIndex?: number;
    segmentReason?: SegmentReason | null;
  },
): SessionRow {
  const id = svc.uuid();
  const now = svc.now();
  const title = v.title?.trim() || NEW_TITLE;
  const harness = v.harness ?? v.agent.harness ?? "claude";
  const workspace = v.workspaceId
    ? svc.db.table<WorkspaceRow>(T.workspaces).get(v.workspaceId)
    : undefined;
  const row: SessionRowX = {
    id,
    spaceId: v.agent.spaceId,
    title,
    agentId: v.agent.id,
    workspaceId: v.workspaceId,
    harness,
    model: v.model ?? v.agent.model ?? (harness === "cursor" ? "auto" : "sonnet"),
    pickedBy: v.pickedBy ?? (v.harness ? "owner" : v.agent.harness ? "owner" : "router"),
    branch: v.workspaceId ? branchFor(title, id) : null,
    status: "idle",
    changes: "none",
    prUrl: null,
    canOpenPr: canPush(workspace),
    parentSessionId: v.parentSessionId ?? null,
    threadId: v.threadId ?? null,
    segmentIndex: v.segmentIndex ?? 0,
    segmentReason: v.segmentReason ?? null,
    createdAt: now,
    updatedAt: now,
  };
  return svc.db.table<SessionRow>(T.sessions).insert(row);
}

/** "Build a landing page for the spring sale" -> { name: "landing-page-for-the-spring", title: … }. */
export function pageFromPrompt(prompt: string): { name: string; title: string } {
  const plain = prompt
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(please\s+)?(build|make|create|draft|write|design|put together)\s+/i, "")
    .replace(/^(me\s+)?(an?|the)\s+/i, "")
    .replace(/[.!?]+$/, "");
  const title = (plain.charAt(0).toUpperCase() + plain.slice(1)).slice(0, 60) || "New page";
  let name = slugify(title).slice(0, 28).replace(/-+$/, "");
  if (!PAGE_NAME_RE.test(name)) name = "new-page";
  return { name, title };
}

/** The page a `page` run builds: a draft with one more version that is ready to preview. */
function buildPage(svc: Svc, session: SessionRow, agent: AgentRow | undefined, prompt: string) {
  const { name, title } = pageFromPrompt(prompt);
  const pages = svc.db.table<PageRow>(T.pages);
  const now = svc.now();
  const existing = pages.find((p) => p.spaceId === session.spaceId && p.name === name);
  const version = (existing?.deploys.reduce((n, d) => Math.max(n, d.version ?? 0), 0) ?? 0) + 1;
  const url = `http://pages.local/${name}`;
  const deploy: PageRow["deploys"][number] = {
    id: svc.uuid(),
    version,
    status: "ready",
    errorCode: null,
    fileCount: 6,
    sizeBytes: 212_480,
    live: false,
    previewUrl: `${url}?v=${version}`,
    changeSummary: version === 1 ? "First draft" : "Rebuilt from the conversation",
    sessionId: session.id,
    createdByKind: "agent",
    createdById: agent?.slug ?? "agent",
    createdAt: now,
    finishedAt: now,
  };
  if (existing) {
    pages.update(existing.id, { deploys: [deploy, ...existing.deploys], updatedAt: now });
  } else {
    pages.insert({
      id: svc.uuid(),
      spaceId: session.spaceId,
      name,
      title,
      status: "draft",
      target: { kind: "local", url, private: true },
      liveUrl: null,
      liveVersion: null,
      publishedAt: null,
      workspaceId: session.workspaceId,
      createdAt: now,
      updatedAt: now,
      deploys: [deploy],
    });
  }
  return { name, title: existing?.title ?? title, version, previewUrl: deploy.previewUrl ?? url };
}

/** Why the router chose what it chose, in a line the owner can read. */
function pickReason(session: SessionRow, prompt: string): RunEventBody {
  if (session.pickedBy === "owner") {
    return {
      type: "router.picked",
      harness: session.harness,
      model: session.model,
      source: "owner",
      reason: "You chose this for the agent.",
    };
  }
  const big = prompt.length > 160 || /\b(plan|design|refactor|architecture|strategy)\b/i.test(prompt);
  return {
    type: "router.picked",
    harness: session.harness,
    model: session.model,
    source: "router",
    reason: big
      ? "A bigger piece of thinking, so it gets the careful model."
      : "A short, clear request, so the quick model is enough.",
  };
}

export interface StartRunOptions {
  force?: ScriptKind;
  /** Steps to play instead of a script picked by the words (a helper's run). */
  steps?: Step[];
  /** A queued message that now gets its turn, instead of a new one. */
  message?: MessageRow;
  author?: MessageRow["author"];
  attachmentIds?: string[];
}

/** Store the prompt, open a run, and hand the script to the player. */
export function startRun(svc: Svc, session: SessionRowX, text: string, o: StartRunOptions = {}) {
  const now = svc.now();
  const runs = svc.db.table<RunRow>(T.runs);
  const messages = svc.db.table<MessageRow>(T.messages);
  const firstOfSession = !runs.find((r) => r.sessionId === session.id);
  const run = runs.insert({
    id: svc.uuid(),
    spaceId: session.spaceId,
    sessionId: session.id,
    agentId: session.agentId,
    status: "queued",
    endReason: null,
    error: null,
    lastSeq: 0,
    costUsd: null,
    memory: null,
    startedAt: null,
    finishedAt: null,
    createdAt: now,
  });
  const message = o.message
    ? (messages.update(o.message.id, { runId: run.id, status: "sent", createdAt: now }) ??
      o.message)
    : messages.insert({
        id: svc.uuid(),
        spaceId: session.spaceId,
        sessionId: session.id,
        author: o.author ?? "owner",
        status: "sent",
        runId: run.id,
        text,
        attachments: claimAttachments(svc, o.attachmentIds ?? []),
        createdAt: now,
      });
  if (!o.message)
    for (const a of message.attachments)
      svc.db.table<AttachmentRow>(ATTACHMENTS).update(a.id, { messageId: message.id });

  const agent = svc.db.table<AgentRow>(T.agents).get(session.agentId);
  const edge = svc.db
    .table<EdgeRow>(T.edges)
    .find((e) => e.spaceId === session.spaceId && e.fromAgentId === session.agentId);
  const target = edge ? svc.db.table<AgentRow>(T.agents).get(edge.toAgentId) : undefined;
  const workspace = session.workspaceId
    ? svc.db.table<WorkspaceRow>(T.workspaces).get(session.workspaceId)
    : undefined;
  const kind = o.force ?? pickScript(text, { hasWorkspace: !!workspace, hasDelegate: !!target });

  let delegate = null;
  if (kind === "delegation" && target && !o.steps) {
    // The helper works in its own session, played alongside the one that asked.
    const child = newSession(svc, {
      agent: target,
      workspaceId: null,
      title: `${target.name}: ${text.slice(0, 40)}`,
      pickedBy: "agent",
      parentSessionId: session.id,
    });
    const task = `Find two or three solid sources on: ${text}`;
    const started = startRun(svc, child, task, {
      author: "agent",
      steps: buildHelperScript({ seed: child.id, id: svc.uuid, prompt: text, fails: helperFails(text) }),
    });
    delegate = {
      agentId: target.id,
      name: target.name,
      childSessionId: child.id,
      childRunId: started.run.id,
    };
  }

  const budget = svc.db.table<BudgetRow>(T.budgets).get(session.spaceId);
  const script = o.steps
    ? { steps: o.steps, diffFiles: undefined }
    : buildScript({
        kind,
        prompt: text,
        seed: run.id,
        id: svc.uuid,
        agentName: agent?.name ?? "The agent",
        workspaceName: workspace?.name ?? null,
        delegate,
        page: kind === "page" ? buildPage(svc, session, agent, text) : null,
        ...(budget?.perRunLimitUsd ? { limitUsd: budget.perRunLimitUsd } : {}),
        // The mock's Cursor agents stand for a Cursor plan: their runs show the subscription line.
        ...(agent?.harness === "cursor" && kind !== "budget" ? { subscription: true } : {}),
      });
  if (script.diffFiles && session.branch) {
    const files = script.diffFiles;
    const diffs = svc.db.table<DiffRow>(T.diffs);
    diffs.remove(session.id);
    diffs.insert({
      id: session.id,
      spaceId: session.spaceId,
      sessionId: session.id,
      branch: session.branch,
      base: workspace?.defaultBranch ?? "main",
      files,
      additions: files.reduce((n, f) => n + f.additions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
    });
  }

  // Every log opens the same way: queued, the segment divider, the pick, then the work.
  const preamble: Step[] = [{ delay: 0, body: { type: "run.status", status: "queued" } }];
  if (firstOfSession && session.threadId) {
    if (session.segmentIndex > 0) {
      const previous = svc.db
        .table<SessionRow>(T.sessions)
        .find(
          (s) => s.threadId === session.threadId && s.segmentIndex === session.segmentIndex - 1,
        );
      preamble.push({
        delay: 0,
        body: {
          type: "segment.started",
          threadId: session.threadId,
          segmentIndex: session.segmentIndex,
          reason: session.segmentReason ?? "new",
          previousSessionId: previous?.id ?? null,
        },
      });
    }
    preamble.push({
      delay: session.pickedBy === "router" ? 380 : 0,
      body: pickReason(session, text),
    });
  }
  svc.player.start(session.spaceId, run.id, [...preamble, ...script.steps]);
  return { message: strip(message), run: strip(runs.get(run.id) ?? run) };
}

/** Attachments uploaded for a message that is now being sent. Unknown ids are dropped. */
function claimAttachments(svc: Svc, ids: string[]): AttachmentDto[] {
  const table = svc.db.table<AttachmentRow>(ATTACHMENTS);
  return ids.flatMap((id) => {
    const row = table.get(id);
    if (!row) return [];
    const { spaceId: _s, messageId: _m, ...dto } = row;
    return [dto];
  });
}

/**
 * After a run ends, the oldest message that was queued behind it gets its turn. Installed once
 * per server; also called on reads, so a message queued before a reload is not left waiting.
 */
export function moveQueue(svc: Svc, sessionId: string): void {
  if (activeRun(svc, sessionId)) return;
  const session = svc.db.table<SessionRow>(T.sessions).get(sessionId);
  if (!session || session.status === "archived") return;
  const next = svc.db
    .table<MessageRow>(T.messages)
    .where((m) => m.sessionId === sessionId && m.status === "queued")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (next) startRun(svc, session, next.text, { message: next });
}

export function installQueue(ctx: Svc): void {
  if (ctx.player.onTerminal) return;
  const base = { db: ctx.db, player: ctx.player, uuid: ctx.uuid, now: ctx.now };
  ctx.player.onTerminal = (run) => moveQueue({ ...base, space: () => run.spaceId }, run.sessionId);
}

/**
 * A prompt arrives in a session (directly, or through its thread). While a run is going it waits
 * its turn (`status: "queued"`, `run: null`). Otherwise: title the session from its first prompt,
 * let the router pin harness and model, start the run.
 */
export function sendPrompt(ctx: Svc, session: SessionRow, body: unknown) {
  if (session.status === "archived") throw conflict("This conversation is closed");
  const { text, attachmentIds } = parse(messageCreateInput, body);
  installQueue(ctx);
  const sessions = ctx.db.table<SessionRow>(T.sessions);
  const messages = ctx.db.table<MessageRow>(T.messages);
  if (activeRun(ctx, session.id)) {
    const message = messages.insert({
      id: ctx.uuid(),
      spaceId: session.spaceId,
      sessionId: session.id,
      author: "owner",
      status: "queued",
      runId: null,
      text,
      attachments: claimAttachments(ctx, attachmentIds),
      createdAt: ctx.now(),
    });
    return { message: strip(message), run: null };
  }
  const first = !messages.find((m) => m.sessionId === session.id);
  const patch: Partial<SessionRow> = {};
  if (session.title === NEW_TITLE)
    patch.title = (text || "A picture").replace(/\s+/g, " ").slice(0, 60);
  // The router pins harness + model on the first prompt; "cursor" in it steers the pick.
  if (first && session.pickedBy === "router") {
    const plugins = enabledPlugins(ctx as MockContext);
    if (/\bcursor\b/i.test(text) && plugins.has("cursor"))
      Object.assign(patch, { harness: "cursor", model: "auto" });
    else if (session.harness === "claude" && text.length > 160)
      Object.assign(patch, { model: "opus" });
  }
  const current =
    Object.keys(patch).length > 0 ? (sessions.update(session.id, patch) ?? session) : session;
  return startRun(ctx, current, text, { attachmentIds });
}

/**
 * Approvals are stored when their card is shown. A run the fixtures left paused has no row yet,
 * so it is rebuilt from the run's log here; approvals whose time ran out expire.
 */
export function ensureApprovals(svc: Svc): void {
  const table = svc.db.table<ApprovalRow>(APPROVALS);
  for (const p of svc.db.table<PlaybackRow>(T.playback).all()) {
    if (!p.awaiting) continue;
    const { approvalId } = p.awaiting;
    if (!table.get(approvalId)) {
      const asked = svc.db
        .table<EventRow>(T.events)
        .where((e) => e.event.runId === p.id)
        .map((e) => e.event)
        .find((e) => e.type === "approval.requested" && e.approvalId === approvalId);
      const run = svc.db.table<RunRow>(T.runs).get(p.id);
      if (asked?.type !== "approval.requested" || !run) continue;
      table.insert({
        id: approvalId,
        spaceId: p.spaceId,
        kind: "tool",
        status: "pending",
        action: asked.action,
        summary: asked.summary,
        details: asked.details ?? [],
        runId: run.id,
        sessionId: run.sessionId,
        threadId: svc.db.table<SessionRow>(T.sessions).get(run.sessionId)?.threadId ?? null,
        requestedAt: asked.at,
        expiresAt: asked.expiresAt,
        decidedAt: null,
      });
    }
    const row = table.get(approvalId);
    if (row?.status === "pending" && row.expiresAt < svc.now()) svc.player.expire(p.id, approvalId);
  }
  // An action the owner started and then left: it expires quietly.
  for (const a of table.where((r) => r.status === "pending" && r.runId === null))
    if (a.expiresAt < svc.now()) table.update(a.id, { status: "expired", decidedAt: svc.now() });
}

function requireChanges(session: SessionRow, allowed: SessionRow["changes"][]) {
  if (!session.workspaceId) throw conflict("This conversation has no folder, so there is nothing to keep");
  if (!allowed.includes(session.changes)) throw conflict("There are no changes to act on right now");
}

function requireQuiet(ctx: MockContext, session: SessionRow) {
  if (activeRun(ctx, session.id))
    throw conflict("The agent is still working. Stop it or wait, then try again.");
}

const fakeSha = (seed: string) => seed.replace(/-/g, "").slice(0, 7);

/** Do what an approved action asked for. Tool calls continue their run; the rest act here. */
function carryOut(ctx: MockContext, approval: ApprovalRow): void {
  if (approval.kind !== "pull_request" || !approval.sessionId) return;
  const sessions = ctx.db.table<SessionRow>(T.sessions);
  const session = sessions.get(approval.sessionId);
  if (!session) return;
  const ws = ctx.db.table<WorkspaceRow>(T.workspaces).get(session.workspaceId ?? "");
  const number = 100 + (parseInt(session.id.slice(-4), 16) % 900);
  sessions.update(session.id, {
    changes: "pr_open",
    prUrl: `https://git.example.com/${ws?.name ?? "repo"}/pull/${number}`,
    updatedAt: ctx.now(),
  });
}

function decide(ctx: MockContext, approvalId: string): ApprovalDto {
  ensureApprovals(ctx);
  const table = ctx.db.table<ApprovalRow>(APPROVALS);
  const approval = getInSpace<ApprovalRow>(ctx, APPROVALS, approvalId, "Approval");
  const { decision } = parse(approvalDecisionInput, ctx.body);
  // The first decision wins; a second one, from anywhere, is told so.
  // `details.status` is the stored answer, as on the real API.
  if (approval.status !== "pending")
    throw new HttpError("conflict", "This was already answered", { status: approval.status });
  if (approval.runId) {
    if (!ctx.player.decide(approval.runId, approval.id, decision))
      throw new HttpError("conflict", "This is no longer waiting for an answer", {
        status: table.get(approval.id)?.status ?? "cancelled",
      });
  } else {
    table.update(approval.id, {
      status: decision === "approve" ? "approved" : "denied",
      decidedAt: ctx.now(),
    });
    if (decision === "approve") carryOut(ctx, approval);
  }
  return strip(table.get(approval.id) ?? approval);
}

export const routes = [
  route("GET", "/sessions", (ctx) => {
    const archived = ctx.query.get("archived") === "true";
    // Like the API: work started in a voice call is under the call, not a top-level session.
    const calls = ctx.db.table(T.calls);
    return items(
      ctx.db
        .table<SessionRow>(T.sessions)
        .where(
          (s) =>
            s.spaceId === ctx.space() &&
            (s.status === "archived") === archived &&
            !(s.parentSessionId && calls.get(s.parentSessionId)),
        )
        .sort(byNewest),
    );
  }),

  route(
    "POST",
    "/sessions",
    (ctx) => {
      const v = parse(sessionCreateInput, ctx.body);
      const agent = getInSpace<AgentRow>(ctx, T.agents, v.agentId, "Agent");
      const workspaceId = v.workspaceId === undefined ? agent.defaultWorkspaceId : v.workspaceId;
      if (workspaceId) getInSpace<WorkspaceRow>(ctx, T.workspaces, workspaceId, "Workspace");
      if (v.harness && !enabledPlugins(ctx).has(v.harness))
        throw invalid(`"${v.harness}" is not switched on in this space`);
      return strip(
        newSession(ctx, {
          agent,
          workspaceId,
          ...(v.harness ? { harness: v.harness } : {}),
          ...(v.model ? { model: v.model } : {}),
          ...(v.title ? { title: v.title } : {}),
        }),
      );
    },
    201,
  ),

  route("GET", "/sessions/:id", (ctx): SessionDetail => {
    const session = sessionOf(ctx);
    moveQueue(ctx, session.id);
    const runs = ctx.db
      .table<RunRow>(T.runs)
      .where((r) => r.sessionId === session.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const active = runs.find((r) => !isTerminalRunState(r.status)) ?? null;
    const finished = new Set(runs.filter((r) => r !== active).map((r) => r.id));
    const events = ctx.db
      .table<EventRow>(T.events)
      .where((e) => finished.has(e.event.runId))
      .map((e) => e.event)
      .sort((a, b) => (a.runId === b.runId ? a.seq - b.seq : 0));
    return {
      session: strip(session),
      messages: ctx.db
        .table<MessageRow>(T.messages)
        .where((m) => m.sessionId === session.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(strip),
      runs: runs.map(strip),
      events,
      activeRun: active ? strip(active) : null,
    };
  }),

  route("PATCH", "/sessions/:id", (ctx) => {
    const session = sessionOf(ctx);
    const v = parse(sessionPatchInput, ctx.body);
    const patch: Partial<SessionRow> = { updatedAt: ctx.now() };
    if (v.title !== undefined) patch.title = v.title || NEW_TITLE;
    if (v.archived !== undefined) patch.status = v.archived ? "archived" : "idle";
    return strip(ctx.db.table<SessionRow>(T.sessions).update(session.id, patch) ?? session);
  }),

  route("POST", "/sessions/:id/messages", (ctx) => sendPrompt(ctx, sessionOf(ctx), ctx.body), 201),

  /**
   * The demo's folders are never behind (nothing to sync). Kept changes are one commit the base
   * does not have, until a pull request takes them (the demo's pull requests are not merged).
   */
  route("GET", "/sessions/:id/freshness", (ctx) => {
    const session = sessionOf(ctx);
    const ws = session.workspaceId
      ? ctx.db.table<WorkspaceRow>(T.workspaces).get(session.workspaceId)
      : undefined;
    if (!ws || !session.branch) return { items: [] };
    const kept = session.changes === "committed" || session.changes === "pr_open";
    return {
      items: [
        {
          workspaceId: ws.id,
          name: ws.name,
          baseBranch: ws.defaultBranch ?? "main",
          behind: 0,
          ahead: kept ? 1 : 0,
        },
      ],
    };
  }),
  route("POST", "/sessions/:id/sync", () => ({ status: "current", behind: 0 })),

  route("GET", "/sessions/:id/diff", (ctx) => {
    const session = sessionOf(ctx);
    const diff = ctx.db.table<DiffRow>(T.diffs).get(session.id);
    if (!diff || session.changes !== "uncommitted") throw notFound("Changes");
    return strip(diff);
  }),

  route("POST", "/sessions/:id/commit", (ctx) => {
    const session = sessionOf(ctx);
    requireQuiet(ctx, session);
    requireChanges(session, ["uncommitted"]);
    const { message } = parse(commitInput, ctx.body);
    const diff = ctx.db.table<DiffRow>(T.diffs).get(session.id);
    const next = ctx.db
      .table<SessionRow>(T.sessions)
      .update(session.id, { changes: "committed", updatedAt: ctx.now() });
    return {
      session: strip(next ?? session),
      // Absent: the server writes it for reviewers (a Conventional Commit), never the chat reply.
      commit: {
        sha: fakeSha(ctx.uuid()),
        message: message ?? "feat(site): add the spring sale hero\n\nShows the sale dates above the fold.",
      },
      // Private files are never committed; the owner is told which were left out.
      skipped: (diff?.files ?? []).filter((f) => f.hidden).map((f) => f.path),
    };
  }),

  route("POST", "/sessions/:id/discard", (ctx) => {
    const session = sessionOf(ctx);
    requireQuiet(ctx, session);
    requireChanges(session, ["uncommitted"]);
    ctx.db.table<DiffRow>(T.diffs).remove(session.id);
    return strip(
      ctx.db
        .table<SessionRow>(T.sessions)
        .update(session.id, { changes: "discarded", updatedAt: ctx.now() }) ?? session,
    );
  }),

  /**
   * Opening a pull request pushes outward, so this only asks: it answers with a pending approval.
   * The pull request opens when the owner approves it (`POST /approvals/:id/decision`). A folder
   * with "Open pull requests without asking" on: the card comes back already approved in the
   * owner's name and the pull request opens now, as the API does.
   */
  route(
    "POST",
    "/sessions/:id/pr",
    (ctx) => {
      const session = sessionOf(ctx);
      requireQuiet(ctx, session);
      requireChanges(session, ["uncommitted", "committed"]);
      if (!session.canOpenPr)
        throw conflict("This folder has nowhere to send a pull request to");
      const input = parse(pullRequestInput, ctx.body);
      // Without a title the server's writeup names the PR, its `polvo/*` branch and its body.
      const title = input.title ?? "Add the spring sale hero";
      const description =
        input.body ??
        [
          "## What and why",
          "",
          "Adds a hero with the sale dates above the fold, so visitors see the offer first.",
          "",
          "## Checks done",
          "",
          "- Folder check: passed on this commit (3f2a9c1d0b7e).",
          "- The agent reports running (its own account, not checked by polvo):",
          "  - `npm run build`",
          "",
          "---",
          'Opened by polvo from the chat "Spring sale" with Shop Assistant.',
        ].join("\n");
      const ws = ctx.db.table<WorkspaceRow>(T.workspaces).get(session.workspaceId ?? "");
      const now = ctx.now();
      const unasked = ws?.openPrsUnasked === true;
      const row = ctx.db.table<ApprovalRow>(APPROVALS).insert({
        id: ctx.uuid(),
        spaceId: session.spaceId,
        kind: "pull_request",
        status: unasked ? "approved" : "pending",
        action: "Open a pull request",
        summary: `Send these changes to ${ws?.name ?? "the project"} for review. Nothing is merged.`,
        details: [
          { label: "Title", value: title },
          { label: "Branch", value: "polvo/spring-sale-hero" },
          // The whole body, exactly what GitHub gets: the owner approves all of it.
          { label: "Description", value: description },
          { label: "From", value: session.branch ?? "agent branch" },
          { label: "Into", value: ws?.defaultBranch ?? "main" },
          ...(ws?.source.kind === "clone" ? [{ label: "Project", value: ws.source.url }] : []),
        ],
        runId: null,
        sessionId: session.id,
        threadId: session.threadId,
        requestedAt: now,
        expiresAt: new Date(Date.parse(now) + APPROVAL_TTL_MS).toISOString(),
        decidedAt: unasked ? now : null,
      });
      if (unasked) carryOut(ctx, row);
      return strip(row);
    },
    201,
  ),

  route("GET", "/approvals", (ctx) => {
    ensureApprovals(ctx);
    const status = ctx.query.get("status");
    return items(
      ctx.db
        .table<ApprovalRow>(APPROVALS)
        .where((a) => a.spaceId === ctx.space() && (status === null || a.status === status))
        .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)),
    );
  }),

  route("GET", "/approvals/:id", (ctx) => {
    ensureApprovals(ctx);
    return strip(getInSpace<ApprovalRow>(ctx, APPROVALS, ctx.params.id ?? "", "Approval"));
  }),

  route("POST", "/approvals/:id/decision", (ctx) => decide(ctx, ctx.params.id ?? "")),

  route("GET", "/runs/:id", (ctx) =>
    strip(getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run")),
  ),

  route("POST", "/runs/:id/cancel", (ctx) => {
    const run = getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    installQueue(ctx);
    if (!ctx.player.cancel(run.id)) throw conflict("This already finished");
    return strip(ctx.db.table<RunRow>(T.runs).get(run.id) ?? run);
  }),

  /** The first prototype's path, kept as another way in: approvals now live at `/approvals`. */
  route("POST", "/runs/:id/approvals/:approvalId", (ctx) => {
    getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    return decide(ctx, ctx.params.approvalId ?? "");
  }),

  /**
   * A picture the run read (#343). The API serves only a path a read call of the run named and
   * finished with `ok`, from the run's folders; the mock keeps that rule and draws the screenshot
   * its script read (`mock/pictures.ts`), and has nothing else to serve.
   */
  route("GET", "/runs/:id/image", (ctx) => {
    const run = getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    const path = ctx.query.get("path") ?? "";
    if (!path) throw invalid("Say which picture: path");
    const events = ctx.db.table<EventRow>(T.events);
    const read = events.find(
      ({ event: e }) =>
        e.runId === run.id &&
        e.type === "tool.started" &&
        e.kind === "read" &&
        typeof e.input === "object" &&
        e.input !== null &&
        (e.input as { file_path?: unknown }).file_path === path,
    );
    const callId = read?.event.type === "tool.started" ? read.event.toolCallId : null;
    const got =
      callId !== null &&
      events.find(
        ({ event: e }) => e.runId === run.id && e.type === "tool.finished" && e.toolCallId === callId && e.ok,
      ) !== undefined;
    if (!got || !runImageType(path)) throw notFound("That picture");
    return new Response(screenshotSvg(path), { headers: { "content-type": "image/svg+xml" } });
  }),

  route("GET", "/runs/:id/events", () => {
    throw new HttpError("validation_error", "Open this path as an event stream (openEventSource)");
  }),
];
