// Git status of the owner's folder, read-only (docs/plans/folders-tab.plan.mdx, "git, read-only,
// fixed argv"). The folder is the owner's; polvo never writes there and never fetches.
//
//   - git runs through `core.hostGit` only (hardened env: no system or global config, hooks off,
//     fsmonitor off, no pager, no prompt), against `<root>/.git` as git dir and `<root>` as work
//     tree: git never discovers a repository upward, and a `.git` that is not a real directory
//     (a file, a link) is "not a repository". `--no-optional-locks`, `core.untrackedCache=false`
//     and `safe.directory=<root>` on every call.
//   - The argv is fixed. A path is never an argv element: paths go on stdin (`check-ignore -z
//     --stdin`, `cat-file --batch`), and every command ends its fixed options before any data.
//   - Output is capped (8 MiB) and timed (10 s); past either the statuses read so far are kept and
//     `partial` is true.
//   - Status reads attributes from the empty tree (`GIT_ATTR_SOURCE`, git 2.40+) and no
//     attributes file, so a clean filter named by the folder's `.gitattributes` is not applied.
//     Residual: a git older than 2.40 ignores the variable, and `.git/info/attributes` still applies.
//   - Linked worktrees and submodule checkouts (`.git` is a file) answer null, not a repository.
import { lstat } from "node:fs/promises";
import path from "node:path";

import type { WsCore } from "./core.js";
import { DISK_PATH_MAX, parseDiskPath, walkDisk } from "./disk-tree.js";
import { WorkspaceError } from "./errors.js";
import { isGitName } from "./paths.js";

/** What `git status` may print. */
export const DISK_STATUS_MAX_BYTES = 8 * 1024 * 1024;
export const DISK_STATUS_TIMEOUT_MS = 10_000;
const SMALL_TIMEOUT_MS = 10_000;

export type DiskGitStatus = "modified" | "added" | "deleted" | "untracked" | "conflicted";

export interface DiskGitSummary {
  /** null: detached. */
  branch: string | null;
  /** null: no commit yet. */
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  changed: number;
  untracked: number;
  conflicted: number;
  /** The status was cut by its output cap or its timeout. */
  partial: boolean;
}

export interface DiskGitResult {
  summary: DiskGitSummary;
  byPath: Map<string, DiskGitStatus>;
  partial: boolean;
}

export type HeadBlobKind = "text" | "binary" | "too_large" | "hidden" | "submodule";

export interface HeadBlob {
  kind: HeadBlobKind;
  bytes: number;
  /** `text` and `binary` only. */
  data?: Buffer;
}

/** The empty tree: git knows it without an object. Attributes come from it, so no filter applies. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const NO_ATTRIBUTES = { GIT_ATTR_SOURCE: EMPTY_TREE };

const STATUS_ARGV = [
  "-c",
  "core.untrackedCache=false",
  "-c",
  "core.attributesFile=/dev/null",
  "--no-optional-locks",
  "status",
  "--porcelain=v2",
  "-z",
  "--branch",
  "--untracked-files=all",
  "--ignore-submodules=dirty",
];
const IGNORE_ARGV = ["-c", "core.untrackedCache=false", "--no-optional-locks", "check-ignore", "-z", "--stdin"];
const BLOB_CHECK_ARGV = ["--no-optional-locks", "cat-file", "--batch-check"];
const BLOB_READ_ARGV = ["--no-optional-locks", "cat-file", "--batch"];
const SNIFF_BYTES = 8 * 1024;

/** The first `n` space-separated fields of `rec` and what is left (a path may hold spaces). */
function fields(rec: string, n: number): { head: string[]; rest: string } | null {
  const head: string[] = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    const sp = rec.indexOf(" ", at);
    if (sp < 0) return null;
    head.push(rec.slice(at, sp));
    at = sp + 1;
  }
  return { head, rest: rec.slice(at) };
}

function entryStatus(xy: string): DiskGitStatus {
  if (xy.includes("D")) return "deleted";
  if (xy[0] === "A") return "added";
  return "modified";
}

