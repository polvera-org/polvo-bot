// Merges between chats (orchestration design section 7): a trial merge in the mirror, a merge
// into a copy, conflicts written into a copy with markers, the commit that finishes them, and
// removing a child's copy and branch. The package's rule holds: the host runs git against the
// mirror, and changes a copy's `.git` or files only with plumbing run as the harness user.
import { randomBytes } from "node:crypto";
import { constants as fsc } from "node:fs";
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Logger } from "@polvo/kernel";
import type { Launcher } from "@polvo/kernel/harness";

import { WorkspaceError } from "./errors.js";
import type { CheckoutLocks, KeyedMutex, LeaseOption } from "./locks.js";
import { AGENT_BRANCH_RE, assertBranchName } from "./paths.js";
import { git, util, type ExecResult, type GitCall, type RunAs } from "./proc.js";
import type { CheckoutRef, CommitInput, CommitResult } from "./types.js";

// ---- public types ----------------------------------------------------------------------------------

export interface MergeStat {
  /** Changed files of `from` against the merge base. */
  files: number;
  additions: number;
  deletions: number;
  /** Paths, sorted. For a rename: both the old and the new path. */
  paths: string[];
  /** The `scripts` of some package.json differ between the merge base and `from`'s tip. */
  packageScriptsChanged: boolean;
  /**
   * Paths that are a symbolic link on `to`'s side (mode 120000), sorted. A link named `.github`
   * or `.husky` slips past the path rules, so the limits treat every new link as sensitive
   * (orchestration review m2).
   */
  symlinks: string[];
}

export interface TrialMerge {
  /** `from`'s tip is already contained in `into`. Nothing to merge. */
  upToDate: boolean;
  clean: boolean;
  /** Conflicted paths, sorted. Empty when clean. */
  conflicts: string[];
  /** The tree of the merge result. With conflicts, the conflicted files hold markers. */
  tree: string;
  mergeBase: string;
  fromTip: string;
  intoTip: string;
  stat: MergeStat;
}

/** A merge that was written into a copy with markers and is not finished. */
export interface PendingMerge {
  /** The branch that was brought in. */
  from: string;
  /** Its tip at that moment. It becomes the second parent. */
  fromTip: string;
  /** The conflicted paths. */
  paths: string[];
  /**
   * False while the files are being moved. A pending merge read back with `written: false` was
   * interrupted (a crash or restart in `takeConflicts`): the copy may hold some of the merged
   * files and some markers, and nobody knows which.
   */
  written: boolean;
  /**
   * The merged tree with its markers, for a merge brought into a pinned checkout (`merge` of
   * `createPinnedCheckout`): agent configuration stripped from the folder, and sensitive files
   * left out, take their version from it rather than from the first parent, so the merge commit
   * keeps the base's side of what the agent never saw.
   */
  tree?: string;
}

export type MergeAuthor = { name: string; email: string };

// ---- git version -----------------------------------------------------------------------------------

export const MIN_GIT = "2.38.0";

