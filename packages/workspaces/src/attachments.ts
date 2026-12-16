// Chat attachments in a run's folder (architecture 6.7, #718): a picture's type by magic bytes,
// the prompt line that lists them, and the agent's copy of an uploaded file of any type, placed in
// a checkout or scratch folder so the agent opens the original bytes by path.
import { constants as fsc } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import path from "node:path";
import { Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { safeAttachmentName } from "@polvo/base";

import { MESSAGE_ID_RE, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { isInside, realDir } from "./paths.js";
import { util, type RunAs } from "./proc.js";

export interface ImageType {
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  ext: "png" | "jpg" | "webp" | "gif";
}

/** The image type from the first bytes, or null when it is not PNG, JPEG, WebP or GIF. */
export function sniffImage(buf: Buffer): ImageType | null {
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { mime: "image/png", ext: "png" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString("latin1");
    if (head === "GIF87a" || head === "GIF89a") return { mime: "image/gif", ext: "gif" };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("latin1") === "RIFF" &&
    buf.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

/** The last line of a prompt that carries attachments. Paths are relative to the working directory. */
export function attachmentPromptLine(relPaths: string[]): string {
  if (!relPaths.length) return "";
  return `Attached files (paths relative to your working directory; open any type by its path): ${relPaths.join(", ")}`;
}

/** The longest file name written, in UTF-8 bytes: under every file system's 255. */
const DISK_NAME_MAX_BYTES = 200;

/**
 * The file name an attachment is written under: its name made safe (`safeAttachmentName`: one
 * segment, no control characters, no leading dot), cut to DISK_NAME_MAX_BYTES of UTF-8, whole
 * characters only, keeping a short extension.
 */
export function attachmentFileName(name: string): string {
  const clean = safeAttachmentName(name);
  if (Buffer.byteLength(clean) <= DISK_NAME_MAX_BYTES) return clean;
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : "";
  const stem = Array.from(clean.slice(0, clean.length - ext.length));
  while (stem.length && Buffer.byteLength(stem.join("") + ext) > DISK_NAME_MAX_BYTES) stem.pop();
  return stem.join("").trim() + ext || "file";
}

/** Swallows a command's stdout: `tee` echoes what it writes, and none of it is wanted. */
const discard = () =>
  new Writable({
    write(_chunk, _enc, done) {
      done();
    },
  });

/**
 * The agent's copy of an uploaded file: `.polvo/attachments/<id>/<name>` in a checkout or scratch
 * folder. Any type: the host's store decided what it is and kept the original. A regular file of
 * that name and `bytes` already there is kept (`written: false`); otherwise `open()` is read once
 * and streamed in, never held whole. Folders on the way that are links are refused.
 */
export async function saveAttachment(
  core: WsCore,
  o: {
    path: string;
    /** The attachment's id: one folder per attachment. */
    id: string;
    /** The shown name; written as `attachmentFileName(name)`. */
    name: string;
    /** The size the host stored: a copy of that size is the same file. */
    bytes: number;
    open: () => Promise<Readable>;
    runAs: RunAs | null;
  },
): Promise<{ relPath: string; written: boolean }> {
  const { dataDir, mkdirsAs, launcher } = core;
  if (!MESSAGE_ID_RE.test(o.id)) throw new WorkspaceError("config", "invalid attachment id");
  const root = await realDir(o.path, await dataDir(), "working directory");
  const relDir = path.posix.join(".polvo", "attachments", o.id);
  const name = attachmentFileName(o.name);
  const relPath = path.posix.join(relDir, name);
  const dir = path.join(root, relDir);
  if (o.runAs) {
    await mkdirsAs([dir], o.runAs, null);
  } else {
    // Same user as the agent: create each level ourselves and refuse symlinks on the way.
    let cur = root;
    for (const part of relDir.split("/")) {
      cur = path.join(cur, part);
      // ignore: not there yet, so it is made here (any other failure fails that mkdir)
      const st = await lstat(cur).catch(() => null);
      if (!st) await mkdir(cur);
      else if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new WorkspaceError("confinement", "attachment folder is not a plain directory");
      }
    }
  }
  const real = await realpath(dir);
  if (!isInside(real, root))
    throw new WorkspaceError("confinement", "attachment folder escapes the working directory");
  const file = path.join(real, name);
  // ignore: not there yet, so it is written below
  const there = await lstat(file).catch(() => null);
  if (there?.isFile() && there.size === o.bytes) return { relPath, written: false };
  if (there && !there.isFile())
    throw new WorkspaceError("confinement", "the attachment's place holds something else");
  const from = await o.open();
  if (o.runAs) {
    await util("/usr/bin/tee", ["--", file], {
      runAs: o.runAs,
      input: from,
      output: discard(),
      launcher,
      timeoutMs: 10 * 60_000,
    });
  } else {
    const fh = await open(file, fsc.O_CREAT | fsc.O_TRUNC | fsc.O_WRONLY | fsc.O_NOFOLLOW, 0o640);
    try {
      // The write stream closes the file once all is written.
      await pipeline(from, fh.createWriteStream());
    } catch (err) {
      await fh.close().catch(() => undefined); // ignore: already closed by the stream
      throw err;
    }
  }
  return { relPath, written: true };
}
