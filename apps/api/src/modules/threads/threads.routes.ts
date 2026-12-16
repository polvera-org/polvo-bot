// Threads (chats): the chat list, one agent's chats, its main chat (made on first use), New chat,
// the scroll, sending, attachments, `/clear`, settings (rename and archive included), read, delete.
import { readdir } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { isEngineError } from "@polvo/engine";
import type { CommandResult, MessageAttachment, ThreadPick } from "@polvo/engine";
import {
  getAgent,
  getAttachment,
  getDefaultThread,
  getMessage,
  getRun,
  listAgentThreads,
  listThreadSegments,
  markAttachmentsSent,
} from "@polvo/db";
import type { Thread } from "@polvo/db";
import {
  agentThreadsQuery,
  messageCreateInput,
  messageCreateResult,
  threadCreateInput,
  threadPageQuery,
  threadResetInput,
  threadSchema,
  threadSettingsInput,
} from "@polvo/shared";
import type { WorkspacePick } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { openStored, sendStored } from "../../attachments/serve.js";
import { resolveUploads } from "../../attachments/upload.js";
import { attachmentUrlFor, loadAgentThreads, loadThread, loadThreads, loadTranscript } from "../../dto/load.js";
import { messageDto, runDto } from "../../dto/map.js";
import { spaceOf, userOf } from "../../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../../http/errors.js";
import { AGENT_DELETED, agentGone, mustLiveThread, mustThread } from "./chat-access.js";
import { openReadSafe } from "./open-read-safe.js";

const idParam = z.object({ id: z.uuid() });
const EXT_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** `<lastActivityAt ISO>|<id>` of a page's last chat. */
const cursorOf = (t: Thread): string => `${t.lastActivityAt.toISOString()}|${t.id}`;
function parseCursor(raw: string): { lastActivityAt: Date; id: string } {
  const [at, id] = raw.split("|");
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()) || !id || !z.uuid().safeParse(id).success)
    throw invalid("That page cursor is not valid.");
  return { lastActivityAt: when, id };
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

/**
 * The engine's pick from the wire's: absent fields stay as they are, a harness without a model is
 * Auto, a folder's absent target is its own base. Null when the pick names nothing.
 */
function pickOf(w: Pick<WorkspacePick, "harness" | "model" | "folders">): ThreadPick | null {
  const pick: ThreadPick = {
    ...(w.harness !== undefined ? { harness: w.harness } : {}),
    ...(w.model !== undefined ? { model: w.model } : {}),
    ...(w.folders !== undefined
      ? { folders: w.folders.map((f) => ({ workspaceId: f.workspaceId, baseBranch: f.baseBranch ?? null })) }
      : {}),
  };
  return Object.keys(pick).length > 0 ? pick : null;
}

/** The engine's answer to `/clear`, `/compact` or a settings change, as a reply or a 409. */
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
 * anywhere on the way (or the file itself) is refused (`openReadSafe`). The caller closes `fh`.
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
      // ignore: this checkout has no such attachment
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
      continue; // ignore: a link, or gone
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

