// "Fetch and sync" with kept changes that have not landed: the base is merged into the branch, the
// recorded base moves to it, and a conflicting merge changes nothing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

/** A copy with one kept (committed, not landed) change to `file`. */
async function keptCopy(
  file: string,
  body = `${file}\n`,
): Promise<{ c: CheckoutRef; tip: string }> {
  const c = await newCheckout(f);
  writeFileSync(path.join(c.checkoutPath, file), body);
  const tip = (await f.ws.commit(c, { message: `change ${file}`, author: OWNER })).sha!;
  return { c, tip };
}

/** Someone else's work lands on the owner's main. */
function baseWork(file: string, body: string): string {
  mkdirSync(path.dirname(path.join(f.owner, file)), { recursive: true });
  writeFileSync(path.join(f.owner, file), body);
  sh(f.owner, "add", "-A");
  sh(f.owner, "commit", "-q", "-m", `base ${++n}`);
  return sh(f.owner, "rev-parse", "main");
}

describe("fetch and sync with kept changes", () => {
  test("merges the base in, moves the recorded base, and the open pull request still fast-forwards", async () => {
    const { c, tip } = await keptCopy("own.md");
    // Pushed before: a pull request is open on polvo/merge-pr.
    await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/merge-pr" });
    const pushedBefore = sh(f.remote, "rev-parse", "refs/heads/polvo/merge-pr");
    // The base gains other work, CI configuration included.
    baseWork("other.md", "other\n");
    const next = baseWork(".github/workflows/ci.yml", "on: push\n");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });

    const res = await f.ws.syncToBase(c, "main", { author: OWNER });
    expect(res).toEqual({
      status: "synced",
      baseSha: next,
      tipSha: expect.any(String),
      merged: true,
    });
    const sha = (res as { tipSha: string }).tipSha;
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(sha);
    expect(sh(c.mirrorPath, "rev-list", "--parents", "-n", "1", sha).split(" ").slice(1)).toEqual([
      tip,
      next,
    ]);
    expect(sh(c.mirrorPath, "log", "-1", "--format=%an <%ae>|%cn <%ce>|%s", sha)).toBe(
      "Owner <owner@example.com>|Owner <owner@example.com>|Merge branch 'main'",
    );
    // The copy's files and HEAD are the merge.
    expect(readFileSync(path.join(c.checkoutPath, "own.md"), "utf8")).toBe("own.md\n");
    expect(readFileSync(path.join(c.checkoutPath, "other.md"), "utf8")).toBe("other\n");
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(sha);

    // Against the new base, only the chat's own change shows.
    const after = { ...c, baseSha: next };
    expect(await f.ws.status(after)).toMatchObject({ clean: true, tipSha: sha, baseSha: next });
    expect((await f.ws.branchChanges(after)).files).toEqual(["own.md"]);
    expect(await f.ws.behind({ mirrorPath: c.mirrorPath, baseBranch: "main", baseSha: next })).toBe(
      0,
    );
    // Against the old base the CI guard would see the base's workflow change: why the base must move.
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/merge-pr" }),
    ).rejects.toMatchObject({ code: "ci" });

    // The pull request's branch is kept, and the next push is a plain fast-forward (never forced).
    expect(await f.ws.remoteBranchOf(after)).toBe("polvo/merge-pr");
    expect(
      await f.ws.push(after, {
        remoteUrl: f.remote,
        baseBranch: "main",
        remoteBranch: "polvo/merge-pr",
      }),
    ).toEqual({ sha, remoteBranch: "polvo/merge-pr" });
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/merge-pr")).toBe(sha);
    sh(f.remote, "merge-base", "--is-ancestor", pushedBefore, sha);

    // Synced again: current. A caller that missed the new base only gets it recorded.
    expect(await f.ws.syncToBase(after, "main", { author: OWNER })).toEqual({
      status: "current",
      baseSha: next,
    });
    expect(await f.ws.syncToBase(c, "main", { author: OWNER })).toEqual({
      status: "synced",
      baseSha: next,
      tipSha: sha,
    });
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(sha);
  });

  test("a merge that would conflict changes nothing, on disk or in refs", async () => {
    const { c, tip } = await keptCopy("README.md", "mine\n");
    baseWork("README.md", "theirs\n");
    baseWork("also.md", "also\n");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    const head = sh(c.checkoutPath, "rev-parse", "HEAD");
    const refs = sh(c.mirrorPath, "for-each-ref", "--format=%(refname) %(objectname)");

    expect(await f.ws.syncToBase(c, "main", { author: OWNER })).toEqual({
      status: "conflicts",
      baseSha: c.baseSha,
      conflicts: ["README.md"],
    });
    expect(sh(c.mirrorPath, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(refs);
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(path.join(c.checkoutPath, "README.md"), "utf8")).toBe("mine\n");
    expect(await f.ws.status(c)).toMatchObject({ clean: true, tipSha: tip, appCommits: 1 });
    expect(await f.ws.pendingMerge(c)).toBeNull();
  });

  test("kept changes with unsaved edits: unsaved first, nothing moves", async () => {
    const { c, tip } = await keptCopy("dirty-kept.md");
    baseWork("dirty-base.md", "x\n");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    writeFileSync(path.join(c.checkoutPath, "draft.md"), "draft\n");
    expect(await f.ws.syncToBase(c, "main", { author: OWNER })).toEqual({
      status: "unsaved",
      baseSha: c.baseSha,
    });
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
  });

  test("kept changes and a base that did not move: current", async () => {
    await f.ws.updateBase({ mirrorPath: (await newCheckout(f)).mirrorPath });
    const { c, tip } = await keptCopy("still.md");
    expect(await f.ws.syncToBase(c, "main", { author: OWNER })).toEqual({
      status: "current",
      baseSha: c.baseSha,
    });
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
  });

  // Last: it rewrites the owner's main.
  test("kept changes and a rewritten base: diverged, nothing moves", async () => {
    const { c, tip } = await keptCopy("rewritten.md");
    sh(f.owner, "commit", "-q", "--amend", "-m", "rewritten");
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    expect(await f.ws.syncToBase(c, "main", { author: OWNER })).toEqual({
      status: "diverged",
      baseSha: c.baseSha,
    });
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(tip);
  });
});
