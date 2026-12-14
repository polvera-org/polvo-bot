// Read-only view of a folder's files at one commit of its host-owned mirror, for the Folders tab
// (docs/plans/folders-tab.plan.mdx). List a directory, read one blob. Everything is read with git
// plumbing against the mirror; no path of the owner's folder or of a checkout is ever opened.
//
//   - The mirror is `core.mirrorOf` (a real directory inside the data directory, never a link) and
//     git runs through `core.hostGit` only (hardened env: no config, hooks, filters, pager).
//   - `rev` is a full sha or a branch name (`isBranchName`, so never option-like); it is resolved
//     once per call to a commit sha and everything after reads that sha.
//   - A path is parsed in one place (`parsePath`): no NUL, backslash, leading `/` or `-`, empty,
//     `.` or `..` segment, at most 4096 characters. Dot-names are tracked content and are fine.
//   - A symlink (mode 120000) and a submodule (a commit entry) are tree entries: listed with their
//     kind, never followed and never read. A path that passes through one is simply not found,
//     because git's tree lookup does not follow links.
//   - A blob's type and size are learned from the tree listing first. A sensitive path
//     (`core.isHidden`), a link, a submodule and a blob over `maxBytes` are never read. The read
//     is of the blob's object id as listed, so what was checked is what is read, and git is told
//     to stop output at the size + 1.
//   - Refusals throw `WorkspaceError`: `confinement` (bad rev or path), `notfound`, `refused`
//     (`not_a_folder`, `not_a_file`).
import { WorkspaceError } from "./errors.js";
import { SHA_RE, type WsCore } from "./core.js";
import { hasGitSegment, isBranchName } from "./paths.js";

/** Longest path accepted. */
export const TREE_PATH_MAX = 4096;
/** Entries of one folder listed by default; the rest are counted. */
export const TREE_LIST_MAX_ENTRIES = 500;
/** A NUL within this many first bytes makes a blob binary. */
export const TREE_SNIFF_BYTES = 8 * 1024;
/** What `ls-tree` of one folder may print. */
const LS_MAX_OUTPUT = 16 * 1024 * 1024;
const GIT_TIMEOUT_MS = 20_000;

export type TreeEntryKind = "folder" | "file" | "link" | "submodule";

export interface TreeEntry {
  name: string;
  /** Path from the repository root, `/`-separated. */
  path: string;
  kind: TreeEntryKind;
  /** A blob's size (file, link); null for a folder or submodule. */
  bytes: number | null;
  /** The path matches the sensitive-file rules: listed, never read. */
  sensitive: boolean;
}

export interface TreeListing {
  /** The commit read. */
  sha: string;
  path: string;
  entries: TreeEntry[];
  total: number;
  truncated: boolean;
}

export type BlobKind = "text" | "binary" | "too_large" | "hidden" | "link" | "submodule";

export interface BlobRead {
  kind: BlobKind;
  bytes: number;
  /** The blob's object id (an etag); the commit's sha for a submodule. */
  sha: string;
  /** `text` and `binary` only: the blob's bytes (the caller sniffs an image from a `binary`). */
  data?: Buffer;
}

/** The path as plain names, or a `confinement` error. `""` is the root when `allowRoot`. */
function parsePath(p: unknown, allowRoot: boolean): string[] {
  if (typeof p !== "string") throw new WorkspaceError("confinement", "invalid path");
  if (p === "") {
    if (allowRoot) return [];
    throw new WorkspaceError("confinement", "invalid path");
  }
  if (
    p.length > TREE_PATH_MAX ||
    p.includes("\0") ||
    p.includes("\\") ||
    p.startsWith("/") ||
    p.startsWith("-")
  )
    throw new WorkspaceError("confinement", "invalid path");
  const names = p.split("/");
  if (names.some((n) => n === "" || n === "." || n === ".."))
    throw new WorkspaceError("confinement", "invalid path");
  return names;
}

interface Row {
  mode: string;
  type: string;
  object: string;
  size: number | null;
  name: string;
}

/** `ls-tree -z -l` output: `<mode> <type> <object> <size>\t<name>\0` per entry. */
function parseLsTree(out: string): Row[] {
  const rows: Row[] = [];
  for (const rec of out.split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    const m = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40}(?:[0-9a-f]{24})?) +(-|\d+)$/.exec(rec.slice(0, tab));
    if (tab < 0 || !m) throw new WorkspaceError("git", "unreadable tree listing");
    rows.push({
      mode: m[1]!,
      type: m[2]!,
      object: m[3]!,
      size: m[4] === "-" ? null : Number(m[4]),
      name: rec.slice(tab + 1),
    });
  }
  return rows;
}

const kindOf = (r: Row): TreeEntryKind =>
  r.type === "tree" ? "folder" : r.type === "commit" ? "submodule" : r.mode === "120000" ? "link" : "file";