export function threadRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get("/api/threads", { schema: { response: { 200: z.object({ items: z.array(threadSchema) }) } } }, async (req) => ({
    items: await loadThreads(spaceOf(req)),
  }));

  app.get("/api/threads/:id", { schema: { params: idParam, response: { 200: threadSchema } } }, async (req) => {
    const t = await mustThread(req, req.params.id);
    return loadThread(spaceOf(req), t);
  });

  // One agent's chats, newest activity first, a page at a time.
  app.get("/api/agents/:id/threads", { schema: { params: idParam, querystring: agentThreadsQuery } }, async (req) => {
    const q = req.query;
    const before = q.before !== undefined ? parseCursor(q.before) : undefined;
    const space = spaceOf(req);
    const agent = await getAgent(space, req.params.id);
    if (!agent) throw notFound("That agent");
    const rows = await listAgentThreads(space, agent.id, {
      archived: q.archived,
      children: q.children,
      limit: q.limit + 1,
      ...(before ? { before } : {}),
    });
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      items: await loadAgentThreads(space, agent, page),
      nextCursor: rows.length > q.limit && last ? cursorOf(last) : null,
    };
  });

  // New chat.
  app.post(
    "/api/agents/:id/threads",
    { schema: { params: idParam, body: threadCreateInput, response: { 201: threadSchema } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const agent = await getAgent(spaceOf(req), req.params.id);
      if (!agent || agent.deletedAt) throw notFound("That agent");
      const ref = await plainWords(
        engine.threads.create(space, agent.id, req.body.title ? { title: req.body.title } : {}),
      );
      const t = await mustThread(req, ref.threadId);
      return reply.code(201).send(await loadThread(spaceOf(req), t));
    },
  );

  // The agent's main chat, made on first use: "Message <agent>" opens it. Get or create, so a
  // repeat (or two at once: `threads_default_uq`) answers the same chat.
  app.post(
    "/api/agents/:id/chat",
    { schema: { params: idParam, response: { 200: threadSchema } } },
    async (req) => {
      const space = spaceOf(req);
      const agent = await getAgent(space, req.params.id);
      if (!agent || agent.deletedAt) throw notFound("That agent");
      if (!agent.directChat)
        throw conflict(`${agent.name} only takes work from other agents. Message its lead instead.`, {
          reason: "no_direct_chat",
        });
      const existing = await getDefaultThread(space, agent.id);
      if (!existing && agent.pausedAt)
        throw conflict(`${agent.name} is paused, so it takes no new work. Resume it on its page first.`, {
          reason: "paused",
        });
      const threadId = existing?.id ?? (await engine.threads.open(space, agent.id)).threadId;
      return loadThread(space, await mustThread(req, threadId));
    },
  );

  app.patch("/api/threads/:id", { schema: { params: idParam, body: threadSettingsInput, response: { 200: threadSchema } } }, async (req) => {
    const space = spaceOf(req);
    const user = userOf(req);
    const body = req.body;
    let t = await mustThread(req, req.params.id);
    if (t.kind !== "agent") throw conflict("A routine's thread has no settings to change.");
    if (t.archivedAt && (await agentGone(req, t))) throw conflict(AGENT_DELETED, { reason: "agent_deleted" });
    // Unarchive first, archive last: the other changes need a live chat.
    if (body.archived === false && t.archivedAt) {
      await engine.threads.unarchive(space, t.id);
      t = await mustThread(req, t.id);
    }
    const changes =
      body.workspaceId !== undefined ||
      body.folders !== undefined ||
      body.harness !== undefined ||
      body.model !== undefined ||
      body.title !== undefined;
    if (changes && t.archivedAt)
      throw conflict("This chat is archived. Unarchive it to change it.", { reason: "archived" });
    if (body.title !== undefined) await engine.threads.rename(space, t.id, body.title);
    const o = {
      by: { userId: user.id },
      ...(body.decision ? { decision: body.decision } : {}),
      ...(body.commitMessage ? { commitMessage: body.commitMessage } : {}),
    };
    // `workspaceId` alone moves the start folder and leaves the extras as they were.
    if (body.workspaceId !== undefined) commandOutcome(await plainWords(engine.threads.changeWorkspace(space, t.id, body.workspaceId, o)));
    const pick = pickOf(body);
    if (pick) commandOutcome(await plainWords(engine.threads.applyPick(space, t.id, pick, o)));
    if (body.archived === true) await engine.threads.archive(space, t.id);
    const fresh = await mustThread(req, t.id);
    return loadThread(spaceOf(req), fresh);
  });

  /**
   * Deletes a chat for good, with its messages, runs and files (`engine.threads.delete`). 409 with
   * `reason`: `default_chat`, `protected` (a plugin keeps it), `child_chat`, `lead_chat`, `busy`,
   * `not_a_chat` (a routine's thread). Archived chats and a deleted agent's chats may be deleted;
   * a deleted agent's lead chat has its open children stopped and dropped first.
   */
  app.delete("/api/threads/:id", { schema: { params: idParam } }, async (req, reply) => {
    const t = await mustThread(req, req.params.id);
    await engine.threads.delete(spaceOf(req), t.id, { by: { userId: userOf(req).id } });
    return reply.code(204).send();
  });

  app.get("/api/threads/:id/messages", { schema: { params: idParam, querystring: threadPageQuery } }, async (req) => {
    const space = spaceOf(req);
    const t = await mustThread(req, req.params.id);
    return loadTranscript(space, engine, t, {
      ...(req.query.before !== undefined ? { before: req.query.before } : {}),
      limit: req.query.limit,
    });
  });

  app.post(
    "/api/threads/:id/messages",
    { schema: { params: idParam, body: messageCreateInput, response: { 201: messageCreateResult } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const user = userOf(req);
      const t = await mustLiveThread(req, req.params.id);
      if (t.kind !== "agent") throw conflict("A routine's thread takes no messages.");
      // Uploads kept by the host (#718), placed again in the chat's folder when it lost them; an
      // id without a row is a picture from before, found in the chat's checkouts.
      let attachments: MessageAttachment[] = [];
      if (req.body.attachmentIds.length) {
        const segments = await listThreadSegments(spaceOf(req), t.id);
        const roots = segments.reverse().map((s) => s.checkoutPath);
        const resolved = await resolveUploads({ dataDir: ctx.deps.config.dataDir, engine }, space, t.id, req.body.attachmentIds, async (id) => {
          const found = await findAttachment(roots, id);
          if (!found) return null;
          await found.fh.close();
          return { path: found.rel, mime: found.mime };
        });
        if (!resolved) throw invalid("A file is gone. Attach it again.");
        attachments = resolved;
      }
      // The composer's pick first: refused, the message is not stored and nothing runs (I4).
      const pick = req.body.workspace ? pickOf(req.body.workspace) : null;
      if (pick)
        commandOutcome(
          await plainWords(
            engine.threads.applyPick(space, t.id, pick, {
              by: { userId: user.id },
              ...(req.body.workspace?.decision ? { decision: req.body.workspace.decision } : {}),
              ...(req.body.workspace?.commitMessage ? { commitMessage: req.body.workspace.commitMessage } : {}),
            }),
          ),
        );
      const key = req.headers["idempotency-key"];
      const sent = await plainWords(engine.threads.send(space, t.id, {
        text: req.body.text,
        origin: { kind: "owner", userId: user.id },
        ...(attachments.length ? { attachments } : {}),
        ...(typeof key === "string" && key.length <= 200 ? { idempotencyKey: `thread:${t.id}:${key}` } : {}),
      }));
      await markAttachmentsSent(space, t.id, req.body.attachmentIds, sent.messageId);
      const message = await getMessage(space, sent.messageId);
      const run = sent.kind === "started" ? await getRun(space, sent.runId) : null;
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
      const m = await getMessage(spaceOf(req), req.params.messageId);
      if (!m || m.threadId !== t.id) throw notFound("That message");
      const removed = await engine.threads.removeQueued(space, t.id, m.id);
      if (!removed) throw conflict("That message was sent already.");
      return reply.code(204).send();
    },
  );

  app.get(
    "/api/threads/:id/attachments/:attachmentId",
    {
      config: { spaceFromQuery: true },
      schema: {
        params: z.object({ id: z.uuid(), attachmentId: z.uuid() }),
        querystring: z.object({ space: z.string().optional(), download: z.enum(["1"]).optional() }),
      },
    },
    async (req, reply) => {
      const t = await mustThread(req, req.params.id);
      // A file the host keeps for the chat (#717): from its store, by the chat and the id.
      const stored = await getAttachment(spaceOf(req), t.id, req.params.attachmentId);
      if (stored) {
        const fh = await openStored(ctx.deps.config.dataDir, spaceOf(req), stored);
        if (!fh) throw notFound("That file");
        return sendStored(req, reply, stored, fh, { download: req.query.download === "1", redact: (text) => ctx.deps.redactor.redact(text) });
      }
      // A picture uploaded before the store: from the chat's checkouts.
      const segments = await listThreadSegments(spaceOf(req), t.id);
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
    return loadThread(spaceOf(req), fresh);
  });

  app.post("/api/threads/:id/read", { schema: { params: idParam, response: { 200: threadSchema } } }, async (req) => {
    const space = spaceOf(req);
    const t = await mustThread(req, req.params.id);
    await engine.threads.markRead(space, t.id);
    const fresh = await mustThread(req, t.id);
    return loadThread(spaceOf(req), fresh);
  });
}

