// Mirrors (architecture 6.1): the host-owned bare clone of a workspace. Split from workspaces.ts.

import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { localSourceDirs, type WsCore } from "./core.js";
import { EMPTY_REPOSITORY, WorkspaceError } from "./errors.js";
import { POLVO_EXCLUDES, assertBranchName, isBranchName, newPath, realDir } from "./paths.js";
import { git, uploadPackFor } from "./proc.js";
import { classifyRemoteUrl, stripUserInfo, withRemoteEnv, type GitAuth } from "./remote.js";

export function createMirrorOps(core: WsCore) {
  const {
    netTimeout,
    allowLocal,
    allowHttp,
    remoteOpts,
    mirrorLocks,
    dataDir,
    hostGit,
    mirrorOf,
    shareReadOnly,
  } = core;
  return {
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
            const src = await realDir(o.source.path, null, "repository").catch((err: unknown) => {
              throw new WorkspaceError(
                "notfound",
                "the path does not exist or is not a readable directory",
                { cause: err },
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
          if (!first.stdout.trim()) {
            // A repository just created on GitHub clones fine and holds nothing: say that, so the
            // owner knows a first commit is all it needs (#125).
            const any = await hostGit(target, ["for-each-ref", "--count=1", "--format=%(refname)"]);
            throw new WorkspaceError(
              "base",
              any.stdout.trim() ? "the repository has no branches" : EMPTY_REPOSITORY,
            );
          }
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

    /**
     * The folder's branches as the mirror holds them, newest commit first: never `agent/*` (the
     * app's own) nor anything outside `refs/heads/`, and no URL. Call `updateBase` first for the
     * remote's view. `q` keeps names starting with it; `limit` defaults to 50.
     */
    async listBranches(o: {
      mirrorPath: string;
      q?: string;
      limit?: number;
    }): Promise<{ name: string; sha: string; committedAt: string | null }[]> {
      const mirror = await mirrorOf(o.mirrorPath);
      const limit = Math.max(0, Math.floor(o.limit ?? 50));
      const r = await hostGit(mirror, [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)",
        "refs/heads/",
      ]);
      const out: { name: string; sha: string; committedAt: string | null }[] = [];
      for (const line of r.stdout.split("\n")) {
        if (out.length >= limit) break;
        const [ref, sha, date] = line.split("\0");
        if (!ref?.startsWith("refs/heads/") || !sha) continue;
        const name = ref.slice("refs/heads/".length);
        if (name.startsWith("agent/") || !isBranchName(name)) continue;
        if (o.q && !name.startsWith(o.q)) continue;
        const t = date ? Date.parse(date) : NaN;
        out.push({ name, sha, committedAt: Number.isNaN(t) ? null : new Date(t).toISOString() });
      }
      return out;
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
  };
}
