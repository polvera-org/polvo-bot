// github-loop design §4.3–4.4: a base sync's pinned checkout. The pull request's base is merged in
// without a commit, conflicts left as markers for the agent; the commit that finishes it has the
// head and the base as parents, and keeps the base's version of what the agent never saw (agent
// configuration stripped from the folder). Landing it is a fast-forward of the head, never forced,
// and refuses a CI path that differs from the base's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { makeFixture, OWNER, sh, type Fixture } from "./helpers.js";

let f: Fixture;
let mirrorPath: string;
let head: string;
let base: string;
/** A pull request that changes the lockfile the base changes too. */
let lockHead: string;

const put = (root: string, rel: string, body: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), body);
};

beforeAll(async () => {
  f = makeFixture();
  put(f.owner, "AGENTS.md", "agents v1\n");
  put(f.owner, "pnpm-lock.yaml", "lock v1\n");
  sh(f.owner, "add", "-A");
  sh(f.owner, "commit", "-q", "-m", "agents");
  sh(f.owner, "push", "-q", f.remote, "main:refs/heads/main");
  // The pull request changes the line the base changes too.
  sh(f.owner, "checkout", "-q", "-b", "pr");
  put(f.owner, "src/app.ts", "export const a = 2;\n");
  put(f.owner, "src/pr.ts", "export const pr = 1;\n");
  sh(f.owner, "add", "-A");
  sh(f.owner, "commit", "-q", "-m", "pr");
  head = sh(f.owner, "rev-parse", "HEAD");
  sh(f.owner, "push", "-q", f.remote, `${head}:refs/pull/1/head`, `${head}:refs/heads/polvo/pr`);
  sh(f.owner, "checkout", "-q", "-b", "pr2", "main");
  put(f.owner, "pnpm-lock.yaml", "lock pr\n");
  sh(f.owner, "add", "-A");
  sh(f.owner, "commit", "-q", "-m", "pr2");
  lockHead = sh(f.owner, "rev-parse", "HEAD");
  sh(f.owner, "push", "-q", f.remote, `${lockHead}:refs/pull/2/head`);
  sh(f.owner, "checkout", "-q", "main");
  // The base moves on: the same line, a workflow and the agent instructions.
  put(f.owner, "src/app.ts", "export const a = 3;\n");
  put(f.owner, ".github/workflows/ci.yml", "on: push\n");
  put(f.owner, "AGENTS.md", "agents v2\n");
  put(f.owner, "pnpm-lock.yaml", "lock base\n");
  sh(f.owner, "add", "-A");
  sh(f.owner, "commit", "-q", "-m", "base moves");
  base = sh(f.owner, "rev-parse", "HEAD");
  sh(f.owner, "push", "-q", f.remote, "main:refs/heads/main");
  mirrorPath = path.join(f.data, "repos", "space1", "gh.git");
  mkdirSync(path.dirname(mirrorPath), { recursive: true });
  await f.ws.createMirror({ source: { kind: "clone", url: f.remote }, mirrorPath, gid: null });
});
afterAll(() => f.cleanup());

let n = 0;
const target = () => path.join(f.data, "checkouts", "space1", `merge${++n}`);

async function pinned() {
  const branch = `agent/sync-1-${++n}`;
  const r = await f.ws.createPinnedCheckout({
    mirrorPath,
    checkoutPath: target(),
    fetchRef: "refs/pull/1/head",
    sha: head,
    mode: "edit",
    branch,
    baseBranch: "main",
    merge: { sha: base },
    runAs: null,
  });
  const ref = { mirrorPath, checkoutPath: r.checkoutPath, branch, baseSha: head, runAs: null };
  return { r, ref };
}

