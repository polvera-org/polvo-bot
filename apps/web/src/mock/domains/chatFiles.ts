import type { ChatFileDto } from "@polvo/shared";

import { chatFileFixture } from "../fixtures/chatFiles";
import { mockRaw } from "../fixtures/previews";
import { HttpError, route, type MockContext } from "../http";
import { T, type ThreadRow } from "../types";
import { getInSpace } from "./util";

/**
 * Files delivered to a chat (#717): `GET /threads/:id/attachments/:aid` (a picture, a PDF or an
 * .html page's text for its preview, anything else as a download; `?download=1` always a download) and `.../file` (what the Files
 * screen shows). Rows are made by the `files` scenario (`scripts.ts`); their bytes are fixtures.
 */

export const CHAT_FILES = "chatFiles";

export interface ChatFileRow {
  id: string;
  spaceId: string;
  threadId: string;
  /** `fixtures/chatFiles.ts`. */
  key: string;
  createdAt: string;
}

/** The row, found through the chat in the caller's space, as the API finds it. */
function open(ctx: MockContext) {
  const thread = getInSpace<ThreadRow>(ctx, T.threads, ctx.params.id ?? "", "Chat");
  const row = ctx.db.table<ChatFileRow>(CHAT_FILES).get(ctx.params.attachmentId ?? "");
  const fixture = row && row.threadId === thread.id ? chatFileFixture(row.key) : undefined;
  if (!row || !fixture) throw new HttpError("not_found", "That file not found");
  return { row, fixture };
}

/** `attachment; filename*=UTF-8''<name>`, as the API sends it. */
const disposition = (name: string) => `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

export const routes = [
  route("GET", "/threads/:id/attachments/:attachmentId/file", (ctx): ChatFileDto => {
    const { row, fixture } = open(ctx);
    return {
      id: row.id,
      threadId: row.threadId,
      name: fixture.name,
      bytes: fixture.bytes.length,
      mediaType: fixture.mediaType,
      origin: "agent",
      createdAt: row.createdAt,
      content: fixture.content,
    };
  }),

  route("GET", "/threads/:id/attachments/:attachmentId", (ctx) => {
    const { fixture } = open(ctx);
    const shown =
      ctx.query.get("download") === "1"
        ? null
        : mockRaw(fixture.name, fixture.content, fixture.bytes);
    const type = shown?.type ?? "application/octet-stream";
    const body = shown?.body ?? fixture.bytes;
    return new Response(new Blob([body as BlobPart], { type }), {
      headers: {
        "content-type": type,
        "content-length": String(body.length),
        "x-content-type-options": "nosniff",
        ...(shown ? {} : { "content-disposition": disposition(fixture.name) }),
      },
    });
  }),
];
