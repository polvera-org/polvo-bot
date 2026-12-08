// The work watcher's git reads (agent-computer design 8.4): the checkout's upstream name is only a
// hint (a bad one reads as none), commits GitHub does not have are counted in the mirror, and a
// pull request's head is checked against the chat's adopted history.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { makeFixture, newCheckout, OWNER, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

describe("work watcher reads", () => {
  test("the upstream hint: polvo/<slug> once configured, the agent's own name, none when bad", async () => {
    const c = await newCheckout(f);
    expect(await f.ws.upstreamOf(c)).toBeNull();
    await f.ws.configureRemote(c, { remoteUrl: "https://github.com/acme/app.git" });
    expect(await f.ws.upstreamOf(c)).toBe(`polvo/${c.branch.slice("agent/".length)}`);
    sh(c.checkoutPath, "config", "--replace-all", `branch.${c.branch}.merge`, "refs/heads/feature/x");
    expect(await f.ws.upstreamOf(c)).toBe("feature/x");
    sh(c.checkoutPath, "config", "--replace-all", `branch.${c.branch}.merge`, "refs/heads/-bad..name");
    expect(await f.ws.upstreamOf(c)).toBeNull();
    sh(c.checkoutPath, "config", "--replace-all", `branch.${c.branch}.merge`, "not-a-ref");
    expect(await f.ws.upstreamOf(c)).toBeNull();
  });

  test("commits ahead and history, as the mirror knows them", async () => {
    const c = await newCheckout(f);
    writeFileSync(path.join(c.checkoutPath, "w.md"), "one\n");
    const one = await f.ws.commit(c, { message: "docs: one", author: OWNER });
    writeFileSync(path.join(c.checkoutPath, "w.md"), "two\n");
    const two = await f.ws.commit(c, { message: "docs: two", author: OWNER });
    const m = c.mirrorPath;
    expect(await f.ws.aheadOf({ mirrorPath: m, tip: two.sha!, remoteSha: one.sha! })).toBe(1);
    expect(await f.ws.aheadOf({ mirrorPath: m, tip: two.sha!, remoteSha: c.baseSha })).toBe(2);
    expect(await f.ws.aheadOf({ mirrorPath: m, tip: two.sha!, remoteSha: two.sha! })).toBe(0);
    // GitHub has a commit the host never adopted: unknown, not a guess.
    expect(await f.ws.aheadOf({ mirrorPath: m, tip: two.sha!, remoteSha: "e".repeat(40) })).toBeNull();
    expect(await f.ws.aheadOf({ mirrorPath: m, tip: "--all", remoteSha: one.sha! })).toBeNull();

    expect(await f.ws.inHistory({ mirrorPath: m, sha: one.sha!, tip: two.sha! })).toBe(true);
    expect(await f.ws.inHistory({ mirrorPath: m, sha: two.sha!, tip: two.sha! })).toBe(true);
    expect(await f.ws.inHistory({ mirrorPath: m, sha: two.sha!, tip: one.sha! })).toBe(false);
    expect(await f.ws.inHistory({ mirrorPath: m, sha: "e".repeat(40), tip: two.sha! })).toBe(false);
  });

  test("commits ahead leave out what the base has: a stale upstream on a branch equal to the base counts none (#222)", async () => {
    // An earlier pull request's head, squash-merged into the base since: the base never had it.
    const c = await newCheckout(f);
    writeFileSync(path.join(c.checkoutPath, "old.md"), "old\n");
    const stale = await f.ws.commit(c, { message: "docs: old", author: OWNER });
    for (const n of [1, 2, 3]) {
      writeFileSync(path.join(f.owner, `BASE${n}.md`), `${n}\n`);
      sh(f.owner, "add", "-A");
      sh(f.owner, "commit", "-q", "-m", `base ${n}`);
    }
    await f.ws.updateBase({ mirrorPath: c.mirrorPath });
    const m = c.mirrorPath;
    const base = sh(m, "rev-parse", "main");

    // The chat's branch is the base now; the checkout still tracks the old head.
    const level = { mirrorPath: m, tip: base, remoteSha: stale.sha!, baseSha: c.baseSha };
    expect(await f.ws.aheadOf({ ...level, baseBranch: "main" })).toBe(0);
    // A base the mirror does not know adds nothing, and a bad name is never handed to git.
    expect(await f.ws.aheadOf({ ...level, baseBranch: "gone" })).toBe(3);
    expect(await f.ws.aheadOf({ ...level, baseBranch: "--all" })).toBe(3);
    // The base the checkout was last synced to counts as the base too.
    expect(await f.ws.aheadOf({ ...level, baseSha: base })).toBe(0);

    // A real commit on top of the base still counts, against a stale upstream or none.
    const fresh = await newCheckout(f);
    expect(fresh.baseSha).toBe(base);
    writeFileSync(path.join(fresh.checkoutPath, "new.md"), "new\n");
    const mine = await f.ws.commit(fresh, { message: "docs: new", author: OWNER });
    const real = { mirrorPath: m, tip: mine.sha!, baseSha: fresh.baseSha, baseBranch: "main" };
    expect(await f.ws.aheadOf({ ...real, remoteSha: stale.sha! })).toBe(1);
    expect(await f.ws.aheadOf({ ...real, remoteSha: fresh.baseSha })).toBe(1);
    expect(await f.ws.aheadOf({ ...real, remoteSha: mine.sha! })).toBe(0);
  });
});
