// Sessions: the engine's unit, for delegated work and for git actions on a segment (diff, commit,
// discard, open a pull request). The web app talks to threads; these stay for the engine view.
import { createSession, getAgent, getMessage, getRun, getSession, getSessionWorkspace, getWorkspace, listSessions, updateSession } from "@polvo/db";
import type { Session } from "@polvo/db";
import {
  approvalSchema,
  commitInput,
  commitResult,
  discardInput,
  messageCreateInput,
  messageCreateResult,
  pullRequestInput,
  sessionCreateInput,
  sessionDiffSchema,
  sessionFreshnessSchema,
  sessionSyncInput,
  sessionSyncResultSchema,
  sessionPatchInput,
  sessionSchema,
} from "@polvo/shared";
import type { DiffFile } from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { attachmentUrlFor, loadSessionDetail, loadSessionDto, pendingSessions } from "../dto/load.js";
import { approvalDto, messageDto, runDto } from "../dto/map.js";
import { inSpace, spaceOf, userOf } from "../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../http/errors.js";

const idParam = z.object({ id: z.uuid() });
const STATUS: Record<string, DiffFile["status"]> = { A: "added", M: "modified", D: "deleted", T: "modified" };

async function mustSession(req: FastifyRequest, id: string): Promise<Session> {
  const s = await inSpace(req, (db) => getSession(db, id));
  if (!s) throw notFound("That session");
  return s;
}

