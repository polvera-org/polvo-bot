// Serving a chat's stored attachment (#717): the bytes from the host's store, inline only for a
// picture and as a download otherwise, and the view the Files screen reads. The caller has already
// found the row through the chat in the caller's space; nothing here takes a path from a request.
//
// The header rows follow docs/plans/chat-files-and-previews.architecture.md 2.1 for `image` and
// `download`. HTML and PDF previews (#716) add their rows through its shared `previewHeaders`; until
// then those types are downloads here.
import type { FileHandle } from "node:fs/promises";

import { attachmentPreviewOf } from "@polvo/base";
import type { Attachment } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { CHAT_FILE_TEXT_MAX_BYTES, type ChatFileDto } from "@polvo/shared";
import { openAttachment } from "@polvo/workspaces";
import type { FastifyReply, FastifyRequest } from "fastify";

import { etagMatches } from "../http/etag.js";
import { attachmentsDirOf } from "./deliver.js";

const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";
const DOWNLOAD_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'";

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
 * Sends `fh` (closed here) as `row`: a picture inline unless `download`, anything else as a
 * download with the shown name. The etag is the bytes' hash: an unchanged file is a 304.
 */
export async function sendStored(
  req: FastifyRequest,
  reply: FastifyReply,
  row: Attachment,
  fh: FileHandle,
  o: { download: boolean },
): Promise<FastifyReply> {
  const inline = !o.download && attachmentPreviewOf(row.mediaType) === "image";
  const etag = `"${row.sha256}"`;
  reply
    .header("cache-control", "private, no-cache")
    .header("etag", etag)
    .header("x-content-type-options", "nosniff")
    .header("x-frame-options", "DENY");
  if (inline) reply.header("content-type", row.mediaType).header("content-security-policy", IMAGE_CSP);
  else
    reply
      .header("content-type", "application/octet-stream")
      .header("content-security-policy", DOWNLOAD_CSP)
      .header("content-disposition", attachmentDisposition(row.name));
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

/** What the viewer shows of `row` (`fh` is closed here): redacted text, a picture, or binary. */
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
