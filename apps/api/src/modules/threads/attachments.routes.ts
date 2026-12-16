// A chat's files (#717, #718): the owner's upload of any type (multipart, one file, at most
// 50 MB), taking back an upload not sent yet, and a file as the Files screen reads it (redacted
// text, a picture, or binary). The bytes themselves are `GET /api/threads/:id/attachments/
// :attachmentId` (threads.routes.ts), inline for a picture or as a download. Every route finds the
// chat in the caller's space first, then the file by that chat and its id.
import { MAX_ATTACHMENT_BYTES } from "@polvo/base";
import { getAttachment, getThread } from "@polvo/db";
import { attachmentSchema, chatFileSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { openStored, storedView } from "../../attachments/serve.js";
import { removeUpload, storeUpload, tooLarge, uploadDto } from "../../attachments/upload.js";
import { attachmentUrlFor } from "../../dto/load.js";
import { spaceOf } from "../../http/context.js";
import { conflict, invalid, notFound } from "../../http/errors.js";
import { mustLiveThread } from "./chat-access.js";

const params = z.object({ id: z.uuid(), attachmentId: z.uuid() });

/** A request this much over the cap is refused from its length, before any byte is read: room for the form's own framing. */
const FRAMING_BYTES = 1024 * 1024;

export function threadAttachmentRoutes(app: ZApp, ctx: RouteContext): void {
  const { redactor, config, engine } = ctx.deps;

  /**
   * One file for the next message, as multipart form data (one file part). Any name and type; the
   * server decides the type from the bytes. 400 `too_large` (`limit`) past 50,000,000 bytes.
   */
  app.post(
    "/api/threads/:id/attachments",
    { schema: { params: z.object({ id: z.uuid() }), response: { 201: attachmentSchema } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const t = await mustLiveThread(req, req.params.id);
      if (t.kind !== "agent" || !t.agentId) throw conflict("A routine's thread takes no files.");
      const length = Number(req.headers["content-length"]);
      if (Number.isFinite(length) && length > MAX_ATTACHMENT_BYTES + FRAMING_BYTES)
        throw tooLarge();
      if (!req.isMultipart()) throw invalid("Send the file as multipart form data.");
      // The parser's cap is one byte past ours: the store counts, and refuses the byte past 50 MB.
      const file = await req.file({
        limits: { fileSize: MAX_ATTACHMENT_BYTES + 1, files: 1 },
        throwFileSizeLimit: false,
      });
      if (!file) throw invalid("Attach a file.");
      const row = await storeUpload({ dataDir: config.dataDir, engine }, space, t.id, file);
      return reply
        .code(201)
        .send(await uploadDto(config.dataDir, space, row, attachmentUrlFor(space, t.id)));
    },
  );

  /** Takes back an upload no message has sent yet. 409 for a sent upload or an agent's file. */
  app.delete(
    "/api/threads/:id/attachments/:attachmentId",
    { schema: { params } },
    async (req, reply) => {
      const space = spaceOf(req);
      const t = await mustLiveThread(req, req.params.id);
      if (await removeUpload(config.dataDir, space, t.id, req.params.attachmentId))
        return reply.code(204).send();
      if (await getAttachment(space, t.id, req.params.attachmentId))
        throw conflict("That file was sent already.", { reason: "sent" });
      throw notFound("That file");
    },
  );

  app.get(
    "/api/threads/:id/attachments/:attachmentId/file",
    { schema: { params, response: { 200: chatFileSchema } } },
    async (req) => {
      const space = spaceOf(req);
      const t = await getThread(space, req.params.id);
      if (!t) throw notFound("That chat");
      const row = await getAttachment(space, t.id, req.params.attachmentId);
      if (!row) throw notFound("That file");
      const fh = await openStored(config.dataDir, space, row);
      if (!fh) throw notFound("That file");
      return storedView(row, fh, (text) => redactor.redact(text));
    },
  );
}
