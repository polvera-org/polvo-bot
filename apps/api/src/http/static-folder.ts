// Finds the file a request names inside a static folder (#621, the kernel's `staticFolderKey`), or
// says why there is none. Nothing outside the folder is ever answered:
//
// - The path is read raw and split on `/` before any decoding, then each segment is decoded once.
//   A segment that is empty, `.`, `..`, starts with `.` (hidden files, `.env`), or decodes to
//   `/`, `\` or a NUL is refused: `%2e%2e`, `..%2f` and `..%5c` never become a step up.
// - The folder and the file are both resolved with `realpath`, and the file must land strictly
//   inside the folder, so a symlink (absolute or relative, to a file or a folder) cannot lead out.
// - The resolved file is opened with O_NOFOLLOW and checked again with `fstat`: what is streamed is
//   the regular file that was checked.
//
// A folder answers its `index.html`; asked without its trailing slash, it redirects to it so the
// page's relative links resolve.
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

/** Content types by extension. Anything else is `application/octet-stream`. */
const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
};

export const contentTypeOf = (file: string): string =>
  TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";

export type StaticFileLookup =
  | { kind: "file"; handle: FileHandle; size: number; type: string }
  /** A folder asked for without its trailing slash. */
  | { kind: "slash" }
  | { kind: "missing" };

const MISSING = { kind: "missing" } as const;

/**
 * The decoded segments of `rest` (the raw path below the folder's address, no query), or null
 * when one may not be served. A trailing slash leaves a last empty segment, for a folder.
 */
export function segmentsOf(rest: string): string[] | null {
  if (rest === "") return [""];
  const raw = rest.split("/");
  const out: string[] = [];
  for (const [i, part] of raw.entries()) {
    if (part === "" && i === raw.length - 1) {
      out.push("");
      continue;
    }
    let s: string;
    try {
      s = decodeURIComponent(part);
    } catch {
      // ignore: a malformed escape names no file
      return null;
    }
    if (s === "" || s.startsWith(".") || /[/\\\0]/.test(s)) return null;
    out.push(s);
  }
  return out;
}

const inside = (root: string, p: string): boolean => p.startsWith(root + path.sep);

/** `realpath`, or null when the path does not resolve (missing, a loop, a file used as a folder). */
async function resolved(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    // ignore: whatever stops it from resolving, there is nothing to serve
    return null;
  }
}

/** Opens the regular file at a resolved path, refusing a symlink swapped in since. */
async function openFile(real: string): Promise<StaticFileLookup> {
  let handle: FileHandle;
  try {
    handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    // ignore: gone, swapped for a link, or unreadable: not served
    return MISSING;
  }
  const s = await handle.stat().catch(() => null); // ignore: unreadable is not served
  if (!s?.isFile()) {
    await handle.close();
    return MISSING;
  }
  return { kind: "file", handle, size: s.size, type: contentTypeOf(real) };
}

/**
 * The file `rest` names inside `root`. `root` must be absolute; the caller closes a returned
 * handle (streaming it does).
 */
export async function lookupStaticFile(root: string, rest: string): Promise<StaticFileLookup> {
  if (!path.isAbsolute(root)) return MISSING;
  const segments = segmentsOf(rest);
  if (!segments) return MISSING;
  const realRoot = await resolved(root);
  if (!realRoot) return MISSING;
  const wantsFolder = segments.at(-1) === "";
  const named = segments.filter((s) => s !== "");
  const real = named.length === 0 ? realRoot : await resolved(path.join(realRoot, ...named));
  if (!real || (real !== realRoot && !inside(realRoot, real))) return MISSING;

  const s = await stat(real).catch(() => null); // ignore: gone since realpath
  if (!s) return MISSING;
  if (!s.isDirectory()) return wantsFolder ? MISSING : openFile(real);
  if (!wantsFolder) return { kind: "slash" };
  const index = await resolved(path.join(real, "index.html"));
  if (!index || !inside(realRoot, index)) return MISSING;
  return openFile(index);
}
