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
});