function versionParts(v: string): number[] {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(v);
  if (!m) return [];
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

/** Check the output of `git --version` against `min`. Pure: the tests fake an old git with it. */
export function checkGitVersion(output: string, min = MIN_GIT): { version: string } {
  const found = versionParts(output);
  const want = versionParts(min);
  if (want.length !== 3) throw new WorkspaceError("config", `invalid git version "${min}"`);
  const version = found.length ? found.join(".") : output.trim() || "unknown";
  let older = found.length !== 3;
  for (let i = 0; !older && i < 3; i++) {
    if (found[i]! > want[i]!) break;
    if (found[i]! < want[i]!) older = true;
  }
  if (older) {
    const short = want[2] === 0 ? `${want[0]}.${want[1]}` : want.join(".");
    throw new WorkspaceError(
      "unsupported",
      `Polvo needs git ${short} or newer (found ${version}). Merging children uses "git merge-tree --write-tree".`,
    );
  }
  return { version };
}

/** Throws WorkspaceError("unsupported") with the found version when git is older than `min` (default "2.38.0"). */
export async function assertGit(min: string = MIN_GIT): Promise<{ version: string }> {
  const r = await git(["--version"], { ok: [0, 1, 127, -1] });
  return checkGitVersion(r.code === 0 ? r.stdout : "", min);
}

// ---- helpers -----------------------------------------------------------------------------------------

const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const MARKER_RE = /^(?:<{7}|>{7}) /m;
const BINARY_PROBE = 8000;

function agentBranch(name: string): string {
  if (typeof name !== "string" || !AGENT_BRANCH_RE.test(name))
    throw new WorkspaceError("refused", "not an agent/* branch");
  return name;
}

const slugOf = (branch: string) => branch.slice("agent/".length);

/** `<mirror>/polvo/merge/<slug>`: next to the host index, outside the copy. */
export const pendingMergeFile = (mirror: string, branch: string) =>
  path.join(mirror, "polvo", "merge", slugOf(branch));

function mergeMessage(message: string, fallback: string): string {
  const text = String(message ?? "")
    .replaceAll("\0", "")
    .trim()
    .slice(0, 10_000);
  return text || fallback;
}

/** A repo-relative path from git: no absolute paths and no `..`. */
function repoRel(p: string): string | null {
  if (!p || p.includes("\0") || p.startsWith("/") || p.split("/").includes("..")) return null;
  return p;
}

export async function writeAtomic(file: string, body: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, body, { mode: 0o600, flag: "wx" });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** What `pendingMerge` returns for a file it cannot trust: treated as an interrupted merge. */
const UNREADABLE: PendingMerge = { from: "", fromTip: "", paths: [], written: false };

function parsePending(raw: string): PendingMerge {
  try {
    const j = JSON.parse(raw) as Partial<PendingMerge>;
    if (
      typeof j.from !== "string" ||
      typeof j.fromTip !== "string" ||
      !SHA_RE.test(j.fromTip) ||
      !Array.isArray(j.paths) ||
      !j.paths.every((p) => typeof p === "string") ||
      typeof j.written !== "boolean"
    )
      return { ...UNREADABLE };
    const tree = typeof j.tree === "string" && SHA_RE.test(j.tree) ? { tree: j.tree } : {};
    return { from: j.from, fromTip: j.fromTip, paths: [...j.paths], written: j.written, ...tree };
  } catch {
    // ignore: a file that is not JSON is read as an interrupted merge
    return { ...UNREADABLE };
  }
}

/** The merged tree of the pending merge of `branch` (`PendingMerge.tree`), or null. */
export async function pendingMergeTree(mirror: string, branch: string): Promise<string | null> {
  // ignore: no pending merge (or one that cannot be read) has no merged tree; the tip's is used
  const raw = await readFile(pendingMergeFile(mirror, branch), "utf8").catch(() => null);
  if (raw === null) return null;
  const p = parsePending(raw);
  return p.written && p.tree ? p.tree : null;
}

// ---- the operations ----------------------------------------------------------------------------------

type HostGit = (gitDir: string, args: string[], c?: Omit<GitCall, "gitDir">) => Promise<ExecResult>;
type AgentGit = (args: string[], extra?: Partial<GitCall>) => Promise<ExecResult>;
type Ident = { name: string; email: string };

const LONG = { timeoutMs: 300_000 };

/**
 * `git merge-tree --write-tree` of `from` into `into` in the mirror: the result's tree and the
 * conflicted paths, sorted. Writes objects only: no ref moves and no copy changes. Internal: the
 * trial merge and "Fetch and sync" both use it.
 */
export async function mergeTree(
  hostGit: HostGit,
  mirror: string,
  into: string,
  from: string,
): Promise<{ tree: string; clean: boolean; conflicts: string[] }> {
  const r = await hostGit(
    mirror,
    ["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages", into, from],
    { ...LONG, ok: [0, 1] },
  );
  const [tree, ...conflicted] = r.stdout.split("\0").filter(Boolean);
  if (!tree || !SHA_RE.test(tree)) throw new WorkspaceError("git", "git merge-tree gave no tree");
  const clean = r.code === 0;
  return { tree, clean, conflicts: clean ? [] : [...new Set(conflicted)].sort() };
}

/**
 * Re-stats the copy's index, as the harness user, before a two-tree read moves its files. After a
 * host commit the index entries carry no stat data (`syncCheckout` reads the new tree without
 * touching files), and a file whose inode data changed since it was written (a chown or chmod, a
 * rewrite with the same content) has stale stat data too: `read-tree -m -u` calls every such file
 * "not uptodate" and refuses. The refresh compares content where the stat data differs; a file
 * that really differs stays different, and read-tree still refuses over it. Internal.
 */
export async function refreshIndex(G: AgentGit, checkout: string): Promise<void> {
  await G(["update-index", "-q", "--refresh"], { workTree: checkout, cwd: checkout, ...LONG, ok: [0, 1] });
}

/**
 * Move a copy's files from `from` to `tree` (a two-tree read), as the harness user. Git refuses,
 * and changes nothing, when a file it must update has unsaved edits. Internal.
 */
export async function moveFiles(G: AgentGit, checkout: string, from: string, tree: string) {
  const inCopy = { workTree: checkout, cwd: checkout, ...LONG };
  await refreshIndex(G, checkout);
  try {
    await G(["read-tree", "-m", "-u", from, tree], inCopy);
  } catch (e) {
    if (e instanceof WorkspaceError && e.code === "git")
      throw new WorkspaceError("refused", "the copy changed during the merge", { cause: e });
    throw e;
  }
}

/**
 * Put a copy's files back from `tree` to `from`, after a move whose branch update lost (the branch
 * moved meanwhile): the copy is not left holding files its branch does not. Best effort; the
 * caller throws its own error either way. Internal.
 */
export async function moveBack(G: AgentGit, checkout: string, tree: string, from: string) {
  // ignore: best effort, and the caller throws the real error either way
  await refreshIndex(G, checkout).catch(() => undefined);
  // ignore: best effort, and the caller throws the real error either way
  await G(["read-tree", "-m", "-u", tree, from], { workTree: checkout, cwd: checkout, ...LONG }).catch(
    () => undefined,
  );
}

/** What `createWorkspaces` lends the merge code. Internal. */
export interface MergeDeps {
  log: Logger;
  launcher?: Launcher;
  maxFileBytes: number;
  checkoutLocks: CheckoutLocks;
  mirrorLocks: KeyedMutex;
  lockKey(checkoutPath: string): string;
  mirrorOf(mirrorPath: string): Promise<string>;
  hostGit: HostGit;
  checkRef(c: CheckoutRef): void;
  checkoutGitDir(c: CheckoutRef): Promise<{ checkout: string; gitDir: string }>;
  agentGit(c: CheckoutRef, gitDir: string, mirror: string): AgentGit;
  syncCheckout(c: CheckoutRef, mirror: string, sha: string): Promise<void>;
  removeTree(p: string, runAs: RunAs | null): Promise<void>;
  indexFile(mirror: string, branch: string): string;
  strippedFile(mirror: string, branch: string): string;
  scriptsChanged(mirror: string, from: string, to: string, files: string[]): Promise<string[]>;
  commitIdents(o: CommitInput): { author: Ident; committer: Ident };
  commitIn(
    c: CheckoutRef,
    o: CommitInput,
    ids: { author: Ident; committer: Ident },
    mergeParent?: string,
  ): Promise<CommitResult>;
}

export function createMergeOps(d: MergeDeps) {
  async function branchTip(mirror: string, branch: string): Promise<string | null> {
    const r = await d.hostGit(
      mirror,
      ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`],
      { ok: [0, 1] },
    );
    return r.code === 0 ? r.stdout.trim() : null;
  }

  async function mustTip(mirror: string, branch: string): Promise<string> {
    const tip = await branchTip(mirror, branch);
    if (!tip) throw new WorkspaceError("notfound", `branch "${branch}" not found`);
    return tip;
  }

  async function isAncestor(mirror: string, a: string, b: string): Promise<boolean> {
    const r = await d.hostGit(mirror, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1] });
    return r.code === 0;
  }

  /** Files and lines of `to` against `from`, without rename detection (design 7.3, M3). */
  async function mergeStat(mirror: string, from: string, to: string): Promise<MergeStat> {
    const out = (
      await d.hostGit(
        mirror,
        ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", from, to],
        LONG,
      )
    ).stdout;
    let additions = 0;
    let deletions = 0;
    const seen = new Set<string>();
    for (const entry of out.split("\0").filter(Boolean)) {
      const [ins, del, ...rest] = entry.split("\t");
      const file = rest.join("\t");
      if (!file) continue;
      seen.add(file);
      // A binary file shows `-`: a changed file with 0 lines.
      if (ins !== "-") additions += Number(ins) || 0;
      if (del !== "-") deletions += Number(del) || 0;
    }
    const paths = [...seen].sort();
    const scripts = await d.scriptsChanged(mirror, from, to, paths);
    return {
      files: paths.length,
      additions,
      deletions,
      paths,
      packageScriptsChanged: scripts.length > 0,
      symlinks: paths.length > 0 ? await symlinksIn(mirror, from, to) : [],
    };
  }

  /** Paths whose mode on `to`'s side is a symbolic link (`git diff --raw`, new mode 120000). */
  async function symlinksIn(mirror: string, from: string, to: string): Promise<string[]> {
    const out = (
      await d.hostGit(
        mirror,
        ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-ext-diff", from, to],
        LONG,
      )
    ).stdout;
    // -z: ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0" per file.
    const parts = out.split("\0");
    const links: string[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const meta = parts[i]!;
      const file = parts[i + 1]!;
      if (!meta.startsWith(":") || !file) continue;
      if (meta.slice(1).split(" ")[1] === "120000") links.push(file);
    }
    return links.sort();
  }

  async function trial(mirror: string, from: string, into: string): Promise<TrialMerge> {
    const fromTip = await mustTip(mirror, from);
    const intoTip = await mustTip(mirror, into);
    const mb = await d.hostGit(mirror, ["merge-base", intoTip, fromTip], { ok: [0, 1] });
    if (mb.code !== 0) throw new WorkspaceError("git", `${from} and ${into} share no history`);
    const mergeBase = mb.stdout.trim();
    const stat = await mergeStat(mirror, mergeBase, fromTip);
    if (await isAncestor(mirror, fromTip, intoTip)) {
      const tree = (await d.hostGit(mirror, ["rev-parse", `${intoTip}^{tree}`])).stdout.trim();
      return {
        upToDate: true,
        clean: true,
        conflicts: [],
        tree,
        mergeBase,
        fromTip,
        intoTip,
        stat,
      };
    }
    const { tree, clean, conflicts } = await mergeTree(d.hostGit, mirror, intoTip, fromTip);
    return {
      upToDate: false,
      clean,
      conflicts,
      tree,
      mergeBase,
      fromTip,
      intoTip,
      stat,
    };
  }

  /**
   * The copy's HEAD must be the tip of its branch in the mirror (the caller commits first).
   * Returns the tip and the plumbing runner for the copy.
   */
  async function copyAtTip(c: CheckoutRef, mirror: string) {
    const { checkout, gitDir } = await d.checkoutGitDir(c);
    const G = d.agentGit(c, gitDir, mirror);
    const tip = await mustTip(mirror, c.branch);
    const head = (
      await G(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1, 128] })
    ).stdout.trim();
    if (head !== tip) throw new WorkspaceError("refused", "commit this copy first");
    return { checkout, G, tip };
  }

  async function readPending(mirror: string, branch: string): Promise<PendingMerge | null> {
    const raw = await readFile(pendingMergeFile(mirror, branch), "utf8").catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return null;
        throw e;
      },
    );
    return raw === null ? null : parsePending(raw);
  }

  /** Read one file of a copy for markers, never following a symlink. Null: skipped. */
  async function readCopyFile(
    checkout: string,
    rel: string,
    runAs: RunAs | null,
  ): Promise<string | null> {
    const parts = rel.split("/");
    let cur = checkout;
    for (let i = 0; i < parts.length; i++) {
      cur = path.join(cur, parts[i]!);
      // ignore: a file that is gone is skipped, as a link is
      const st = await lstat(cur).catch(() => null);
      if (!st || st.isSymbolicLink()) return null;
      const last = i === parts.length - 1;
      if (!last && !st.isDirectory()) return null;
      if (last && (!st.isFile() || st.size > d.maxFileBytes)) return null;
    }
    let text: string;
    if (runAs) {
      const r = await util("/bin/cat", ["--", cur], {
        runAs,
        launcher: d.launcher,
        ok: [0, 1],
      });
      if (r.code !== 0) return null;
      text = r.stdout;
    } else {
      // ignore: a file that cannot be opened without following a link is skipped
      const fh = await open(cur, fsc.O_RDONLY | fsc.O_NOFOLLOW).catch(() => null);
      if (!fh) return null;
      try {
        text = (await fh.readFile()).toString("utf8");
      } finally {
        await fh.close();
      }
    }
    if (text.slice(0, BINARY_PROBE).includes("\0")) return null;
    return text;
  }

  return {
    /** Trial merge of `from` into `into` in the mirror. Changes nothing: no ref, no copy. */
    async tryMerge(o: { mirrorPath: string; from: string; into: string }): Promise<TrialMerge> {
      agentBranch(o.from);
      agentBranch(o.into);
      const mirror = await d.mirrorOf(o.mirrorPath);
      return trial(mirror, o.from, o.into);
    },

    /**
     * ahead: commits `from` has that `into` lacks. behind: commits `into` has that `from` lacks.
     * `into` may be any branch of the mirror (an `agent/` branch or the folder's base branch).
     */
    async divergence(o: {
      mirrorPath: string;
      from: string;
      into: string;
    }): Promise<{ ahead: number; behind: number }> {
      agentBranch(o.from);
      if (!AGENT_BRANCH_RE.test(o.into)) assertBranchName(o.into);
      const mirror = await d.mirrorOf(o.mirrorPath);
      const fromTip = await mustTip(mirror, o.from);
      const intoTip = await mustTip(mirror, o.into);
      const out = (
        await d.hostGit(mirror, ["rev-list", "--left-right", "--count", `${fromTip}...${intoTip}`])
      ).stdout.trim();
      const [ahead, behind] = out.split(/\s+/).map((x) => Number(x) || 0);
      return { ahead: ahead ?? 0, behind: behind ?? 0 };
    },

    /**
     * Merge `from` into the copy `into`: files first (as the harness user), then a merge commit on
     * `into.branch` in the mirror, then the copy's HEAD. Refuses when the trial merge is not clean.
     */
    async mergeInto(
      o: {
        /** The branch to bring in. */
        from: string;
        /** The copy that receives it. Its branch gets the merge commit. */
        into: CheckoutRef;
        message: string;
        author: MergeAuthor;
        /** The tips the caller measured. If either moved, nothing happens. */
        expect?: { fromTip: string; intoTip: string };
      },
      opt?: LeaseOption,
    ): Promise<{ sha: string; fromTip: string; checkoutSynced: boolean }> {
      agentBranch(o.from);
      d.checkRef(o.into);
      const { author } = d.commitIdents({ message: o.message, author: o.author });
      const message = mergeMessage(o.message, `Merge ${o.from}`);
      return d.checkoutLocks.action(
        d.lockKey(o.into.checkoutPath),
        async () => {
          const mirror = await d.mirrorOf(o.into.mirrorPath);
          const { checkout, G, tip } = await copyAtTip(o.into, mirror);
          const t = await trial(mirror, o.from, o.into.branch);
          if (
            t.intoTip !== tip ||
            (o.expect && (t.fromTip !== o.expect.fromTip || t.intoTip !== o.expect.intoTip))
          )
            throw new WorkspaceError("stale", "a branch moved since it was measured");
          if (!t.clean)
            throw new WorkspaceError("conflict", `conflicts in: ${t.conflicts.join(", ")}`);
          if (t.upToDate) return { sha: t.intoTip, fromTip: t.fromTip, checkoutSynced: true };

          await moveFiles(G, checkout, t.intoTip, t.tree);

          const sha = await d.mirrorLocks.run(mirror, async () => {
            const made = (
              await d.hostGit(
                mirror,
                ["commit-tree", t.tree, "-p", t.intoTip, "-p", t.fromTip, "-F", "-"],
                {
                  input: `${message}\n`,
                  extraEnv: {
                    GIT_AUTHOR_NAME: author.name,
                    GIT_AUTHOR_EMAIL: author.email,
                    GIT_COMMITTER_NAME: author.name,
                    GIT_COMMITTER_EMAIL: author.email,
                  },
                },
              )
            ).stdout.trim();
            const r = await d.hostGit(
              mirror,
              ["update-ref", "-m", "polvo: merge", `refs/heads/${o.into.branch}`, made, t.intoTip],
              { ok: [0, 1, 128] },
            );
            if (r.code !== 0)
              throw new WorkspaceError("stale", "the branch moved during the merge");
            return made;
          }).catch(async (e: unknown) => {
            await moveBack(G, checkout, t.tree, t.intoTip);
            throw e;
          });
          let checkoutSynced = true;
          try {
            await d.syncCheckout(o.into, mirror, sha);
          } catch (err) {
            const copy = o.into.checkoutPath;
            d.log.warn({ err, path: copy }, "checkout not moved to the merge commit");
            checkoutSynced = false;
          }
          return { sha, fromTip: t.fromTip, checkoutSynced };
        },
        opt,
      );
    },

    /**
     * Bring `from` into the copy `into` with conflict markers, as unsaved changes. Records a pending
     * merge first (`written: false`), then moves the files, then marks it written. No ref changes.
     */
    async takeConflicts(
      o: { from: string; into: CheckoutRef },
      opt?: LeaseOption,
    ): Promise<{ conflicts: string[]; fromTip: string }> {
      agentBranch(o.from);
      d.checkRef(o.into);
      return d.checkoutLocks.action(
        d.lockKey(o.into.checkoutPath),
        async () => {
          const mirror = await d.mirrorOf(o.into.mirrorPath);
          const { checkout, G, tip } = await copyAtTip(o.into, mirror);
          if (await readPending(mirror, o.into.branch))
            throw new WorkspaceError("refused", "a merge is already pending in this copy");
          const t = await trial(mirror, o.from, o.into.branch);
          if (t.intoTip !== tip)
            throw new WorkspaceError("stale", "the branch moved since it was measured");
          if (t.clean || t.upToDate) throw new WorkspaceError("refused", "nothing conflicts");

          const file = pendingMergeFile(mirror, o.into.branch);
          const pending: PendingMerge = {
            from: o.from,
            fromTip: t.fromTip,
            paths: t.conflicts,
            written: false,
          };
          await writeAtomic(file, JSON.stringify(pending));
          try {
            await moveFiles(G, checkout, t.intoTip, t.tree);
            // The index back on HEAD: the merged files show as unsaved changes.
            await G(["read-tree", "HEAD"], LONG);
          } catch (e) {
            await rm(file, { force: true });
            throw e;
          }
          await writeAtomic(file, JSON.stringify({ ...pending, written: true }));
          return { conflicts: t.conflicts, fromTip: t.fromTip };
        },
        opt,
      );
    },

    /** The merge `takeConflicts` wrote into this copy and nobody finished, or null. Takes no lock. */
    async pendingMerge(ref: CheckoutRef): Promise<PendingMerge | null> {
      d.checkRef(ref);
      const mirror = await d.mirrorOf(ref.mirrorPath);
      return readPending(mirror, ref.branch);
    },

    /** Forget a pending merge (for an interrupted one: `written: false`). Takes no lock. */
    async dropPendingMerge(ref: CheckoutRef): Promise<void> {
      d.checkRef(ref);
      const mirror = await d.mirrorOf(ref.mirrorPath);
      await rm(pendingMergeFile(mirror, ref.branch), { force: true });
    },

    /**
     * Commit a copy whose conflicts were resolved, with the pending merge's `fromTip` as second
     * parent. Refuses an interrupted merge (`stale`) and markers left in a conflicted path
     * (`conflict`).
     */
    async finishMerge(
      into: CheckoutRef,
      o: { message: string; author: MergeAuthor },
      opt?: LeaseOption,
    ): Promise<{ sha: string; checkoutSynced: boolean }> {
      d.checkRef(into);
      const ids = d.commitIdents({ message: o.message, author: o.author });
      return d.checkoutLocks.action(
        d.lockKey(into.checkoutPath),
        async () => {
          const mirror = await d.mirrorOf(into.mirrorPath);
          const p = await readPending(mirror, into.branch);
          if (!p) throw new WorkspaceError("notfound", "no merge is pending in this copy");
          if (!p.written) throw new WorkspaceError("stale", "an interrupted merge");
          const { checkout } = await d.checkoutGitDir(into);
          const left: string[] = [];
          for (const raw of p.paths) {
            const rel = repoRel(raw);
            if (!rel) continue;
            const text = await readCopyFile(checkout, rel, into.runAs);
            if (text !== null && MARKER_RE.test(text)) left.push(rel);
          }
          if (left.length)
            throw new WorkspaceError("conflict", `conflict markers left in: ${left.join(", ")}`);
          const message = mergeMessage(o.message, `Merge ${p.from || "branch"}`);
          const r = await d.commitIn(into, { message, author: o.author }, ids, p.fromTip);
          await rm(pendingMergeFile(mirror, into.branch), { force: true });
          return { sha: r.sha!, checkoutSynced: r.checkoutSynced };
        },
        opt,
      );
    },

    /**
     * Remove a child's copy, its host index and its pending merge. Unless `keepBranch`, also delete
     * its branch, which must be contained in `mergedInto` (else `refused`, and nothing is removed).
     * Throws `busy` during a run (no lease).
     */
    async removeChild(
      ref: CheckoutRef,
      o: { keepBranch: true } | { keepBranch?: false; mergedInto: string },
    ): Promise<void> {
      d.checkRef(ref);
      const mergedInto = o.keepBranch === true ? null : agentBranch(o.mergedInto);
      await d.checkoutLocks.action(d.lockKey(ref.checkoutPath), async () => {
        const mirror = await d.mirrorOf(ref.mirrorPath);
        let tip: string | null = null;
        if (mergedInto !== null) {
          tip = await d.mirrorLocks.run(mirror, async () => {
            const own = await branchTip(mirror, ref.branch);
            const into = await mustTip(mirror, mergedInto);
            if (own && !(await isAncestor(mirror, own, into)))
              throw new WorkspaceError("refused", `${ref.branch} is not merged into ${mergedInto}`);
            return own;
          });
        }
        await d.removeTree(path.resolve(ref.checkoutPath), ref.runAs);
        await rm(d.indexFile(mirror, ref.branch), { force: true });
        await rm(d.strippedFile(mirror, ref.branch), { force: true });
        await rm(pendingMergeFile(mirror, ref.branch), { force: true });
        if (tip !== null) {
          const own = tip;
          await d.mirrorLocks.run(mirror, () =>
            d.hostGit(mirror, ["update-ref", "-d", `refs/heads/${ref.branch}`, own], {
              ok: [0, 1, 128],
            }),
          );
        }
      });
    },
  };
}
