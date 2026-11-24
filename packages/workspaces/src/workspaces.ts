// @polvo/workspaces: host-owned mirrors, session checkouts, session actions, agent memory and
// attachments (architecture section 6). Pure git and filesystem: no database, no kernel, no secrets
// store. Credentials arrive as arguments for one call.
//
// The rule this module is built around: a checkout's `.git` belongs to the agent. The host never runs
// git there as itself. To read a checkout it points git at the host-owned mirror
// (`--git-dir=<mirror> --work-tree=<checkout>`) with an index the host keeps; to change the
// checkout's `.git` it runs plumbing as the harness user. Every git call also carries command-scope
// config that switches off hooks, fsmonitor, pagers, editors and helpers (proc.ts).
import { constants as fsc } from "node:fs";
import {
  chmod,
  chown,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { WorkspaceError } from "./errors.js";
import { CheckoutLocks, KeyedMutex, type LeaseOption, type Release } from "./locks.js";
import {
  assertGit,
  createMergeOps,
  mergeTree,
  moveBack,
  moveFiles,
  pendingMergeFile,
  pendingMergeTree,
  refreshIndex,
  writeAtomic,
} from "./merge.js";
import type { MergeStat } from "./merge.js";
import {
  AGENT_BRANCH_RE,
  POLVO_EXCLUDES,
  POLVO_EXCLUDE_PATHSPECS,
  POLVO_REMOTE_BRANCH_RE,
  assertBranchName,
  assertSlug,
  ciConfigPaths,
  dependencyFilePaths,
  excludeLiteral,
  isInside,
  isSensitivePath as baseIsSensitive,
  literal,
  newPath,
  PACKAGE_DEPENDENCY_KEYS,
  realDir,
  safeRepoRel,
} from "./paths.js";
import { FETCH_REF_RE, MAX_STRIPPED, strippedOf } from "./pinned.js";
import { git, uploadPackFor, util, type GitCall, type RunAs } from "./proc.js";
import {
  classifyRemoteUrl,
  isLoopbackHttpUrl,
  getPr as getPrRequest,
  openPr as openPrRequest,
  updatePr as updatePrRequest,
  pushFailureDetail,
  pushFailureHint,
  pushRefspec,
  stripUserInfo,
  withRemoteEnv,
  type FetchLike,
  type GitAuth,
  type GithubResult,
  type OpenPrInput,
  type OpenPrResult,
  type PrRef,
  type PrState,
  type UpdatePrInput,
} from "./remote.js";
import { sniffImage, type ImageType } from "./attachments.js";

// ---- public types ----------------------------------------------------------------------------------

export interface CheckoutRef {
  mirrorPath: string;
  checkoutPath: string;
  /** `agent/<slug>` */
  branch: string;
  baseSha: string;
  runAs: RunAs | null;
}

/** What `adoptAgentCommits` did. */
export interface AdoptResult {
  /** The mirror's branch moved to the checkout's HEAD. */
  adopted: boolean;
  /** Commits on the new tip that the old tip did not have. */
  commits: number;
  /** The new tip does not descend from the old one; the old tip is kept under `refs/polvo/prev/`. */
  rewritten: boolean;
  /** The mirror's branch tip after the call. */
  tipSha: string;
}

export interface FileStat {
  path: string;
  /** A added, M modified, D deleted, T type changed (file <-> symlink). */
  status: "A" | "M" | "D" | "T";
  ins: number;
  del: number;
  binary: boolean;
  /** Sensitive file: listed, content never shown, never committed. */
  hidden: boolean;
}

export interface DiffStat {
  files: FileStat[];
  ins: number;
  del: number;
}

/** Changed files the snapshot left out, with why. */
export interface SkippedFile {
  path: string;
  reason: "too_large" | "foreign_owner" | "nested_repo";
}

export interface CheckoutStatus {
  /** The working tree (minus `.polvo/`) equals the branch tip, and nothing was skipped. */
  clean: boolean;
  /** Branch tip in the mirror: the last app commit, or the base commit. */
  tipSha: string;
  baseSha: string;
  /** App commits on the branch beyond the base. */
  appCommits: number;
  stat: DiffStat;
  skipped: SkippedFile[];
}

export interface FilePatch {
  path: string;
  /** Unified diff, or null for a sensitive file or one over the size caps. */
  patch: string | null;
  hidden: boolean;
  truncated: boolean;
}

export interface CommitInput {
  message: string;
  author: { name: string; email: string };
  committer?: { name: string; email: string };
}

export interface CommitResult {
  sha: string | null;
  stat: DiffStat;
  skipped: string[];
  skippedFiles: SkippedFile[];
  checkoutSynced: boolean;
}

export interface WorkspacesOptions {
  /** Every mirror, checkout, scratch and memory path must sit inside this directory. */
  dataDir?: string | null;
  /** Allow `file://` and absolute-path remotes for clone URLs and push (tests, local setups). */
  allowLocalRemotes?: boolean;
  /**
   * Dev and test only: a loopback `http://` git base (a fake GitHub's `POLVO_GITHUB_GIT_BASE`, see
   * `loopbackGitBaseFromEnv`). Remotes under it may use plain http, with a token credential. Every
   * other http remote stays refused. Ignored when NODE_ENV is "production". Default: none.
   */
  allowLoopbackHttp?: { base: string } | null;
  /** Extra sensitive-path rule, e.g. the redactor's `isSensitivePath`. */
  isSensitivePath?: (p: string) => boolean;
  /** Changed files larger than this are not snapshotted (diff, commit, memory). Default 25 MB. */
  maxFileBytes?: number;
  /** Per-file patch cap. Default 256 KB. */
  maxPatchBytes?: number;
  /** All patches of one diff. Default 2 MB. */
  maxDiffBytes?: number;
  /** Files that get a patch in one diff. Default 300. */
  maxPatchFiles?: number;
  /** Default https://api.github.com. */
  githubApiBase?: string;
  fetch?: FetchLike;
  /** Trust-on-first-use known_hosts file for ssh credentials stored without host keys. */
  knownHostsFile?: string;
  setprivBin?: string;
  /** Where temporary credential files go. Default os.tmpdir(). Must not be agent-readable. */
  tmpDir?: string;
  /** Clone, fetch and push timeout. Default 10 minutes. */
  networkTimeoutMs?: number;
  /** The pack `adoptAgentCommits` takes from a checkout. Default 64 MB. */
  maxAdoptBytes?: number;
}

const MB = 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 10 * MB;
const MAX_ATTACHMENTS_PER_MESSAGE = 4;
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Validates a pinned checkout request; returns its `agent/*` branch for `edit`, null for `read`. */
function checkPinnedInput(o: {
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
function checkPinnedMerge(branch: string | null, baseBranch: string | null | undefined, sha: string): void {
  if (!branch || !baseBranch || AGENT_BRANCH_RE.test(baseBranch) || !SHA_RE.test(sha))
    throw new WorkspaceError("config", "a merge needs an edit checkout, its base branch and a full sha");
}
const MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ARG_CHUNK = 200;
const DAY_MS = 86_400_000;
const FIND = "/usr/bin/find";
/**
 * Empties `dir` and never leaves it: `-P` follows no link, the start included; `-xdev` stays on
 * its file system; `-delete` walks depth first. Run as the harness user, then as the host.
 */
const emptyArgs = (dir: string) => ["-P", dir, "-xdev", "-mindepth", "1", "-delete"];

const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );

/**
 * Where upload-pack finds a local source's repository, for `uploadPackFor`: the folder itself (a
 * bare repository) and its `.git` (a working tree). Both are the owner's source folder, never a
 * folder an agent can write.
 */
function localSourceDirs(url: string): string[] {
  const p = url.startsWith("file://") ? fileURLToPath(url) : url;
  return [p, path.join(p, ".git")];
}

function chunks<T>(xs: T[], n = ARG_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

function cleanIdent(v: string, what: string): string {
  const s = String(v ?? "").trim();
  if (!s || s.length > 200 || /[\0\n\r<>]/.test(s))
    throw new WorkspaceError("config", `invalid ${what}`);
  return s;
}

/** Parse `diff --numstat -z` and `--name-status -z` (both with --no-renames) into FileStats. */
function parseStat(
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

const statOf = (files: FileStat[]): DiffStat => ({
  files,
  ins: files.reduce((n, f) => n + f.ins, 0),
  del: files.reduce((n, f) => n + f.del, 0),
});

// ---- the factory -------------------------------------------------------------------------------------

export function createWorkspaces(opts: WorkspacesOptions = {}) {
  const dataDirInput = opts.dataDir ?? null;
  let dataDirReal: string | null | undefined;
  const maxFileBytes = opts.maxFileBytes ?? 25 * MB;
  const maxPatchBytes = opts.maxPatchBytes ?? 256 * 1024;
  const maxDiffBytes = opts.maxDiffBytes ?? 2 * MB;
  const maxPatchFiles = opts.maxPatchFiles ?? 300;
  const maxAdoptBytes = opts.maxAdoptBytes ?? 64 * MB;
  const netTimeout = opts.networkTimeoutMs ?? 600_000;
  const allowLocal = Boolean(opts.allowLocalRemotes);
  // Loopback http: an explicit base, never in production, and only a loopback literal.
  const loopbackBase =
    opts.allowLoopbackHttp?.base && process.env.NODE_ENV !== "production"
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
  const setprivBin = opts.setprivBin;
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
    git(args, { setprivBin, ...c, gitDir });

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
    const raw = await readFile(strippedFile(mirror, branch), "utf8").catch(() => "");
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
    const st = await lstat(p).catch(() => null);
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
    await util("/bin/chmod", ["-R", "u+rwX", "--", real], { runAs, setprivBin, ok: [0, 1] });
    await util(FIND, emptyArgs(real), { runAs, setprivBin, ok: [0, 1] });
    await util(FIND, emptyArgs(real), { runAs: null, ok: [0, 1] });
    await rmdir(real).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return;
      throw new WorkspaceError(
        "conflict",
        `a folder could not be removed (${e.code ?? "error"}): a process may still write in it`,
      );
    });
  }

  /** mkdir inside an agent-writable directory, as the harness user. */
  async function mkdirsAs(dirs: string[], runAs: RunAs | null, gid: number | null): Promise<void> {
    const mode = gid === null ? [] : ["-m", "2770"];
    await util("/bin/mkdir", ["-p", ...mode, "--", ...dirs], { runAs, setprivBin });
  }

  async function linkMemoryAs(
    root: string,
    agentSlug: string,
    memoryDir: string,
    runAs: RunAs | null,
  ) {
    assertSlug(agentSlug, "agent slug");
    if (!path.isAbsolute(memoryDir))
      throw new WorkspaceError("config", "memory dir must be absolute");
    const link = path.join(root, ".polvo", "memory", agentSlug);
    await util("/bin/ln", ["-sfn", "--", memoryDir, link], { runAs, setprivBin });
  }

  // ---- snapshots: reading a checkout through the mirror ------------------------------------------

  interface Snap {
    mirror: string;
    checkout: string;
    tip: string;
    tipTree: string;
    tree: string;
    files: FileStat[];
    skipped: SkippedFile[];
    index: string;
  }

  async function tipOf(mirror: string, c: CheckoutRef): Promise<string> {
    const r = await hostGit(
      mirror,
      ["rev-parse", "--verify", "-q", `refs/heads/${c.branch}^{commit}`],
      {
        ok: [0, 1],
      },
    );
    if (r.code === 0) return r.stdout.trim();
    const b = await hostGit(mirror, ["rev-parse", "--verify", "-q", `${c.baseSha}^{commit}`], {
      ok: [0, 1],
    });
    if (b.code !== 0)
      throw new WorkspaceError("notfound", "neither the branch nor its base exists in the mirror");
    return b.stdout.trim();
  }

  /**
   * Point index entries for `paths` back at `tip` (or drop them when `tip` lacks them). Used for
   * files a snapshot must not take from the working tree: sensitive, too large, foreign-owned.
   */
  async function restoreToTip(
    G: (a: string[], c?: Partial<GitCall>) => Promise<{ stdout: string }>,
    tip: string | null,
    paths: string[],
    scratchIndex: string,
  ) {
    if (!paths.length) return;
    const found = new Map<string, string>();
    if (tip) {
      await G(["read-tree", tip], { extraEnv: { GIT_INDEX_FILE: scratchIndex } });
      try {
        for (const part of chunks(paths)) {
          const out = (
            await G(["ls-files", "-s", "-z", "--", ...part.map(literal)], {
              extraEnv: { GIT_INDEX_FILE: scratchIndex },
            })
          ).stdout;
          for (const rec of out.split("\0").filter(Boolean)) {
            const tab = rec.indexOf("\t");
            const [mode, sha] = rec.slice(0, tab).split(" ");
            found.set(rec.slice(tab + 1), `${mode} ${sha}`);
          }
        }
      } finally {
        await rm(scratchIndex, { force: true });
      }
    }
    const zero = "0".repeat(tip?.length ?? 40);
    const lines = paths.map((p) => `${found.get(p) ?? `0 ${zero}`}\t${p}\0`).join("");
    await G(["update-index", "-z", "--index-info"], { input: lines });
  }

  /**
   * Stage the working tree into an index the host keeps, without trusting the checkout's `.git`.
   * Large and foreign-owned files are left at their tip version and reported.
   */
  async function snapshotWith(
    gitDir: string,
    workTree: string,
    index: string,
    tip: string | null,
    runAs: RunAs | null,
    excludes: string[],
  ) {
    const G = (args: string[], c: Partial<GitCall> = {}) =>
      git(args, {
        setprivBin,
        timeoutMs: 300_000,
        ...c,
        gitDir,
        workTree,
        extraEnv: { GIT_INDEX_FILE: index, ...c.extraEnv },
      });
    if (!(await exists(index))) {
      if (tip) await G(["read-tree", tip]);
    }
    const listed = (
      await G(["ls-files", "-z", "-m", "-o", "--exclude-standard", "--", ".", ...excludes])
    ).stdout;
    const skipped: SkippedFile[] = [];
    const uid = runAs?.uid;
    for (const rel of new Set(listed.split("\0").filter(Boolean))) {
      // `dir/` is an untracked nested repository (an agent's `git init`). Adding it would record a
      // gitlink, or fail outright when it has no commit, so it is left out and reported.
      if (rel.endsWith("/")) {
        skipped.push({ path: rel.slice(0, -1), reason: "nested_repo" });
        continue;
      }
      const st = await lstat(path.join(workTree, rel)).catch(() => null);
      if (!st || !st.isFile()) continue;
      if (st.size > maxFileBytes) skipped.push({ path: rel, reason: "too_large" });
      // A file in an agent's tree owned by someone else is a hard link to a file the agent could not
      // read itself. The host must not read it on the agent's behalf.
      else if (uid !== undefined && st.uid !== uid)
        skipped.push({ path: rel, reason: "foreign_owner" });
    }
    // `git add` fails when an exclude pathspec names an ignored path, so `.polvo/` is kept out by
    // the mirror's info/exclude, and skipped files are excluded only when they are not ignored.
    let addExcludes = skipped.map((s) => s.path);
    if (addExcludes.length) {
      const r = await G(["check-ignore", "-z", "--stdin"], {
        input: addExcludes.join("\0") + "\0",
        ok: [0, 1],
      });
      const ignored = new Set(r.stdout.split("\0").filter(Boolean));
      addExcludes = addExcludes.filter((p) => !ignored.has(p));
    }
    const specs = [".", ...addExcludes.map(excludeLiteral)];
    await G(["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], {
      input: specs.join("\0"),
    });
    await restoreToTip(
      G,
      tip,
      skipped.map((s) => s.path),
      `${index}.tip`,
    );
    return { G, skipped };
  }

  async function snapshot(c: CheckoutRef): Promise<Snap> {
    checkRef(c);
    const mirror = await mirrorOf(c.mirrorPath);
    const checkout = await realDir(c.checkoutPath, await dataDir(), "checkout");
    const index = indexFile(mirror, c.branch);
    return indexLocks.run(index, async () => {
      await mkdir(path.dirname(index), { recursive: true, mode: 0o700 });
      const tip = await tipOf(mirror, c);
      const { G, skipped } = await snapshotWith(
        mirror,
        checkout,
        index,
        tip,
        c.runAs,
        POLVO_EXCLUDE_PATHSPECS,
      );
      // A pinned checkout's stripped agent config stays at its tip version: its removal is ours,
      // not the agent's change, and an agent's own copy of those files is never taken either.
      // With a merge brought in (`merge` of `createPinnedCheckout`), at the merged version.
      const stripped = await strippedList(mirror, c.branch);
      if (stripped.length)
        await restoreToTip(G, (await pendingMergeTree(mirror, c.branch)) ?? tip, stripped, `${index}.tip`);
      const tree = (await G(["write-tree"])).stdout.trim();
      const tipTree = (await G(["rev-parse", `${tip}^{tree}`])).stdout.trim();
      const base = [
        "diff",
        "--cached",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "-z",
        tip,
      ];
      const num = (await G([...base, "--numstat"])).stdout;
      const names = (await G([...base, "--name-status"])).stdout;
      return {
        mirror,
        checkout,
        tip,
        tipTree,
        tree,
        files: parseStat(num, names, isHidden),
        skipped,
        index,
      };
    });
  }

  /**
   * Merges `base` into a pinned edit checkout just made at `c.baseSha`: the files move to the
   * merged tree (conflicts with markers) as the harness user, the copy's index stays on HEAD, and
   * a pending merge is recorded with the tree. Returns the merged tree. Refuses a base already in
   * the head and a conflict in agent configuration (stripped, so the agent cannot resolve it), CI or
   * hook files, a lockfile or a dependency manifest.
   */
  async function mergeBaseIn(
    c: CheckoutRef,
    G: ReturnType<typeof agentGit>,
    base: string,
    baseBranch: string,
  ): Promise<string> {
    const mirror = c.mirrorPath;
    const contained = await hostGit(mirror, ["merge-base", "--is-ancestor", base, c.baseSha], { ok: [0, 1] });
    if (contained.code === 0) throw new WorkspaceError("refused", "the base is already in the head");
    const m = await mergeTree(hostGit, mirror, c.baseSha, base);
    // A person's to resolve: agent configuration (stripped, the agent cannot see it), CI and hook
    // files, lockfiles and dependency manifests.
    const guarded = [
      ...new Set([
        ...m.conflicts.filter((p) => strippedOf([p]).files.length > 0),
        ...ciConfigPaths(m.conflicts),
        ...dependencyFilePaths(m.conflicts),
      ]),
    ].sort();
    if (guarded.length)
      throw new WorkspaceError("refused", `conflicts a person must resolve: ${guarded.slice(0, 5).join(", ")}`);
    await moveFiles(G, c.checkoutPath, c.baseSha, m.tree);
    await G(["read-tree", "HEAD"], { timeoutMs: 300_000 });
    const pending = { from: baseBranch, fromTip: base, paths: m.conflicts, written: true, tree: m.tree };
    await writeAtomic(pendingMergeFile(mirror, c.branch), JSON.stringify(pending));
    return m.tree;
  }

  /**
   * Landing: the tip's parents must be exactly `onto` (one fix commit) or `onto` and `mergeOf`, in
   * that order (a base sync's merge). Else `refused`.
   */
  async function assertLandParents(mirror: string, sha: string, onto: string, mergeOf?: string): Promise<void> {
    if (!SHA_RE.test(onto)) throw new WorkspaceError("config", "onto must be a full commit sha");
    const line = (await hostGit(mirror, ["rev-list", "--parents", "-n", "1", sha])).stdout.trim();
    const parents = line.split(" ").slice(1);
    const want = mergeOf ? [onto, mergeOf] : [onto];
    if (parents.length === want.length && parents.every((p, i) => p === want[i])) return;
    throw new WorkspaceError(
      "refused",
      mergeOf
        ? "refusing to land: the branch is not a merge of the expected head and base"
        : "refusing to land: the branch is not one commit on top of the expected head",
    );
  }

  /**
   * The CI paths among `changed` a push may not carry. For a base sync's merge (`mergeOf`), only
   * those not as the base has them: the base's own came from it untouched.
   */
  async function ciChanged(mirror: string, changed: string[], sha: string, mergeOf?: string): Promise<string[]> {
    const ci = ciConfigPaths(changed);
    if (!mergeOf || !ci.length) return ci;
    const diff = await hostGit(mirror, ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", mergeOf, sha]);
    const fromBase = new Set(diff.stdout.split("\0").filter(Boolean));
    return ci.filter((p) => fromBase.has(p));
  }

  /** Is `refs/heads/<branch>` of the mirror at `sha`? */
  async function branchAt(mirror: string, branch: string, sha: string): Promise<boolean> {
    const at = await hostGit(mirror, ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`], { ok: [0, 1] });
    return at.code === 0 && at.stdout.trim() === sha;
  }

  /** Every file path of these trees, once. */
  async function treePaths(mirror: string, trees: string[]): Promise<string[]> {
    const all = new Set<string>();
    for (const t of trees)
      for (const p of (await hostGit(mirror, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", t])).stdout.split("\0"))
        all.add(p);
    return [...all];
  }

  /** The `package.json` files among `files` whose `scripts` differ between `from` and `to`. */
  const scriptsChanged = (mirror: string, from: string, to: string, files: string[]) =>
    packageFieldsChanged(mirror, from, to, files, ["scripts"]);

  /** The `package.json` files among `files` where any of `keys` differs between `from` and `to`. */
  async function packageFieldsChanged(
    mirror: string,
    from: string,
    to: string,
    files: string[],
    keys: readonly string[],
  ): Promise<string[]> {
    const fieldsAt = async (rev: string, file: string): Promise<string> => {
      const r = await hostGit(mirror, ["cat-file", "blob", `${rev}:${file}`], { ok: [0, 128] });
      if (r.code !== 0) return "null";
      try {
        const parsed = JSON.parse(r.stdout) as Record<string, unknown> | null;
        if (keys.length === 1) return JSON.stringify(parsed?.[keys[0]!] ?? null);
        return JSON.stringify(keys.map((k) => parsed?.[k] ?? null));
      } catch {
        return "unparsable";
      }
    };
    const out: string[] = [];
    for (const f of files.filter((p) => p === "package.json" || p.endsWith("/package.json"))) {
      const [before, after] = [await fieldsAt(from, f), await fieldsAt(to, f)];
      if (before !== after || after === "unparsable") out.push(f);
    }
    return out;
  }

  /**
   * The commit a PR's base names in the mirror: a full sha as it is, else `refs/heads/<name>` (the
   * folder's base branch, or another branch the mirror has). Throws `base` when it is not there.
   */
  async function baseCommit(mirror: string, base: string): Promise<string> {
    if (!SHA_RE.test(base)) assertBranchName(base);
    const rev = SHA_RE.test(base) ? base : `refs/heads/${base}`;
    const r = await hostGit(mirror, ["rev-parse", "--verify", "-q", `${rev}^{commit}`], {
      ok: [0, 1],
    });
    if (r.code !== 0) throw new WorkspaceError("base", `the base ${base} is not in the mirror`);
    return r.stdout.trim();
  }

  /** Where `tip` left `base`: their merge base. Throws `git` when they share no history. */
  async function forkPoint(mirror: string, base: string, tip: string): Promise<string> {
    const at = await baseCommit(mirror, base);
    const mb = await hostGit(mirror, ["merge-base", at, tip], { ok: [0, 1] });
    if (mb.code !== 0) throw new WorkspaceError("git", `the branch and ${base} share no history`);
    return mb.stdout.trim();
  }

  async function appCommits(mirror: string, base: string, tip: string): Promise<number> {
    if (base === tip) return 0;
    const r = await hostGit(mirror, ["rev-list", "--count", `${base}..${tip}`], { ok: [0, 128] });
    return r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
  }

  /**
   * Whether everything `tip` holds is already in `next`: `tip` is an ancestor (a merge commit or a
   * fast-forward), or merging `tip` into `next` changes nothing (a squash or rebase merge). Needs
   * git 2.38 for `merge-tree --write-tree`, which the app checks at startup.
   */
  async function landedIn(mirror: string, tip: string, next: string): Promise<boolean> {
    const anc = await hostGit(mirror, ["merge-base", "--is-ancestor", tip, next], { ok: [0, 1] });
    if (anc.code === 0) return true;
    const r = await hostGit(mirror, ["merge-tree", "--write-tree", "--no-messages", next, tip], {
      ok: [0, 1, 128],
    });
    if (r.code !== 0) return false;
    const tree = r.stdout.split("\n")[0]!.trim();
    const nextTree = (
      await hostGit(mirror, ["rev-parse", "--verify", `${next}^{tree}`])
    ).stdout.trim();
    return tree !== "" && tree === nextTree;
  }

  async function status(c: CheckoutRef): Promise<CheckoutStatus> {
    return statusOf(c, await snapshot(c));
  }

  async function statusOf(c: CheckoutRef, s: Snap): Promise<CheckoutStatus> {
    return {
      clean: s.tree === s.tipTree && s.skipped.length === 0,
      tipSha: s.tip,
      baseSha: c.baseSha,
      appCommits: await appCommits(s.mirror, c.baseSha, s.tip),
      stat: statOf(s.files),
      skipped: s.skipped,
    };
  }

  // ---- inside the checkout, as the harness user --------------------------------------------------

  async function checkoutGitDir(c: CheckoutRef): Promise<{ checkout: string; gitDir: string }> {
    const checkout = await realDir(c.checkoutPath, await dataDir(), "checkout");
    const gitDir = path.join(checkout, ".git");
    const st = await lstat(gitDir).catch(() => null);
    // A `.git` file or symlink could point the harness-user commands at another repository.
    if (!st || st.isSymbolicLink() || !st.isDirectory()) {
      throw new WorkspaceError("confinement", "the checkout's .git is not a directory");
    }
    return { checkout, gitDir };
  }

  function agentGit(c: CheckoutRef, gitDir: string, mirror: string) {
    return (args: string[], extra: Partial<GitCall> = {}) =>
      git(args, {
        setprivBin,
        ...extra,
        gitDir,
        runAs: c.runAs,
        safeDirs: [path.dirname(gitDir), mirror],
      });
  }

  async function syncCheckout(c: CheckoutRef, mirror: string, sha: string): Promise<void> {
    const { gitDir } = await checkoutGitDir(c);
    const G = agentGit(c, gitDir, mirror);
    // Plumbing only: no hooks (also off by config), no filters, no fsmonitor.
    await G(["symbolic-ref", "HEAD", `refs/heads/${c.branch}`]);
    await G(["update-ref", `refs/heads/${c.branch}`, sha]);
    await G(["read-tree", sha]);
  }

  /**
   * Point the mirror's branch at `next`, only if it is still at `tip`. Called under the mirror lock,
   * after the copy's files moved: a sync moves files first, then the branch, so a move that fails
   * leaves the branch where it was. `conflict` when the branch moved meanwhile.
   */
  async function swapTip(mirror: string, branch: string, next: string, tip: string): Promise<void> {
    const r = await hostGit(
      mirror,
      ["update-ref", "-m", "polvo: sync", `refs/heads/${branch}`, next, tip],
      { ok: [0, 1, 128] },
    );
    if (r.code !== 0)
      throw new WorkspaceError("conflict", "the branch moved while syncing; try again");
  }

  /**
   * Bring a copy whose files are behind its own branch tip up to it, and say whether it did. That
   * copy's files equal the checkout's own `HEAD`, a strict ancestor of the mirror's branch tip: a
   * sync moved the branch and then failed to move the files (before syncs moved files first). To
   * `status` it looks like unsaved changes that undo everything since `HEAD`. Only that exact state
   * is touched: any file that differs from `HEAD`, or one the snapshot left out, is the owner's,
   * and nothing happens. `HEAD` is read from the agent's `.git` but checked against the mirror.
   * Call it under the checkout lock, with a snapshot taken under it.
   */
  async function healBehind(c: CheckoutRef, s: Snap): Promise<boolean> {
    if (s.tree === s.tipTree || s.skipped.length) return false;
    const { checkout, gitDir } = await checkoutGitDir(c);
    const G = agentGit(c, gitDir, s.mirror);
    const sym = (await G(["symbolic-ref", "-q", "HEAD"], { ok: [0, 1, 128] })).stdout.trim();
    if (sym !== `refs/heads/${c.branch}`) return false;
    const head = (
      await G(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1, 128] })
    ).stdout.trim();
    if (!SHA_RE.test(head) || head === s.tip) return false;
    const headTree = await hostGit(s.mirror, ["rev-parse", "--verify", "-q", `${head}^{tree}`], {
      ok: [0, 1, 128],
    });
    if (headTree.code !== 0 || headTree.stdout.trim() !== s.tree) return false;
    const anc = await hostGit(s.mirror, ["merge-base", "--is-ancestor", head, s.tip], {
      ok: [0, 1, 128],
    });
    if (anc.code !== 0) return false;
    const inCopy = { workTree: checkout, cwd: checkout, timeoutMs: 300_000 };
    // The index back on HEAD first (the files equal it), so the two-tree read starts from it.
    await G(["read-tree", head], inCopy);
    await refreshIndex(G, checkout);
    await G(["read-tree", "-m", "-u", head, s.tip], inCopy);
    await G(["update-ref", `refs/heads/${c.branch}`, s.tip, head]);
    return true;
  }

  /** `status` for a sync, under the checkout lock: a copy behind its own tip is brought up first. */
  async function syncStatus(c: CheckoutRef): Promise<CheckoutStatus> {
    const s = await snapshot(c);
    return statusOf(c, (await healBehind(c, s)) ? await snapshot(c) : s);
  }

  type Ident = { name: string; email: string };

  function commitIdents(o: CommitInput): { author: Ident; committer: Ident } {
    const author = {
      name: cleanIdent(o.author.name, "author name"),
      email: cleanIdent(o.author.email, "author email"),
    };
    const committer = o.committer
      ? {
          name: cleanIdent(o.committer.name, "committer name"),
          email: cleanIdent(o.committer.email, "committer email"),
        }
      : author;
    return { author, committer };
  }

  /**
   * The body of `commit`, without the checkout lock. With `mergeParent` the commit gets it as a
   * second parent and is made even when the tree equals the tip's (finishing a merge).
   */
  async function commitIn(
    c: CheckoutRef,
    o: CommitInput,
    ids: { author: Ident; committer: Ident },
    mergeParent?: string,
  ): Promise<CommitResult> {
    const s = await snapshot(c);
    const hidden = s.files.filter((f) => f.hidden).map((f) => f.path);
    const committed = s.files.filter((f) => !f.hidden);
    const tree = await indexLocks.run(s.index, async () => {
      const tmpIndex = `${s.index}.commit`;
      await copyFile(s.index, tmpIndex);
      try {
        const G = (args: string[], x: Partial<GitCall> = {}) =>
          git(args, {
            setprivBin,
            ...x,
            gitDir: s.mirror,
            workTree: s.checkout,
            extraEnv: { GIT_INDEX_FILE: tmpIndex, ...x.extraEnv },
          });
        // Finishing a merge brought into a pinned checkout: the merged version, not the tip's.
        const from = mergeParent ? ((await pendingMergeTree(s.mirror, c.branch)) ?? s.tip) : s.tip;
        await restoreToTip(G, from, hidden, `${s.index}.tip`);
        return (await G(["write-tree"])).stdout.trim();
      } finally {
        await rm(tmpIndex, { force: true });
      }
    });
    const base = { stat: statOf(committed), skipped: hidden, skippedFiles: s.skipped };
    if (tree === s.tipTree && !mergeParent) return { ...base, sha: null, checkoutSynced: true };
    const text = String(o.message ?? "")
      .replaceAll("\0", "")
      .trim()
      .slice(0, 10_000);
    const message = text || `agent: ${slugOf(c.branch).replaceAll("-", " ")}`;
    const parents = ["-p", s.tip, ...(mergeParent ? ["-p", mergeParent] : [])];
    const sha = (
      await hostGit(s.mirror, ["commit-tree", tree, ...parents, "-F", "-"], {
        input: `${message}\n`,
        extraEnv: {
          GIT_AUTHOR_NAME: ids.author.name,
          GIT_AUTHOR_EMAIL: ids.author.email,
          GIT_COMMITTER_NAME: ids.committer.name,
          GIT_COMMITTER_EMAIL: ids.committer.email,
        },
      })
    ).stdout.trim();
    await mirrorLocks.run(s.mirror, async () => {
      const r = await hostGit(
        s.mirror,
        ["update-ref", "-m", "polvo: commit", `refs/heads/${c.branch}`, sha, s.tip],
        { ok: [0, 1, 128] },
      );
      if (r.code !== 0)
        throw new WorkspaceError("conflict", "the branch moved while committing; try again");
    });
    let checkoutSynced = true;
    try {
      await syncCheckout(c, s.mirror, sha);
    } catch {
      checkoutSynced = false;
    }
    return { ...base, sha, checkoutSynced };
  }

  async function foldAgentCommits(c: CheckoutRef): Promise<{ folded: boolean; commits: number }> {
    checkRef(c);
    // Never fold while a leased action (a merge) is moving the copy's files (design 7.1).
    await checkoutLocks.settle(lockKey(c.checkoutPath));
    const mirror = await mirrorOf(c.mirrorPath);
    const { gitDir } = await checkoutGitDir(c);
    const G = agentGit(c, gitDir, mirror);
    const tip = await tipOf(mirror, c);
    const head = (
      await G(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1, 128] })
    ).stdout.trim();
    const sym = (await G(["symbolic-ref", "-q", "HEAD"], { ok: [0, 1, 128] })).stdout.trim();
    if (head === tip && sym === `refs/heads/${c.branch}`) return { folded: false, commits: 0 };
    let commits = 0;
    if (head && head !== tip) {
      const r = await G(["rev-list", "--count", `${tip}..${head}`], { ok: [0, 128] });
      commits = r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
    }
    // A soft reset: HEAD back on the app's branch at the app's tip; index and files untouched, so the
    // agent's commits become uncommitted changes (CHAT-25).
    await G(["symbolic-ref", "HEAD", `refs/heads/${c.branch}`]);
    await G(["update-ref", `refs/heads/${c.branch}`, tip]);
    return { folded: head !== tip, commits };
  }

  /**
   * The checkout's object store must borrow from its own mirror and nothing else. A planted
   * alternates line (another space's mirror, a host folder) would let the pack below carry objects
   * the run user can read but this branch never had. The uid boundary is the real guard; this one
   * also holds without a run user (development). Read without following a link.
   */
  async function checkAlternates(gitDir: string, mirror: string): Promise<void> {
    for (const dir of [path.join(gitDir, "objects"), path.join(gitDir, "objects", "info")]) {
      const st = await lstat(dir).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isDirectory())
        throw new WorkspaceError("confinement", "the checkout's object store is not a directory");
    }
    const file = path.join(gitDir, "objects", "info", "alternates");
    const fh = await open(file, fsc.O_RDONLY | fsc.O_NOFOLLOW).catch(() => null);
    if (!fh) throw new WorkspaceError("confinement", "the checkout's alternates file is missing");
    let text: string;
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > 64 * 1024)
        throw new WorkspaceError("confinement", "the checkout's alternates file is not a file");
      text = await fh.readFile("utf8");
    } finally {
      await fh.close();
    }
    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length !== 1 || lines[0] !== path.join(mirror, "objects"))
      throw new WorkspaceError("confinement", "the checkout borrows objects from elsewhere");
  }

  /**
   * Bring the agent's own commits into the mirror (design 8.2, computer runs). Steps:
   * 1. as the run user, plumbing only: read HEAD and the branch it names;
   * 2. HEAD at the mirror's tip: nothing to take;
   * 3. as the run user: `pack-objects --revs` for HEAD minus the tip and the base, capped at
   *    `maxAdoptBytes`; as the host: `index-pack --stdin --strict` into the mirror, with
   *    `--max-input-size` too. The host never runs git in the agent's `.git` as itself;
   * 4. HEAD must descend from the run's base, else `refused` and the branch stays;
   * 5. host: the branch moves to HEAD, guarded by the old tip. A HEAD that does not descend from
   *    the old tip (a rebase or reset) keeps the old tip as `refs/polvo/prev/<slug>/<n>`;
   * 6. as the run user: HEAD back on `agent/<slug>` at that commit when the agent left it elsewhere.
   * Index and files are never touched. Only HEAD is taken: other local branches, tags and loose
   * objects in the checkout stay there.
   */
  async function adoptIn(c: CheckoutRef): Promise<AdoptResult> {
    const mirror = await mirrorOf(c.mirrorPath);
    const { gitDir } = await checkoutGitDir(c);
    const G = agentGit(c, gitDir, mirror);
    const ref = `refs/heads/${c.branch}`;
    const tipRead = await hostGit(mirror, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], {
      ok: [0, 1],
    });
    if (tipRead.code !== 0)
      throw new WorkspaceError("notfound", `branch ${c.branch} is not in the mirror`);
    const tip = tipRead.stdout.trim();
    const head = (
      await G(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1, 128] })
    ).stdout.trim();
    const sym = (await G(["symbolic-ref", "-q", "HEAD"], { ok: [0, 1, 128] })).stdout.trim();
    const pointBack = async (at: string) => {
      if (sym === ref) return;
      await G(["update-ref", ref, at]);
      await G(["symbolic-ref", "HEAD", ref]);
    };
    const none: AdoptResult = { adopted: false, commits: 0, rewritten: false, tipSha: tip };
    // No commit on HEAD (an orphan branch): the files become uncommitted changes on the tip.
    if (!SHA_RE.test(head) || head === tip) {
      await pointBack(tip);
      return none;
    }
    const have = await hostGit(mirror, ["cat-file", "-e", `${head}^{commit}`], { ok: [0, 1, 128] });
    if (have.code !== 0) {
      await checkAlternates(gitDir, mirror);
      const pack = await G(["pack-objects", "--revs", "--stdout", "--quiet"], {
        input: `${head}\n^${tip}\n^${c.baseSha}\n`,
        timeoutMs: 300_000,
        maxOutputBytes: maxAdoptBytes,
        ok: [0, -1],
      });
      if (pack.overflow)
        throw new WorkspaceError(
          "toolarge",
          `the agent's commits are over ${Math.round(maxAdoptBytes / MB)} MB packed`,
        );
      if (pack.code !== 0)
        throw new WorkspaceError("git", "git pack-objects failed in the checkout");
      await mirrorLocks.run(mirror, () =>
        hostGit(
          mirror,
          [
            "index-pack",
            "--stdin",
            "--strict",
            "--fsck-objects",
            `--max-input-size=${maxAdoptBytes}`,
          ],
          { input: pack.raw, timeoutMs: 300_000 },
        ),
      );
      const now = await hostGit(mirror, ["cat-file", "-e", `${head}^{commit}`], {
        ok: [0, 1, 128],
      });
      if (now.code !== 0)
        throw new WorkspaceError("git", "the checkout's HEAD did not arrive in the mirror");
    }
    const isAnc = async (a: string, b: string) =>
      (await hostGit(mirror, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1, 128] })).code ===
      0;
    if (!(await isAnc(c.baseSha, head)))
      throw new WorkspaceError(
        "refused",
        "the checkout's HEAD does not descend from the run's base",
      );
    const rewritten = !(await isAnc(tip, head));
    await mirrorLocks.run(mirror, async () => {
      let tx = `update ${ref} ${head} ${tip}\n`;
      if (rewritten) {
        const prefix = `refs/polvo/prev/${slugOf(c.branch)}/`;
        const listed = (await hostGit(mirror, ["for-each-ref", "--format=%(refname)", prefix]))
          .stdout;
        const used = listed
          .split("\n")
          .map((r) => Number(r.slice(prefix.length)))
          .filter((x) => Number.isInteger(x) && x > 0);
        tx += `create ${prefix}${Math.max(0, ...used) + 1} ${tip}\n`;
      }
      const r = await hostGit(mirror, ["update-ref", "-m", "polvo: adopt", "--stdin"], {
        input: tx,
        ok: [0, 1, 128],
      });
      if (r.code !== 0)
        throw new WorkspaceError("conflict", "the branch moved while adopting; try again");
    });
    const count = await hostGit(mirror, ["rev-list", "--count", `${tip}..${head}`], {
      ok: [0, 128],
    });
    await pointBack(head);
    return {
      adopted: true,
      commits: count.code === 0 ? Number(count.stdout.trim()) || 0 : 0,
      rewritten,
      tipSha: head,
    };
  }

  async function adoptAgentCommits(c: CheckoutRef, o: LeaseOption = {}): Promise<AdoptResult> {
    checkRef(c);
    const key = lockKey(c.checkoutPath);
    if (o.lease) return checkoutLocks.action(key, () => adoptIn(c), o);
    // Like the fold: never while a leased action (a merge) is moving the copy's files.
    await checkoutLocks.settle(key);
    return adoptIn(c);
  }

  /**
   * Point the checkout's `origin` at the folder's real remote, as the run user (design 3.4).
   * Idempotent. The URL carries no credential (the run's credential helper supplies one); a
   * `pushurl`, `uploadpack` or `receivepack` the agent set is removed. The branch tracks
   * `polvo/<slug>` there, so a plain `git push` creates it.
   */
  async function configureRemote(c: CheckoutRef, o: { remoteUrl: string }): Promise<void> {
    checkRef(c);
    const kind = classifyRemoteUrl(o.remoteUrl, {
      allowLocal,
      allowLoopbackHttp: allowHttp(o.remoteUrl),
    });
    // classifyRemoteUrl already refuses a credential in an https or loopback http URL.
    if (kind === "ssh")
      throw new WorkspaceError("config", "the checkout's origin must be an https URL");
    const mirror = await mirrorOf(c.mirrorPath);
    const { gitDir } = await checkoutGitDir(c);
    const G = agentGit(c, gitDir, mirror);
    const set = (k: string, v: string) => G(["config", "--replace-all", k, v]);
    for (const k of [
      "remote.origin.pushurl",
      "remote.origin.uploadpack",
      "remote.origin.receivepack",
    ])
      await G(["config", "--unset-all", k], { ok: [0, 5] });
    await set("remote.origin.url", o.remoteUrl);
    await set("remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
    await set(`branch.${c.branch}.remote`, "origin");
    await set(`branch.${c.branch}.merge`, `refs/heads/polvo/${slugOf(c.branch)}`);
  }

  // ---- merges between chats (orchestration design 7, merge.ts) -----------------------------------

  const mergeOps = createMergeOps({
    setprivBin,
    maxFileBytes,
    checkoutLocks,
    mirrorLocks,
    lockKey,
    mirrorOf,
    hostGit,
    checkRef,
    checkoutGitDir,
    agentGit,
    syncCheckout,
    removeTree,
    indexFile,
    strippedFile,
    scriptsChanged,
    commitIdents,
    commitIn,
  });

  // ---- the API -------------------------------------------------------------------------------------

  return {
    // -- merges between chats (orchestration design 7) --

    ...mergeOps,

    /** Throws `unsupported` when git is older than `min` (default 2.38.0, for `merge-tree --write-tree`). */
    assertGit,

    // -- mirrors (6.1) --

    /** Clone a workspace into a host-owned bare mirror. A local path is only read. */
    async createMirror(o: {
      source: { kind: "path"; path: string } | { kind: "clone"; url: string };
      mirrorPath: string;
      gid: number | null;
      auth?: GitAuth;
      onProgress?: (line: string) => void;
    }): Promise<{ defaultBranch: string; remoteUrl: string | null }> {
      const target = await newPath(o.mirrorPath, await dataDir(), "mirror");
      return mirrorLocks.run(target, async () => {
        let remoteUrl: string | null;
        try {
          if (o.source.kind === "path") {
            const src = await realDir(o.source.path, null, "repository").catch(() => {
              throw new WorkspaceError(
                "notfound",
                "the path does not exist or is not a readable directory",
              );
            });
            const probe = await git(["rev-parse", "--absolute-git-dir"], {
              cwd: src,
              safeDirs: [src],
              ok: [0, 128],
            });
            if (probe.code !== 0) {
              throw new WorkspaceError(
                "notfound",
                /dubious ownership|safe\.directory/.test(probe.stderr)
                  ? "the repository is not readable by the service"
                  : "the path is not a git repository",
              );
            }
            const srcGitDir = probe.stdout.trim();
            const origin = await git(["config", "--get", "remote.origin.url"], {
              cwd: src,
              safeDirs: [src],
              ok: [0, 1],
            });
            remoteUrl =
              origin.code === 0 && origin.stdout.trim()
                ? stripUserInfo(origin.stdout.trim())
                : null;
            // --no-local: objects are packed and copied, never hard-linked to the owner's repository.
            await git(
              [
                "clone",
                "--bare",
                "--no-local",
                "--template=",
                "--progress",
                uploadPackFor([src, srcGitDir]),
                "--",
                src,
                target,
              ],
              {
                protocols: ["file"],
                safeDirs: [src, srcGitDir],
                timeoutMs: netTimeout,
                onStderrLine: o.onProgress,
              },
            );
            await hostGit(target, ["config", "polvo.source", "path"]);
          } else {
            const url = o.source.url;
            classifyRemoteUrl(url, { allowLocal, allowLoopbackHttp: allowHttp(url) });
            await withRemoteEnv(url, o.auth, remoteOpts(url, allowLocal), (extraEnv, protocols) =>
              git(["clone", "--bare", "--template=", "--progress", "--", url, target], {
                protocols,
                extraEnv,
                timeoutMs: netTimeout,
                onStderrLine: o.onProgress,
              }),
            );
            remoteUrl = stripUserInfo(url);
            await hostGit(target, ["config", "polvo.source", "clone"]);
          }
          await hostGit(target, ["config", "gc.auto", "0"]);
          await hostGit(target, ["config", "core.logAllRefUpdates", "always"]);
          if (o.gid !== null) await hostGit(target, ["config", "core.sharedRepository", "0640"]);
          await mkdir(path.join(target, "info"), { recursive: true });
          await writeFile(path.join(target, "info", "exclude"), `${POLVO_EXCLUDES.join("\n")}\n`);
          // Clone template for checkouts: no hooks, the app's excludes.
          await mkdir(path.join(target, "polvo", "template", "info"), { recursive: true });
          await writeFile(
            path.join(target, "polvo", "template", "info", "exclude"),
            `${POLVO_EXCLUDES.join("\n")}\n`,
          );
          await mkdir(path.join(target, "polvo", "index"), { recursive: true, mode: 0o700 });
          await shareReadOnly(target, o.gid, [path.join(target, "polvo", "index")]);
          await chmod(path.join(target, "polvo", "index"), 0o700);

          const head = await hostGit(target, ["symbolic-ref", "--short", "-q", "HEAD"], {
            ok: [0, 1, 128],
          });
          const candidates = [head.stdout.trim(), "main", "master"].filter(Boolean);
          for (const b of candidates) {
            const r = await hostGit(
              target,
              ["rev-parse", "--verify", "-q", `refs/heads/${b}^{commit}`],
              {
                ok: [0, 1],
              },
            );
            if (r.code === 0) return { defaultBranch: b, remoteUrl };
          }
          const first = await hostGit(target, [
            "for-each-ref",
            "--count=1",
            "--format=%(refname:short)",
            "refs/heads/",
          ]);
          if (!first.stdout.trim())
            throw new WorkspaceError("base", "the repository has no branches");
          return { defaultBranch: first.stdout.trim(), remoteUrl };
        } catch (e) {
          await rm(target, { recursive: true, force: true });
          throw e;
        }
      });
    },

    /** "Update base": fetch every branch except agent/* from the mirror's origin. */
    async updateBase(o: { mirrorPath: string; auth?: GitAuth }): Promise<void> {
      const mirror = await mirrorOf(o.mirrorPath);
      await mirrorLocks.run(mirror, async () => {
        const url = (await hostGit(mirror, ["config", "--get", "remote.origin.url"])).stdout.trim();
        const source = (
          await hostGit(mirror, ["config", "--get", "polvo.source"], { ok: [0, 1] })
        ).stdout.trim();
        const local = allowLocal || source === "path";
        const remote = url;
        await withRemoteEnv(remote, o.auth, remoteOpts(remote, local), (extraEnv, protocols) =>
          hostGit(
            mirror,
            [
              "fetch",
              "--quiet",
              "--no-write-fetch-head",
              ...(protocols.includes("file") ? [uploadPackFor(localSourceDirs(remote))] : []),
              "--",
              remote,
              "+refs/heads/*:refs/heads/*",
              "^refs/heads/agent/*",
            ],
            { protocols, extraEnv, timeoutMs: netTimeout, safeDirs: local ? [remote] : [] },
          ),
        );
      });
    },

    /**
     * How many commits the base branch has gained since `baseSha` (what a checkout started from),
     * as the mirror knows it: call `updateBase` first for GitHub's view. Null when either is unknown.
     */
    async behind(o: {
      mirrorPath: string;
      baseBranch: string;
      baseSha: string;
    }): Promise<number | null> {
      assertBranchName(o.baseBranch);
      const mirror = await mirrorOf(o.mirrorPath);
      const r = await hostGit(
        mirror,
        ["rev-list", "--count", `${o.baseSha}..refs/heads/${o.baseBranch}`],
        { ok: [0, 128] },
      );
      if (r.code !== 0) return null;
      const n = Number(r.stdout.trim());
      return Number.isFinite(n) ? n : null;
    },

    async removeMirror(mirrorPath: string): Promise<void> {
      const mirror = await mirrorOf(mirrorPath);
      await mirrorLocks.run(mirror, async () => {
        const bare = await hostGit(mirror, ["rev-parse", "--is-bare-repository"], { ok: [0, 128] });
        if (bare.stdout.trim() !== "true")
          throw new WorkspaceError("confinement", "not a bare mirror");
        await rm(mirror, { recursive: true, force: true });
      });
    },

    // -- checkouts (6.2) --

    /**
     * A session checkout on a new `agent/<slug>` branch, objects borrowed from the mirror. Created as
     * the harness user, so its `.git` is the agent's from the start.
     */
    async createCheckout(o: {
      mirrorPath: string;
      checkoutPath: string;
      baseBranch: string;
      slug: string;
      runAs: RunAs | null;
      gid?: number | null;
      memory?: { agentSlug: string; dir: string };
      /** Start the new branch at the tip of this `agent/` branch of the same mirror, not at the base branch. */
      from?: { branch: string };
    }): Promise<{ branch: string; baseSha: string; checkoutPath: string }> {
      assertSlug(o.slug);
      assertBranchName(o.baseBranch);
      if (o.from && !AGENT_BRANCH_RE.test(o.from.branch))
        throw new WorkspaceError("refused", "not an agent/* branch");
      const gid = o.gid ?? null;
      const branch = `agent/${o.slug}`;
      const mirror = await mirrorOf(o.mirrorPath);
      await ensureParent(o.checkoutPath, gid);
      const target = await newPath(o.checkoutPath, await dataDir(), "checkout");
      const baseSha = await mirrorLocks.run(mirror, async () => {
        const start = o.from ? o.from.branch : o.baseBranch;
        const r = await hostGit(
          mirror,
          ["rev-parse", "--verify", "-q", `refs/heads/${start}^{commit}`],
          {
            ok: [0, 1],
          },
        );
        if (r.code !== 0 && o.from)
          throw new WorkspaceError("notfound", `branch "${o.from.branch}" not found`);
        if (r.code !== 0)
          throw new WorkspaceError("base", `base branch "${o.baseBranch}" not found`);
        const sha = r.stdout.trim();
        const created = await hostGit(mirror, ["update-ref", "--stdin"], {
          input: `create refs/heads/${branch} ${sha}\n`,
          ok: [0, 1, 128],
        });
        if (created.code !== 0)
          throw new WorkspaceError("conflict", `branch ${branch} already exists`);
        return sha;
      });
      try {
        await git(
          [
            "clone",
            "--shared",
            "--no-checkout",
            "--quiet",
            `--template=${path.join(mirror, "polvo", "template")}`,
            uploadPackFor([mirror]),
            "--",
            mirror,
            target,
          ],
          {
            runAs: o.runAs,
            protocols: ["file"],
            safeDirs: [mirror],
            cwd: path.dirname(target),
            setprivBin,
            timeoutMs: 300_000,
          },
        );
        const ref: CheckoutRef = {
          mirrorPath: mirror,
          checkoutPath: target,
          branch,
          baseSha,
          runAs: o.runAs,
        };
        const { gitDir } = await checkoutGitDir(ref);
        await git(["checkout", "-q", "-b", branch, baseSha], {
          gitDir,
          workTree: target,
          runAs: o.runAs,
          safeDirs: [mirror],
          setprivBin,
          timeoutMs: 300_000,
        });
        const p = (x: string) => path.join(target, ".polvo", x);
        await mkdirsAs(
          [path.join(target, ".polvo"), p("attachments"), p("scratch"), p("memory")],
          o.runAs,
          gid,
        );
        if (o.memory) await linkMemoryAs(target, o.memory.agentSlug, o.memory.dir, o.runAs);
        return { branch, baseSha, checkoutPath: target };
      } catch (e) {
        await removeTree(target, o.runAs).catch(() => {});
        await mirrorLocks.run(mirror, () =>
          hostGit(mirror, ["update-ref", "-d", `refs/heads/${branch}`], { ok: [0, 1, 128] }),
        );
        throw e;
      }
    },

    /**
     * A checkout of content nobody vetted, pinned to one commit (contract G3(b), design §6.2):
     * 1. `fetchRef` is fetched host-side into the mirror as `refs/polvo/pin/<name>` (credentials at
     *    command scope only); 2. its tip must equal `sha`, else `stale`; 3. `edit` creates
     *    `refs/heads/<branch>` at `sha`; 4. a shared clone is checked out as the harness user with
     *    hooks, submodules and filters off (no global config, so no LFS smudge); 5. the clone's
     *    `origin` and any `credential.*` are removed; 6. agent configuration is stripped
     *    (`pinned.ts`) and, for `edit`, recorded so snapshots and commits never see it as deleted.
     * The PR's diff against `baseBranch` is written to `.polvo/pr/diff.patch` with `meta.json`.
     * `merge` (edit only, github-loop design §4.3): `baseBranch` as fetched must be at `merge.sha`
     * (else `stale`); that commit is merged into the checkout without a commit, conflicts left as
     * markers, and recorded as a pending merge (`finishMerge` makes the two-parent commit). A
     * conflict in agent configuration is refused: the agent could not see it to resolve it.
     */
    async createPinnedCheckout(o: {
      mirrorPath: string;
      checkoutPath: string;
      fetchRef: string;
      sha: string;
      mode: "read" | "edit";
      /** edit only: `agent/<slug>`. */
      branch?: string;
      /** For the diff: the branch the change targets. */
      baseBranch?: string | null;
      /** Written to `meta.json` as `baseNote`: why the diff is against another base than asked. */
      baseNote?: string;
      /** edit only: merge this commit of `baseBranch` into the checkout, uncommitted. */
      merge?: { sha: string };
      runAs: RunAs | null;
      gid?: number | null;
      auth?: GitAuth;
    }): Promise<{
      checkoutPath: string;
      branch: string | null;
      baseSha: string;
      pinRef: string;
      stripped: string[];
    }> {
      const branch = checkPinnedInput(o);
      const gid = o.gid ?? null;
      const mirror = await mirrorOf(o.mirrorPath);
      await ensureParent(o.checkoutPath, gid);
      const target = await newPath(o.checkoutPath, await dataDir(), "checkout");
      const pinName = path.basename(target).replace(/[^A-Za-z0-9_-]/g, "-");
      const pinRef = `refs/polvo/pin/${pinName}`;

      const dropRefs = () =>
        mirrorLocks.run(mirror, async () => {
          const lines = [
            `delete ${pinRef}\n`,
            ...(branch ? [`delete refs/heads/${branch}\n`] : []),
          ];
          for (const l of lines)
            await hostGit(mirror, ["update-ref", "--stdin"], { input: l, ok: [0, 1, 128] });
        });

      await mirrorLocks.run(mirror, async () => {
        const url = (await hostGit(mirror, ["config", "--get", "remote.origin.url"])).stdout.trim();
        const source = (
          await hostGit(mirror, ["config", "--get", "polvo.source"], { ok: [0, 1] })
        ).stdout.trim();
        const local = allowLocal || source === "path";
        await withRemoteEnv(url, o.auth, remoteOpts(url, local), (extraEnv, protocols) =>
          hostGit(
            mirror,
            [
              "fetch",
              "--quiet",
              "--no-tags",
              "--no-write-fetch-head",
              "--no-recurse-submodules",
              ...(protocols.includes("file") ? [uploadPackFor(localSourceDirs(url))] : []),
              "--",
              url,
              `+${o.fetchRef}:${pinRef}`,
            ],
            { protocols, extraEnv, timeoutMs: netTimeout, safeDirs: local ? [url] : [] },
          ),
        );
        const r = await hostGit(mirror, ["rev-parse", "--verify", "-q", `${pinRef}^{commit}`], {
          ok: [0, 1],
        });
        if (r.code !== 0 || r.stdout.trim() !== o.sha) {
          await hostGit(mirror, ["update-ref", "-d", pinRef], { ok: [0, 1, 128] });
          throw new WorkspaceError("stale", "stale");
        }
        // The base the change targets, as the remote has it now, so the diff starts where the PR
        // does. Best effort, like "update base": a base the remote lacks keeps the mirror's copy.
        if (o.baseBranch && !AGENT_BRANCH_RE.test(o.baseBranch))
          await withRemoteEnv(url, o.auth, remoteOpts(url, local), (extraEnv, protocols) =>
            hostGit(
              mirror,
              [
                "fetch",
                "--quiet",
                "--no-tags",
                "--no-write-fetch-head",
                "--no-recurse-submodules",
                ...(protocols.includes("file") ? [uploadPackFor(localSourceDirs(url))] : []),
                "--",
                url,
                `+refs/heads/${o.baseBranch}:refs/heads/${o.baseBranch}`,
              ],
              {
                protocols,
                extraEnv,
                timeoutMs: netTimeout,
                safeDirs: local ? [url] : [],
                ok: [0, 1, 128],
              },
            ),
          ).catch(() => undefined);
        if (o.merge && !(await branchAt(mirror, o.baseBranch!, o.merge.sha))) {
          await hostGit(mirror, ["update-ref", "-d", pinRef], { ok: [0, 1, 128] });
          throw new WorkspaceError("stale", "stale");
        }
        if (branch) {
          const created = await hostGit(mirror, ["update-ref", "--stdin"], {
            input: `create refs/heads/${branch} ${o.sha}\n`,
            ok: [0, 1, 128],
          });
          if (created.code !== 0)
            throw new WorkspaceError("conflict", `branch ${branch} already exists`);
        }
      });

      try {
        await git(
          [
            "clone",
            "--shared",
            "--no-checkout",
            "--no-recurse-submodules",
            "--quiet",
            `--template=${path.join(mirror, "polvo", "template")}`,
            uploadPackFor([mirror]),
            "--",
            mirror,
            target,
          ],
          {
            runAs: o.runAs,
            protocols: ["file"],
            safeDirs: [mirror],
            cwd: path.dirname(target),
            setprivBin,
            timeoutMs: 300_000,
          },
        );
        const ref: CheckoutRef = {
          mirrorPath: mirror,
          checkoutPath: target,
          branch: branch ?? "agent/pinned",
          baseSha: o.sha,
          runAs: o.runAs,
        };
        const { gitDir } = await checkoutGitDir(ref);
        const G = agentGit(ref, gitDir, mirror);
        const inTree = { workTree: target, timeoutMs: 300_000 };
        await G(
          branch
            ? ["checkout", "-q", "--no-recurse-submodules", "-b", branch, o.sha]
            : ["checkout", "-q", "--no-recurse-submodules", "--detach", o.sha],
          inTree,
        );
        await G(["remote", "remove", "origin"], { ok: [0, 2, 128] });
        const creds = await G(
          ["config", "--local", "--name-only", "--get-regexp", "^credential\\."],
          {
            ok: [0, 1],
          },
        );
        for (const key of new Set(creds.stdout.split("\n").filter(Boolean)))
          await G(["config", "--local", "--unset-all", key], { ok: [0, 5] });

        // The base merged in, before anything is stripped: the merged tree is what the agent sees.
        const merged = o.merge ? await mergeBaseIn(ref, G, o.merge.sha, o.baseBranch!) : null;
        // Strip agent configuration. Paths come from the pinned tree (git refuses `..` and `.git`),
        // and the merged one.
        const { roots, files } = strippedOf(await treePaths(mirror, merged ? [o.sha, merged] : [o.sha]));
        if (files.length > MAX_STRIPPED)
          throw new WorkspaceError("toolarge", "too many agent configuration files to strip");
        for (const part of chunks(roots))
          await util("/bin/rm", ["-rf", "--", ...part.map((p) => path.join(target, p))], {
            runAs: o.runAs,
            setprivBin,
          });
        if (branch && files.length) {
          const file = strippedFile(mirror, branch);
          await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
          await writeFile(file, files.join("\0") + "\0", { mode: 0o600 });
        }

        const p = (x: string) => path.join(target, ".polvo", x);
        await mkdirsAs(
          [path.join(target, ".polvo"), p("attachments"), p("scratch"), p("pr")],
          o.runAs,
          gid,
        );
        // The change as data, written by the host into a folder no process has touched yet.
        let mergeBase: string | null = null;
        if (o.baseBranch) {
          const mb = await hostGit(mirror, ["merge-base", `refs/heads/${o.baseBranch}`, o.sha], {
            ok: [0, 1, 128],
          });
          mergeBase = mb.code === 0 ? mb.stdout.trim() : null;
        }
        let diff = "";
        if (mergeBase) {
          const d = await hostGit(
            mirror,
            ["diff", "--no-ext-diff", "--no-textconv", "--no-color", mergeBase, o.sha],
            { timeoutMs: 300_000 },
          );
          diff = d.stdout;
        }
        if (Buffer.byteLength(diff) > maxDiffBytes)
          diff = `${Buffer.from(diff).subarray(0, maxDiffBytes).toString("utf8")}\n[diff truncated]\n`;
        const meta = {
          fetchRef: o.fetchRef,
          sha: o.sha,
          baseBranch: o.baseBranch ?? null,
          ...(o.baseNote ? { baseNote: o.baseNote } : {}),
          mergeBase,
          mode: o.mode,
          hidden: roots,
        };
        // As the run user, who made `.polvo/pr` above and so could replace these files anyway:
        // another of its processes swapping a link in can only lead the write where that user
        // may write. The host never writes or chowns by path in its folder (review N1).
        const share = async (file: string, body: string) => {
          if (o.runAs)
            await util("/usr/bin/tee", ["--", file], { runAs: o.runAs, input: body, setprivBin });
          else await writeFile(file, body, { flag: "wx", mode: 0o644 });
        };
        await share(p("pr/diff.patch"), diff);
        await share(p("pr/meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
        return { checkoutPath: target, branch, baseSha: o.sha, pinRef, stripped: roots };
      } catch (e) {
        await removeTree(target, o.runAs).catch(() => {});
        await dropRefs().catch(() => {});
        if (branch)
          for (const f of [strippedFile(mirror, branch), pendingMergeFile(mirror, branch)])
            await rm(f, { force: true }).catch(() => {});
        throw e;
      }
    },

    /** Remove a pinned checkout, its pin ref and (when `branch` is given) its branch. */
    async removePinnedCheckout(o: {
      mirrorPath: string;
      checkoutPath: string;
      pinRef: string;
      branch?: string | null;
      runAs: RunAs | null;
    }): Promise<void> {
      if (!o.pinRef.startsWith("refs/polvo/pin/") || !FETCH_REF_RE.test(o.pinRef))
        throw new WorkspaceError("config", "not a pin ref");
      if (o.branch && !AGENT_BRANCH_RE.test(o.branch))
        throw new WorkspaceError("confinement", "not an agent/* branch");
      const mirror = await mirrorOf(o.mirrorPath);
      await removeTree(path.resolve(o.checkoutPath), o.runAs);
      await mirrorLocks.run(mirror, async () => {
        await hostGit(mirror, ["update-ref", "-d", o.pinRef], { ok: [0, 1, 128] });
        if (o.branch)
          await hostGit(mirror, ["update-ref", "-d", `refs/heads/${o.branch}`], {
            ok: [0, 1, 128],
          });
      });
      if (o.branch) {
        await rm(indexFile(mirror, o.branch), { force: true });
        await rm(strippedFile(mirror, o.branch), { force: true });
        await rm(pendingMergeFile(mirror, o.branch), { force: true });
        // A fix pushed under its `polvo/*` name: the branch is gone, so is the name it went out as.
        await rm(remoteNameFile(mirror, o.branch), { force: true });
      }
    },

    /** Working folder for a chat with no workspace (WS-6): the checkout layout without `.git`. */
    async createScratch(o: {
      path: string;
      gid: number | null;
      runAs?: RunAs | null;
      memory?: { agentSlug: string; dir: string };
    }): Promise<{ path: string }> {
      const runAs = o.runAs ?? null;
      await ensureParent(o.path, o.gid);
      const target = await newPath(o.path, await dataDir(), "scratch directory");
      const p = (x: string) => path.join(target, ".polvo", x);
      await mkdirsAs(
        [target, path.join(target, ".polvo"), p("attachments"), p("scratch"), p("memory")],
        runAs,
        o.gid,
      );
      if (o.memory) await linkMemoryAs(target, o.memory.agentSlug, o.memory.dir, runAs);
      return { path: target };
    },

    /** (Re)link an agent's memory into a checkout or scratch folder at `.polvo/memory/<agent>`. */
    async linkMemory(o: {
      path: string;
      agentSlug: string;
      memoryDir: string;
      runAs: RunAs | null;
    }) {
      const root = await realDir(o.path, await dataDir(), "checkout");
      await mkdirsAs([path.join(root, ".polvo", "memory")], o.runAs, null);
      await linkMemoryAs(root, o.agentSlug, o.memoryDir, o.runAs);
    },

    /** Remove a scratch folder or an orphaned checkout directory. Does not touch any branch. */
    async removeDirectory(o: { path: string; runAs: RunAs | null }): Promise<void> {
      await removeTree(path.resolve(o.path), o.runAs);
    },

    /**
     * Checkout and scratch folders under `roots` with no activity for `days` (WS-8). Report only.
     * Activity is the newest mtime in a bounded walk, plus the checkout's index and HEAD.
     */
    async listStale(o: { roots: string[]; days?: number; now?: number }) {
      const days = o.days ?? 14;
      const now = o.now ?? Date.now();
      const out: {
        path: string;
        kind: "checkout" | "scratch";
        lastActivityMs: number;
        idleDays: number;
      }[] = [];
      const root = await dataDir();
      for (const r of o.roots) {
        const dir = await realDir(r, root, "root").catch(() => null);
        if (!dir) continue;
        for (const e of await readdir(dir, { withFileTypes: true })) {
          if (!e.isDirectory()) continue;
          const p = path.join(dir, e.name);
          const last = await lastActivity(p);
          if (now - last < days * DAY_MS) continue;
          out.push({
            path: p,
            kind: (await exists(path.join(p, ".git"))) ? "checkout" : "scratch",
            lastActivityMs: last,
            idleDays: Math.floor((now - last) / DAY_MS),
          });
        }
      }
      return out.sort((a, b) => a.lastActivityMs - b.lastActivityMs);
    },

    // -- session actions (6.3) --

    status,

    /** Nothing in the working tree differs from the branch tip. */
    async isClean(c: CheckoutRef): Promise<boolean> {
      return (await status(c)).clean;
    },

    /** Uncommitted changes, or app commits on the branch. Discard needs confirmation when true. */
    async hasUnsavedWork(c: CheckoutRef): Promise<boolean> {
      const s = await status(c);
      return !s.clean || s.appCommits > 0;
    },

    /** Summary and per-file patches against the branch tip, size-capped. Allowed during a run. */
    async diff(c: CheckoutRef): Promise<{
      stat: DiffStat;
      patches: FilePatch[];
      skipped: SkippedFile[];
      truncated: boolean;
    }> {
      const s = await snapshot(c);
      const visible = s.files.filter((f) => !f.hidden && !f.binary);
      const wanted = visible.slice(0, maxPatchFiles);
      const patchOf = new Map<string, string>();
      const flags = [
        "diff",
        "--cached",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        s.tip,
        "--",
      ];
      await indexLocks.run(s.index, async () => {
        const G = (args: string[]) =>
          git(args, {
            setprivBin,
            gitDir: s.mirror,
            workTree: s.checkout,
            extraEnv: { GIT_INDEX_FILE: s.index },
          });
        if (!wanted.length) return;
        const out = (await G([...flags, ...wanted.map((f) => literal(f.path))])).stdout;
        const parts = out.split(/^(?=diff --git )/m).filter((x) => x.startsWith("diff --git "));
        if (parts.length === wanted.length)
          wanted.forEach((f, i) => patchOf.set(f.path, parts[i]!));
        else
          for (const f of wanted)
            patchOf.set(f.path, (await G([...flags, literal(f.path)])).stdout);
      });
      let total = 0;
      let truncated = visible.length > wanted.length;
      const patches: FilePatch[] = s.files.map((f) => {
        const p = patchOf.get(f.path);
        if (f.hidden || p === undefined)
          return { path: f.path, patch: null, hidden: f.hidden, truncated: !f.hidden && !f.binary };
        const bytes = Buffer.byteLength(p);
        if (bytes > maxPatchBytes || total + bytes > maxDiffBytes) {
          truncated = true;
          return { path: f.path, patch: null, hidden: false, truncated: true };
        }
        total += bytes;
        return { path: f.path, patch: p, hidden: false, truncated: false };
      });
      return { stat: statOf(s.files), patches, skipped: s.skipped, truncated };
    },

    /** One file's patch, for the diff view. Sensitive files are refused. */
    async diffFile(c: CheckoutRef, rel: string, o: { maxBytes?: number } = {}): Promise<FilePatch> {
      const clean = safeRepoRel(rel);
      if (isHidden(clean)) throw new WorkspaceError("sensitive", "file is sensitive");
      const s = await snapshot(c);
      const out = await indexLocks.run(
        s.index,
        async () =>
          (
            await git(
              [
                "diff",
                "--cached",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                s.tip,
                "--",
                literal(clean),
              ],
              {
                setprivBin,
                gitDir: s.mirror,
                workTree: s.checkout,
                extraEnv: { GIT_INDEX_FILE: s.index },
              },
            )
          ).stdout,
      );
      const cap = o.maxBytes ?? maxDiffBytes;
      if (Buffer.byteLength(out) > cap)
        return { path: clean, patch: null, hidden: false, truncated: true };
      return { path: clean, patch: out, hidden: false, truncated: false };
    },

    /**
     * Commit the working tree (minus sensitive, too-large and foreign files) onto the branch in the
     * mirror, as the owner. The checkout is then moved to the new commit as the harness user, so the
     * agent's next run sees a clean tree. `sha: null` means nothing to commit.
     */
    async commit(c: CheckoutRef, o: CommitInput, opt?: LeaseOption): Promise<CommitResult> {
      const ids = commitIdents(o);
      return checkoutLocks.action(lockKey(c.checkoutPath), () => commitIn(c, o, ids), opt);
    },

    /**
     * At the end of every run: if the agent committed, put HEAD back on the app's tip and keep its
     * changes uncommitted (CHAT-25). Call it while holding the run lease. Waits first for leased
     * actions on the checkout (a merge moving its files).
     */
    foldAgentCommits,

    /**
     * Computer runs, in place of the fold (design 8.2): take the agent's commits into the mirror and
     * move `agent/<slug>` to its HEAD. With `lease`, a leased action during the run; without, call
     * it while holding the run lease at the run's end. `refused` when HEAD does not descend from the
     * base, `toolarge` over `maxAdoptBytes`, `confinement` for a planted alternates file.
     */
    adoptAgentCommits,

    /** Computer runs: the checkout's `origin` becomes the folder's remote URL (design 3.4). */
    configureRemote,

    /**
     * Remove the checkout and delete its branch in the mirror. Without `force`, returns
     * `needsConfirm: true` instead when there is unsaved work (CHAT-26).
     */
    async discard(c: CheckoutRef, o: { force?: boolean } = {}): Promise<{ needsConfirm: boolean }> {
      checkRef(c);
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        if (!o.force && (await exists(c.checkoutPath))) {
          const s = await status(c).catch(() => null);
          if (!s || !s.clean || s.appCommits > 0) return { needsConfirm: true };
        }
        await removeTree(path.resolve(c.checkoutPath), c.runAs);
        await mirrorLocks.run(mirror, async () => {
          await hostGit(mirror, ["update-ref", "-d", `refs/heads/${c.branch}`], {
            ok: [0, 1, 128],
          });
        });
        await rm(indexFile(mirror, c.branch), { force: true });
        await rm(strippedFile(mirror, c.branch), { force: true });
        await rm(pendingMergeFile(mirror, c.branch), { force: true });
        await rm(remoteNameFile(mirror, c.branch), { force: true });
        return { needsConfirm: false };
      });
    },

    /**
     * "Fetch and sync": brings a checkout up to date with the base branch's tip in the mirror.
     * Unsaved changes (`unsaved`) and a base that was rewritten (`diverged`) change nothing.
     *
     * - Nothing of its own (clean, no app commits): the branch and the files move to the base tip.
     * - Kept commits that already landed in the base (their pull request was merged, by merge
     *   commit, squash or rebase): the same move, and the pull request's remote branch and any
     *   pending merge are forgotten, so the next push opens a new pull request (`landed: true`).
     * - Kept commits that did not land, with `author`: the base tip is merged into the branch, a
     *   merge commit (the branch tip first, the base tip second) by `author`, and the files move
     *   to it (`merged: true`, `tipSha` the merge). The caller stores the new `baseSha`, so diffs,
     *   pushes and the CI guard (`baseSha..tip`) see only the chat's own changes. The remote name
     *   is kept: the next push fast-forwards the same pull request. When the trial merge
     *   conflicts nothing changes, on disk or in refs: `conflicts` with the paths. Without
     *   `author`: `kept_changes`, nothing changes.
     */
    async syncToBase(
      c: CheckoutRef,
      baseBranch: string,
      o: { author?: { name: string; email: string } } = {},
    ): Promise<
      | {
          status: "synced" | "current";
          baseSha: string;
          tipSha?: string;
          landed?: boolean;
          merged?: boolean;
        }
      | { status: "conflicts"; baseSha: string; conflicts: string[] }
      | { status: "unsaved" | "kept_changes" | "diverged"; baseSha: string }
    > {
      checkRef(c);
      assertBranchName(baseBranch);
      const ids = o.author ? commitIdents({ message: "", author: o.author }) : null;
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        const s = await syncStatus(c);
        if (!s.clean) return { status: "unsaved" as const, baseSha: c.baseSha };
        const next = (
          await hostGit(
            mirror,
            ["rev-parse", "--verify", "-q", `refs/heads/${baseBranch}^{commit}`],
            {
              ok: [0, 1],
            },
          )
        ).stdout.trim();
        if (!next) throw new WorkspaceError("base", `base branch "${baseBranch}" not found`);
        const tip = s.tipSha;
        const landed = s.appCommits > 0;
        const isAncestor = async (a: string, b: string) =>
          (await hostGit(mirror, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1] })).code === 0;
        if (landed && !(await landedIn(mirror, tip, next))) {
          if (!ids) return { status: "kept_changes" as const, baseSha: c.baseSha };
          // A base that was rewritten (force-pushed) is not a fast-forward: leave it to the owner.
          if (!(await isAncestor(c.baseSha, next)))
            return { status: "diverged" as const, baseSha: c.baseSha };
          if (await isAncestor(next, tip)) {
            // The branch already holds the base tip (an earlier merge): only the recorded base moves.
            return next === c.baseSha
              ? { status: "current" as const, baseSha: next }
              : { status: "synced" as const, baseSha: next, tipSha: tip };
          }
          const m = await mergeTree(hostGit, mirror, tip, next);
          if (!m.clean)
            return { status: "conflicts" as const, baseSha: c.baseSha, conflicts: m.conflicts };
          const { checkout, gitDir } = await checkoutGitDir(c);
          const G = agentGit(c, gitDir, mirror);
          // Files first, as the harness user: git refuses, and changes nothing, over an unsaved edit.
          await moveFiles(G, checkout, tip, m.tree);
          const sha = await mirrorLocks
            .run(mirror, async () => {
              const made = (
                await hostGit(mirror, ["commit-tree", m.tree, "-p", tip, "-p", next, "-F", "-"], {
                  input: `Merge branch '${baseBranch}'\n`,
                  extraEnv: {
                    GIT_AUTHOR_NAME: ids.author.name,
                    GIT_AUTHOR_EMAIL: ids.author.email,
                    GIT_COMMITTER_NAME: ids.committer.name,
                    GIT_COMMITTER_EMAIL: ids.committer.email,
                  },
                })
              ).stdout.trim();
              await swapTip(mirror, c.branch, made, tip);
              return made;
            })
            .catch(async (e: unknown) => {
              await moveBack(G, checkout, m.tree, tip);
              throw e;
            });
          // As after a commit: a copy whose `.git` the agent broke still has the merged files.
          await syncCheckout(c, mirror, sha).catch(() => undefined);
          return { status: "synced" as const, baseSha: next, tipSha: sha, merged: true };
        }
        if (!landed && next === tip) return { status: "current" as const, baseSha: next };
        // A base that was rewritten (force-pushed) is not a fast-forward: leave it to the owner.
        // Kept work that landed by squash or rebase is not an ancestor; the copy's base must be.
        if (!(await isAncestor(landed ? c.baseSha : tip, next)))
          return { status: "diverged" as const, baseSha: c.baseSha };
        const { checkout, gitDir } = await checkoutGitDir(c);
        const G = agentGit(c, gitDir, mirror);
        // Two-tree read: the files move from the old tip to the new one; a clean tree has nothing to
        // lose. Its index is refreshed first, or a file with stale stat data reads as "not uptodate".
        // Files first, then the branch: a read that fails leaves the branch at the files' tip.
        await refreshIndex(G, checkout);
        await G(["read-tree", "-m", "-u", tip, next], { workTree: checkout, cwd: checkout });
        await mirrorLocks
          .run(mirror, () => swapTip(mirror, c.branch, next, tip))
          .catch(async (e: unknown) => {
            await moveBack(G, checkout, next, tip);
            throw e;
          });
        await G(["update-ref", `refs/heads/${c.branch}`, next]);
        await G(["symbolic-ref", "HEAD", `refs/heads/${c.branch}`]);
        if (landed) {
          // The pull request is done: its remote branch is not reused for the next one.
          await rm(remoteNameFile(mirror, c.branch), { force: true });
          await rm(pendingMergeFile(mirror, c.branch), { force: true });
        }
        return landed
          ? { status: "synced" as const, baseSha: next, landed: true }
          : { status: "synced" as const, baseSha: next };
      });
    },

    /**
     * Brings commits that landed on the branch's remote copy (`remoteBranch` on `remoteUrl`: a fix
     * GitHub merged into it, or one Polvo landed) into the local branch, so its next push is a
     * fast-forward (github-autofix design 2.2). Fetched into the mirror's `refs/polvo/remote/*`,
     * never over a local branch. The remote holds the local tip: a fast-forward; both moved: a merge
     * commit by `author`, or `conflicts` and nothing changed. Unsaved changes: nothing done.
     */
    async syncToRemote(
      c: CheckoutRef,
      o: { remoteUrl: string; remoteBranch: string; auth?: GitAuth; author: { name: string; email: string } },
    ): Promise<
      | { status: "current" | "synced"; tipSha: string; remoteSha: string; merged?: boolean }
      | { status: "conflicts"; remoteSha: string; conflicts: string[] }
      | { status: "unsaved" }
      | { status: "gone" }
    > {
      checkRef(c);
      assertBranchName(o.remoteBranch);
      classifyRemoteUrl(o.remoteUrl, { allowLocal, allowLoopbackHttp: allowHttp(o.remoteUrl) });
      const ids = commitIdents({ message: "", author: o.author });
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        const s = await syncStatus(c);
        if (!s.clean) return { status: "unsaved" as const };
        const ref = `refs/polvo/remote/${o.remoteBranch}`;
        const remote = await mirrorLocks.run(mirror, async () => {
          await hostGit(mirror, ["update-ref", "-d", ref], { ok: [0, 1] });
          await withRemoteEnv(o.remoteUrl, o.auth, remoteOpts(o.remoteUrl, allowLocal), (extraEnv, protocols) =>
            hostGit(
              mirror,
              [
                "fetch",
                "--quiet",
                "--no-write-fetch-head",
                ...(protocols.includes("file") ? [uploadPackFor(localSourceDirs(o.remoteUrl))] : []),
                "--",
                o.remoteUrl,
                `+refs/heads/${o.remoteBranch}:${ref}`,
              ],
              // 128: the branch is not on the remote (any more).
              { protocols, extraEnv, timeoutMs: netTimeout, safeDirs: protocols.includes("file") ? [o.remoteUrl] : [], ok: [0, 128] },
            ),
          );
          return (await hostGit(mirror, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { ok: [0, 1] })).stdout.trim();
        });
        if (!remote) return { status: "gone" as const };
        const tip = s.tipSha;
        const isAncestor = async (a: string, b: string) =>
          (await hostGit(mirror, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1] })).code === 0;
        if (await isAncestor(remote, tip)) return { status: "current" as const, tipSha: tip, remoteSha: remote };
        const { checkout, gitDir } = await checkoutGitDir(c);
        if (await isAncestor(tip, remote)) {
          const G = agentGit(c, gitDir, mirror);
          // Two-tree read, as `syncToBase`: a clean tree has nothing to lose, once its index is
          // refreshed (after a host commit it has no stat data at all). Files first, then the
          // branch: a read that fails leaves the branch at the files' tip.
          await refreshIndex(G, checkout);
          await G(["read-tree", "-m", "-u", tip, remote], { workTree: checkout, cwd: checkout });
          await mirrorLocks
            .run(mirror, () => swapTip(mirror, c.branch, remote, tip))
            .catch(async (e: unknown) => {
              await moveBack(G, checkout, remote, tip);
              throw e;
            });
          await G(["update-ref", `refs/heads/${c.branch}`, remote]);
          await G(["symbolic-ref", "HEAD", `refs/heads/${c.branch}`]);
          return { status: "synced" as const, tipSha: remote, remoteSha: remote };
        }
        const m = await mergeTree(hostGit, mirror, tip, remote);
        if (!m.clean) return { status: "conflicts" as const, remoteSha: remote, conflicts: m.conflicts };
        const G = agentGit(c, gitDir, mirror);
        await moveFiles(G, checkout, tip, m.tree);
        const sha = await mirrorLocks
          .run(mirror, async () => {
            const made = (
              await hostGit(mirror, ["commit-tree", m.tree, "-p", tip, "-p", remote, "-F", "-"], {
                input: `Merge ${o.remoteBranch} from the remote\n`,
                extraEnv: {
                  GIT_AUTHOR_NAME: ids.author.name,
                  GIT_AUTHOR_EMAIL: ids.author.email,
                  GIT_COMMITTER_NAME: ids.committer.name,
                  GIT_COMMITTER_EMAIL: ids.committer.email,
                },
              })
            ).stdout.trim();
            await swapTip(mirror, c.branch, made, tip);
            return made;
          })
          .catch(async (e: unknown) => {
            await moveBack(G, checkout, m.tree, tip);
            throw e;
          });
        await syncCheckout(c, mirror, sha).catch(() => undefined);
        return { status: "synced" as const, tipSha: sha, remoteSha: remote, merged: true };
      });
    },

    /**
     * Threads: let the next segment continue in this checkout. Folds agent commits and reports
     * whether the tree is clean; the engine decides whether to carry it or start fresh.
     */
    async carryCheckout(
      c: CheckoutRef,
    ): Promise<{ checkout: CheckoutRef; clean: boolean; folded: boolean }> {
      checkRef(c);
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        await checkoutGitDir(c);
        const { folded } = await foldAgentCommits(c);
        const s = await status(c);
        return { checkout: { ...c }, clean: s.clean, folded };
      });
    },

    /**
     * Push the branch from the mirror (CHAT-27). Only agent/*, never the base, never forced, never
     * with CI configuration changes. Credentials are used for this call only.
     */
    /**
     * Push the agent branch. `remoteBranch` (an `agent/*` or `polvo/*` name) is where it lands on
     * the remote; the local name is what the confinement checks look at. A different remote name is
     * remembered for the branch (`remoteBranchOf`), so a later push updates the same pull request.
     */
    /**
     * `createOnly`: the remote branch must not exist yet (a lease with an empty expected value,
     * `--force-with-lease=refs/heads/<to>:`). Without it a push that is not forced still
     * fast-forwards a branch someone else made at an ancestor of ours. A name that exists is
     * refused with `stale`, and the caller picks another.
     */
    async push(
      c: CheckoutRef,
      o: {
        remoteUrl: string;
        auth?: GitAuth;
        baseBranch?: string;
        remoteBranch?: string;
        createOnly?: boolean;
        /**
         * What the pull request goes into: a branch of the mirror or a commit. The CI guard diffs
         * from where the branch left it (`merge-base(guardBase, tip)..tip`), so commits a stacked
         * branch carries from the lead are checked too. Absent: from `c.baseSha`.
         */
        guardBase?: string;
        /** The commit the owner approved. Any other tip is refused, nothing is pushed. */
        expectSha?: string;
        /**
         * Landing a fix on a pull request's own branch: the tip must be exactly one commit whose
         * only parent is `onto`, and the remote branch must be at `onto` when the push lands (a
         * lease on that value). With no `+` in the refspec and the tip a child of `onto`, the
         * update can only be that fast-forward. Anything else is refused and nothing is pushed.
         */
        onto?: string;
        /**
         * With `onto` only (github-loop design §4.4): the tip is a merge commit whose parents are
         * exactly `onto` and this commit of the pull request's base, in that order. A CI path it
         * changes against `onto` must be as the base has it (it came from the base untouched).
         */
        mergeOf?: string;
        /**
         * With `onto` only: the remote branch may be any name but `baseBranch`, not just an
         * agent/* or polvo/* one (`landFixes: "same_repo"`).
         */
        anyBranch?: boolean;
      },
    ): Promise<{ sha: string; remoteBranch: string }> {
      checkRef(c);
      const remoteBranch = o.remoteBranch ?? c.branch;
      if (o.anyBranch && o.onto === undefined)
        throw new WorkspaceError("config", "anyBranch needs onto");
      if (o.mergeOf !== undefined && (o.onto === undefined || !SHA_RE.test(o.mergeOf)))
        throw new WorkspaceError("config", "mergeOf needs onto and a full commit sha");
      const refspec = pushRefspec(c.branch, o.baseBranch, remoteBranch, o.anyBranch === true);
      classifyRemoteUrl(o.remoteUrl, { allowLocal, allowLoopbackHttp: allowHttp(o.remoteUrl) });
      return checkoutLocks.action(lockKey(c.checkoutPath), async () => {
        const mirror = await mirrorOf(c.mirrorPath);
        return mirrorLocks.run(mirror, async () => {
          const r = await hostGit(
            mirror,
            ["rev-parse", "--verify", "-q", `refs/heads/${c.branch}^{commit}`],
            { ok: [0, 1] },
          );
          if (r.code !== 0) throw new WorkspaceError("notfound", "the branch does not exist");
          const sha = r.stdout.trim();
          if (o.expectSha && sha !== o.expectSha)
            throw new WorkspaceError("refused", "the branch moved after it was approved");
          if (o.onto !== undefined) await assertLandParents(mirror, sha, o.onto, o.mergeOf);
          if ((await appCommits(mirror, c.baseSha, sha)) === 0) {
            throw new WorkspaceError("empty", "nothing to push: commit first");
          }
          const from = o.guardBase ? await forkPoint(mirror, o.guardBase, sha) : c.baseSha;
          const changed = (
            await hostGit(mirror, [
              "diff",
              "--name-only",
              "-z",
              "--no-renames",
              "--no-ext-diff",
              from,
              sha,
            ])
          ).stdout
            .split("\0")
            .filter(Boolean);
          const ci = await ciChanged(mirror, changed, sha, o.mergeOf);
          if (ci.length)
            throw new WorkspaceError(
              "ci",
              `refusing to push CI configuration changes: ${ci.slice(0, 5).join(", ")}`,
            );
          // The refspec has no `+`. The lease only ever allows creating the ref, or (`onto`) moving
          // it from `onto` to its one child.
          const lease = o.createOnly
            ? [`--force-with-lease=refs/heads/${remoteBranch}:`]
            : o.onto
              ? [`--force-with-lease=refs/heads/${remoteBranch}:${o.onto}`]
              : [];
          const pushed = await withRemoteEnv(
            o.remoteUrl,
            o.auth,
            remoteOpts(o.remoteUrl, allowLocal),
            (extraEnv, protocols) =>
              hostGit(
                mirror,
                ["push", "--porcelain", "--no-verify", ...lease, "--", o.remoteUrl, refspec],
                {
                  protocols,
                  extraEnv,
                  timeoutMs: netTimeout,
                  safeDirs: protocols.includes("file") ? [o.remoteUrl] : [],
                  ok: o.createOnly || o.onto ? [0, 1] : [0],
                },
              ),
          );
          if (pushed.code !== 0) {
            if (/\[rejected\] \(stale info\)/.test(pushed.stdout))
              throw new WorkspaceError(
                "stale",
                o.onto
                  ? `${remoteBranch} moved: it is no longer at the expected head`
                  : `the remote already has a branch named ${remoteBranch}`,
              );
            const detail = pushFailureDetail(pushed.stdout, pushed.stderr);
            const hint = pushFailureHint(`${pushed.stdout}\n${pushed.stderr}`);
            throw new WorkspaceError(
              "git",
              `git push failed (exit ${pushed.code}): ${detail}${hint ? ` ${hint}` : ""}`,
            );
          }
          if (remoteBranch !== c.branch) {
            const file = remoteNameFile(mirror, c.branch);
            await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
            await writeFile(file, `${remoteBranch}\n`, { mode: 0o600 });
          }
          return { sha, remoteBranch };
        });
      });
    },

    /**
     * The `polvo/*` name this agent branch was pushed to before, or null when it never was (or was
     * pushed under its own name). A recorded name that no longer passes the guard is ignored.
     */
    async remoteBranchOf(c: CheckoutRef): Promise<string | null> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const raw = await readFile(remoteNameFile(mirror, c.branch), "utf8").catch(() => "");
      const name = raw.trim();
      return POLVO_REMOTE_BRANCH_RE.test(name) && name.length <= 60 ? name : null;
    },

    /** Open the PR on GitHub, or return the compare URL when there is no token. */
    async openPr(i: OpenPrInput, o: { apiBase?: string | null } = {}): Promise<OpenPrResult> {
      return openPrRequest(i, { apiBase: o.apiBase ?? apiBase, fetch: fetchImpl });
    },

    /** Reads a pull request's state on GitHub (the proposals watcher). Never throws for GitHub's answer. */
    async getPr(
      i: PrRef,
      o: { apiBase?: string | null; signal?: AbortSignal } = {},
    ): Promise<GithubResult<PrState>> {
      return getPrRequest(i, {
        apiBase: o.apiBase ?? apiBase,
        fetch: fetchImpl,
        ...(o.signal ? { signal: o.signal } : {}),
      });
    },

    /** Changes a pull request's base, title or body on GitHub. Never throws for GitHub's answer. */
    async updatePr(
      i: UpdatePrInput,
      o: { apiBase?: string | null; signal?: AbortSignal } = {},
    ): Promise<GithubResult<PrState>> {
      return updatePrRequest(i, {
        apiBase: o.apiBase ?? apiBase,
        fetch: fetchImpl,
        ...(o.signal ? { signal: o.signal } : {}),
      });
    },

    /**
     * What the branch changes against its base, for a publish gate (contract G8): the files, the
     * `package.json` files whose `scripts` differ (a script runs on install or test), and those
     * whose dependency fields differ (`PACKAGE_DEPENDENCY_KEYS`; a fix that lands may not).
     */
    async branchChanges(c: CheckoutRef): Promise<{
      tip: string;
      files: string[];
      packageScriptsChanged: string[];
      packageDepsChanged: string[];
    }> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const tip = await tipOf(mirror, c);
      const files = (
        await hostGit(mirror, [
          "diff",
          "--name-only",
          "-z",
          "--no-renames",
          "--no-ext-diff",
          c.baseSha,
          tip,
        ])
      ).stdout
        .split("\0")
        .filter(Boolean);
      const packageScriptsChanged = await scriptsChanged(mirror, c.baseSha, tip, files);
      const packageDepsChanged = await packageFieldsChanged(mirror, c.baseSha, tip, files, PACKAGE_DEPENDENCY_KEYS);
      return { tip, files, packageScriptsChanged, packageDepsChanged };
    },

    /**
     * What a merge commit on the branch is made of, for the land gate of a base sync (github-loop
     * design §4.4): the tip's parents, the paths where the tip differs from `base` (anything not
     * listed is exactly as the base has it), and whether `base` is in `remoteBase` (the base
     * branch's head on the remote now; false when the mirror lacks that commit).
     */
    async mergeFacts(
      c: CheckoutRef,
      o: { base: string; remoteBase: string | null },
    ): Promise<{ tip: string; parents: string[]; differFromBase: string[]; baseContained: boolean }> {
      checkRef(c);
      if (!SHA_RE.test(o.base) || (o.remoteBase !== null && !SHA_RE.test(o.remoteBase)))
        throw new WorkspaceError("config", "invalid sha");
      const mirror = await mirrorOf(c.mirrorPath);
      const tip = await tipOf(mirror, c);
      const line = (await hostGit(mirror, ["rev-list", "--parents", "-n", "1", tip])).stdout.trim();
      const differFromBase = (
        await hostGit(mirror, ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", o.base, tip])
      ).stdout
        .split("\0")
        .filter(Boolean);
      let baseContained = o.remoteBase === o.base;
      if (!baseContained && o.remoteBase) {
        const r = await hostGit(mirror, ["merge-base", "--is-ancestor", o.base, o.remoteBase], { ok: [0, 1, 128] });
        baseContained = r.code === 0;
      }
      return { tip, parents: line.split(" ").slice(1), differFromBase, baseContained };
    },

    /**
     * What `tip` (a sha or an `agent/*` branch) changes against `base` (a branch of the mirror or a
     * sha), measured from their merge base (`baseSha`): the numbers a pull request proposal shows
     * and the paths its warnings and the CI guard read. No rename detection.
     */
    async rangeStat(o: {
      mirrorPath: string;
      base: string;
      tip: string;
    }): Promise<{ baseSha: string; tipSha: string; stat: MergeStat }> {
      const mirror = await mirrorOf(o.mirrorPath);
      let tipSha: string;
      if (SHA_RE.test(o.tip)) tipSha = o.tip;
      else {
        if (!AGENT_BRANCH_RE.test(o.tip))
          throw new WorkspaceError("refused", "not an agent branch");
        const r = await hostGit(
          mirror,
          ["rev-parse", "--verify", "-q", `refs/heads/${o.tip}^{commit}`],
          {
            ok: [0, 1],
          },
        );
        if (r.code !== 0) throw new WorkspaceError("notfound", "the branch does not exist");
        tipSha = r.stdout.trim();
      }
      const baseSha = await forkPoint(mirror, o.base, tipSha);
      const num = (
        await hostGit(mirror, [
          "diff",
          "--numstat",
          "-z",
          "--no-renames",
          "--no-ext-diff",
          "--no-textconv",
          baseSha,
          tipSha,
        ])
      ).stdout;
      let additions = 0;
      let deletions = 0;
      const seen = new Set<string>();
      for (const entry of num.split("\0").filter(Boolean)) {
        const [ins, del, ...rest] = entry.split("\t");
        const file = rest.join("\t");
        if (!file) continue;
        seen.add(file);
        // A binary file shows `-`: a changed file with 0 lines.
        if (ins !== "-") additions += Number(ins) || 0;
        if (del !== "-") deletions += Number(del) || 0;
      }
      const paths = [...seen].sort();
      const symlinks: string[] = [];
      if (paths.length > 0) {
        // -z: ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0" per file.
        const parts = (
          await hostGit(mirror, [
            "diff",
            "--raw",
            "-z",
            "--no-renames",
            "--no-abbrev",
            "--no-ext-diff",
            baseSha,
            tipSha,
          ])
        ).stdout.split("\0");
        for (let i = 0; i + 1 < parts.length; i += 2) {
          const meta = parts[i]!;
          const file = parts[i + 1]!;
          if (meta.startsWith(":") && file && meta.slice(1).split(" ")[1] === "120000")
            symlinks.push(file);
        }
        symlinks.sort();
      }
      const scripts = await scriptsChanged(mirror, baseSha, tipSha, paths);
      return {
        baseSha,
        tipSha,
        stat: {
          files: paths.length,
          additions,
          deletions,
          paths,
          packageScriptsChanged: scripts.length > 0,
          symlinks,
        },
      };
    },

    /**
     * What `tip` changes against `base`, both commits of the mirror (full shas): the numbers per
     * file and one patch per file, capped as `diff` is. A pull request proposal's "View changes"
     * reads its pinned `base..tip` with it. Sensitive files are listed, never shown; binary files
     * have no patch. Reads the host-owned mirror only.
     */
    async rangeDiff(o: { mirrorPath: string; base: string; tip: string }): Promise<{
      stat: DiffStat;
      patches: FilePatch[];
      truncated: boolean;
    }> {
      if (!SHA_RE.test(o.base) || !SHA_RE.test(o.tip))
        throw new WorkspaceError("refused", "a range diff is between two commits");
      const mirror = await mirrorOf(o.mirrorPath);
      const range = ["--no-renames", "--no-ext-diff", "--no-textconv", "-z", o.base, o.tip];
      const num = (await hostGit(mirror, ["diff", "--numstat", ...range])).stdout;
      const names = (await hostGit(mirror, ["diff", "--name-status", ...range])).stdout;
      const files = parseStat(num, names, isHidden);
      const visible = files.filter((f) => !f.hidden && !f.binary);
      const wanted = visible.slice(0, maxPatchFiles);
      const flags = [
        "diff",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        o.base,
        o.tip,
        "--",
      ];
      const patchOf = new Map<string, string>();
      if (wanted.length) {
        const out = (await hostGit(mirror, [...flags, ...wanted.map((f) => literal(f.path))]))
          .stdout;
        const parts = out.split(/^(?=diff --git )/m).filter((x) => x.startsWith("diff --git "));
        if (parts.length === wanted.length)
          wanted.forEach((f, i) => patchOf.set(f.path, parts[i]!));
        else
          for (const f of wanted)
            patchOf.set(f.path, (await hostGit(mirror, [...flags, literal(f.path)])).stdout);
      }
      let total = 0;
      let truncated = visible.length > wanted.length;
      const patches: FilePatch[] = files.map((f) => {
        const p = patchOf.get(f.path);
        if (f.hidden || p === undefined)
          return { path: f.path, patch: null, hidden: f.hidden, truncated: !f.hidden && !f.binary };
        const bytes = Buffer.byteLength(p);
        if (bytes > maxPatchBytes || total + bytes > maxDiffBytes) {
          truncated = true;
          return { path: f.path, patch: null, hidden: false, truncated: true };
        }
        total += bytes;
        return { path: f.path, patch: p, hidden: false, truncated: false };
      });
      return { stat: statOf(files), patches, truncated };
    },

    /** The sha of `refs/heads/<branch>` on the remote, or null when it does not exist. */
    async remoteHead(o: {
      mirrorPath: string;
      remoteUrl: string;
      branch: string;
      auth?: GitAuth;
    }): Promise<string | null> {
      assertBranchName(o.branch);
      classifyRemoteUrl(o.remoteUrl, { allowLocal, allowLoopbackHttp: allowHttp(o.remoteUrl) });
      const mirror = await mirrorOf(o.mirrorPath);
      const r = await withRemoteEnv(
        o.remoteUrl,
        o.auth,
        remoteOpts(o.remoteUrl, allowLocal),
        (extraEnv, protocols) =>
          hostGit(mirror, ["ls-remote", "--heads", "--", o.remoteUrl, `refs/heads/${o.branch}`], {
            protocols,
            extraEnv,
            timeoutMs: netTimeout,
            safeDirs: protocols.includes("file") ? [o.remoteUrl] : [],
          }),
      );
      const line = r.stdout.split("\n").find((l) => l.endsWith(`\trefs/heads/${o.branch}`));
      return line ? line.split("\t")[0]!.trim() : null;
    },

    // -- the work watcher (agent-computer design 8.4) --

    /**
     * The branch name the checkout's branch tracks on `origin` (`branch.<agent/slug>.merge`), read
     * as the run user: a hint only, the agent can change it. Null when unset or not a branch name.
     */
    async upstreamOf(c: CheckoutRef): Promise<string | null> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const { gitDir } = await checkoutGitDir(c);
      const r = await agentGit(c, gitDir, mirror)(["config", "--get", `branch.${c.branch}.merge`], {
        ok: [0, 1],
      });
      const raw = r.code === 0 ? r.stdout.trim() : "";
      const name = raw.startsWith("refs/heads/") ? raw.slice("refs/heads/".length) : "";
      try {
        assertBranchName(name);
        return name;
      } catch {
        return null;
      }
    },

    /**
     * Commits of `tip` that `remoteSha` does not have, as the mirror knows them. Null when the
     * mirror lacks either commit (GitHub has commits the host never adopted).
     */
    async aheadOf(o: { mirrorPath: string; tip: string; remoteSha: string }): Promise<number | null> {
      if (!SHA_RE.test(o.tip) || !SHA_RE.test(o.remoteSha)) return null;
      const mirror = await mirrorOf(o.mirrorPath);
      const r = await hostGit(mirror, ["rev-list", "--count", o.tip, "--not", o.remoteSha], {
        ok: [0, 128],
      });
      if (r.code !== 0) return null;
      const n = Number(r.stdout.trim());
      return Number.isFinite(n) ? n : null;
    },

    /** Whether `sha` is `tip` or one of its ancestors in the mirror. False when either is unknown. */
    async inHistory(o: { mirrorPath: string; sha: string; tip: string }): Promise<boolean> {
      if (!SHA_RE.test(o.sha) || !SHA_RE.test(o.tip)) return false;
      const mirror = await mirrorOf(o.mirrorPath);
      const r = await hostGit(mirror, ["merge-base", "--is-ancestor", o.sha, o.tip], {
        ok: [0, 1, 128],
      });
      return r.code === 0;
    },

    // -- concurrency (6.6) --

    /** Hold a checkout for one harness process. Session actions refuse with `busy` meanwhile. */
    acquireRun(checkoutPath: string): Promise<Release> {
      return checkoutLocks.acquireRun(lockKey(checkoutPath));
    },

    /** The run holding `lease` is ending: no leased action starts on this checkout any more. */
    revokeLease(checkoutPath: string, lease: Release): void {
      checkoutLocks.revoke(lockKey(checkoutPath), lease);
    },

    isRunning(checkoutPath: string): boolean {
      return checkoutLocks.isRunning(lockKey(checkoutPath));
    },

    // -- agent memory (6.4) --

    /**
     * The memory repository of a space (`root`, whose `.git` only the host can read) and one agent's
     * directory in it, which the harness group can write.
     */
    async ensureMemory(o: {
      root: string;
      agentSlug: string;
      gid: number | null;
    }): Promise<{ dir: string }> {
      assertSlug(o.agentSlug, "agent slug");
      const root = await dataDir();
      const abs = path.resolve(o.root);
      if (root !== null && (!isInside(abs, root) || abs === root)) {
        throw new WorkspaceError("confinement", "memory root is outside the data directory");
      }
      return memoryLocks.run(abs, async () => {
        if (!(await exists(abs))) await mkdir(abs, { recursive: true });
        const real = await realDir(abs, root, "memory root");
        if (o.gid !== null) await chown(real, process.getuid?.() ?? -1, o.gid);
        await chmod(real, 0o750);
        const gitDir = path.join(real, ".git");
        if (!(await exists(gitDir))) {
          await git(["init", "-q", "-b", "main", "--template=", real], { safeDirs: [real] });
        }
        await chmod(gitDir, 0o700);
        const dir = path.join(real, o.agentSlug);
        const st = await lstat(dir).catch(() => null);
        if (st && (st.isSymbolicLink() || !st.isDirectory())) {
          throw new WorkspaceError("confinement", "agent memory path is not a directory");
        }
        if (!st) await mkdir(dir);
        if (o.gid !== null) {
          await chown(dir, process.getuid?.() ?? -1, o.gid);
          await chmod(dir, 0o2770);
        }
        return { dir };
      });
    },

    /**
     * Commit whatever changed in a space's memory (after a run). The host runs git here as itself:
     * the repository's `.git` is host-only, so nothing an agent wrote can configure it.
     */
    async commitMemory(o: {
      root: string;
      message?: string;
      runAs?: RunAs | null;
    }): Promise<{ sha: string | null; files: string[]; skipped: SkippedFile[] }> {
      const real = await realDir(o.root, await dataDir(), "memory root");
      return memoryLocks.run(real, async () => {
        const gitDir = path.join(real, ".git");
        const st = await lstat(gitDir).catch(() => null);
        if (
          !st ||
          st.isSymbolicLink() ||
          !st.isDirectory() ||
          st.uid !== (process.getuid?.() ?? st.uid)
        ) {
          throw new WorkspaceError("confinement", "memory .git is not the host's directory");
        }
        const head = await hostGit(gitDir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], {
          ok: [0, 1, 128],
        });
        const parent = head.code === 0 ? head.stdout.trim() : null;
        const index = path.join(gitDir, "index");
        const { G, skipped } = await snapshotWith(gitDir, real, index, parent, o.runAs ?? null, []);
        const tree = (await G(["write-tree"])).stdout.trim();
        const files = parent
          ? (
              await G([
                "diff",
                "--cached",
                "--name-only",
                "-z",
                "--no-renames",
                "--no-ext-diff",
                parent,
              ])
            ).stdout
              .split("\0")
              .filter(Boolean)
          : (await G(["ls-files", "-z"])).stdout.split("\0").filter(Boolean);
        if (!files.length) return { sha: null, files, skipped };
        const ident = {
          GIT_AUTHOR_NAME: "polvo",
          GIT_AUTHOR_EMAIL: "polvo@localhost",
          GIT_COMMITTER_NAME: "polvo",
          GIT_COMMITTER_EMAIL: "polvo@localhost",
        };
        const message =
          (o.message ?? "memory: update").replaceAll("\0", "").trim().slice(0, 2000) ||
          "memory: update";
        const sha = (
          await hostGit(
            gitDir,
            ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"],
            {
              input: `${message}\n`,
              extraEnv: ident,
            },
          )
        ).stdout.trim();
        await hostGit(gitDir, ["update-ref", "HEAD", sha, ...(parent ? [parent] : [])]);
        return { sha, files, skipped };
      });
    },

    // -- attachments (6.7) --

    /**
     * Store one image under `.polvo/attachments/<messageId>/` of a checkout or scratch folder. PNG,
     * JPEG, WebP or GIF by magic bytes, at most 10 MB, at most four per message.
     */
    async saveAttachment(o: {
      path: string;
      messageId: string;
      data: Buffer;
      runAs: RunAs | null;
    }): Promise<{ relPath: string; type: ImageType; bytes: number }> {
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
    },
  };
}

export type Workspaces = ReturnType<typeof createWorkspaces>;

/** Newest mtime under `dir`, bounded. The checkout's `.git` contributes its index and HEAD only. */
async function lastActivity(dir: string, budget = 20_000): Promise<number> {
  let latest = 0;
  let seen = 0;
  const queue = [dir];
  for (const f of [".git/index", ".git/HEAD", ".git/logs/HEAD"]) {
    const st = await lstat(path.join(dir, f)).catch(() => null);
    if (st) latest = Math.max(latest, st.mtimeMs);
  }
  while (queue.length && seen < budget) {
    const cur = queue.shift()!;
    const st = await lstat(cur).catch(() => null);
    if (!st) continue;
    seen++;
    latest = Math.max(latest, st.mtimeMs);
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    const entries = await readdir(cur).catch(() => [] as string[]);
    for (const e of entries) if (!(cur === dir && e === ".git")) queue.push(path.join(cur, e));
  }
  return latest;
}