/** `status --porcelain=v2 -z --branch` output into the summary and the per-path statuses. */
export function parseStatus(out: string, partial: boolean): DiskGitResult {
  const recs = out.split("\0");
  // the last record of a cut output may be half written
  if (partial) recs.pop();
  const byPath = new Map<string, DiskGitStatus>();
  const s: DiskGitSummary = {
    branch: null,
    head: null,
    upstream: null,
    ahead: null,
    behind: null,
    changed: 0,
    untracked: 0,
    conflicted: 0,
    partial,
  };
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i]!;
    if (!rec) continue;
    if (rec.startsWith("# branch.oid ")) {
      const v = rec.slice(13);
      s.head = v === "(initial)" ? null : v;
    } else if (rec.startsWith("# branch.head ")) {
      const v = rec.slice(14);
      s.branch = v === "(detached)" ? null : v;
    } else if (rec.startsWith("# branch.upstream ")) {
      s.upstream = rec.slice(18);
    } else if (rec.startsWith("# branch.ab ")) {
      const m = /^\+(\d+) -(\d+)$/.exec(rec.slice(12));
      if (m) {
        s.ahead = Number(m[1]);
        s.behind = Number(m[2]);
      }
    } else if (rec.startsWith("1 ")) {
      const f = fields(rec, 8);
      if (!f) continue;
      byPath.set(f.rest, entryStatus(f.head[1]!));
      s.changed++;
    } else if (rec.startsWith("2 ")) {
      // a rename or copy: the new path counts as modified; the next record is the old path
      const f = fields(rec, 9);
      i++;
      if (!f) continue;
      byPath.set(f.rest, f.head[1]!.includes("D") ? "deleted" : "modified");
      s.changed++;
    } else if (rec.startsWith("u ")) {
      const f = fields(rec, 10);
      if (!f) continue;
      byPath.set(f.rest, "conflicted");
      s.conflicted++;
    } else if (rec.startsWith("? ")) {
      byPath.set(rec.slice(2), "untracked");
      s.untracked++;
    }
  }
  return { summary: s, byPath, partial };
}

