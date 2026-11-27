// Checkouts (architecture 6.2): a session checkout, a scratch folder, memory links, an agent's
// folder in the space's HOME, removal and the stale report. Split from workspaces.ts.

import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";

import { exists } from "@polvo/base/node";

import type { AgentGitOps } from "./agent-git.js";
import { DAY_MS, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import { AGENT_BRANCH_RE, assertBranchName, assertSlug, newPath, realDir } from "./paths.js";
import { git, uploadPackFor, util, type RunAs } from "./proc.js";
import type { CheckoutRef } from "./types.js";

/** The folder of the space's harness HOME that holds one folder per agent (`ensureAgentDir`). */
const AGENT_DIRS = "agents";
const REALPATH = "/usr/bin/realpath";

/** The memory a new folder links in: the agent's folder and, when given, the space's shared one. */
type MemoryLink = { agentSlug: string; dir: string; knowledgeDir?: string | null };

export function createCheckoutOps(core: WsCore, agent: AgentGitOps) {
  const {
    log,
    launcher,
    mirrorLocks,
    dataDir,
    hostGit,
    mirrorOf,
    ensureParent,
    removeTree,
    mkdirsAs,
    linkMemoryAs,
  } = core;
  const { checkoutGitDir } = agent;
  const linkMemory = (target: string, m: MemoryLink, runAs: RunAs | null) =>
    linkMemoryAs(target, m.agentSlug, m.dir, runAs, m.knowledgeDir);
  return {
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
      memory?: { agentSlug: string; dir: string; knowledgeDir?: string | null };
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
            launcher,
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
          launcher,
          timeoutMs: 300_000,
        });
        const p = (x: string) => path.join(target, ".polvo", x);
        await mkdirsAs(
          [path.join(target, ".polvo"), p("attachments"), p("scratch"), p("memory")],
          o.runAs,
          gid,
        );
        if (o.memory) await linkMemory(target, o.memory, o.runAs);
        return { branch, baseSha, checkoutPath: target };
      } catch (e) {
        await removeTree(target, o.runAs).catch((err: unknown) => {
          log.warn({ err, path: target }, "checkout rollback left a folder behind");
        });
        await mirrorLocks.run(mirror, () =>
          hostGit(mirror, ["update-ref", "-d", `refs/heads/${branch}`], { ok: [0, 1, 128] }),
        );
        throw e;
      }
    },

    /** Working folder for a chat with no workspace (WS-6): the checkout layout without `.git`. */
    async createScratch(o: {
      path: string;
      gid: number | null;
      runAs?: RunAs | null;
      memory?: { agentSlug: string; dir: string; knowledgeDir?: string | null };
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
      if (o.memory) await linkMemory(target, o.memory, runAs);
      return { path: target };
    },

    /**
     * (Re)link an agent's memory into a checkout or scratch folder at `.polvo/memory/<agent>`, and
     * the space's shared knowledge folder, when given, at `.polvo/memory/_shared`.
     */
    async linkMemory(o: {
      path: string;
      agentSlug: string;
      memoryDir: string;
      knowledgeDir?: string | null;
      runAs: RunAs | null;
    }) {
      const root = await realDir(o.path, await dataDir(), "checkout");
      await mkdirsAs([path.join(root, ".polvo", "memory")], o.runAs, null);
      await linkMemoryAs(root, o.agentSlug, o.memoryDir, o.runAs, o.knowledgeDir);
    },

    /**
     * The agent's own folder in the space's harness HOME, `<home>/agents/<agentSlug>`, made if
     * missing (sandcrab adoption Q9). Made as the harness user, `2770` with isolation like the
     * other folders that user writes: the HOME is that user's, 0700, and the host cannot enter it.
     * Nothing else in the HOME moves: the CLIs' sign-ins, settings, conversations and caches stay
     * where they are, one set per space. This is tidiness, not a wall: every agent of the space
     * runs as the same user and can open another agent's folder here. What is private to an agent
     * is its memory folder. `mkdir -p` follows a link left in place of either folder, so the path
     * must resolve to itself; a link or a file there is refused. Returns the folder.
     */
    async ensureAgentDir(o: {
      home: string;
      agentSlug: string;
      runAs: RunAs | null;
      gid: number | null;
    }): Promise<string> {
      assertSlug(o.agentSlug, "agent slug");
      const home = await realDir(o.home, await dataDir(), "harness home");
      const parent = path.join(home, AGENT_DIRS);
      const dir = path.join(parent, o.agentSlug);
      await mkdirsAs([parent, dir], o.runAs, o.gid);
      // As the harness user, the one who can see inside the HOME.
      const real = o.runAs
        ? (await util(REALPATH, ["-e", "--", dir], { runAs: o.runAs, launcher })).stdout.trim()
        : await realpath(dir);
      if (real !== dir) throw new WorkspaceError("confinement", "agent folder is not a directory");
      return dir;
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
        // ignore: a root that is not there holds nothing stale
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
  };
}

/** Newest mtime under `dir`, bounded. The checkout's `.git` contributes its index and HEAD only. */
async function lastActivity(dir: string, budget = 20_000): Promise<number> {
  let latest = 0;
  let seen = 0;
  const queue = [dir];
  for (const f of [".git/index", ".git/HEAD", ".git/logs/HEAD"]) {
    // ignore: a scratch folder has no `.git`
    const st = await lstat(path.join(dir, f)).catch(() => null);
    if (st) latest = Math.max(latest, st.mtimeMs);
  }
  while (queue.length && seen < budget) {
    const cur = queue.shift()!;
    // ignore: removed during the walk, so it adds no activity
    const st = await lstat(cur).catch(() => null);
    if (!st) continue;
    seen++;
    latest = Math.max(latest, st.mtimeMs);
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    // ignore: an unreadable folder adds no activity; the folder's own mtime was counted
    const entries = await readdir(cur).catch(() => [] as string[]);
    for (const e of entries) if (!(cur === dir && e === ".git")) queue.push(path.join(cur, e));
  }
  return latest;
}
