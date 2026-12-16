// Serving a chat's stored attachment (#717): the bytes from the host's store for a preview or as a
// download, and the view the Files screen reads. The caller has already found the row through the
// chat in the caller's space; nothing here takes a path from a request.
//
// A preview goes through the shared header policy of Files (`previewHeaders`, #716): a picture
// inline, a PDF for the browser's own viewer, and an .html page as the same redacted text the view
// shows. Anything else, a page too big for the view, and every `download` are downloads.
import type { FileHandle } from "node:fs/promises";

import { attachmentPreviewOf } from "@polvo/base";
import { sha256Hex } from "@polvo/base/node";
import type { Attachment } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { CHAT_FILE_TEXT_MAX_BYTES, type ChatFileDto } from "@polvo/shared";
import { openAttachment } from "@polvo/workspaces";
import type { FastifyReply, FastifyRequest } from "fastify";

import { etagMatches } from "../http/etag.js";
import { previewHeaders } from "../http/preview-headers.js";
import { attachmentsDirOf } from "./deliver.js";

/** `attachment; filename="<ascii>"; filename*=UTF-8''<name>`: every browser gets the real name. */
export function attachmentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** The stored bytes of `row`, open; null when the store has no such file. The caller closes it. */
export async function openStored(dataDir: string, space: SpaceRef, row: Attachment): Promise<FileHandle | null> {
  return openAttachment(attachmentsDirOf(dataDir, space, row.threadId), row.id).catch(() => null); // ignore: gone from the store, so not found
}

/**
 * Sends `fh` (closed here) as `row`, unless `download` for its preview: a picture or a PDF as
 * stored, an .html page no bigger than the view's limit as its redacted text. Anything else is a
 * download with the shown name. The etag is of what is sent: the bytes' hash, or the page's.
 */
export async function sendStored(
  req: FastifyRequest,
  reply: FastifyReply,
  row: Attachment,
  fh: FileHandle,
  o: { download: boolean; redact: (text: string) => string },
): Promise<FastifyReply> {
  const preview = o.download ? "none" : attachmentPreviewOf(row.mediaType);
  if (preview === "html" && row.bytes <= CHAT_FILE_TEXT_MAX_BYTES) {
    let page: Buffer;
    try {
      page = Buffer.from(o.redact((await head(fh, CHAT_FILE_TEXT_MAX_BYTES)).toString("utf8")), "utf8");
    } finally {
      await fh.close();
    }
    const etag = `"${sha256Hex(page)}"`;
    previewHeaders(reply, "html", { mime: row.mediaType });
    reply.header("etag", etag);
    if (etagMatches(req.headers["if-none-match"], etag)) return reply.code(304).send();
    return reply.header("content-length", String(page.length)).send(page);
  }
  const kind = preview === "image" || preview === "pdf" ? preview : "download";
  const etag = `"${row.sha256}"`;
  previewHeaders(reply, kind, { mime: row.mediaType, name: row.name });
  reply.header("etag", etag);
  // A download names the file for every browser, an ASCII fallback included.
  if (kind === "download") reply.header("content-disposition", attachmentDisposition(row.name));
  if (etagMatches(req.headers["if-none-match"], etag)) {
    await fh.close();
    return reply.code(304).send();
  }
  reply.header("content-length", String(row.bytes));
  if (row.bytes === 0) {
    await fh.close();
    return reply.send(Buffer.alloc(0));
  }
  // Only the bytes recorded: the store's file never changes, and the length must hold.
  return reply.send(fh.createReadStream({ start: 0, end: row.bytes - 1 }));
}

/** `fh`'s first `n` bytes (fewer at the end of the file). */
async function head(fh: FileHandle, n: number): Promise<Buffer> {
  const buf = Buffer.alloc(n);
  let got = 0;
  while (got < n) {
    const { bytesRead } = await fh.read(buf, got, n - got, got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return buf.subarray(0, got);
}

/** What the viewer shows of `row` (`fh` is closed here): redacted text, a picture, a PDF, or binary. */
export async function storedView(
  row: Attachment,
  fh: FileHandle,
  redact: (text: string) => string,
): Promise<ChatFileDto> {
  const base = {
    id: row.id,
    threadId: row.threadId,
    name: row.name,
    bytes: row.bytes,
    mediaType: row.mediaType,
    origin: row.origin,
    createdAt: row.createdAt.toISOString(),
  };
  try {
    const preview = attachmentPreviewOf(row.mediaType);
    if (preview === "image") {
      return { ...base, content: { kind: "image", mime: row.mediaType as "image/png" | "image/jpeg" | "image/gif" | "image/webp" } };
    }
    if (preview === "pdf") return { ...base, content: { kind: "pdf" } };
    if (preview === "text" || preview === "html") {
      if (row.bytes > CHAT_FILE_TEXT_MAX_BYTES) return { ...base, content: { kind: "too_large", limit: CHAT_FILE_TEXT_MAX_BYTES } };
      const text = (await head(fh, CHAT_FILE_TEXT_MAX_BYTES)).toString("utf8");
      return { ...base, content: { kind: "text", text: redact(text) } };
    }
    return { ...base, content: { kind: "binary" } };
  } finally {
    await fh.close();
  }
}
