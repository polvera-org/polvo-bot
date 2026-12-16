// The host's attachment store (#717, docs/plans/chat-files-and-previews.architecture.md 2.4): one
// folder per chat under `<dataDir>/attachments/<hex>/<threadId>/`, owned by the host (0700, files
// 0600), never given to a run. A file is named by its attachment id (a uuid) and written through a
// temp file in the same folder, renamed into place once whole. Bytes are counted while they
// stream, so the cap holds whatever the source says its size is; past it the temp file goes.
// Nothing here follows a link: not the folder, not the file.
import { createHash } from "node:crypto";
import { constants as fsc } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { isErrno } from "@polvo/base/node";

import { WorkspaceError } from "./errors.js";

/** How many first bytes `writeAttachment` hands back, for the caller to decide the type. */
export const ATTACHMENT_HEAD_BYTES = 8 * 1024;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fileIn(dir: string, id: string): string {
  if (!UUID_RE.test(id)) throw new WorkspaceError("confinement", "An attachment id is a uuid.");
  return path.join(dir, id);
}

/** Makes `dir` (0700, parents too) and checks it is a real folder, not a link to one. */
async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  if (!st.isDirectory())
    throw new WorkspaceError("confinement", "The attachment folder is not a real folder.");
}

/**
 * Streams `from` into `<dir>/<id>`: a temp file (exclusive, 0600) renamed over the name once whole.
 * Answers the size, the sha256 hex and the first ATTACHMENT_HEAD_BYTES. More than `maxBytes`:
 * `toolarge`, and the temp file is removed; so it is when the source fails.
 */
export async function writeAttachment(o: {
  dir: string;
  id: string;
  from: Readable;
  maxBytes: number;
}): Promise<{ bytes: number; sha256: string; head: Buffer }> {
  const target = fileIn(o.dir, o.id);
  await ensureDir(o.dir);
  const tmp = path.join(o.dir, `.${o.id}.tmp`);
  const fh = await open(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, 0o600);
  const hash = createHash("sha256");
  const heads: Buffer[] = [];
  let headBytes = 0;
  let bytes = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      bytes += chunk.length;
      if (bytes > o.maxBytes) {
        done(
          new WorkspaceError("toolarge", `That file is larger than ${o.maxBytes} bytes.`, {
            details: { limit: o.maxBytes },
          }),
        );
        return;
      }
      hash.update(chunk);
      if (headBytes < ATTACHMENT_HEAD_BYTES) {
        const part = chunk.subarray(0, ATTACHMENT_HEAD_BYTES - headBytes);
        heads.push(Buffer.from(part));
        headBytes += part.length;
      }
      done(null, chunk);
    },
  });
  try {
    // The write stream closes the file once it is flushed to disk (`flush`), before the rename.
    await pipeline(o.from, count, fh.createWriteStream({ flush: true }));
    await rename(tmp, target);
  } catch (err) {
    await fh.close().catch(() => undefined); // ignore: already closed, or the unlink below tidies
    await unlink(tmp).catch(() => undefined); // ignore: never made, or gone
    throw err;
  }
  return { bytes, sha256: hash.digest("hex"), head: Buffer.concat(heads) };
}

/** The stored file, open for reading: never through a link, a regular file only. The caller closes it. */
export async function openAttachment(dir: string, id: string): Promise<FileHandle> {
  const fh = await open(fileIn(dir, id), fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK);
  try {
    if (!(await fh.stat()).isFile())
      throw new WorkspaceError("notfound", "That attachment is not a file.");
    return fh;
  } catch (err) {
    await fh.close();
    throw err;
  }
}

/** Removes a stored file; one that is gone already is fine. */
export async function removeAttachment(dir: string, id: string): Promise<void> {
  try {
    await unlink(fileIn(dir, id));
  } catch (err) {
    if (!isErrno(err, "ENOENT")) throw err;
  }
}
