// Image attachments (architecture 6.7): type by magic bytes, the prompt line that lists them, and
// storing one in a checkout or scratch folder.
import { constants as fsc } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";

import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MESSAGE_ID_RE,
  type WsCore,
} from "./core.js";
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
  return `Attached images (paths relative to your working directory): ${relPaths.join(", ")}`;
}

/**
 * Store one image under `.polvo/attachments/<messageId>/` of a checkout or scratch folder. PNG,
 * JPEG, WebP or GIF by magic bytes, at most 10 MB, at most four per message.
 */
export async function saveAttachment(
  core: WsCore,
  o: {
    path: string;
    messageId: string;
    data: Buffer;
    runAs: RunAs | null;
  },
): Promise<{ relPath: string; type: ImageType; bytes: number }> {
  const { dataDir, mkdirsAs, setprivBin } = core;
  if (!MESSAGE_ID_RE.test(o.messageId))
    throw new WorkspaceError("config", "invalid message id");
  if (o.data.length > MAX_ATTACHMENT_BYTES)
    throw new WorkspaceError("toolarge", "images are limited to 10 MB");
  const type = sniffImage(o.data);
  if (!type)
    throw new WorkspaceError(
      "unsupported",
      "only PNG, JPEG, WebP and GIF images are supported",
    );
  const root = await realDir(o.path, await dataDir(), "working directory");
  const relDir = path.posix.join(".polvo", "attachments", o.messageId);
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
  const count = (await readdir(real)).length;
  if (count >= MAX_ATTACHMENTS_PER_MESSAGE)
    throw new WorkspaceError("toolarge", "at most four images per message");
  const name = `${count + 1}.${type.ext}`;
  const file = path.join(real, name);
  if (o.runAs) {
    await util("/usr/bin/tee", ["--", file], { runAs: o.runAs, input: o.data, setprivBin });
  } else {
    const fh = await open(
      file,
      fsc.O_CREAT | fsc.O_EXCL | fsc.O_WRONLY | fsc.O_NOFOLLOW,
      0o640,
    );
    try {
      await fh.writeFile(o.data);
    } finally {
      await fh.close();
    }
  }
  return { relPath: path.posix.join(relDir, name), type, bytes: o.data.length };
}
