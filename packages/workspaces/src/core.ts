// What every part of `createWorkspaces` shares: the resolved limits, the data directory, the locks,
// git against a host-owned repository, the host files kept per branch in the mirror, and the folder
// helpers. Split from workspaces.ts; the operations take the core from `createCore`.
import {
  chmod,
  chown,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { exists, isErrno } from "@polvo/base/node";
import type { Logger } from "@polvo/kernel";

import { WorkspaceError } from "./errors.js";
import { CheckoutLocks, KeyedMutex } from "./locks.js";
import { SHARED_DIR } from "./memory-index.js";
import {
  AGENT_BRANCH_RE,
  assertBranchName,
  assertSlug,
  isInside,
  isSensitivePath as baseIsSensitive,
  realDir,
} from "./paths.js";
import { FETCH_REF_RE } from "./pinned.js";
import { git, util, type ExecResult, type GitCall, type RunAs } from "./proc.js";
import { isLoopbackHttpUrl } from "./remote.js";
import type { CheckoutRef, DiffStat, FileStat, WorkspacesOptions } from "./types.js";

/** git as the harness user in a checkout (`agentGit` of the agent-git operations). */
export type AgentGit = (args: string[], extra?: Partial<GitCall>) => Promise<ExecResult>;

export const MB = 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 10 * MB;
export const MAX_ATTACHMENTS_PER_MESSAGE = 4;
export const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

const quiet = () => undefined;
/** The logger when the caller gives none. */
const SILENT: Logger = {
  debug: quiet,
  info: quiet,
  warn: quiet,
  error: quiet,
  child: () => SILENT,
};

/** Validates a pinned checkout request; returns its `agent/*` branch for `edit`, null for `read`. */
export function checkPinnedInput(o: {
  fetchRef: string;
  sha: string;
  mode: "read" | "edit";
  branch?: string;
  baseBranch?: string | null;
  merge?: { sha: string };
}): string | null {
  if (!FETCH_REF_RE.test(o.fetchRef)) throw new WorkspaceError("config", "invalid fetch ref");
  if (!SHA_RE.test(o.sha)) throw new WorkspaceError("config", "invalid sha");
  const branch = o.mode === "edit" ? (o.branch ?? "") : null;
  if (branch !== null && !AGENT_BRANCH_RE.test(branch))
    throw new WorkspaceError("confinement", "not an agent/* branch");
  if (o.baseBranch) assertBranchName(o.baseBranch);
  if (o.merge) checkPinnedMerge(branch, o.baseBranch, o.merge.sha);
  return branch;
}

/** A merge into a pinned checkout: edit only, into the change's own base branch, at a full sha. */
export function checkPinnedMerge(branch: string | null, baseBranch: string | null | undefined, sha: string): void {
  if (!branch || !baseBranch || AGENT_BRANCH_RE.test(baseBranch) || !SHA_RE.test(sha))
    throw new WorkspaceError("config", "a merge needs an edit checkout, its base branch and a full sha");
}
export const MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ARG_CHUNK = 200;
export const DAY_MS = 86_400_000;
const FIND = "/usr/bin/find";
/**
 * Empties `dir` and never leaves it: `-P` follows no link, the start included; `-xdev` stays on
 * its file system; `-delete` walks depth first. Run as the harness user, then as the host.
 */
const emptyArgs = (dir: string) => ["-P", dir, "-xdev", "-mindepth", "1", "-delete"];

/**
 * Where upload-pack finds a local source's repository, for `uploadPackFor`: the folder itself (a
 * bare repository) and its `.git` (a working tree). Both are the owner's source folder, never a
 * folder an agent can write.
 */
export function localSourceDirs(url: string): string[] {
  const p = url.startsWith("file://") ? fileURLToPath(url) : url;
  return [p, path.join(p, ".git")];
}

export function chunks<T>(xs: T[], n = ARG_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

export function cleanIdent(v: string, what: string): string {
  const s = String(v ?? "").trim();
  if (!s || s.length > 200 || /[\0\n\r<>]/.test(s))
    throw new WorkspaceError("config", `invalid ${what}`);
  return s;
}

/** Parse `diff --numstat -z` and `--name-status -z` (both with --no-renames) into FileStats. */
export function parseStat(
  numstat: string,
  nameStatus: string,
  hidden: (p: string) => boolean,
): FileStat[] {
  const statusOf = new Map<string, FileStat["status"]>();
  const parts = nameStatus.split("\0").filter(Boolean);
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const c = parts[i]![0];
    statusOf.set(parts[i + 1]!, c === "A" || c === "D" || c === "T" ? c : "M");
  }
  const files: FileStat[] = [];
  for (const entry of numstat.split("\0").filter(Boolean)) {
    const [ins, del, ...rest] = entry.split("\t");
    const file = rest.join("\t");
    const isHidden = hidden(file);
    const binary = ins === "-";
    files.push({
      path: file,
      status: statusOf.get(file) ?? "M",
      ins: isHidden || binary ? 0 : Number(ins),
      del: isHidden || binary ? 0 : Number(del),
      binary,
      hidden: isHidden,
    });
  }
  return files;
}

export const statOf = (files: FileStat[]): DiffStat => ({
  files,
  ins: files.reduce((n, f) => n + f.ins, 0),
  del: files.reduce((n, f) => n + f.del, 0),
});

export function createCore(opts: WorkspacesOptions = {}) {
  const log = opts.log ?? SILENT;
  const dataDirInput = opts.dataDir ?? null;
  let dataDirReal: string | null | undefined;
  const maxFileBytes = opts.maxFileBytes ?? 25 * MB;
  const maxPatchBytes = opts.maxPatchBytes ?? 256 * 1024;
  const maxDiffBytes = opts.maxDiffBytes ?? 2 * MB;
  const maxPatchFiles = opts.maxPatchFiles ?? 300;
  const maxAdoptBytes = opts.maxAdoptBytes ?? 64 * MB;
  const netTimeout = opts.networkTimeoutMs ?? 600_000;
  const allowLocal = Boolean(opts.allowLocalRemotes);
  // Loopback http: an explicit base (the caller decides production), and only a loopback literal.
  const loopbackBase = opts.allowLoopbackHttp?.base
    ? opts.allowLoopbackHttp.base.trim().replace(/\/+$/, "")
    : null;
  if (loopbackBase !== null && !isLoopbackHttpUrl(loopbackBase))
    throw new WorkspaceError("config", "allowLoopbackHttp needs an http URL to a loopback host");
  const allowHttp = (url: string): boolean =>
    loopbackBase !== null && (url === loopbackBase || url.startsWith(`${loopbackBase}/`));
  const remoteOpts = (url: string, local: boolean) => ({
    allowLocal: local,
    allowLoopbackHttp: allowHttp(url),
    knownHostsFile: opts.knownHostsFile,
    tmpRoot: opts.tmpDir,
  });
  const launcher = opts.launcher;
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const apiBase = opts.githubApiBase ?? "https://api.github.com";
  const isHidden = (p: string) => baseIsSensitive(p) || Boolean(opts.isSensitivePath?.(p));

  const mirrorLocks = new KeyedMutex();
  const indexLocks = new KeyedMutex();
  const memoryLocks = new KeyedMutex();
  const checkoutLocks = new CheckoutLocks();

  async function dataDir(): Promise<string | null> {
    if (dataDirReal !== undefined) return dataDirReal;
    dataDirReal = dataDirInput === null ? null : await realpath(dataDirInput);
    return dataDirReal;
  }

  const lockKey = (checkoutPath: string) => path.resolve(checkoutPath);

  /** git against a repository the host owns (mirror, memory). */
  const hostGit = (gitDir: string, args: string[], c: Omit<GitCall, "gitDir"> = {}) =>
    git(args, { launcher, ...c, gitDir });

  async function mirrorOf(mirrorPath: string): Promise<string> {
    return realDir(mirrorPath, await dataDir(), "mirror");
  }

  function checkRef(c: CheckoutRef): void {
    if (!AGENT_BRANCH_RE.test(c.branch))
      throw new WorkspaceError("confinement", "not an agent/* branch");
    if (!SHA_RE.test(c.baseSha)) throw new WorkspaceError("config", "invalid base sha");
  }

  const slugOf = (branch: string) => branch.slice("agent/".length);
  const indexFile = (mirror: string, branch: string) =>
    path.join(mirror, "polvo", "index", slugOf(branch));
  /** Host-owned list of the files stripped from a pinned edit checkout (never snapshotted). */
  const strippedFile = (mirror: string, branch: string) =>
    path.join(mirror, "polvo", "stripped", slugOf(branch));
  /** Host-owned note of the remote name an agent branch was pushed to, when it is not its own. */
  const remoteNameFile = (mirror: string, branch: string) =>
    path.join(mirror, "polvo", "remote", slugOf(branch));

  async function strippedList(mirror: string, branch: string): Promise<string[]> {
    const file = strippedFile(mirror, branch);
    const raw = await readFile(file, "utf8").catch((err: unknown) => {
      if (!isErrno(err, "ENOENT"))
        log.warn({ err, path: file }, "stripped list unreadable: none used");
      return "";
    });
    return raw.split("\0").filter(Boolean);
  }

  /** Fix group ownership and modes of a host-owned tree the harness group may read but not write. */
  async function shareReadOnly(
    root: string,
    gid: number | null,
    skip: string[] = [],
  ): Promise<void> {
    if (gid === null) return;
    const uid = process.getuid?.() ?? -1;
    const walk = async (p: string): Promise<void> => {
      if (skip.includes(p)) return;
      const st = await lstat(p);
      if (st.isSymbolicLink()) return;
      await chown(p, uid, gid);
      if (st.isDirectory()) {
        await chmod(p, 0o2750);
        for (const e of await readdir(p)) await walk(path.join(p, e));
      } else {
        await chmod(p, st.mode & 0o100 ? 0o750 : 0o640);
      }
    };
    await walk(root);
  }

  async function ensureParent(p: string, gid: number | null): Promise<void> {
    const parent = path.dirname(p);
    if (await exists(parent)) return;
    const root = await dataDir();
    const resolved = path.resolve(parent);
    if (root !== null && !isInside(resolved, root)) {
      throw new WorkspaceError("confinement", "path is outside the data directory");
    }
    await mkdir(parent, { recursive: true, mode: 0o2770 });
    if (gid !== null) {
      await chown(parent, process.getuid?.() ?? -1, gid);
      await chmod(parent, 0o2770);
    }
  }

  /**
   * Remove a directory an agent could write into (review N1). The harness user empties it first;
   * then the host removes what is left (its own files in a sticky folder) with `find -delete`,
   * whose walk opens each folder relative to the one above with O_NOFOLLOW and deletes with
   * `unlinkat`: a folder swapped for a link mid-walk is removed as a link, never followed. Never a
   * path-based recursive delete by the host (Node's `rm`), which a process of that user, still
   * alive (another run of the space), could steer elsewhere by renaming a folder under it. The
   * folder itself goes with `rmdir`; refilled meanwhile, it stays and this throws. Without a
   * harness user (development) nothing else writes there, and the host removes it alone.
   */
  async function removeTree(p: string, runAs: RunAs | null): Promise<void> {
    const st = await lstat(p).catch((err: unknown) => {
      if (!isErrno(err, "ENOENT", "ENOTDIR"))
        log.warn({ err, path: p }, "folder unreadable: not removed");
      return null;
    });
    if (!st) return;
    if (st.isSymbolicLink() || !st.isDirectory()) {
      await unlink(p);
      return;
    }
    const real = await realDir(p, await dataDir(), "directory");
    if (!runAs) {
      await rm(real, { recursive: true, force: true });
      return;
    }
    await util("/bin/chmod", ["-R", "u+rwX", "--", real], { runAs, launcher, ok: [0, 1] });
    await util(FIND, emptyArgs(real), { runAs, launcher, ok: [0, 1] });
    await util(FIND, emptyArgs(real), { runAs: null, ok: [0, 1] });
    await rmdir(real).catch((err: unknown) => {
      if (isErrno(err, "ENOENT")) return;
      const code = isErrno(err) ? err.code : undefined;
      throw new WorkspaceError(
        "conflict",
        `a folder could not be removed (${code ?? "error"}): a process may still write in it`,
        { cause: err },
      );
    });
  }

  /** mkdir inside an agent-writable directory, as the harness user. */
  async function mkdirsAs(dirs: string[], runAs: RunAs | null, gid: number | null): Promise<void> {
    const mode = gid === null ? [] : ["-m", "2770"];
    await util("/bin/mkdir", ["-p", ...mode, "--", ...dirs], { runAs, launcher });
  }

  /**
   * Links the agent's memory folder in at `.polvo/memory/<agent>`, and the space's shared
   * knowledge folder, when given, at `.polvo/memory/_shared` (agent memory design 3.1).
   */
  async function linkMemoryAs(
    root: string,
    agentSlug: string,
    memoryDir: string,
    runAs: RunAs | null,
    knowledgeDir?: string | null,
  ) {
    assertSlug(agentSlug, "agent slug");
    if (!path.isAbsolute(memoryDir) || (knowledgeDir && !path.isAbsolute(knowledgeDir)))
      throw new WorkspaceError("config", "memory dir must be absolute");
    const links: [string, string][] = [[memoryDir, agentSlug]];
    if (knowledgeDir) links.push([knowledgeDir, SHARED_DIR]);
    for (const [target, name] of links) {
      const link = path.join(root, ".polvo", "memory", name);
      await util("/bin/ln", ["-sfn", "--", target, link], { runAs, launcher });
    }
  }

  return {
    log,
    maxFileBytes,
    maxPatchBytes,
    maxDiffBytes,
    maxPatchFiles,
    maxAdoptBytes,
    netTimeout,
    allowLocal,
    allowHttp,
    remoteOpts,
    launcher,
    fetchImpl,
    apiBase,
    isHidden,
    mirrorLocks,
    indexLocks,
    memoryLocks,
    checkoutLocks,
    dataDir,
    lockKey,
    hostGit,
    mirrorOf,
    checkRef,
    slugOf,
    indexFile,
    strippedFile,
    remoteNameFile,
    strippedList,
    shareReadOnly,
    ensureParent,
    removeTree,
    mkdirsAs,
    linkMemoryAs,
  };
}

export type WsCore = ReturnType<typeof createCore>;