export function createDiskGitOps(core: WsCore) {
  const { hostGit, isHidden } = core;

  /** `<root>/.git` when it is a real directory, else null. `root` is checked as a real folder. */
  async function gitDirOf(root: string): Promise<string | null> {
    await walkDisk(root, []);
    const gitDir = path.join(root, ".git");
    try {
      const st = await lstat(gitDir);
      return st.isDirectory() && !st.isSymbolicLink() ? gitDir : null;
    } catch {
      // ignore: no readable .git means no git status here, not a failure
      return null;
    }
  }

  const run = (
    root: string,
    gitDir: string,
    args: string[],
    c: { input?: string; maxOutputBytes?: number; timeoutMs?: number; ok?: number[]; extraEnv?: Record<string, string> } = {},
  ) =>
    hostGit(gitDir, args, {
      workTree: root,
      cwd: root,
      safeDirs: [root],
      ...c,
    });

  return {
    /**
     * The folder's git state: counts, branch, upstream, ahead/behind and a status per changed
     * path; null when it is not a git repository. Never writes (no index refresh), never fetches.
     */
    async gitStatus(o: { root: string }): Promise<DiskGitResult | null> {
      const gitDir = await gitDirOf(o.root);
      if (!gitDir) return null;
      const r = await run(o.root, gitDir, STATUS_ARGV, {
        extraEnv: NO_ATTRIBUTES,
        maxOutputBytes: DISK_STATUS_MAX_BYTES,
        timeoutMs: DISK_STATUS_TIMEOUT_MS,
        ok: [0, 128, -1],
      });
      const cut = r.overflow || (r.code === -1 && /timed out after/.test(r.stderr));
      if (r.code === -1 && !cut) throw new WorkspaceError("git", "git status could not run");
      if (r.code === 128 && !cut) return null;
      return parseStatus(r.stdout, cut);
    },

    /**
     * Which of `paths` (root-relative, as listed) the folder's ignore rules ignore. The paths go
     * on stdin, NUL separated. Not a repository, or git failing: nothing is ignored.
     */
    async checkIgnored(o: { root: string; paths: string[] }): Promise<Set<string>> {
      const out = new Set<string>();
      const gitDir = await gitDirOf(o.root);
      if (!gitDir || o.paths.length === 0) return out;
      // stdin carries the names, so a leading "-" is harmless here (a listed name may have one);
      // what must never reach git is a name that leaves the folder or breaks the NUL framing
      for (const p of o.paths) {
        if (typeof p !== "string" || p.includes("\0") || p.startsWith("/") || p.length > DISK_PATH_MAX)
          throw new WorkspaceError("confinement", "invalid path");
        if (p.split("/").some((x) => x === "" || x === "." || x === ".." || isGitName(x)))
          throw new WorkspaceError("confinement", "invalid path");
      }
      const r = await run(o.root, gitDir, IGNORE_ARGV, {
        input: o.paths.map((p) => `${p}\0`).join(""),
        maxOutputBytes: DISK_STATUS_MAX_BYTES,
        timeoutMs: SMALL_TIMEOUT_MS,
        ok: [0, 1, 128, -1],
      });
      if (r.code !== 0) return out;
      const asked = new Set(o.paths);
      for (const p of r.stdout.split("\0")) if (p && asked.has(p)) out.add(p);
      return out;
    },

    /**
     * The file as the last commit has it (a deleted file's last version), from `HEAD:<path>` on
     * stdin: size is checked with `--batch-check` first. null when there is no such blob (no
     * commit, no path, a tree, a path with a newline), not a repository. A sensitive path is
     * `hidden` and never asked for; a gitlink is `submodule`. A symlink in HEAD reads as its
     * target text (a mode is not known to `cat-file`).
     */
    async headBlob(o: { root: string; path: string; maxBytes: number }): Promise<HeadBlob | null> {
      const names = parseDiskPath(o.path, false);
      const rel = names.join("/");
      if (isHidden(rel)) return { kind: "hidden", bytes: 0 };
      if (rel.includes("\n")) return null;
      const gitDir = await gitDirOf(o.root);
      if (!gitDir) return null;
      const spec = `HEAD:${rel}\n`;
      const chk = await run(o.root, gitDir, BLOB_CHECK_ARGV, {
        input: spec,
        timeoutMs: SMALL_TIMEOUT_MS,
        maxOutputBytes: 4096,
        ok: [0, 128],
      });
      if (chk.code !== 0) return null;
      const m = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) (\w+) (\d+)\n$/.exec(chk.stdout);
      if (!m) return null; // "<spec> missing" or ambiguous
      if (m[2] === "commit") return { kind: "submodule", bytes: 0 };
      if (m[2] !== "blob") return null;
      const bytes = Number(m[3]);
      if (bytes > o.maxBytes) return { kind: "too_large", bytes };
      const rd = await run(o.root, gitDir, BLOB_READ_ARGV, {
        input: spec,
        timeoutMs: SMALL_TIMEOUT_MS,
        maxOutputBytes: bytes + 256,
        ok: [0, 128],
      });
      const nl = rd.raw.indexOf(10);
      const hdr = nl < 0 ? null : /^([0-9a-f]{40}(?:[0-9a-f]{24})?) blob (\d+)$/.exec(rd.raw.subarray(0, nl).toString("latin1"));
      if (rd.code !== 0 || !hdr || hdr[1] !== m[1] || Number(hdr[2]) !== bytes)
        throw new WorkspaceError("git", "the committed file changed while reading");
      const data = rd.raw.subarray(nl + 1, nl + 1 + bytes);
      if (data.length !== bytes) throw new WorkspaceError("git", "the committed file changed while reading");
      return { kind: data.subarray(0, SNIFF_BYTES).includes(0) ? "binary" : "text", bytes, data };
    },
  };
}
