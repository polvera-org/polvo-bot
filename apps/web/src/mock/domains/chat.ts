import {
  approvalDecisionInput,
  commitInput,
  isTerminalRunState,
  messageCreateInput,
  pullRequestInput,
  sessionCreateInput,
  sessionPatchInput,
  type SessionDetail,
} from "@polvo/shared";

import { conflict, HttpError, invalid, notFound, parse, route, type MockContext } from "../http";
import { buildScript, pickScript, type ScriptKind } from "../scripts";
import {
  strip,
  T,
  type AgentRow,
  type DiffRow,
  type EdgeRow,
  type EventRow,
  type MessageRow,
  type RunRow,
  type SessionRow,
  type WorkspaceRow,
} from "../types";
import { enabledPlugins } from "./plugins";
import { byNewest, getInSpace, inSpace, items } from "./util";

const NEW_TITLE = "New chat";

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

export function activeRun(ctx: MockContext, sessionId: string): RunRow | null {
  return (
    ctx.db
      .table<RunRow>(T.runs)
      .find((r) => r.sessionId === sessionId && !isTerminalRunState(r.status)) ?? null
  );
}

export function newSession(
  ctx: MockContext,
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
  },
): SessionRow {
  const id = ctx.uuid();
  const now = ctx.now();
  const title = v.title?.trim() || NEW_TITLE;
  const harness = v.harness ?? v.agent.harness ?? "claude";
  return ctx.db.table<SessionRow>(T.sessions).insert({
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
    parentSessionId: v.parentSessionId ?? null,
    threadId: v.threadId ?? null,
    segmentIndex: v.segmentIndex ?? 0,
    createdAt: now,
    updatedAt: now,
  });
}

