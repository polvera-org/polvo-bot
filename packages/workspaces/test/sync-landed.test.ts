// "Fetch and sync" after the copy's pull request was merged: kept commits that already landed in
// the base (merge commit, squash or rebase) must not hold the copy back forever.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { CheckoutRef } from "../src/index.js";
import { makeFixture, newCheckout, OWNER, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

let n = 0;

/** A copy with kept (committed, not synced) work: one commit per file, pushed as a polvo/* PR. */
async function keptCopy(files: string[]): Promise<{ c: CheckoutRef; shas: string[] }> {
  const c = await newCheckout(f);
  const shas: string[] = [];
  for (const file of files) {
    writeFileSync(path.join(c.checkoutPath, file), `${file}\n`);
    shas.push((await f.ws.commit(c, { message: `add ${file}`, author: OWNER })).sha!);
  }
  await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: `polvo/pr-${++n}` });
  expect(await f.ws.remoteBranchOf(c)).toBe(`polvo/pr-${n}`);
  return { c, shas };
}

/** Someone else's work lands on main first, so the base moved on beside the PR. */
function otherWork(): void {
  const file = `other-${++n}.md`;
  writeFileSync(path.join(f.owner, file), "other\n");
  sh(f.owner, "add", "-A");
  sh(f.owner, "commit", "-q", "-m", `other ${n}`);
}

/** Bring the copy's branch into the owner's repository as `pr`, as GitHub has it. */
function fetchPr(c: CheckoutRef): void {
  sh(f.owner, "fetch", "-q", c.mirrorPath, `+refs/heads/${c.branch}:refs/heads/pr`);
}

async function expectLanded(c: CheckoutRef, files: string[]): Promise<void> {
  await f.ws.updateBase({ mirrorPath: c.mirrorPath });
  const next = sh(f.owner, "rev-parse", "main");
  // With an author too: work that landed is never merged again, the copy moves to the base.
  expect(await f.ws.syncToBase(c, "main", { author: OWNER })).toEqual({
    status: "synced",
    baseSha: next,
    landed: true,
  });
  expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(next);
  for (const file of files)
    expect(readFileSync(path.join(c.checkoutPath, file), "utf8")).toBe(`${file}\n`);
  const after = { ...c, baseSha: next };
  expect(await f.ws.status(after)).toMatchObject({ clean: true, appCommits: 0, tipSha: next });
  // The merged PR's branch is not reused: the next push gets a new polvo/* name.
  expect(await f.ws.remoteBranchOf(after)).toBeNull();
  expect(await f.ws.syncToBase(after, "main")).toEqual({ status: "current", baseSha: next });
}

describe("fetch and sync after the pull request landed", () => {
  test("merged with a merge commit (the tip is an ancestor of the base)", async () => {
    const { c } = await keptCopy(["merge-a.md", "merge-b.md"]);
    otherWork();
    fetchPr(c);
    sh(f.owner, "merge", "-q", "--no-ff", "-m", "Merge pull request #1", "pr");
    await expectLanded(c, ["merge-a.md", "merge-b.md"]);
  });

  test("squash merged", async () => {
    const { c } = await keptCopy(["squash-a.md", "squash-b.md"]);
    otherWork();
    fetchPr(c);
    sh(f.owner, "merge", "-q", "--squash", "pr");
    sh(f.owner, "commit", "-q", "-m", "squash (#2)");
    await expectLanded(c, ["squash-a.md", "squash-b.md"]);
  });

  test("rebase merged", async () => {
    const { c, shas } = await keptCopy(["rebase-a.md", "rebase-b.md"]);
    otherWork();
    fetchPr(c);
    sh(f.owner, "cherry-pick", ...shas);
    await expectLanded(c, ["rebase-a.md", "rebase-b.md"]);
  });

  test("only part of the kept work landed: still kept, nothing moves", async () => {
    const { c, shas } = await keptCopy(["part-a.md", "part-b.md"]);
    otherWork();
    fetchPr(c);
    sh(f.owner, "cherry-pick", shas[0]!);
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    const tip = sh(c.mirrorPath, "rev-parse", c.branch);
    expect(await f.ws.syncToBase(c, "main")).toEqual({
      status: "kept_changes",
      baseSha: c.baseSha,
    });
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
    expect(await f.ws.remoteBranchOf(c)).not.toBeNull();
  });

  test("kept work that never landed: still kept", async () => {
    const { c } = await keptCopy(["never.md"]);
    otherWork();
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    expect(await f.ws.syncToBase(c, "main")).toEqual({
      status: "kept_changes",
      baseSha: c.baseSha,
    });
    expect(existsSync(path.join(c.checkoutPath, "never.md"))).toBe(true);
  });

  test("landed, but with unsaved changes in the copy: unsaved first", async () => {
    const { c } = await keptCopy(["dirty.md"]);
    fetchPr(c);
    sh(f.owner, "merge", "-q", "--no-ff", "-m", "Merge pull request #3", "pr");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    writeFileSync(path.join(c.checkoutPath, "draft.md"), "mine\n");
    expect(await f.ws.syncToBase(c, "main")).toEqual({ status: "unsaved", baseSha: c.baseSha });
    expect(await f.ws.remoteBranchOf(c)).not.toBeNull();
  });
});
