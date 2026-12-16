// A file the owner attaches to a chat (#718): any type, at most 50 MB. The upload streams into the
// host's attachment store (counted as it arrives, so the cap holds whatever the request says) and
// is recorded as the chat's row; then the agent's copy is placed in the chat's folder, from the
// store, so the run opens the original bytes by path. The type is decided here from the bytes and
// the name, never the sender's word. Nothing is held whole in memory. Sending a message names the
// uploads by id (`resolveUploads`): each is placed again if the chat's folder lost its copy.
import { randomUUID } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";

import { MAX_ATTACHMENT_BYTES, attachmentPreviewOf, detectMediaType, safeAttachmentName } from "@polvo/base";
import { deleteStagedAttachment, ensureCurrentSegment, getAttachment, insertAttachments } from "@polvo/db";
import type { Attachment } from "@polvo/db";
import type { Engine, MessageAttachment } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import type { AttachmentDto } from "@polvo/shared";
import { isWorkspaceError, openAttachment, removeAttachment, writeAttachment } from "@polvo/workspaces";

import { invalid } from "../http/errors.js";
import { attachmentsDirOf } from "./deliver.js";

/** The refusal of a file over the cap, the same wherever it is noticed. */
export const tooLarge = () =>
  invalid("That file is larger than 50 MB.", { reason: "too_large", limit: MAX_ATTACHMENT_BYTES });

/** Bytes of a stored picture read for its width and height (a JPEG's frame header may sit behind its metadata). */
const PICTURE_HEAD_BYTES = 1024 * 1024;

export interface UploadDeps {
  dataDir: string;
  engine: Pick<Engine, "sessions">;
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

async function headOf(fh: FileHandle, n: number): Promise<Buffer> {
  const buf = Buffer.alloc(n);
  let got = 0;
  while (got < n) {
    const { bytesRead } = await fh.read(buf, got, n - got, got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return buf.subarray(0, got);
}

/** The chat's row as the composer and the transcript show it. */
export async function uploadDto(
  dataDir: string,
  space: SpaceRef,
  row: Attachment,
  url: (id: string) => string,
): Promise<AttachmentDto> {
  const preview = attachmentPreviewOf(row.mediaType);
  let size: { width: number; height: number } | null = null;
  if (preview === "image") {
    // ignore: a picture whose store copy cannot be read just has no known size
    const fh = await openAttachment(attachmentsDirOf(dataDir, space, row.threadId), row.id).catch(() => null);
    if (fh) {
      try {
        size = imageSize(await headOf(fh, Math.min(row.bytes, PICTURE_HEAD_BYTES)));
      } finally {
        await fh.close();
      }
    }
  }
  return {
    id: row.id,
    name: row.name,
    mediaType: row.mediaType,
    sizeBytes: row.bytes,
    url: url(row.id),
    width: size && size.width > 0 ? size.width : null,
    height: size && size.height > 0 ? size.height : null,
    preview,
  };
}

/** Places the agent's copy of `row` in the chat's current folder, from the store. */
async function place(deps: UploadDeps, space: SpaceRef, row: Attachment): Promise<string> {
  const segment = await ensureCurrentSegment(space, row.threadId);
  const dir = attachmentsDirOf(deps.dataDir, space, row.threadId);
  const placed = await deps.engine.sessions.saveAttachment(space, segment.id, {
    id: row.id,
    name: row.name,
    bytes: row.bytes,
    open: async (): Promise<Readable> => {
      const fh = await openAttachment(dir, row.id);
      if (row.bytes > 0) return fh.createReadStream({ start: 0, end: row.bytes - 1 });
      await fh.close();
      return Readable.from([]);
    },
  });
  return placed.path;
}

/**
 * Stores `file` as an upload to `threadId` and places the agent's copy. Over the cap: 400
 * `too_large` and nothing is kept. A failure after the bytes are stored removes them and the row.
 */
export async function storeUpload(
  deps: UploadDeps,
  space: SpaceRef,
  threadId: string,
  file: { filename: string; file: Readable & { truncated?: boolean } },
): Promise<Attachment> {
  const dir = attachmentsDirOf(deps.dataDir, space, threadId);
  const id = randomUUID();
  const name = safeAttachmentName(file.filename);
  let w: Awaited<ReturnType<typeof writeAttachment>>;
  try {
    w = await writeAttachment({ dir, id, from: file.file, maxBytes: MAX_ATTACHMENT_BYTES });
  } catch (err) {
    if (isWorkspaceError(err, "toolarge")) throw tooLarge();
    throw err;
  }
  // The parser cut it short (its own cap is one byte past ours): never kept as if whole.
  if (file.file.truncated) {
    await removeAttachment(dir, id);
    throw tooLarge();
  }
  let row: Attachment | null = null;
  try {
    const [made] = await insertAttachments(space, [
      {
        id,
        threadId,
        origin: "upload",
        name,
        mediaType: detectMediaType(name, w.head),
        bytes: w.bytes,
        sha256: w.sha256,
        sourceRoot: null,
        sourcePath: null,
        runId: null,
      },
    ]);
    if (!made) throw new Error("storeUpload: the row was not recorded");
    row = made.attachment;
    await place(deps, space, row);
    return row;
  } catch (err) {
    if (row) await deleteStagedAttachment(space, threadId, id).catch(() => undefined); // ignore: the chat's delete takes it
    await removeAttachment(dir, id).catch(() => undefined); // ignore: the chat's folder goes with it
    throw err;
  }
}

/**
 * The message's attachments for `ids` of `threadId`: an upload kept by the host is placed again if
 * the chat's current folder lacks it (the chat moved folder since), and named in full. An id with no
 * row is a picture from before the store, found by `legacy`. Null when one is unknown.
 */
export async function resolveUploads(
  deps: UploadDeps,
  space: SpaceRef,
  threadId: string,
  ids: readonly string[],
  legacy: (id: string) => Promise<{ path: string; mime: string } | null>,
): Promise<MessageAttachment[] | null> {
  const out: MessageAttachment[] = [];
  for (const id of ids) {
    const row = await getAttachment(space, threadId, id);
    if (row && row.origin === "upload") {
      const path = await place(deps, space, row);
      out.push({ path, mime: row.mediaType, id: row.id, name: row.name, bytes: row.bytes });
      continue;
    }
    if (row) return null;
    const old = await legacy(id);
    if (!old) return null;
    out.push(old);
  }
  return out;
}

/** Removes an upload no message has sent yet: its row and the host's copy. False when there is none. */
export async function removeUpload(dataDir: string, space: SpaceRef, threadId: string, id: string): Promise<boolean> {
  const row = await deleteStagedAttachment(space, threadId, id);
  if (!row) return false;
  await removeAttachment(attachmentsDirOf(dataDir, space, threadId), id);
  return true;
}