describe("a base merged into a pinned checkout", () => {
  test("a base commit that is not the branch's tip is refused as stale", async () => {
    await expect(
      f.ws.createPinnedCheckout({
        mirrorPath,
        checkoutPath: target(),
        fetchRef: "refs/pull/1/head",
        sha: head,
        mode: "edit",
        branch: "agent/sync-stale",
        baseBranch: "main",
        merge: { sha: head },
        runAs: null,
      }),
    ).rejects.toMatchObject({ code: "stale" });
    // Only an edit checkout with its base branch.
    await expect(
      f.ws.createPinnedCheckout({ mirrorPath, checkoutPath: target(), fetchRef: "refs/pull/1/head", sha: head, mode: "read", merge: { sha: base }, runAs: null }),
    ).rejects.toMatchObject({ code: "config" });
  });

  test("a conflict in a lockfile is a person's: refused before any run, nothing left behind", async () => {
    const t = target();
    await expect(
      f.ws.createPinnedCheckout({
        mirrorPath,
        checkoutPath: t,
        fetchRef: "refs/pull/2/head",
        sha: lockHead,
        mode: "edit",
        branch: "agent/sync-lock",
        baseBranch: "main",
        merge: { sha: base },
        runAs: null,
      }),
    ).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("pnpm-lock.yaml") });
    expect(existsSync(t)).toBe(false);
    expect(sh(mirrorPath, "for-each-ref", "refs/heads/agent/sync-lock")).toBe("");
  });

  test("conflicts are left as markers; the commit is refused until they are gone", async () => {
    const { r, ref } = await pinned();
    const app = path.join(r.checkoutPath, "src", "app.ts");
    expect(readFileSync(app, "utf8")).toMatch(/^<{7} /m);
    // The base's clean changes are in the folder; agent configuration is not.
    expect(readFileSync(path.join(r.checkoutPath, ".github", "workflows", "ci.yml"), "utf8")).toBe("on: push\n");
    expect(existsSync(path.join(r.checkoutPath, "AGENTS.md"))).toBe(false);
    expect(await f.ws.pendingMerge(ref)).toMatchObject({ fromTip: base, paths: ["src/app.ts"], written: true });
    await expect(f.ws.finishMerge(ref, { message: "Merge main", author: OWNER })).rejects.toMatchObject({ code: "conflict" });

    writeFileSync(app, "export const a = 3;\n");
    const merged = await f.ws.finishMerge(ref, { message: "Merge main", author: OWNER });
    expect(sh(mirrorPath, "rev-list", "--parents", "-n", "1", merged.sha).split(" ").slice(1)).toEqual([head, base]);
    // What the agent never saw is as the base has it; the PR's own change stays.
    expect(sh(mirrorPath, "show", `${merged.sha}:AGENTS.md`)).toBe("agents v2");
    expect(sh(mirrorPath, "show", `${merged.sha}:src/pr.ts`)).toBe("export const pr = 1;");
    const facts = await f.ws.mergeFacts(ref, { base, remoteBase: base });
    expect(facts).toEqual({ tip: merged.sha, parents: [head, base], differFromBase: ["src/pr.ts"], baseContained: true });
    expect((await f.ws.mergeFacts(ref, { base, remoteBase: "1".repeat(40) })).baseContained).toBe(false);

    // Landing: only as the merge of exactly the head and the base, a fast-forward of the head.
    await expect(
      f.ws.push(ref, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/pr", onto: head }),
    ).rejects.toMatchObject({ code: "refused" });
    await expect(
      f.ws.push(ref, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/pr", onto: head, mergeOf: head }),
    ).rejects.toMatchObject({ code: "refused" });
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/pr")).toBe(head);
    const pushed = await f.ws.push(ref, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/pr", onto: head, mergeOf: base });
    expect(pushed.sha).toBe(merged.sha);
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/pr")).toBe(merged.sha);
    await f.ws.removePinnedCheckout({ mirrorPath, checkoutPath: r.checkoutPath, pinRef: r.pinRef, branch: ref.branch, runAs: null });
    expect(await f.ws.pendingMerge(ref)).toBeNull();
    sh(f.remote, "update-ref", "refs/heads/polvo/pr", head);
  });

  test("a resolution that edits a CI file the base brought in is refused at the push", async () => {
    const { r, ref } = await pinned();
    writeFileSync(path.join(r.checkoutPath, "src", "app.ts"), "export const a = 3;\n");
    writeFileSync(path.join(r.checkoutPath, ".github", "workflows", "ci.yml"), "on: push\njobs: {}\n");
    const merged = await f.ws.finishMerge(ref, { message: "Merge main", author: OWNER });
    expect((await f.ws.mergeFacts(ref, { base, remoteBase: base })).differFromBase).toEqual([".github/workflows/ci.yml", "src/pr.ts"]);
    await expect(
      f.ws.push(ref, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/pr", onto: head, mergeOf: base }),
    ).rejects.toMatchObject({ code: "ci" });
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/pr")).toBe(head);
    expect(merged.sha).not.toBe(head);
    await f.ws.removePinnedCheckout({ mirrorPath, checkoutPath: r.checkoutPath, pinRef: r.pinRef, branch: ref.branch, runAs: null });
  });
});
