// Review N1, as the runner wires it: every run of a space is the same user, so a run with a
// harness credential in its environment never runs beside one working without asking. These
// engines run without isolation, so the gate never says yes here; the test claims the run working
// without asking through the guard the engine is given. The guard's own answers, both directions
// and two starts interleaved, are pinned in runs/autonomy.test.ts.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import type { RunEvent, UpstreamAuth } from "@polvo/kernel";

import { enginePaths } from "../../src/index.js";
import { AUTONOMY_YIELDS, createRunEnvGuard, credentialRefused } from "../../src/runs/autonomy.js";
import type { RunEnvGuard } from "../../src/runs/autonomy.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const GRANT = { modelProxy: { url: "http://127.0.0.1:4423", token: "polvo-run-not-a-real-token" } };
const ON = { on: true, reason: null };

/** A harness that lends its credential to the model proxy; `lends` says which calls succeed. */
function proxied(id: string, lends: (n: number) => boolean = () => true): FakeHarness {
  const h = createFakeHarness({ id, name: "Proxied" });
  let n = 0;
  h.withUpstreamAuth = <T>(fn: (auth: UpstreamAuth) => T | Promise<T>): Promise<T | null> => {
    n += 1;
    if (!lends(n)) return Promise.reject(new Error("no upstream credential stored"));
    return Promise.resolve(
      fn({
        baseUrl: "http://127.0.0.1:9",
        headers: { "x-api-key": "not-a-real-credential" },
        routes: ["POST /v1/messages"],
      }),
    );
  };
  return h;
}

const status = (events: RunEvent[]) => {
  const last = events.at(-1);
  return last?.type === "run.status" ? last : null;
};

