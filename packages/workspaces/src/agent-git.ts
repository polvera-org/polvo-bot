// Inside a checkout, as the harness user: its `.git`, the host commit that moves it, the fold and
// adoption of an agent's own commits, and its remote. Split from workspaces.ts.

import { constants as fsc } from "node:fs";
import { copyFile, lstat, open, rm } from "node:fs/promises";
import path from "node:path";

import { MB, SHA_RE, cleanIdent, statOf, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import type { LeaseOption } from "./locks.js";
import { pendingMergeTree, refreshIndex } from "./merge.js";
import { outsideOwn, withOutsideLine } from "./pinned-own.js";
import { realDir } from "./paths.js";
import { git, type GitCall } from "./proc.js";
import { classifyRemoteUrl } from "./remote.js";
import type { Snap, SnapshotOps } from "./snapshot.js";
import type {
  AdoptResult,
  CheckoutRef,
  CheckoutStatus,
  CommitInput,
  CommitResult,
} from "./types.js";

export function createAgentGitOps(core: WsCore, snap: SnapshotOps) {
  const {
    log,
    maxAdoptBytes,
    allowLocal,
    allowHttp,
    launcher,
    mirrorLocks,
    indexLocks,
    checkoutLocks,
    dataDir,
    lockKey,
    hostGit,
    mirrorOf,
    checkRef,
    slugOf,
  } = core;
  const { tipOf, restoreToTip, snapshot, statusOf } = snap;
  async function checkoutGitDir(c: CheckoutRef): Promise<{ checkout: string; gitDir: string }> {
    const checkout = await realDir(c.checkoutPath, await dataDir(), "checkout");
    const gitDir = path.join(checkout, ".git");
    // ignore: no `.git` is refused just below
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
        launcher,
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
            launcher,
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
    if (tree === s.tipTree && !mergeParent)
      return { ...base, sha: null, outside: [], checkoutSynced: true };
    const text = String(o.message ?? "")
      .replaceAll("\0", "")
      .trim()
      .slice(0, 10_000);
    const outside = o.nameOutside
      ? await outsideOwn(hostGit, s.mirror, {
          checkoutPath: c.checkoutPath,
          baseSha: c.baseSha,
          tree,
        })
      : [];
    const message = withOutsideLine(
      text || `agent: ${slugOf(c.branch).replaceAll("-", " ")}`,
      outside,
    );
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
    } catch (err) {
      log.warn({ err, path: c.checkoutPath }, "checkout not moved to the new commit");
      checkoutSynced = false;
    }
    return { ...base, sha, outside, checkoutSynced };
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
      // ignore: a missing folder is refused just below
      const st = await lstat(dir).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isDirectory())
        throw new WorkspaceError("confinement", "the checkout's object store is not a directory");
    }
    const file = path.join(gitDir, "objects", "info", "alternates");
    const fh = await open(file, fsc.O_RDONLY | fsc.O_NOFOLLOW).catch((err: unknown) => {
      throw new WorkspaceError("confinement", "the checkout's alternates file is missing", {
        cause: err,
      });
    });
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

  return {
    checkoutGitDir,
    agentGit,
    syncCheckout,
    swapTip,
    syncStatus,
    commitIdents,
    commitIn,
    foldAgentCommits,
    adoptAgentCommits,
    configureRemote,
  };
}

export type AgentGitOps = ReturnType<typeof createAgentGitOps>;
