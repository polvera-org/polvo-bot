// The live check's git path: a workspace composed the way `compose.ts` does it clones from the fake
// GitHub's loopback smart-HTTP server and pushes an agent branch to it with a token credential.
// Without the env gate (or in production) the same remote is refused before git runs.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { startFakeGithub, type FakeGithub } from "@polvo/plugin-github/testing";
import { createWorkspaces } from "@polvo/workspaces";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createReader, githubFrom } from "../src/config.js";
import { loopbackReachable } from "../../../vitest.shared.js";

const TOKEN = "ghp_loopback_live_check";
const REPO = "acme/app";

const LOOPBACK = await loopbackReachable();
let tmp = "";
let gh: FakeGithub;

beforeAll(async () => {
  if (!LOOPBACK) return;
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-loopback-git-")));
  gh = await startFakeGithub({ gitRoot: path.join(tmp, "git") });
  gh.state.tokens[TOKEN] = { user: { id: 1, login: "polvo-bot" } };
  gh.gitPull(REPO, { number: 1, files: { "src/a.ts": "export const a = 1;\n" } });
});

afterAll(async () => {
  await gh?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const workspacesFor = (env: Record<string, string | undefined>, dataDir: string) => {
  // As loadConfig reads it: `config.github.loopbackGitBase`.
  const base = githubFrom(createReader(env, [], []), env.NODE_ENV === "production").loopbackGitBase;
  return createWorkspaces({ dataDir, ...(base ? { allowLoopbackHttp: { base } } : {}) });
};

describe.skipIf(!LOOPBACK)("managed workspaces over a loopback fake GitHub", () => {
  it("clones and pushes over loopback http when POLVO_GITHUB_GIT_BASE is the fake", async () => {
    const data = path.join(tmp, "data-ok");
    mkdirSync(path.join(data, "repos", "s"), { recursive: true });
    const ws = workspacesFor({ POLVO_GITHUB_GIT_BASE: gh.gitUrl!, NODE_ENV: "test" }, data);
    const url = `${gh.gitUrl}/${REPO}.git`;
    const auth = { kind: "token", username: "x-access-token", token: TOKEN } as const;
    const mirrorPath = path.join(data, "repos", "s", "w.git");
    const made = await ws.createMirror({ source: { kind: "clone", url }, mirrorPath, gid: null, auth });
    expect(made.defaultBranch).toBe("main");
    expect(await ws.remoteHead({ mirrorPath, remoteUrl: url, branch: "main", auth })).toMatch(/^[0-9a-f]{40}$/);

    const c = await ws.createCheckout({
      mirrorPath,
      checkoutPath: path.join(data, "checkouts", "s", "c1"),
      baseBranch: "main",
      slug: "loopback",
      runAs: null,
    });
    writeFileSync(path.join(c.checkoutPath, "fix.txt"), "fixed\n");
    const ref = { mirrorPath, checkoutPath: c.checkoutPath, branch: c.branch, baseSha: c.baseSha, runAs: null };
    await ws.commit(ref, { message: "fix", author: { name: "Owner", email: "owner@example.com" } });
    const pushed = await ws.push(ref, { remoteUrl: url, auth, baseBranch: "main" });
    expect(pushed.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(gh.state.pushes).toContainEqual({ repo: REPO, token: TOKEN, accepted: true });
  });

  it("refuses the same remote without the gate, and in production", async () => {
    const url = `${gh.gitUrl}/${REPO}.git`;
    for (const [name, env] of [
      ["unset", {}],
      ["production", { POLVO_GITHUB_GIT_BASE: gh.gitUrl!, NODE_ENV: "production" }],
    ] as const) {
      const data = path.join(tmp, `data-${name}`);
      mkdirSync(path.join(data, "repos", "s"), { recursive: true });
      const ws = workspacesFor(env, data);
      await expect(
        ws.createMirror({ source: { kind: "clone", url }, mirrorPath: path.join(data, "repos", "s", "w.git"), gid: null }),
      ).rejects.toMatchObject({ code: "config" });
    }
  });
});