/** Store the prompt, open a run, and hand the script to the player. */
export function startRun(ctx: MockContext, session: SessionRow, text: string, force?: ScriptKind) {
  const now = ctx.now();
  const runs = ctx.db.table<RunRow>(T.runs);
  const run = runs.insert({
    id: ctx.uuid(),
    spaceId: session.spaceId,
    sessionId: session.id,
    agentId: session.agentId,
    status: "queued",
    error: null,
    lastSeq: 0,
    costUsd: null,
    startedAt: null,
    finishedAt: null,
    createdAt: now,
  });
  const message = ctx.db.table<MessageRow>(T.messages).insert({
    id: ctx.uuid(),
    spaceId: session.spaceId,
    sessionId: session.id,
    runId: run.id,
    text,
    createdAt: now,
  });

  const agent = ctx.db.table<AgentRow>(T.agents).get(session.agentId);
  const edge = inSpace<EdgeRow>(ctx, T.edges).find((e) => e.fromAgentId === session.agentId);
  const target = edge ? ctx.db.table<AgentRow>(T.agents).get(edge.toAgentId) : undefined;
  const workspace = session.workspaceId
    ? ctx.db.table<WorkspaceRow>(T.workspaces).get(session.workspaceId)
    : undefined;
  const kind = force ?? pickScript(text, { hasWorkspace: !!workspace, hasDelegate: !!target });

  let delegate = null;
  if (kind === "delegation" && target) {
    // The delegate works in its own child session, played alongside the parent.
    const child = newSession(ctx, {
      agent: target,
      workspaceId: null,
      title: `${target.name}: ${text.slice(0, 40)}`,
      pickedBy: "agent",
      parentSessionId: session.id,
    });
    const childPrompt = `Find two or three solid sources on: ${text}`;
    startRun(ctx, child, childPrompt, "default");
    delegate = { agentId: target.id, name: target.name, childSessionId: child.id };
  }

  const script = buildScript({
    kind,
    prompt: text,
    seed: run.id,
    id: ctx.uuid,
    agentName: agent?.name ?? "The agent",
    workspaceName: workspace?.name ?? null,
    delegate,
  });
  if (script.diffFiles && session.branch) {
    const files = script.diffFiles;
    const diffs = ctx.db.table<DiffRow>(T.diffs);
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
  ctx.player.start(session.spaceId, run.id, script.steps);
  return { message: strip(message), run: strip(runs.get(run.id) ?? run) };
}

/**
 * A prompt arrives in a session (directly, or through its thread): refuse while a run is going,
 * title the session from its first prompt, let the router pin harness and model, start the run.
 */
export function sendPrompt(ctx: MockContext, session: SessionRow, body: unknown) {
  if (session.status === "archived") throw conflict("This session is archived");
  if (activeRun(ctx, session.id)) throw conflict("A run is still going; wait or cancel it");
  const { text } = parse(messageCreateInput, body);
  const sessions = ctx.db.table<SessionRow>(T.sessions);
  const first = !ctx.db.table<MessageRow>(T.messages).find((m) => m.sessionId === session.id);
  const patch: Partial<SessionRow> = {};
  if (session.title === NEW_TITLE) patch.title = text.replace(/\s+/g, " ").slice(0, 60);
  // The router pins harness + model on the first prompt; "cursor" in it steers the pick.
  if (
    first &&
    session.pickedBy === "router" &&
    /\bcursor\b/i.test(text) &&
    enabledPlugins(ctx).has("cursor")
  )
    Object.assign(patch, { harness: "cursor", model: "auto" });
  const current =
    Object.keys(patch).length > 0 ? (sessions.update(session.id, patch) ?? session) : session;
  return startRun(ctx, current, text);
}

function requireChanges(session: SessionRow, allowed: SessionRow["changes"][]) {
  if (!session.workspaceId) throw conflict("This session has no workspace, so no git actions");
  if (!allowed.includes(session.changes))
    throw conflict(`Nothing to do: changes are ${session.changes}`);
}

const fakeSha = (seed: string) => seed.replace(/-/g, "").slice(0, 7);

export const routes = [
  route("GET", "/sessions", (ctx) => {
    const archived = ctx.query.get("archived") === "true";
    return items(
      inSpace<SessionRow>(ctx, T.sessions)
        .filter((s) => (s.status === "archived") === archived)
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
        throw invalid(`Harness "${v.harness}" is not enabled in this space`);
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

  route("GET", "/sessions/:id/diff", (ctx) => {
    const session = sessionOf(ctx);
    const diff = ctx.db.table<DiffRow>(T.diffs).get(session.id);
    if (!diff || session.changes !== "uncommitted") throw notFound("Diff");
    return strip(diff);
  }),

  route("POST", "/sessions/:id/commit", (ctx) => {
    const session = sessionOf(ctx);
    requireChanges(session, ["uncommitted"]);
    const { message } = parse(commitInput, ctx.body);
    const next = ctx.db
      .table<SessionRow>(T.sessions)
      .update(session.id, { changes: "committed", updatedAt: ctx.now() });
    return { session: strip(next ?? session), commit: { sha: fakeSha(ctx.uuid()), message } };
  }),

  route("POST", "/sessions/:id/discard", (ctx) => {
    const session = sessionOf(ctx);
    requireChanges(session, ["uncommitted"]);
    ctx.db.table<DiffRow>(T.diffs).remove(session.id);
    return strip(
      ctx.db
        .table<SessionRow>(T.sessions)
        .update(session.id, { changes: "discarded", updatedAt: ctx.now() }) ?? session,
    );
  }),

  route("POST", "/sessions/:id/pr", (ctx) => {
    const session = sessionOf(ctx);
    requireChanges(session, ["uncommitted", "committed"]);
    parse(pullRequestInput, ctx.body);
    const ws = ctx.db.table<WorkspaceRow>(T.workspaces).get(session.workspaceId ?? "");
    const number = 100 + (parseInt(session.id.slice(-4), 16) % 900);
    const url = `https://git.example.com/${ws?.name ?? "repo"}/pull/${number}`;
    const next = ctx.db
      .table<SessionRow>(T.sessions)
      .update(session.id, { changes: "pr_open", prUrl: url, updatedAt: ctx.now() });
    return { session: strip(next ?? session), pr: { url, number } };
  }),

  route("GET", "/runs/:id", (ctx) =>
    strip(getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run")),
  ),

  route("POST", "/runs/:id/cancel", (ctx) => {
    const run = getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    if (!ctx.player.cancel(run.id)) throw conflict("This run already finished");
    return strip(ctx.db.table<RunRow>(T.runs).get(run.id) ?? run);
  }),

  route("POST", "/runs/:id/approvals/:approvalId", (ctx) => {
    const run = getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    const { decision } = parse(approvalDecisionInput, ctx.body);
    const approvalId = ctx.params.approvalId ?? "";
    if (!ctx.player.decide(run.id, approvalId, decision))
      throw conflict("This approval is no longer waiting");
    return { approvalId, decision };
  }),

  route("GET", "/runs/:id/events", () => {
    throw new HttpError("validation_error", "Open this path as an event stream (openEventSource)");
  }),
];
