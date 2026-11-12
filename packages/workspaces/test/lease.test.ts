// The run's lease (orchestration design 2.1, 7.1): an action that passes the holding run's lease
// runs during the run; leased actions never overlap; the end of a run waits for them.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { CheckoutLocks } from "../src/index.js";
import { OWNER, makeFixture, newCheckout, sh, type Fixture } from "./helpers.js";

const tick = () => new Promise((r) => setTimeout(r, 5));

/** A promise and its resolver: a leased action the test finishes by hand. */
function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

describe("CheckoutLocks with a lease", () => {
  test("the holder's lease runs during the run; no lease or another lease is busy", async () => {
    const l = new CheckoutLocks();
    const lease = await l.acquireRun("c");
    const other = await l.acquireRun("d");
    expect(await l.action("c", () => Promise.resolve(1), { lease })).toBe(1);
    await expect(l.action("c", () => Promise.resolve(2))).rejects.toMatchObject({ code: "busy" });
    await expect(l.action("c", () => Promise.resolve(3), { lease: other })).rejects.toMatchObject({
      code: "busy",
    });
    await expect(
      l.action("c", () => Promise.resolve(4), { lease: () => {} }),
    ).rejects.toMatchObject({
      code: "busy",
    });
    lease();
    other();
    await expect(l.action("c", () => Promise.resolve(5), { lease })).rejects.toMatchObject({
      code: "busy",
    });
    await tick();
    expect(l.isRunning("c")).toBe(false);
    expect(await l.action("c", () => Promise.resolve(6))).toBe(6);
  });

  test("revoke: no leased action starts once the run is ending, though the checkout stays held (review m1)", async () => {
    const l = new CheckoutLocks();
    const lease = await l.acquireRun("c");
    const g = gate();
    const inFlight = l.action("c", () => g.p.then(() => "merged"), { lease });
    await tick(); // past its holder check, inside the action
    // Queued behind the one in flight: it re-checks the holder when its turn comes.
    const queued = l.action("c", () => Promise.resolve("late"), { lease });
    l.revoke("c", lease);
    await expect(l.action("c", () => Promise.resolve("new"), { lease })).rejects.toMatchObject({
      code: "busy",
    });
    // The checkout is still the run's: no plain action either.
    await expect(l.action("c", () => Promise.resolve("plain"))).rejects.toMatchObject({
      code: "busy",
    });
    let settled = false;
    const s = l.settle("c").then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);
    g.open();
    expect(await inFlight).toBe("merged");
    await expect(queued).rejects.toMatchObject({ code: "busy" });
    await s;
    // Revoking another lease, or twice, changes nothing; the lease still frees the checkout.
    l.revoke("c", () => {});
    l.revoke("c", lease);
    lease();
    await tick();
    expect(l.isRunning("c")).toBe(false);
  });

  test("two leased actions of one run do not overlap", async () => {
    const l = new CheckoutLocks();
    const lease = await l.acquireRun("c");
    const log: string[] = [];
    const g = gate();
    const a = l.action(
      "c",
      async () => {
        log.push("a start");
        await g.p;
        log.push("a end");
      },
      { lease },
    );
    const b = l.action(
      "c",
      () => {
        log.push("b start");
        return Promise.resolve();
      },
      { lease },
    );
    await tick();
    expect(log).toEqual(["a start"]);
    g.open();
    await Promise.all([a, b]);
    expect(log).toEqual(["a start", "a end", "b start"]);
    lease();
  });

  test("the lease releases the checkout only after the leased action in flight; one queued behind it is busy", async () => {
    const l = new CheckoutLocks();
    const lease = await l.acquireRun("c");
    const g = gate();
    let done = false;
    const inFlight = l.action(
      "c",
      async () => {
        await g.p;
        done = true;
        return "merged";
      },
      { lease },
    );
    const queued = l.action("c", () => Promise.resolve("late"), { lease });
    await tick();
    lease();
    // The holder is cleared at once: no new leased action starts.
    await expect(l.action("c", () => Promise.resolve(0), { lease })).rejects.toMatchObject({
      code: "busy",
    });
    // The checkout is still held: no session action gets in, the next run waits.
    expect(l.isRunning("c")).toBe(true);
    await expect(l.action("c", () => Promise.resolve(0))).rejects.toMatchObject({ code: "busy" });
    let nextRun = false;
    const next = l.acquireRun("c").then((r) => {
      nextRun = true;
      expect(done).toBe(true);
      return r;
    });
    await tick();
    expect(nextRun).toBe(false);
    g.open();
    expect(await inFlight).toBe("merged");
    await expect(queued).rejects.toMatchObject({ code: "busy" });
    const r2 = await next;
    expect(nextRun).toBe(true);
    r2();
    await tick();
    expect(l.isRunning("c")).toBe(false);
  });

  test("settle waits for the leased actions of a key", async () => {
    const l = new CheckoutLocks();
    const lease = await l.acquireRun("c");
    await l.settle("c");
    const g = gate();
    const a = l.action("c", () => g.p, { lease });
    let settled = false;
    const s = l.settle("c").then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);
    g.open();
    await a;
    await s;
    expect(settled).toBe(true);
    lease();
  });
});

describe("workspaces with a lease", () => {
  let f: Fixture;
  beforeAll(() => {
    f = makeFixture();
  });
  afterAll(() => f.cleanup());

  test("commit with the run's lease works during the run, and stops working after", async () => {
    const c = await newCheckout(f);
    const lease = await f.ws.acquireRun(c.checkoutPath);
    writeFileSync(path.join(c.checkoutPath, "a.txt"), "a\n");
    await expect(f.ws.commit(c, { message: "x", author: OWNER })).rejects.toMatchObject({
      code: "busy",
    });
    const r = await f.ws.commit(c, { message: "leased", author: OWNER }, { lease });
    expect(r.sha).toBeTruthy();
    expect(r.checkoutSynced).toBe(true);
    lease();
    writeFileSync(path.join(c.checkoutPath, "b.txt"), "b\n");
    await expect(
      f.ws.commit(c, { message: "late", author: OWNER }, { lease }),
    ).rejects.toMatchObject({ code: "busy" });
  });

  test("foldAgentCommits waits for a leased action in flight", async () => {
    const c = await newCheckout(f);
    const lease = await f.ws.acquireRun(c.checkoutPath);
    const order: string[] = [];
    // A leased commit (a snapshot and several git calls) holds the leased mutex. Without the
    // settle the fold, a few quick plumbing calls, would finish first.
    writeFileSync(path.join(c.checkoutPath, "host.txt"), "host\n");
    const commit = f.ws.commit(c, { message: "host", author: OWNER }, { lease }).then((r) => {
      order.push("commit");
      return r;
    });
    const fold = f.ws.foldAgentCommits(c).then((r) => {
      order.push("fold");
      return r;
    });
    const [, folded] = await Promise.all([commit, fold]);
    expect(order).toEqual(["commit", "fold"]);
    expect(folded.folded).toBe(false);
    expect(sh(c.checkoutPath, "rev-parse", "HEAD")).toBe(
      sh(c.mirrorPath, "rev-parse", `refs/heads/${c.branch}`),
    );
    lease();
  });
});
