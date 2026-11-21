// PR proposals (design 2.5, 5): the CI guard of a push diffs against the pull request's real base,
// so a stacked child's push cannot carry the lead's CI changes out unchecked; a push may be pinned
// to the commit the owner approved; and `rangeStat` measures a branch against any base.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { CheckoutRef } from "../src/index.js";
import { OWNER, makeFixture, newCheckout, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

const write = (root: string, rel: string, body: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), body);
};
let k = 0;
/** A child copy cut from the tip of `lead`'s branch (a stacked child). */
async function childOf(lead: CheckoutRef): Promise<CheckoutRef> {
  const n = ++k;
  const r = await f.ws.createCheckout({
    mirrorPath: lead.mirrorPath,
    checkoutPath: path.join(f.data, "checkouts", "space1", `stacked${n}`),
    baseBranch: "main",
    slug: `stacked-${n}`,
    runAs: null,
    from: { branch: lead.branch },
  });
  return { ...lead, checkoutPath: r.checkoutPath, branch: r.branch, baseSha: r.baseSha };
}
async function save(c: CheckoutRef, message = "work"): Promise<string> {
  return (await f.ws.commit(c, { message, author: OWNER })).sha!;
}

describe("the CI guard against the real base", () => {
  test("a stacked child's push into the folder base is refused for the lead's CI change", async () => {
    const lead = await newCheckout(f);
    write(lead.checkoutPath, ".github/workflows/ci.yml", "on: push\n");
    const leadTip = await save(lead, "ci: lead's workflow");
    const child = await childOf(lead);
    write(child.checkoutPath, "child.md", "child work\n");
    const tip = await save(child, "docs: child");

    // Measured from the child's own base (the lead's tip), the CI change is invisible: the old hole.
    const own = await f.ws.rangeStat({ mirrorPath: child.mirrorPath, base: leadTip, tip });
    expect(own.stat.paths).toEqual(["child.md"]);
    // Against the folder's base branch it is there, and the push into it is refused.
    const real = await f.ws.rangeStat({ mirrorPath: child.mirrorPath, base: "main", tip: child.branch });
    expect(real.tipSha).toBe(tip);
    expect(real.stat.paths).toEqual([".github/workflows/ci.yml", "child.md"]);
    expect(real.baseSha).toBe(sh(f.remote, "rev-parse", "refs/heads/main"));
    await expect(
      f.ws.push(child, {
        remoteUrl: f.remote,
        baseBranch: "main",
        remoteBranch: "polvo/stacked-into-main",
        guardBase: "main",
      }),
    ).rejects.toMatchObject({ code: "ci" });
    // Stacked on the lead's pinned tip it carries only its own change, and goes out.
    const pushed = await f.ws.push(child, {
      remoteUrl: f.remote,
      baseBranch: "polvo/lead",
      remoteBranch: "polvo/stacked-on-lead",
      guardBase: leadTip,
    });
    expect(pushed.sha).toBe(tip);
  });

  test("a CI change of the branch itself is refused whatever the base", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, ".gitlab-ci.yml", "stages: []\n");
    await save(c, "ci: mine");
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/mine", guardBase: "main" }),
    ).rejects.toMatchObject({ code: "ci" });
  });

  test("a base the mirror does not have is refused (base)", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "x.md", "x\n");
    await save(c, "docs: x");
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/x", guardBase: "nope" }),
    ).rejects.toMatchObject({ code: "base" });
    await expect(
      f.ws.rangeStat({ mirrorPath: c.mirrorPath, base: "nope", tip: c.branch }),
    ).rejects.toMatchObject({ code: "base" });
  });
});

describe("a push pinned to the approved commit", () => {
  test("pushes that commit, and refuses once the branch moved", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "p.md", "one\n");
    const one = await save(c, "docs: one");
    write(c.checkoutPath, "p.md", "two\n");
    await save(c, "docs: two");
    await expect(
      f.ws.push(c, { remoteUrl: f.remote, baseBranch: "main", remoteBranch: "polvo/pinned", expectSha: one }),
    ).rejects.toMatchObject({ code: "refused" });
    expect(sh(f.remote, "for-each-ref", "--format=%(refname:short)", "refs/heads/polvo/pinned")).toBe("");
  });
});

describe("rangeStat", () => {
  test("counts files and lines from the merge base, and finds new links", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "a.txt", "1\n2\n3\n");
    write(c.checkoutPath, "package.json", '{"scripts":{"test":"echo"}}\n');
    await save(c, "feat: a");
    const r = await f.ws.rangeStat({ mirrorPath: c.mirrorPath, base: "main", tip: c.branch });
    expect(r.stat).toMatchObject({
      files: 2,
      additions: 4,
      deletions: 0,
      paths: ["a.txt", "package.json"],
      packageScriptsChanged: true,
      symlinks: [],
    });
    await expect(
      f.ws.rangeStat({ mirrorPath: c.mirrorPath, base: "main", tip: "main" }),
    ).rejects.toMatchObject({ code: "refused" });
  });
});