export function createTreeOps(core: WsCore) {
  const { hostGit, mirrorOf, isHidden } = core;

  /** The commit `rev` names, as a sha; `notfound` when it names none. */
  async function resolve(mirror: string, rev: string): Promise<string> {
    let spec: string;
    if (SHA_RE.test(rev)) spec = `${rev}^{commit}`;
    else if (isBranchName(rev)) spec = `refs/heads/${rev}^{commit}`;
    else throw new WorkspaceError("confinement", "invalid revision");
    const r = await hostGit(mirror, ["rev-parse", "--verify", "-q", spec], { ok: [0, 1], timeoutMs: GIT_TIMEOUT_MS });
    const sha = r.stdout.trim();
    if (r.code !== 0 || !SHA_RE.test(sha)) throw new WorkspaceError("notfound", "no such revision");
    return sha;
  }

  /** The rows of directory `names` of commit `sha`; null when it is not there or not a tree. */
  async function rowsOf(mirror: string, sha: string, names: string[]): Promise<Row[] | null> {
    const spec = names.length === 0 ? sha : `${sha}:${names.join("/")}`;
    const r = await hostGit(mirror, ["ls-tree", "-z", "-l", spec], {
      ok: [0, 128],
      maxOutputBytes: LS_MAX_OUTPUT,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (r.code !== 0) return null;
    return parseLsTree(r.stdout);
  }

  /** The entry `names` names (a non-empty path), or null when missing. */
  async function entryAt(mirror: string, sha: string, names: string[]): Promise<Row | null> {
    const rows = await rowsOf(mirror, sha, names.slice(0, -1));
    return rows?.find((r) => r.name === names.at(-1)) ?? null;
  }

  return {
    /**
     * The entries of directory `path` ("" = root) at `rev`: folders first, then by name (code
     * point), at most `max` (default 500) with `total` counting all. `notfound` for a missing
     * path, `refused("not_a_folder")` for a file, link or submodule.
     */
    async listTree(o: { mirrorPath: string; rev: string; path: string; max?: number }): Promise<TreeListing> {
      const names = parsePath(o.path, true);
      const mirror = await mirrorOf(o.mirrorPath);
      const sha = await resolve(mirror, o.rev);
      if (names.length > 0) {
        const at = await entryAt(mirror, sha, names);
        if (!at) throw new WorkspaceError("notfound", "no such path");
        if (at.type !== "tree") throw new WorkspaceError("refused", "not_a_folder");
      }
      const rows = await rowsOf(mirror, sha, names);
      if (!rows) throw new WorkspaceError("notfound", "no such path");
      const base = names.join("/");
      const all: TreeEntry[] = rows.map((r) => {
        const p = base ? `${base}/${r.name}` : r.name;
        const kind = kindOf(r);
        return {
          name: r.name,
          path: p,
          kind,
          bytes: kind === "file" || kind === "link" ? r.size : null,
          sensitive: isHidden(p) || hasGitSegment(p),
        };
      });
      all.sort((a, b) => {
        const fa = a.kind === "folder" ? 0 : 1;
        const fb = b.kind === "folder" ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      });
      const max = Math.max(0, Math.floor(o.max ?? TREE_LIST_MAX_ENTRIES));
      return { sha, path: base, entries: all.slice(0, max), total: all.length, truncated: all.length > max };
    },

    /**
     * One blob at `rev`. A link, a submodule, a sensitive path and a blob over `maxBytes` answer
     * their kind and are never read. Otherwise the bytes: `binary` when a NUL is in the first
     * `sniffBytes` (default 8 KiB), else `text`. `notfound` for a missing path,
     * `refused("not_a_file")` for a folder.
     */
    async readBlob(o: {
      mirrorPath: string;
      rev: string;
      path: string;
      maxBytes: number;
      sniffBytes?: number;
    }): Promise<BlobRead> {
      const names = parsePath(o.path, false);
      const mirror = await mirrorOf(o.mirrorPath);
      const sha = await resolve(mirror, o.rev);
      const row = await entryAt(mirror, sha, names);
      if (!row) throw new WorkspaceError("notfound", "no such path");
      const kind = kindOf(row);
      if (kind === "folder") throw new WorkspaceError("refused", "not_a_file");
      if (kind === "submodule") return { kind: "submodule", bytes: 0, sha: row.object };
      const bytes = row.size ?? 0;
      if (kind === "link") return { kind: "link", bytes, sha: row.object };
      if (isHidden(names.join("/")) || hasGitSegment(names.join("/"))) return { kind: "hidden", bytes, sha: row.object };
      if (bytes > o.maxBytes) return { kind: "too_large", bytes, sha: row.object };
      const r = await hostGit(mirror, ["cat-file", "blob", row.object], {
        maxOutputBytes: bytes + 1,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      if (r.raw.length !== bytes) throw new WorkspaceError("git", "blob size changed while reading");
      const sniff = Math.max(0, o.sniffBytes ?? TREE_SNIFF_BYTES);
      const binary = r.raw.subarray(0, sniff).includes(0);
      return { kind: binary ? "binary" : "text", bytes, sha: row.object, data: r.raw };
    },
  };
}
