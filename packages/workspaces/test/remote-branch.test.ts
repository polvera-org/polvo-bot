// Office plan, decision 13: the local branch stays agent/<slug> (confinement unchanged) while the
// push lands on a readable polvo/<slug> name, remembered so the next push updates the same PR.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { makeFixture, newCheckout, OWNER, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

const heads = () => sh(f.remote, "for-each-ref", "--format=%(refname:short)", "refs/heads");

describe("push with a remote branch name", () => {
  test("lands on the polvo/* name, records it, and the next push updates it", async () => {
    const c = await newCheckout(f);
    expect(await f.ws.remoteBranchOf(c)).toBeNull();
    writeFileSync(path.join(c.checkoutPath, "a.md"), "one\n");
    const one = await f.ws.commit(c, { message: "docs: add a", author: OWNER });
    const pushed = await f.ws.push(c, {
      remoteUrl: f.remote,
      baseBranch: "main",
      remoteBranch: "polvo/add-a",
    });
    expect(pushed).toEqual({ sha: one.sha, remoteBranch: "polvo/add-a" });
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/add-a")).toBe(one.sha);
    expect(heads()).not.toContain(c.branch);
    expect(await f.ws.remoteBranchOf(c)).toBe("polvo/add-a");

    writeFileSync(path.join(c.checkoutPath, "a.md"), "two\n");
    const two = await f.ws.commit(c, { message: "docs: change a", author: OWNER });
    await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/add-a" });
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/add-a")).toBe(two.sha);
  });

  test("a name taken by other work is refused, never forced", async () => {
    const other = await newCheckout(f);
    writeFileSync(path.join(other.checkoutPath, "b.md"), "theirs\n");
    await f.ws.commit(other, { message: "docs: theirs", author: OWNER });
    await f.ws.push(other, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/taken" });

    const c = await newCheckout(f);
    writeFileSync(path.join(c.checkoutPath, "b.md"), "mine\n");
    await f.ws.commit(c, { message: "docs: mine", author: OWNER });
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/taken" }),
    ).rejects.toThrow();
    expect(await f.ws.remoteBranchOf(c)).toBeNull();
    // The engine looks names up first and picks a free one.
    expect(
      await f.ws.remoteHead({ mirrorPath: c.mirrorPath, remoteUrl: f.remote, branch: "polvo/taken" }),
    ).not.toBeNull();
    expect(
      await f.ws.remoteHead({ mirrorPath: c.mirrorPath, remoteUrl: f.remote, branch: "polvo/taken-2" }),
    ).toBeNull();
  });

  test("createOnly never lands on a branch that exists, even one ours fast-forwards (m1)", async () => {
    // Someone made polvo/race at the base commit: an ancestor of ours, so a plain push would
    // fast-forward it.
    const base = sh(f.remote, "rev-parse", "refs/heads/main");
    sh(f.remote, "update-ref", "refs/heads/polvo/race", base);
    const c = await newCheckout(f);
    writeFileSync(path.join(c.checkoutPath, "r.md"), "mine\n");
    const mine = await f.ws.commit(c, { message: "docs: race", author: OWNER });
    await expect(
      f.ws.push(c, {
        remoteUrl: f.remote,
        baseBranch: "main",
        remoteBranch: "polvo/race",
        createOnly: true,
      }),
    ).rejects.toMatchObject({ code: "stale" });
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/race")).toBe(base);
    expect(await f.ws.remoteBranchOf(c)).toBeNull();

    // A free name is created.
    const pushed = await f.ws.push(c, {
      remoteUrl: f.remote,
      baseBranch: "main",
      remoteBranch: "polvo/race-2",
      createOnly: true,
    });
    expect(pushed.remoteBranch).toBe("polvo/race-2");
    expect(sh(f.remote, "rev-parse", "refs/heads/polvo/race-2")).toBe(mine.sha);
  });

  test("a remote branch that moved past ours is `diverged`, never forced (#224)", async () => {
    const c = await newCheckout(f);
    writeFileSync(path.join(c.checkoutPath, "d.md"), "one\n");
    const { sha: one } = await f.ws.commit(c, { message: "docs: d", author: OWNER });
    await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main" });
    // Commits land on the branch on the remote (a review loop's fix) that ours never had.
    const theirs = sh(f.remote, "commit-tree", `${one!}^{tree}`, "-p", one!, "-m", "fix: theirs");
    sh(f.remote, "update-ref", `refs/heads/${c.branch}`, theirs);

    // Ours is behind it: pushing the same commit again is refused as not a fast-forward.
    await expect(f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main" })).rejects.toMatchObject({
      code: "diverged",
      message: expect.stringContaining(c.branch),
    });
    // Ours gained a commit of its own: refused the same way.
    writeFileSync(path.join(c.checkoutPath, "d.md"), "two\n");
    await f.ws.commit(c, { message: "docs: d again", author: OWNER });
    await expect(f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main" })).rejects.toMatchObject({
      code: "diverged",
    });
    expect(sh(f.remote, "rev-parse", `refs/heads/${c.branch}`)).toBe(theirs);
  });

  test("refuses a remote name outside agent/* and polvo/*, and the base branch", async () => {
    const c = await newCheckout(f);
    writeFileSync(path.join(c.checkoutPath, "c.md"), "c\n");
    await f.ws.commit(c, { message: "docs: c", author: OWNER });
    for (const remoteBranch of ["main", "release", "polvo/../main", "refs/heads/main"])
      await expect(
        f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch }),
      ).rejects.toMatchObject({ code: "refused" });
    expect(heads()).not.toContain("release");
  });
});
