// Commits that landed on a pushed branch's remote copy (a fix merged into it, or one Polvo landed):
// `syncToRemote` brings them into the local branch, so the next push is a fast-forward and not a
// refused one (github-autofix design 2.2). Conflicts and unsaved changes change nothing.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { CheckoutRef } from "../src/index.js";
import { makeFixture, newCheckout, OWNER, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
const clones: string[] = [];
afterAll(() => {
  f.cleanup();
  for (const d of clones) rmSync(d, { recursive: true, force: true });
});

let n = 0;

/** A copy with one committed change to `file`, pushed to `polvo/<name>`. */
async function pushedCopy(file: string): Promise<{ c: CheckoutRef; tip: string; branch: string }> {
  const c = await newCheckout(f);
  writeFileSync(path.join(c.checkoutPath, file), `${file}\n`);
  const tip = (await f.ws.commit(c, { message: `change ${file}`, author: OWNER })).sha!;
  const branch = `polvo/remote-${++n}`;
  await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch });
  return { c, tip, branch };
}

/** A commit lands on the remote branch from elsewhere (GitHub merging a fix into it). */
function landOnRemote(branch: string, file: string, body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "land-"));
  clones.push(dir);
  sh(dir, "clone", "-q", "-b", branch, f.remote, "w");
  const w = path.join(dir, "w");
  writeFileSync(path.join(w, file), body);
  sh(w, "add", "-A");
  sh(w, "-c", "user.name=Fixer", "-c", "user.email=fixer@example.com", "commit", "-q", "-m", `land ${file}`);
  sh(w, "push", "-q", "origin", branch);
  return sh(w, "rev-parse", "HEAD");
}

describe("sync with the remote branch", () => {
  test("fast-forwards to what landed, and the next push goes out", async () => {
    const { c, branch } = await pushedCopy("own.md");
    const landed = landOnRemote(branch, "fix.md", "fixed\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "synced",
      tipSha: landed,
      remoteSha: landed,
    });
    expect(readFileSync(path.join(c.checkoutPath, "fix.md"), "utf8")).toBe("fixed\n");
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(landed);
    // Its own refs are untouched by the fetch: only refs/polvo/remote/*.
    expect(sh(c.mirrorPath, "rev-parse", `refs/polvo/remote/${branch}`)).toBe(landed);
    writeFileSync(path.join(c.checkoutPath, "more.md"), "more\n");
    const next = (await f.ws.commit(c, { message: "more", author: OWNER })).sha!;
    await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch });
    expect(sh(f.remote, "rev-parse", `refs/heads/${branch}`)).toBe(next);
    // Nothing more on the remote: current.
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "current",
      tipSha: next,
      remoteSha: next,
    });
  });

  test("both moved: a merge commit, and the next push is a fast-forward", async () => {
    const { c, branch } = await pushedCopy("mine.md");
    const landed = landOnRemote(branch, "theirs.md", "theirs\n");
    writeFileSync(path.join(c.checkoutPath, "later.md"), "later\n");
    const local = (await f.ws.commit(c, { message: "later", author: OWNER })).sha!;
    // Without the sync, the push is refused: not a fast-forward.
    await expect(f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch })).rejects.toThrow();
    const res = await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER });
    expect(res).toEqual({ status: "synced", tipSha: expect.any(String), remoteSha: landed, merged: true });
    const sha = (res as { tipSha: string }).tipSha;
    expect(sh(c.mirrorPath, "rev-list", "--parents", "-n", "1", sha).split(" ").slice(1)).toEqual([local, landed]);
    expect(readFileSync(path.join(c.checkoutPath, "theirs.md"), "utf8")).toBe("theirs\n");
    expect(await f.ws.isClean(c)).toBe(true);
    await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: branch });
    expect(sh(f.remote, "rev-parse", `refs/heads/${branch}`)).toBe(sha);
  });

  test("a conflict, unsaved changes or a branch gone from the remote change nothing", async () => {
    const { c, tip, branch } = await pushedCopy("same.md");
    landOnRemote(branch, "same.md", "theirs\n");
    writeFileSync(path.join(c.checkoutPath, "same.md"), "mine again\n");
    const local = (await f.ws.commit(c, { message: "mine again", author: OWNER })).sha!;
    expect(local).not.toBe(tip);
    const res = await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER });
    expect(res).toMatchObject({ status: "conflicts", conflicts: ["same.md"] });
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(local);

    writeFileSync(path.join(c.checkoutPath, "draft.md"), "draft\n");
    expect(await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: branch, author: OWNER })).toEqual({
      status: "unsaved",
    });
    expect(
      await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: "polvo/never-pushed", author: OWNER }),
    ).toEqual({ status: "unsaved" });
  });

  test("a branch that is not on the remote is gone", async () => {
    const c = await newCheckout(f);
    expect(
      await f.ws.syncToRemote(c, { remoteUrl: f.remote, remoteBranch: "polvo/never-pushed", author: OWNER }),
    ).toEqual({ status: "gone" });
  });
});
