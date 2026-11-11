// The fake GitHub's git side (design §8.2): real PRs in bare repositories, clones over smart HTTP,
// pushes only with a token that has Contents write, and the open-PR endpoint reading the pushed
// branch. Nothing here reaches github.com.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startFakeGithub, type FakeGithub } from "../src/testing/index.js";

const hasGit = spawnSync("git", ["--version"]).status === 0;
const TOKEN = "github_pat_fake_full";
const READ_ONLY = "github_pat_fake_read";

/** Async: the fake serves git in this same process, so a blocking spawn would deadlock. */
function git(cwd: string, ...args: string[]): Promise<{ status: number | null }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, env: gitEnv, stdio: "ignore" });
    child.on("close", (status) => resolve({ status }));
    child.on("error", () => resolve({ status: -1 }));
  });
}

const gitEnv = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "false",
  GIT_AUTHOR_NAME: "polvo-bot",
  GIT_AUTHOR_EMAIL: "bot@example.invalid",
  GIT_COMMITTER_NAME: "polvo-bot",
  GIT_COMMITTER_EMAIL: "bot@example.invalid",
};

describe.skipIf(!hasGit)("fake GitHub over git", () => {
  let root: string;
  let work: string;
  let gh: FakeGithub;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "fake-github-root-"));
    work = mkdtempSync(join(tmpdir(), "fake-github-test-"));
    gh = await startFakeGithub({ gitRoot: root });
    gh.state.tokens[TOKEN] = { user: { id: 4242, login: "polvo-bot" } };
    gh.state.tokens[READ_ONLY] = { user: { id: 4242, login: "polvo-bot" }, permissions: { contents: "read" } };
  });
  afterAll(async () => {
    await gh?.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  it("makes a real PR, takes a fix branch only from a writer, and opens the stacked PR", async () => {
    const pr = gh.gitPull("acme/app", { number: 1, files: { "src/a.ts": "export const a = 1;\n" }, title: "Add a" });
    expect(pr.head.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(gh.state.repos["acme/app"]!.pulls[0]!.files![0]).toMatchObject({ filename: "src/a.ts", patch: expect.stringMatching(/^@@ /) });

    const url = `${gh.gitUrl}/acme/app.git`;
    expect((await git(work, "clone", "-q", url, "c")).status).toBe(0);
    const c = join(work, "c");
    expect((await git(c, "fetch", "-q", "origin", "refs/pull/1/head")).status).toBe(0);
    expect((await git(c, "checkout", "-q", "-b", "agent/fix-1-abcdefabcdef", "FETCH_HEAD")).status).toBe(0);
    writeFileSync(join(c, "src", "a.ts"), "export const a = 2;\n");
    expect((await git(c, "commit", "-qam", "polvo: fix findings in #1\n\nPolvo-Run: 11111111-1111-4111-8111-111111111111")).status).toBe(0);

    const authed = (token: string) => url.replace("http://", `http://x-access-token:${token}@`);
    expect((await git(c, "push", "-q", url, "HEAD:refs/heads/agent/fix-1-abcdefabcdef")).status).not.toBe(0); // anonymous
    expect((await git(c, "push", "-q", authed(READ_ONLY), "HEAD:refs/heads/agent/fix-1-abcdefabcdef")).status).not.toBe(0);
    expect((await git(c, "push", "-q", authed(TOKEN), "HEAD:refs/heads/agent/fix-1-abcdefabcdef")).status).toBe(0);
    expect(gh.state.pushes.filter((p) => p.accepted)).toHaveLength(1);

    const res = await fetch(`${gh.url}/repos/acme/app/pulls`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "polvo: fix findings in #1", head: "agent/fix-1-abcdefabcdef", base: "feature-1", body: "b", draft: true }),
    });
    expect(res.status).toBe(201);
    const opened = (await res.json()) as { number: number; draft: boolean; head: { sha: string; ref: string } };
    expect(opened).toMatchObject({ number: 2, draft: true, head: { ref: "agent/fix-1-abcdefabcdef" } });
    const commit = gh.state.repos["acme/app"]!.commits.find((x) => x.sha === opened.head.sha)!;
    expect(commit).toMatchObject({ authorId: 4242, message: expect.stringContaining("Polvo-Run: ") });
    // A second PR from the same branch: GitHub's 422, and the list by head finds the first.
    const again = await fetch(`${gh.url}/repos/acme/app/pulls`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "t", head: "agent/fix-1-abcdefabcdef", base: "feature-1", body: "b" }),
    });
    expect(again.status).toBe(422);
    const listed = (await (
      await fetch(`${gh.url}/repos/acme/app/pulls?state=open&head=acme:agent/fix-1-abcdefabcdef`, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json()) as { number: number }[];
    expect(listed.map((p) => p.number)).toEqual([2]);
    // Opening a PR needs pull requests write.
    gh.state.tokens[READ_ONLY]!.permissions = { pull_requests: "read" };
    const refused = await fetch(`${gh.url}/repos/acme/app/pulls`, {
      method: "POST",
      headers: { authorization: `Bearer ${READ_ONLY}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "t", head: "x", base: "y" }),
    });
    expect(refused.status).toBe(403);
  });

  it("moves a PR's head when the author pushes again", () => {
    const before = gh.state.repos["acme/app"]!.pulls.find((p) => p.number === 1)!.head.sha;
    const after = gh.pushToHead("acme/app", 1, { "src/b.ts": "b\n" });
    expect(after.head.sha).not.toBe(before);
    const r = spawnSync("git", ["--git-dir", join(root, "acme/app.git"), "rev-parse", "refs/pull/1/head"], { encoding: "utf8" });
    expect(r.stdout.trim()).toBe(after.head.sha);
  });
});