export function sessionRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  const sessionDtoOf = async (req: FastifyRequest, s: Session) => {
    const pending = await pendingSessions(engine, spaceOf(req));
    return inSpace(req, (db) => loadSessionDto(db, s, pending));
  };

  app.get(
    "/api/sessions",
    { schema: { querystring: z.object({ archived: z.enum(["true", "false"]).optional() }), response: { 200: z.object({ items: z.array(sessionSchema) }) } } },
    async (req) => {
      const pending = await pendingSessions(engine, spaceOf(req));
      const items = await inSpace(req, async (db) => {
        const rows = await listSessions(db, { includeArchived: req.query.archived === "true", limit: 200 });
        const out = [];
        for (const s of rows) {
          if (!s.agentId) continue;
          if (req.query.archived === "true" && !s.archivedAt) continue;
          out.push(await loadSessionDto(db, s, pending));
        }
        return out;
      });
      return { items };
    },
  );

  app.post("/api/sessions", { schema: { body: sessionCreateInput, response: { 201: sessionSchema } } }, async (req, reply) => {
    const body = req.body;
    const session = await inSpace(req, async (db) => {
      const agent = await getAgent(db, body.agentId);
      if (!agent || agent.deletedAt) throw notFound("That agent");
      const workspaceId = body.workspaceId === undefined ? agent.defaultWorkspaceId : body.workspaceId;
      if (workspaceId && !(await getWorkspace(db, workspaceId))) throw notFound("That workspace");
      return createSession(db, {
        agentId: agent.id,
        title: body.title ?? "",
        workspaceId,
        harness: body.harness ?? null,
        model: body.model ?? null,
        pickedBy: body.harness ? "owner" : null,
        originKind: "owner",
      });
    });
    return reply.code(201).send(await sessionDtoOf(req, session));
  });

  app.get("/api/sessions/:id", { schema: { params: idParam } }, async (req) => {
    const s = await mustSession(req, req.params.id);
    return inSpace(req, (db) => loadSessionDetail(db, engine, spaceOf(req), s));
  });

  app.patch("/api/sessions/:id", { schema: { params: idParam, body: sessionPatchInput, response: { 200: sessionSchema } } }, async (req) => {
    await mustSession(req, req.params.id);
    const updated = await inSpace(req, (db) =>
      updateSession(db, req.params.id, {
        ...(req.body.title !== undefined ? { title: req.body.title } : {}),
        ...(req.body.archived !== undefined ? { archivedAt: req.body.archived ? new Date() : null } : {}),
      }),
    );
    if (!updated) throw notFound("That session");
    return sessionDtoOf(req, updated);
  });

  app.post(
    "/api/sessions/:id/messages",
    { schema: { params: idParam, body: messageCreateInput, response: { 201: messageCreateResult } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const user = userOf(req);
      const s = await mustSession(req, req.params.id);
      if (s.threadId) throw conflict("This session is part of a chat. Write in the chat instead.");
      if (req.body.attachmentIds.length) throw invalid("Pictures go through a chat, not a session.");
      const started = await engine.runs.startInSession(space, s, {
        prompt: req.body.text,
        origin: { kind: "owner", userId: user.id },
      });
      const { message, run } = await inSpace(req, async (db) => ({
        message: await getMessage(db, started.messageId),
        run: await getRun(db, started.runId),
      }));
      if (!message) throw new ApiError("internal", "The message was not saved.");
      return reply.code(201).send({
        message: messageDto(message, attachmentUrlFor(space, null)),
        run: run ? runDto(run) : null,
      });
    },
  );

  // `?workspaceId=` names one of the session's extra folders; absent, the default one.
  const folderQuery = z.object({ workspaceId: z.uuid().optional() });

  app.get("/api/sessions/:id/freshness", { schema: { params: idParam, response: { 200: sessionFreshnessSchema } } }, async (req) => {
    const s = await mustSession(req, req.params.id);
    return { items: await engine.sessions.freshness(spaceOf(req), s.id) };
  });

  app.post("/api/sessions/:id/sync", { schema: { params: idParam, body: sessionSyncInput, response: { 200: sessionSyncResultSchema } } }, async (req) => {
    const s = await mustSession(req, req.params.id);
    const extra = req.body.workspaceId && req.body.workspaceId !== s.workspaceId ? req.body.workspaceId : null;
    return engine.sessions.sync(spaceOf(req), s.id, { workspaceId: extra, by: { userId: userOf(req).id } });
  });
  app.get("/api/sessions/:id/diff", { schema: { params: idParam, querystring: folderQuery, response: { 200: sessionDiffSchema } } }, async (req) => {
    const space = spaceOf(req);
    const s = await mustSession(req, req.params.id);
    const extra = req.query.workspaceId && req.query.workspaceId !== s.workspaceId ? req.query.workspaceId : null;
    const d = await engine.sessions.diff(space, s.id, { workspaceId: extra });
    const patches = new Map(d.patches.map((p) => [p.path, p.patch]));
    const wsId = extra ?? s.workspaceId;
    const workspace = wsId ? await inSpace(req, (db) => getWorkspace(db, wsId)) : null;
    const folder = extra ? await inSpace(req, (db) => getSessionWorkspace(db, s.id, extra)) : null;
    return {
      sessionId: s.id,
      workspaceId: extra,
      branch: (folder ? folder.branch : s.branch) ?? "",
      base: workspace?.baseBranch ?? "main",
      files: d.stat.files.map((f) => ({
        path: f.path,
        status: STATUS[f.status] ?? "modified",
        additions: f.ins,
        deletions: f.del,
        hidden: f.hidden,
        patch: f.hidden ? "" : (patches.get(f.path) ?? ""),
      })),
      additions: d.stat.ins,
      deletions: d.stat.del,
    };
  });

  app.post("/api/sessions/:id/commit", { schema: { params: idParam, body: commitInput, response: { 200: commitResult } } }, async (req) => {
    const space = spaceOf(req);
    const s = await mustSession(req, req.params.id);
    const r = await engine.sessions.commit(space, s.id, {
      ...(req.body.message ? { message: req.body.message } : {}),
      by: { userId: userOf(req).id },
      ...(req.body.workspaceId ? { workspaceId: req.body.workspaceId } : {}),
    });
    if (!r.sha) throw conflict("There is nothing to commit.");
    const fresh = await mustSession(req, s.id);
    return {
      session: await sessionDtoOf(req, fresh),
      commit: { sha: r.sha, message: r.message },
      skipped: [...r.skipped, ...r.skippedFiles.map((f) => f.path)],
    };
  });

  app.post("/api/sessions/:id/discard", { schema: { params: idParam, body: discardInput.nullable(), response: { 200: sessionSchema } } }, async (req) => {
    const space = spaceOf(req);
    const s = await mustSession(req, req.params.id);
    const r = await engine.sessions.discard(space, s.id, {
      ...(req.body?.confirm ? { confirm: true } : {}),
      ...(req.body?.workspaceId ? { workspaceId: req.body.workspaceId } : {}),
      by: { userId: userOf(req).id },
    });
    if (r.needsConfirm)
      throw conflict("Discarding also removes commits made in the app. Confirm to go ahead.", { reason: "needs_confirm" });
    return sessionDtoOf(req, await mustSession(req, s.id));
  });

  app.post("/api/sessions/:id/pr", { schema: { params: idParam, body: pullRequestInput, response: { 201: approvalSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const s = await mustSession(req, req.params.id);
    const { approvalId } = await engine.sessions.requestPr(space, s.id, {
      ...(req.body.title ? { title: req.body.title } : {}),
      ...(req.body.body ? { body: req.body.body } : {}),
      ...(req.body.workspaceId ? { workspaceId: req.body.workspaceId } : {}),
      by: { userId: userOf(req).id },
    });
    return reply.code(201).send(approvalDto(await engine.approvals.view(space, approvalId)));
  });
}
