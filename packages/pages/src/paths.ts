/**
 * Path rules for a deploy (PAGE-2), ported from ref-a `validate.ts`. Every entry path from an
 * archive or a directory walk passes through here before anything is stored.
 */
import { FatalIssue, shown, type DeployIssue, type DeployIssueReason } from "./errors.js";

const issue = (reason: DeployIssueReason, message: string, raw: string): DeployIssue => ({
  reason,
  message,
  file: shown(raw),
});

/**
 * Normalized segments of an entry path: a leading `./` and a directory's trailing `/` are
 * dropped. Absolute paths, `..`, backslashes, control characters, empty or `.` segments and
 * non-NFC text are refused. Returns an issue instead of segments when the path is unusable.
 */
export function entrySegments(raw: string, isDir: boolean): string[] | DeployIssue {
  let p = raw;
  if (p.startsWith("/")) return issue("absolute_path", `Absolute path "${shown(raw)}" is not allowed.`, raw);
  if (/^[A-Za-z]:/.test(p)) return issue("absolute_path", `Drive path "${shown(raw)}" is not allowed.`, raw);
  if (p.includes("\\")) return issue("path_invalid", `Path "${shown(raw)}" contains a backslash.`, raw);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) {
    return issue("path_invalid", `Path "${shown(raw)}" contains control characters.`, raw);
  }
  if (p.normalize("NFC") !== p) {
    return issue("path_invalid", `Path "${shown(raw)}" is not in Unicode normal form (NFC).`, raw);
  }
  if (p.startsWith("./")) p = p.slice(2);
  if (isDir && p.endsWith("/")) p = p.slice(0, -1);
  if (p === "" || p === ".") return [];
  const segments = p.split("/");
  for (const s of segments) {
    if (s === "..") return issue("path_traversal", `Path "${shown(raw)}" goes outside the site.`, raw);
    if (s === "" || s === ".") return issue("path_invalid", `Path "${shown(raw)}" is malformed.`, raw);
  }
  return segments;
}

/** Rules for a path inside the deploy: depth, hidden files, the reserved `_polvo/` folder. */
export function deployPathIssue(segments: readonly string[], raw: string, maxDepth: number): DeployIssue | null {
  if (segments.length > maxDepth) {
    return issue("path_too_deep", `"${shown(raw)}" is nested deeper than ${maxDepth} folders.`, raw);
  }
  for (const [i, s] of segments.entries()) {
    if (s.startsWith(".") && !(i === 0 && s === ".well-known")) {
      return issue("dotfile", `Hidden file or folder "${shown(raw)}" is not allowed.`, raw);
    }
  }
  if (segments[0] === "_polvo" || segments[0] === "_v" || segments[0] === "_p") {
    return issue("reserved_path", `"${shown(raw)}" uses a reserved folder name.`, raw);
  }
  return null;
}

/**
 * Duplicate and file/folder collision tracking over case-folded paths, so a deploy is the same
 * on a case-insensitive disk (macOS) and a case-sensitive one (Linux).
 */
export class PathSet {
  private readonly files = new Set<string>();
  private readonly dirs = new Set<string>();
  private readonly impliedDirs = new Set<string>();

  /** Throws `FatalIssue`: a duplicate means the archive is not one coherent tree. */
  add(segments: readonly string[], isDir: boolean, raw: string): void {
    const key = segments.join("/").toLowerCase();
    const duplicate = isDir ? this.dirs.has(key) : this.files.has(key);
    const collision = isDir ? this.files.has(key) : this.dirs.has(key) || this.impliedDirs.has(key);
    if (duplicate) throw new FatalIssue(issue("duplicate_path", `"${shown(raw)}" appears more than once.`, raw));
    if (collision) throw new FatalIssue(issue("path_collision", `"${shown(raw)}" is both a file and a folder.`, raw));
    for (let i = 1; i < segments.length; i++) {
      const parent = segments.slice(0, i).join("/").toLowerCase();
      if (this.files.has(parent)) {
        throw new FatalIssue(issue("path_collision", `"${shown(raw)}" is inside a file.`, raw));
      }
      this.impliedDirs.add(parent);
    }
    (isDir ? this.dirs : this.files).add(key);
  }
}
