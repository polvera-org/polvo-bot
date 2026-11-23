// github-autofix design §2.2: a checked fix lands on a pull request's own branch only as ONE commit
// on top of the head it was made on, while that branch is still there, and never forced.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { makeFixture, newCheckout, OWNER, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

const tipOf = (branch: string) => sh(f.remote, "rev-parse", `refs/heads/${branch}`);
const has = (branch: string) => {
  try {
    tipOf(branch);
    return true;
  } catch {
    return false;
  }
};

/** A checkout of main with `commits` commits, and `branch` on the remote at main's tip. */
async function landing(branch: string, commits = 1) {
  const c = await newCheckout(f);
  sh(f.remote, "update-ref", `refs/heads/${branch}`, c.baseSha);
  let tip = "";
  for (let i = 0; i < commits; i++) {
    writeFileSync(path.join(c.checkoutPath, `${branch.replace("/", "-")}-${i}.md`), `${i}\n`);
    tip = (await f.ws.commit(c, { message: `fix ${i}`, author: OWNER })).sha!;
  }
  return { c, tip };
}

describe("push onto a head (landing)", () => {
  test("refuses two commits on top of the head; the remote branch stays", async () => {
    const { c } = await landing("polvo/two", 2);
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/two", onto: c.baseSha }),
    ).rejects.toMatchObject({ code: "refused" });
    expect(tipOf("polvo/two")).toBe(c.baseSha);
  });

  test("refuses a commit that is not on the expected head", async () => {
    const { c } = await landing("polvo/other");
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/other", onto: "1".repeat(40) }),
    ).rejects.toMatchObject({ code: "refused" });
    expect(tipOf("polvo/other")).toBe(c.baseSha);
  });

  test("refuses when the remote branch moved; nothing is forced", async () => {
    const { c } = await landing("polvo/moved");
    // Someone else's commit on the branch: a plain push would be refused as not a fast-forward,
    // and the lease refuses it before that.
    const other = await newCheckout(f);
    writeFileSync(path.join(other.checkoutPath, "theirs.md"), "theirs\n");
    const theirs = (await f.ws.commit(other, { message: "theirs", author: OWNER })).sha!;
    await f.ws.push(other, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/theirs" });
    sh(f.remote, "update-ref", "refs/heads/polvo/moved", theirs);
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/moved", onto: c.baseSha }),
    ).rejects.toMatchObject({ code: "stale" });
    expect(tipOf("polvo/moved")).toBe(theirs);
  });

  test("never creates the branch, and never lands on the base branch or a name outside agent/* and polvo/*", async () => {
    const { c } = await landing("polvo/exists");
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/missing", onto: c.baseSha }),
    ).rejects.toMatchObject({ code: "stale" });
    expect(has("polvo/missing")).toBe(false);
    for (const remoteBranch of ["main", "feature-1", "release"])
      await expect(
        f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch, onto: c.baseSha }),
      ).rejects.toMatchObject({ code: "refused" });
    expect(tipOf("main")).toBe(c.baseSha);
  });

  test("lands one commit on the head as a fast-forward", async () => {
    const { c, tip } = await landing("polvo/own");
    const out = await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/own", onto: c.baseSha });
    expect(out).toEqual({ sha: tip, remoteBranch: "polvo/own" });
    expect(tipOf("polvo/own")).toBe(tip);
    expect(sh(f.remote, "rev-parse", `${tip}^`)).toBe(c.baseSha);
    expect(sh(f.remote, "rev-list", "--count", `${c.baseSha}..${tip}`)).toBe("1");
    // agent/* works the same.
    const { c: a, tip: aTip } = await landing("agent/own-work");
    await f.ws.push(a, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "agent/own-work", onto: a.baseSha });
    expect(tipOf("agent/own-work")).toBe(aTip);
  });

  test("anyBranch lands on any name but the base branch, and only with onto", async () => {
    const { c, tip } = await landing("feature-x");
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "feature-x", anyBranch: true }),
    ).rejects.toMatchObject({ code: "config" });
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "main", onto: c.baseSha, anyBranch: true }),
    ).rejects.toMatchObject({ code: "refused" });
    const out = await f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "feature-x", onto: c.baseSha, anyBranch: true });
    expect(out).toEqual({ sha: tip, remoteBranch: "feature-x" });
    expect(tipOf("feature-x")).toBe(tip);
  });
});
