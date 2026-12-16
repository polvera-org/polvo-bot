// A file delivered to a chat, as the Files screen reads it (#717): what it is and its content
// (redacted text, a picture, or binary). The bytes themselves are `GET /api/threads/:id/
// attachments/:attachmentId` (threads.routes.ts), inline for a picture or as a download. Both find
// the chat in the caller's space first, then the file by that chat and its id.
import { getAttachment, getThread } from "@polvo/db";
import { chatFileSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { openStored, storedView } from "../../attachments/serve.js";
import { spaceOf } from "../../http/context.js";
import { notFound } from "../../http/errors.js";

const params = z.object({ id: z.uuid(), attachmentId: z.uuid() });

export function threadAttachmentRoutes(app: ZApp, ctx: RouteContext): void {
  const { redactor, config } = ctx.deps;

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
