// The fake GitHub's git side (design §8.2): real PRs in bare repositories, clones over smart HTTP,
// pushes only with a token that has Contents write, and the open-PR endpoint reading the pushed
// branch. Review threads and the GraphQL read of them (github-autofix design §2.4). Nothing here
// reaches github.com.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGithubApi } from "../src/api.js";
import { githubEnv } from "../src/env.js";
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

  it("records every ref a push asks for, and tells a fast-forward from a forced update", async () => {
    const url = `${gh.gitUrl}/acme/app.git`;
    const authed = url.replace("http://", `http://x-access-token:${TOKEN}@`);
    const c = join(work, "c");
    const from = gh.state.refUpdates.length;
    expect((await git(c, "checkout", "-q", "-b", "polvo/landing", "FETCH_HEAD")).status).toBe(0);
    expect((await git(c, "push", "-q", authed, "HEAD:refs/heads/polvo/landing")).status).toBe(0);
    writeFileSync(join(c, "src", "a.ts"), "export const a = 3;\n");
    expect((await git(c, "commit", "-qam", "fix")).status).toBe(0);
    expect((await git(c, "push", "-q", authed, "HEAD:refs/heads/polvo/landing")).status).toBe(0);
    expect((await git(c, "reset", "-q", "--hard", "HEAD~1")).status).toBe(0);
    writeFileSync(join(c, "src", "a.ts"), "export const a = 4;\n");
    expect((await git(c, "commit", "-qam", "rewrite")).status).toBe(0);
    // Not a fast-forward: git refuses it without force; with force the fake records it as forced.
    expect((await git(c, "push", "-q", authed, "HEAD:refs/heads/polvo/landing")).status).not.toBe(0);
    expect((await git(c, "push", "-q", "-f", authed, "HEAD:refs/heads/polvo/landing")).status).toBe(0);
    const got = gh.state.refUpdates.slice(from);
    expect(got.map((u) => [u.ref, u.before === null, u.forced, u.applied])).toEqual([
      ["refs/heads/polvo/landing", true, false, true],
      ["refs/heads/polvo/landing", false, false, true],
      ["refs/heads/polvo/landing", false, true, true],
    ]);
  });

  it("moves a PR's head when the author pushes again", () => {
    const before = gh.state.repos["acme/app"]!.pulls.find((p) => p.number === 1)!.head.sha;
    const after = gh.pushToHead("acme/app", 1, { "src/b.ts": "b\n" });
    expect(after.head.sha).not.toBe(before);
    const r = spawnSync("git", ["--git-dir", join(root, "acme/app.git"), "rev-parse", "refs/pull/1/head"], { encoding: "utf8" });
    expect(r.stdout.trim()).toBe(after.head.sha);
  });
});

describe("fake GitHub receiving a push without a bare repository", () => {
  let gh: FakeGithub;
  beforeAll(async () => {
    gh = await startFakeGithub();
  });
  afterAll(async () => {
    await gh?.close();
  });

  it("moves a branch and its open PR's head only by a fast-forward, and records each update", () => {
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    const c = "c".repeat(40);
    gh.pull("acme/app", { number: 1, sha: a, head: { ref: "polvo/work", sha: a, repo: { full_name: "acme/app" } } });
    expect(gh.receive("acme/app", "polvo/work", { sha: b, message: "fix", parents: [a] })).toMatchObject({ before: a, after: b, forced: false, applied: true });
    expect(gh.state.repos["acme/app"]!.pulls[0]!.head.sha).toBe(b);
    expect(() => gh.receive("acme/app", "polvo/work", { sha: c, message: "rewrite", parents: [a] })).toThrow(/not a fast-forward/);
    expect(gh.state.repos["acme/app"]!.pulls[0]!.head.sha).toBe(b);
    expect(gh.state.refUpdates.at(-1)).toMatchObject({ before: b, after: c, forced: true, applied: false });
    expect(gh.receive("acme/app", "polvo/work", { sha: c, message: "rewrite", parents: [a] }, { force: true })).toMatchObject({ forced: true, applied: true });
  });
});

describe("fake GitHub pull request state", () => {
  let gh: FakeGithub;
  beforeAll(async () => {
    gh = await startFakeGithub();
    gh.state.tokens[TOKEN] = { user: { id: 4242, login: "polvo-bot" } };
    gh.state.tokens[READ_ONLY] = { user: { id: 4242, login: "polvo-bot" }, permissions: { pull_requests: "read" } };
  });
  afterAll(async () => {
    await gh?.close();
  });
  const patch = (token: string, n: number, body: unknown) =>
    fetch(`${gh.url}/repos/acme/app/pulls/${n}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("reads merged state, and PATCH retargets an open PR's base and text with pull requests write", async () => {
    gh.pull("acme/app", { number: 3, sha: "a".repeat(40), base: { ref: "polvo/lower" } });
    gh.pull("acme/app", { number: 2, sha: "b".repeat(40), state: "closed", merged: true, merge_commit_sha: "c".repeat(40) });
    const read = async (n: number) =>
      (await (await fetch(`${gh.url}/repos/acme/app/pulls/${n}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as Record<string, unknown>;
    expect(await read(2)).toMatchObject({ state: "closed", merged: true, merge_commit_sha: "c".repeat(40) });
    expect((await read(2)).merged_at).toEqual(expect.any(String));
    expect(await read(3)).toMatchObject({ state: "open", merged: false, merged_at: null, base: { ref: "polvo/lower" } });

    expect((await patch(READ_ONLY, 3, { base: "main" })).status).toBe(403);
    const res = await patch(TOKEN, 3, { base: "main", title: "New title", body: "New body" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ base: { ref: "main" }, title: "New title", body: "New body" });
    expect(gh.state.writes.at(-1)).toMatchObject({ method: "PATCH", path: "/repos/acme/app/pulls/3", body: { base: "main" } });
    // A closed PR's base does not move; a PR that is not there is 404.
    expect((await patch(TOKEN, 2, { base: "main" })).status).toBe(422);
    expect((await patch(TOKEN, 9, { title: "x" })).status).toBe(404);
  });
});

