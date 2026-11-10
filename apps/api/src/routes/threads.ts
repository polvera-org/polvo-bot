// Threads: the chat list, the scroll, sending, attachments, `/new` and `/clear`, settings, read.
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { isEngineError } from "@polvo/engine";
import type { CommandResult } from "@polvo/engine";
import { openReadSafe } from "@polvo/pages";
import { getAgent, getCurrentSegment, getMessage, getRun, getThread, listThreadSegments } from "@polvo/db";
import type { Thread } from "@polvo/db";
import {
  ATTACHMENT_MEDIA_TYPES,
  MAX_ATTACHMENT_BYTES,
  attachmentCreateInput,
  attachmentSchema,
  messageCreateInput,
  messageCreateResult,
  threadPageQuery,
  threadResetInput,
  threadSchema,
  threadSettingsInput,
} from "@polvo/shared";
import type { AttachmentDto } from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { attachmentUrlFor, loadThread, loadThreads, loadTranscript } from "../dto/load.js";
import { messageDto, runDto } from "../dto/map.js";
import { inSpace, spaceOf, userOf } from "../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../http/errors.js";

const idParam = z.object({ id: z.uuid() });
const EXT_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** A thread to read. A deleted agent's thread is archived with it and stays readable. */
async function mustThread(req: FastifyRequest, id: string): Promise<Thread> {
  const t = await inSpace(req, async (db) => {
    const row = await getThread(db, id);
    if (!row?.archivedAt) return row;
    const agent = row.agentId ? await getAgent(db, row.agentId) : null;
    return agent?.deletedAt ? row : null;
  });
  if (!t) throw notFound("That chat");
  return t;
}

/** A thread to act in: not the read-only thread of a deleted agent. */
async function mustLiveThread(req: FastifyRequest, id: string): Promise<Thread> {
  const t = await mustThread(req, id);
  if (t.archivedAt)
    throw conflict("This agent was deleted. Its chat stays here to read, but takes no new messages.", {
      reason: "agent_deleted",
    });
  return t;
}

/**
 * Engine refusals the owner reads as they are, except the ones worded for developers ("harness"):
 * those get plain words and a `reason` the screen can act on.
 */
async function plainWords<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isEngineError(err, "harness_unavailable"))
      throw conflict(
        "The program this agent thinks with is not switched on or not ready here. Check Settings › Plugins, or pick another one under Thinks with.",
        { reason: "program_unavailable" },
      );
    throw err;
  }
}

/** The engine's answer to `/new`, `/clear` or a settings change, as a reply or a 409. */
function commandOutcome(r: CommandResult): void {
  if (r.ok) return;
  if (r.reason === "busy")
    throw conflict("The agent is working. Stop it or wait for it to finish first.", { reason: "busy", runId: r.runId });
  throw conflict("This folder has unsaved work. Commit it, discard it, or carry it over.", {
    reason: "unsaved_work",
    files: r.files,
    additions: r.additions,
    deletions: r.deletions,
    appCommits: r.appCommits,
    options: r.options,
  });
}

/**
 * Where an attachment uploaded to this thread lives: `.polvo/attachments/<id>/<file>` in a
 * segment's checkout, opened read-only. The checkout is agent-writable, so a symbolic link
 * anywhere on the way (or the file itself) is refused, as `@polvo/pages` opens deploys. The caller
 * closes `fh`.
 */
async function findAttachment(
  checkouts: (string | null)[],
  id: string,
): Promise<{ fh: FileHandle; rel: string; mime: string; size: number } | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  for (const root of checkouts) {
    if (!root) continue;
    const dir = path.join(root, ".polvo", "attachments", id);
    let files: string[];
    try {
      files = (await readdir(dir)).sort();
    } catch {
      continue;
    }
    const file = files[0];
    if (!file) continue;
    const mime = EXT_MIME[path.extname(file).slice(1).toLowerCase()];
    if (!mime) continue;
    const rel = `.polvo/attachments/${id}/${file}`;
    let fh: FileHandle;
    try {
      fh = await openReadSafe(root, rel);
    } catch {
      continue; // a link, or gone
    }
    const s = await fh.stat();
    if (!s.isFile()) {
      await fh.close();
      continue;
    }
    return { fh, rel, mime, size: s.size };
  }
  return null;
}