describe.skipIf(!reachable)("a credential and work without asking, one space at a time", () => {
  let db: TestDb;
  let t: TestEngine;
  // Review N2: what the runner does with the guard, recorded. A sweep would be a real one here
  // (`swept`); without a run user (POLVO_ISOLATION=none) there must be none.
  const swept: number[] = [];
  const order: string[] = [];
  const inner = createRunEnvGuard({
    sweep: {
      stop: (uid) => {
        swept.push(uid);
        return Promise.resolve(true);
      },
      engineUid: process.getuid?.() ?? null,
      pool: { first: 1, last: 2 ** 31 - 1 },
    },
  });
  const guard: RunEnvGuard = {
    ...inner,
    enter: (spaceId, runId, runAs) => {
      order.push(`enter ${runId} ${runAs === null ? "no-user" : runAs.uid}`);
      return inner.enter(spaceId, runId, runAs);
    },
    claim: (spaceId, runId, req, gate) => {
      order.push(`claim ${runId}`);
      return inner.claim(spaceId, runId, req, gate);
    },
    release: (spaceId, runId) => {
      order.push(`release ${runId}`);
      inner.release(spaceId, runId);
    },
    sweepIdle: (spaceId, runAs) => {
      order.push(`sweepIdle ${spaceId}`);
      return inner.sweepIdle(spaceId, runAs);
    },
  };
  // No `withUpstreamAuth`: its credential would be in the run's environment, as with Cursor.
  const keyed = createFakeHarness({ id: "keyed", name: "Keyed" });
  const viaProxy = proxied("via-proxy");
  // The first lend (the resumed attempt) works, the second (the fresh-chat retry) fails.
  const flaky = proxied("flaky", (n) => n !== 3);
  /** The run working without asking, as the runner would have claimed it. */
  const AUTO = "00000000-0000-4000-8000-00000000a070";

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({
      space: await db.space(),
      harnesses: [keyed, viaProxy, flaky],
      runEnvGuard: guard,
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const send = async (threadId: string, text: string) => {
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    return { ...sent, outcome: await t.done(sent.runId) };
  };

  it("a run with a credential is refused while a run works without asking, then starts once it ends", async () => {
    expect(guard.claim(t.space.id, AUTO, GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    const agent = await t.agent({ harness: keyed.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    keyed.script(fakeScripts.reply("ok"));
    const refused = await send(ref.threadId, "go");
    expect(refused.outcome).toMatchObject({ state: "failed", endReason: "error" });
    const why = credentialRefused("Keyed");
    expect(why).toMatch(
      /^Not started: .*Send it again once the run working without asking ends\.$/,
    );
    expect(status(await t.events(refused.runId))).toMatchObject({ status: "failed", error: why });
    // Never fell back to starting it, and its run folder is gone.
    expect(keyed.calls.some((c) => c.req.runId === refused.runId)).toBe(false);
    const paths = enginePaths(t.dataDir, t.space.schemaName.slice("space_".length));
    expect(existsSync(paths.runDir(refused.runId))).toBe(false);

    guard.release(t.space.id, AUTO);
    const ok = await send(ref.threadId, "again");
    expect(ok.outcome).toMatchObject({ state: "succeeded" });
    expect(keyed.calls.some((c) => c.req.runId === ok.runId)).toBe(true);
  });

  it("a proxied run works beside a run working without asking", async () => {
    expect(guard.claim(t.space.id, AUTO, GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    try {
      const agent = await t.agent({ harness: viaProxy.id });
      const ref = await t.engine.threads.open(t.space, agent.id);
      viaProxy.script(fakeScripts.reply("ok"));
      const sent = await send(ref.threadId, "go");
      expect(sent.outcome).toMatchObject({ state: "succeeded" });
      const req = viaProxy.calls.find((c) => c.req.runId === sent.runId)!.req;
      expect(req.modelProxy?.token).toMatch(/^polvo-run-/);
    } finally {
      guard.release(t.space.id, AUTO);
    }
  });

  it("a run with a credential holds its space while it works, and lets go when it ends", async () => {
    const agent = await t.agent({ harness: keyed.id });
    keyed.script(fakeScripts.hang());
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Work.",
      origin: owner(t.ownerId),
    });
    await until(() => keyed.calls.some((c) => c.req.runId === started.runId), "the run to start");
    // A run that would work without asking now asks as usual, with why.
    expect(guard.claim(t.space.id, AUTO, GRANT, ON)).toEqual({
      ok: true,
      autonomy: { on: false, reason: AUTONOMY_YIELDS },
    });
    await t.engine.runs.stop(t.space, started.runId, { userId: t.ownerId });
    await t.done(started.runId);
    expect(guard.claim(t.space.id, AUTO, GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    guard.release(t.space.id, AUTO);
  });

  it("the fresh-chat retry is claimed again: without its grant it is refused, and the stored chat stays", async () => {
    const agent = await t.agent({ harness: flaky.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    flaky.script(fakeScripts.reply("It is 4."));
    await send(ref.threadId, "what is 2+2?");

    expect(guard.claim(t.space.id, AUTO, GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    try {
      // The resume (proxied, so allowed) fails before any output; the retry gets no grant.
      flaky.script([{ exit: { code: 1, signal: null, stderrTail: "chat not found" } }]);
      flaky.script(fakeScripts.reply("Sunny."));
      const sent = await send(ref.threadId, "and the weather?");
      expect(flaky.calls.filter((c) => c.req.runId === sent.runId).map((c) => c.mode)).toEqual([
        "resume",
      ]);
      expect(sent.outcome).toMatchObject({ state: "failed", endReason: "error" });
      expect(status(await t.events(sent.runId))).toMatchObject({
        error: credentialRefused("Proxied"),
      });
    } finally {
      guard.release(t.space.id, AUTO);
    }
  });

  it("a short ask (a summary) with a credential is not started; the plain summary is used", async () => {
    const agent = await t.agent({ harness: keyed.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    keyed.script(fakeScripts.reply("hi"));
    await send(ref.threadId, "hi");
    const before = keyed.calls.length;

    expect(guard.claim(t.space.id, AUTO, GRANT, ON)).toEqual({ ok: true, autonomy: ON });
    try {
      keyed.script(fakeScripts.summary("Not this one."));
      const result = await t.engine.threads.command(t.space, ref.threadId, {
        kind: "compact",
        by: { userId: t.ownerId },
      });
      expect(result).toMatchObject({ ok: true });
      expect(keyed.calls.length).toBe(before);
      expect(
        t.log.entries.some((e) =>
          /a short ask was not started: a run in this space works without asking/.test(e.msg),
        ),
      ).toBe(true);
    } finally {
      guard.release(t.space.id, AUTO);
    }
  });

  it("every run enters before it claims and releases after; without a run user nothing is swept (N2)", async () => {
    const agent = await t.agent({ harness: viaProxy.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    viaProxy.script(fakeScripts.reply("ok"));
    const sent = await send(ref.threadId, "go");
    expect(sent.outcome).toMatchObject({ state: "succeeded" });
    const mine = order.filter((l) => l.split(" ")[1] === sent.runId).map((l) => l.split(" ")[0]);
    expect(mine).toEqual(["enter", "claim", "release"]);
    expect(order).toContain(`enter ${sent.runId} no-user`);
    await t.engine.idle();
    await inner.settled(t.space.id);
    // Every run of this file has ended, in an engine with no run user: nothing was ever swept.
    expect(swept).toEqual([]);
    expect(await t.engine.runs.sweepSpaceUser(t.space)).toBe(false);
    expect(swept).toEqual([]);
  });

  it("openSpace sweeps the space's run user before any extension's recovery or task (N2)", async () => {
    t.engine.extend({
      name: "order-probe",
      recoverSpace: () => {
        order.push("extension recoverSpace");
        return Promise.resolve();
      },
    });
    order.length = 0;
    await t.engine.openSpace(t.space);
    expect(order[0]).toBe(`sweepIdle ${t.space.id}`);
    expect(order.indexOf("extension recoverSpace")).toBeGreaterThan(0);
  });
});
