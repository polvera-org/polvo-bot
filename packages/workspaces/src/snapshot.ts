// Snapshots: reading a checkout through the mirror with an index the host keeps, and the mirror
// reads built on them (tips, merge bases, changed package fields). Split from workspaces.ts.

import { lstat, mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { exists } from "@polvo/base/node";

import { SHA_RE, chunks, parseStat, statOf, type AgentGit, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { mergeTree, moveFiles, pendingMergeFile, pendingMergeTree, writeAtomic } from "./merge.js";
import {
  POLVO_EXCLUDE_PATHSPECS,
  assertBranchName,
  ciConfigPaths,
  dependencyFilePaths,
  excludeLiteral,
  literal,
  realDir,
} from "./paths.js";
import { strippedOf } from "./pinned.js";
import { git, type GitCall, type RunAs } from "./proc.js";
import type { CheckoutRef, CheckoutStatus, FileStat, SkippedFile } from "./types.js";

/** A checkout as the host reads it: its tip, its tree and what changed. */
export interface Snap {
  mirror: string;
  checkout: string;
  tip: string;
  tipTree: string;
  tree: string;
  files: FileStat[];
  skipped: SkippedFile[];
  index: string;
}

export function createSnapshotOps(core: WsCore) {
  const {
    maxFileBytes,
    launcher,
    isHidden,
    indexLocks,
    dataDir,
    hostGit,
    mirrorOf,
    checkRef,
    indexFile,
    strippedList,
  } = core;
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
   * Large and foreign-owned files are left at their tip version and reported. `include`: the
   * pathspecs staged (default the whole tree); anything else stays as the index has it.
   */
  async function snapshotWith(
    gitDir: string,
    workTree: string,
    index: string,
    tip: string | null,
    runAs: RunAs | null,
    excludes: string[],
    include: string[] = ["."],
  ) {
    const G = (args: string[], c: Partial<GitCall> = {}) =>
      git(args, {
        launcher,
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
      await G(["ls-files", "-z", "-m", "-o", "--exclude-standard", "--", ...include, ...excludes])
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
      // ignore: the file went away after git listed it, and `git add` below sees the same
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
    const specs = [...include, ...addExcludes.map(excludeLiteral)];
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
    G: AgentGit,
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
        // ignore: a package.json that is not JSON counts as changed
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

  return {
    tipOf,
    restoreToTip,
    snapshotWith,
    snapshot,
    mergeBaseIn,
    assertLandParents,
    ciChanged,
    branchAt,
    treePaths,
    scriptsChanged,
    packageFieldsChanged,
    forkPoint,
    appCommits,
    landedIn,
    status,
    statusOf,
  };
}

export type SnapshotOps = ReturnType<typeof createSnapshotOps>;