describe("fake GitHub's review threads, through the client", () => {
  let gh: FakeGithub;
  const api = (token: string) =>
    createGithubApi({ env: githubEnv({ POLVO_GITHUB_API_BASE: gh.url, POLVO_GITHUB_GIT_BASE: `${gh.url}/git` }), token });
  beforeAll(async () => {
    gh = await startFakeGithub();
    gh.state.tokens[TOKEN] = { user: { id: 4242, login: "polvo-bot" } };
    gh.state.tokens[READ_ONLY] = { user: { id: 4242, login: "polvo-bot" }, permissions: { pull_requests: "none" } };
    gh.state.users.push({ id: 7, login: "Owner" });
    gh.pull("acme/app", { number: 1, sha: "a".repeat(40), files: [{ filename: "src/a.ts", patch: "@@ -1 +1 @@\n-a\n+b" }] });
  });
  afterAll(async () => {
    await gh?.close();
  });

  it("opens a thread per review comment, on a line or a file, and reads them back over GraphQL, every page", async () => {
    const c = api(TOKEN);
    const onLine = await c.reviewComment("acme/app", 1, { commitId: "a".repeat(40), path: "src/a.ts", line: 1, body: "On the line." });
    await c.reviewComment("acme/app", 1, { commitId: "a".repeat(40), path: "src/a.ts", line: null, body: "On the file." });
    await expect(c.reviewComment("acme/app", 1, { commitId: "a".repeat(40), path: "nope.ts", line: null, body: "x" })).rejects.toMatchObject({ kind: "invalid" });
    const sent = gh.state.writes.filter((w) => w.path.endsWith("/pulls/1/comments")).map((w) => w.body);
    expect(sent[0]).toEqual({ body: "On the line.", commit_id: "a".repeat(40), path: "src/a.ts", line: 1, side: "RIGHT" });
    expect(sent[1]).toEqual({ body: "On the file.", commit_id: "a".repeat(40), path: "src/a.ts", subject_type: "file" });
    for (let i = 0; i < 60; i++) gh.openThread("acme/app", 1, { id: 9, login: "someone" }, `thread ${i}`);
    const first = gh.threads("acme/app", 1)[0]!;
    gh.reply(first.id, { id: 7, login: "Owner", association: "OWNER" }, "Yes.");
    gh.reply(first.id, { id: 9, login: "someone", association: "NONE" }, "Me too.");
    gh.resolve(first.id, { id: 7, login: "Owner" });
    const read = await c.reviewThreads("acme/app", 1);
    expect(read.truncated).toBe(false);
    // The PR's author comes in the same query, by numeric id.
    expect(read.author).toEqual({ id: 7, login: "dev" });
    expect(read.threads).toHaveLength(62);
    expect(read.threads[0]).toEqual({
      id: first.id,
      isResolved: true,
      resolvedBy: { id: 7, login: "Owner" },
      comments: [
        // Each with the writer's `authorAssociation`; the bot's account is a collaborator.
        { id: onLine.id, body: "On the line.", author: { id: 4242, login: "polvo-bot" }, association: "COLLABORATOR" },
        { id: expect.any(Number) as number, body: "Yes.", author: { id: 7, login: "Owner" }, association: "OWNER" },
        { id: expect.any(Number) as number, body: "Me too.", author: { id: 9, login: "someone" }, association: "NONE" },
      ],
    });
    expect(gh.state.requests.filter((r) => r.path === "/graphql")).toHaveLength(2); // 50 a page
  });

  it("needs Pull requests: read for threads and write for a comment; finds a user by login", async () => {
    const c = api(READ_ONLY);
    await expect(c.reviewThreads("acme/app", 1)).rejects.toMatchObject({ kind: "forbidden", acceptedPermissions: "pull_requests=read" });
    await expect(c.reviewComment("acme/app", 1, { commitId: "a".repeat(40), path: "src/a.ts", line: null, body: "x" })).rejects.toMatchObject({ kind: "forbidden" });
    await expect(api(TOKEN).reviewThreads("acme/nope", 1)).rejects.toMatchObject({ kind: "other" });
    expect(await api(TOKEN).userByLogin("owner")).toMatchObject({ id: 7, login: "Owner" });
    await expect(api(TOKEN).userByLogin("ghost")).rejects.toMatchObject({ kind: "not_found" });
  });
});