/** Width and height from a PNG, GIF or JPEG header; null when the format is not read here. */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length > 10 && buf.toString("ascii", 0, 3) === "GIF") return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1]!;
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return null;
}

async function readUpload(req: FastifyRequest): Promise<{ name: string; mediaType: string; data: Buffer }> {
  if (req.isMultipart()) {
    const file = await req.file();
    if (!file) throw invalid("Attach a picture.");
    const data = await file.toBuffer();
    if (file.file.truncated) throw invalid("That picture is larger than 10 MB.");
    return { name: file.filename || "picture", mediaType: file.mimetype, data };
  }
  const body = attachmentCreateInput.parse(req.body);
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(body.dataUrl);
  if (!m) throw invalid("The picture must be a base64 data URL.");
  return { name: body.name, mediaType: body.mediaType, data: Buffer.from(m[2]!, "base64") };
}

export function threadRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get("/api/threads", { schema: { response: { 200: z.object({ items: z.array(threadSchema) }) } } }, async (req) => ({
    items: await inSpace(req, (db) => loadThreads(db)),
  }));

  app.get("/api/threads/:id", { schema: { params: idParam, response: { 200: threadSchema } } }, async (req) => {
    const t = await mustThread(req, req.params.id);
    return inSpace(req, (db) => loadThread(db, t));
  });

  app.patch("/api/threads/:id", { schema: { params: idParam, body: threadSettingsInput, response: { 200: threadSchema } } }, async (req) => {
    const space = spaceOf(req);
    const user = userOf(req);
    const t = await mustLiveThread(req, req.params.id);
    if (t.kind !== "agent") throw conflict("A routine's thread has no settings to change.");
    const body = req.body;
    const o = {
      by: { userId: user.id },
      ...(body.decision ? { decision: body.decision } : {}),
      ...(body.commitMessage ? { commitMessage: body.commitMessage } : {}),
    };
    if (body.workspaceId !== undefined) commandOutcome(await plainWords(engine.threads.changeWorkspace(space, t.id, body.workspaceId, o)));
    if (body.harness !== undefined || body.model !== undefined) {
      const current = await inSpace(req, (db) => getCurrentSegment(db, t.id));
      const harness = body.harness ?? current?.harness ?? null;
      if (!harness) throw invalid("Pick a program first, then a model.");
      commandOutcome(await plainWords(engine.threads.setModel(space, t.id, { harness, model: body.model ?? null }, o)));
    }
    const fresh = await mustThread(req, t.id);
    return inSpace(req, (db) => loadThread(db, fresh));
  });

  app.get("/api/threads/:id/messages", { schema: { params: idParam, querystring: threadPageQuery } }, async (req) => {
    const space = spaceOf(req);
    const t = await mustThread(req, req.params.id);
    return inSpace(req, (db) =>
      loadTranscript(db, engine, space, t, {
        ...(req.query.before !== undefined ? { before: req.query.before } : {}),
        limit: req.query.limit,
      }),
    );
  });

  app.post(
    "/api/threads/:id/messages",
    { schema: { params: idParam, body: messageCreateInput, response: { 201: messageCreateResult } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const user = userOf(req);
      const t = await mustLiveThread(req, req.params.id);
      if (t.kind !== "agent") throw conflict("A routine's thread takes no messages.");
      const attachments: { path: string; mime: string }[] = [];
      if (req.body.attachmentIds.length) {
        const segments = await inSpace(req, (db) => listThreadSegments(db, t.id));
        const roots = segments.reverse().map((s) => s.checkoutPath);
        for (const id of req.body.attachmentIds) {
          const found = await findAttachment(roots, id);
          if (!found) throw invalid("A picture is gone. Attach it again.");
          await found.fh.close();
          attachments.push({ path: found.rel, mime: found.mime });
        }
      }
      const key = req.headers["idempotency-key"];
      const sent = await plainWords(engine.threads.send(space, t.id, {
        text: req.body.text,
        origin: { kind: "owner", userId: user.id },
        ...(attachments.length ? { attachments } : {}),
        ...(typeof key === "string" && key.length <= 200 ? { idempotencyKey: `thread:${t.id}:${key}` } : {}),
      }));
      const { message, run } = await inSpace(req, async (db) => ({
        message: await getMessage(db, sent.messageId),
        run: sent.kind === "started" ? await getRun(db, sent.runId) : null,
      }));
      if (!message) throw new ApiError("internal", "The message was not saved.");
      return reply.code(201).send({
        message: messageDto(message, attachmentUrlFor(space, t.id)),
        run: run ? runDto(run) : null,
      });
    },
  );

  app.delete(
    "/api/threads/:id/messages/:messageId",
    { schema: { params: z.object({ id: z.uuid(), messageId: z.uuid() }) } },
    async (req, reply) => {
      const space = spaceOf(req);
      const t = await mustLiveThread(req, req.params.id);
      const m = await inSpace(req, (db) => getMessage(db, req.params.messageId));
      if (!m || m.threadId !== t.id) throw notFound("That message");
      const removed = await engine.threads.removeQueued(space, t.id, m.id);
      if (!removed) throw conflict("That message was sent already.");
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/threads/:id/attachments",
    { bodyLimit: Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 64 * 1024, schema: { params: idParam, response: { 201: attachmentSchema } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const t = await mustLiveThread(req, req.params.id);
      if (t.kind !== "agent" || !t.agentId) throw conflict("A routine's thread takes no pictures.");
      const upload = await readUpload(req);
      if (!(ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(upload.mediaType))
        throw invalid("Attach a PNG, JPEG, WebP or GIF picture.");
      if (upload.data.length === 0) throw invalid("That picture is empty.");
      if (upload.data.length > MAX_ATTACHMENT_BYTES) throw invalid("That picture is larger than 10 MB.");
      const ref = await engine.threads.open(space, t.agentId);
      const id = randomUUID();
      const saved = await engine.sessions.saveAttachment(space, ref.sessionId, { messageId: id, data: upload.data });
      const size = imageSize(upload.data);
      const dto: AttachmentDto = {
        id,
        name: upload.name,
        mediaType: saved.mime as AttachmentDto["mediaType"],
        sizeBytes: upload.data.length,
        url: attachmentUrlFor(space, t.id)(id),
        width: size && size.width > 0 ? size.width : null,
        height: size && size.height > 0 ? size.height : null,
      };
      return reply.code(201).send(dto);
    },
  );

  app.get(
    "/api/threads/:id/attachments/:attachmentId",
    { config: { spaceFromQuery: true }, schema: { params: z.object({ id: z.uuid(), attachmentId: z.uuid() }) } },
    async (req, reply) => {
      const t = await mustThread(req, req.params.id);
      const segments = await inSpace(req, (db) => listThreadSegments(db, t.id));
      const found = await findAttachment(segments.reverse().map((s) => s.checkoutPath), req.params.attachmentId);
      if (!found) throw notFound("That picture");
      return reply
        .header("content-type", found.mime)
        .header("content-length", String(found.size))
        .header("cache-control", "private, max-age=86400")
        .header("x-content-type-options", "nosniff")
        .send(found.fh.createReadStream());
    },
  );

  app.post("/api/threads/:id/reset", { schema: { params: idParam, body: threadResetInput, response: { 200: threadSchema } } }, async (req) => {
    const space = spaceOf(req);
    const user = userOf(req);
    const t = await mustLiveThread(req, req.params.id);
    if (t.kind !== "agent") throw conflict("A routine's thread cannot be reset.");
    commandOutcome(
      await engine.threads.command(space, t.id, {
        kind: req.body.mode,
        by: { userId: user.id },
        ...(req.body.decision ? { decision: req.body.decision } : {}),
        ...(req.body.commitMessage ? { commitMessage: req.body.commitMessage } : {}),
      }),
    );
    const fresh = await mustThread(req, t.id);
    return inSpace(req, (db) => loadThread(db, fresh));
  });

  app.post("/api/threads/:id/read", { schema: { params: idParam, response: { 200: threadSchema } } }, async (req) => {
    const space = spaceOf(req);
    const t = await mustThread(req, req.params.id);
    await engine.threads.markRead(space, t.id);
    const fresh = await mustThread(req, t.id);
    return inSpace(req, (db) => loadThread(db, fresh));
  });
}

