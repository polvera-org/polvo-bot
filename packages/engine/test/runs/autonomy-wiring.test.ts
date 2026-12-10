// "Work without asking" as the runner wires it (workspace container design 9.3, W11; review
// M1, M2, m6): the agent's setting, read when the run starts, reaches the gate with the request the
// harness gets, and the chat says what the gate answered. These engines run without isolation, so
// the gate's answer is always no here, with the host's reason; that it says yes on a request with
// everything in place is pinned in runs/autonomy.test.ts (`decideRunAutonomy`).
import { createServer } from "node:net";
import type { Server } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, createFakeLauncher, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import type { RunEvent, RunRequest, UpstreamAuth } from "@polvo/kernel";
import { getRun, updateAgent } from "@polvo/db";
import { updateRows } from "@polvo/db/testing";

import { autonomyUnsupported } from "../../src/index.js";
import type { EngineConfig } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** The test engines' host answer: they run with POLVO_ISOLATION=none. */
const HOST_NO =
  "Asks as usual: This server runs agents without isolation (POLVO_ISOLATION=none), so they always ask.";

/** A harness that can work without asking and lends an upstream credential to the model proxy. */
function autonomous(id: string, lend: "ok" | "throws" = "ok"): FakeHarness {
  const h = createFakeHarness({ id, capabilities: { autonomy: true } });
  h.withUpstreamAuth = <T>(fn: (auth: UpstreamAuth) => T | Promise<T>): Promise<T | null> => {
    if (lend === "throws") return Promise.reject(new Error("no upstream credential stored"));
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

const autonomyNotices = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === "notice" && e.code === "autonomy" ? [e.message] : []));

describe.skipIf(!reachable)("work without asking, as the runner wires it", () => {
  let db: TestDb;
  const engines: TestEngine[] = [];
  let taken: Server | null = null;

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    for (const t of engines) await t.dispose();
    await new Promise<void>((r) => (taken ? taken.close(() => r()) : r()));
    await db?.cleanup();
  });

  async function boot(harness: FakeHarness, config: Partial<EngineConfig> = {}) {
    const t = await startEngine({ space: await db.space(), harnesses: [harness], config });
    engines.push(t);
    return t;
  }

  /** One run of an agent with the setting on; the request its harness got, and its notices. */
  async function runOnce(t: TestEngine, harness: FakeHarness) {
    const agent = await t.agent({ harness: harness.id, autonomy: true });
    harness.script(fakeScripts.reply("ok"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Fix it.",
      origin: owner(t.ownerId),
    });
    await t.done(started.runId);
    const req: RunRequest = harness.calls.find((c) => c.req.runId === started.runId)!.req;
    return { req, notices: autonomyNotices(await t.events(started.runId)) };
  }

  // m6: the agent's row reaches the gate, and the chat says the gate's answer only when asked.
  it("the agent's setting reaches the gate: off says nothing, on says why not", async () => {
    const h = autonomous("auto-setting");
    const t = await boot(h);
    for (const [autonomy, want] of [
      [false, []],
      [true, [HOST_NO]],
    ] as const) {
      const agent = await t.agent({ harness: h.id, autonomy });
      h.script(fakeScripts.reply("ok"));
      const started = await t.engine.runs.start(t.space, {
        agentId: agent.id,
        prompt: "Fix it.",
        origin: owner(t.ownerId),
      });
      await t.done(started.runId);
      const req = h.calls.find((c) => c.req.runId === started.runId)!.req;
      expect(req.autonomy).toBeUndefined();
      // Development has no run user: no limits, and so never the flag.
      expect(req.processLimits ?? null).toBeNull();
      expect(autonomyNotices(await t.events(started.runId))).toEqual(want);
    }
  });

  // Design 4.4: the plugin's approvals setting at "auto", read when the run starts, asks the same
  // gate as the agent's switch, for a harness the gate can let through, and only for it.
  it("the plugin's approvals at auto reaches the gate with the agent's switch off", async () => {
    const able = autonomous("auto-approvals-able");
    const plain = createFakeHarness({ id: "auto-approvals-plain", name: "Plain harness" });
    for (const [h, want] of [
      [able, [HOST_NO]],
      [plain, []],
    ] as const) {
      const t = await boot(h);
      const agent = await t.agent({ harness: h.id, autonomy: false });
      for (const [approvals, said] of [
        ["ask", []],
        ["auto", want],
      ] as const) {
        h.approvals = approvals;
        h.script(fakeScripts.reply("ok"));
        const started = await t.engine.runs.start(t.space, {
          agentId: agent.id,
          prompt: "Fix it.",
          origin: owner(t.ownerId),
        });
        await t.done(started.runId);
        expect(h.calls.find((c) => c.req.runId === started.runId)!.req.autonomy).toBeUndefined();
        expect(autonomyNotices(await t.events(started.runId))).toEqual(said);
      }
    }
  });

  // "Polvo picks" (no harness on the agent): the gate runs on the harness the run was given, never
  // before it is picked. A picked harness that cannot asks as usual and says why; a capable one
  // goes on to the host's conditions.
  it("with polvo picking, the gate decides on the picked harness", async () => {
    const plain = createFakeHarness({ id: "auto-picked-plain", name: "Plain harness" });
    const t1 = await boot(plain);
    const a1 = await t1.agent({ harness: null, autonomy: true });
    plain.script(fakeScripts.reply("ok"));
    const r1 = await t1.engine.runs.start(t1.space, { agentId: a1.id, prompt: "Fix it.", origin: owner(t1.ownerId) });
    await t1.done(r1.runId);
    expect(plain.calls.find((c) => c.req.runId === r1.runId)!.req.autonomy).toBeUndefined();
    expect(autonomyNotices(await t1.events(r1.runId))).toEqual([
      `Asks as usual: ${autonomyUnsupported("Plain harness")}`,
    ]);

    const able = autonomous("auto-picked-able");
    const t2 = await boot(able);
    const a2 = await t2.agent({ harness: null, autonomy: true });
    able.script(fakeScripts.reply("ok"));
    const r2 = await t2.engine.runs.start(t2.space, { agentId: a2.id, prompt: "Fix it.", origin: owner(t2.ownerId) });
    await t2.done(r2.runId);
    expect(autonomyNotices(await t2.events(r2.runId))).toEqual([HOST_NO]);
  });

  // 01-launcher spec, 2e: the gate reads the launcher's capabilities at each decision, never a
  // copy: a proof that changes between two runs (a `polvo verify` that failed, or passed) changes
  // the second run's answer and the switch's text at once.
  it("reads the launcher's capabilities at each run: a proof that flips between two runs flips the second", async () => {
    const h = autonomous("auto-caps-flip");
    const DOWN = { ok: false, reason: "A wall did not hold on this test server, so agents always ask." };
    const launcher = createFakeLauncher({ capabilities: { isolation: DOWN } });
    const t = await startEngine({ space: await db.space(), harnesses: [h], launcher });
    engines.push(t);
    expect(t.engine.runs.autonomyHost()).toBe(DOWN.reason);
    expect((await runOnce(t, h)).notices).toEqual([`Asks as usual: ${DOWN.reason}`]);
    launcher.setCapabilities({ isolation: { ok: true, reason: null } });
    expect(t.engine.runs.autonomyHost()).toBeNull();
    // Past the host's half, the run's own: this engine has no run user, so still no, for that reason.
    const second = await runOnce(t, h);
    expect(second.req.autonomy).toBeUndefined();
    expect(second.notices).toEqual(["Asks as usual: This run has no separate run user, so it asks as usual."]);
    launcher.setCapabilities({ isolation: DOWN });
    expect(t.engine.runs.autonomyHost()).toBe(DOWN.reason);
    expect((await runOnce(t, h)).notices).toEqual([`Asks as usual: ${DOWN.reason}`]);
  });

  // M1: the three ways a run has no per-run model proxy grant. In each, the request reaches the
  // gate without `modelProxy`, which the gate (and the Claude adapter) refuse.
  it("with the proxy working, the run gets its per-run grant (the baseline)", async () => {
    const h = autonomous("auto-ok");
    const t = await boot(h);
    const { req, notices } = await runOnce(t, h);
    expect(req.modelProxy?.token).toMatch(/^polvo-run-/);
    expect(req.autonomy).toBeUndefined();
    expect(notices).toEqual([HOST_NO]);
  });

  it("POLVO_MODEL_PROXY=off: no grant, so no autonomy", async () => {
    const h = autonomous("auto-proxy-off");
    const t = await boot(h, { modelProxyOff: true });
    const { req, notices } = await runOnce(t, h);
    expect(req.modelProxy ?? null).toBeNull();
    expect(req.autonomy).toBeUndefined();
    expect(notices).toHaveLength(1);
  });

  it("a model proxy that could not bind at boot: no grant, so no autonomy", async () => {
    const server = createServer();
    taken = server;
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    const h = autonomous("auto-proxy-down");
    const t = await boot(h, { modelProxyPort: port });
    expect(t.log.entries.some((e) => /the model proxy could not start/.test(e.msg))).toBe(true);
    const { req, notices } = await runOnce(t, h);
    expect(req.modelProxy ?? null).toBeNull();
    expect(req.autonomy).toBeUndefined();
    expect(notices).toHaveLength(1);
  });

  it("a grant that fails (no upstream credential): no grant, so no autonomy", async () => {
    const h = autonomous("auto-grant-fails", "throws");
    const t = await boot(h);
    const { req, notices } = await runOnce(t, h);
    expect(req.modelProxy ?? null).toBeNull();
    expect(req.autonomy).toBeUndefined();
    expect(notices).toHaveLength(1);
  });

  // M2: the setting is read when the run starts, not when it was queued.
  it("turning it off reaches a queued run: the second run of two with POLVO_MAX_RUNS=1", async () => {
    const h = autonomous("auto-queued");
    const t = await boot(h, { maxRuns: 1 });
    const agent = await t.agent({ harness: h.id, autonomy: true });
    const start = () =>
      t.engine.runs.start(t.space, { agentId: agent.id, prompt: "Fix it.", origin: owner(t.ownerId) });
    h.script(fakeScripts.hang());
    const first = await start();
    await until(() => h.calls.some((c) => c.req.runId === first.runId), "the first run to start");
    h.script(fakeScripts.reply("ok"));
    const second = await start();
    expect(await getRun(t.space, second.runId)).toMatchObject({ status: "queued" });

    // The owner turns it off while the second run waits for the slot.
    await updateAgent(t.space, agent.id, { autonomy: false });
    await t.engine.runs.stop(t.space, first.runId, { userId: t.ownerId });
    await t.done(first.runId);
    await t.done(second.runId);

    // The first run started with the setting on: the chat said what the gate answered.
    expect(autonomyNotices(await t.events(first.runId))).toEqual([HOST_NO]);
    // The second started after it was turned off: no flag, nothing to say.
    const req = h.calls.find((c) => c.req.runId === second.runId)!.req;
    expect(req.autonomy).toBeUndefined();
    expect(autonomyNotices(await t.events(second.runId))).toEqual([]);
  });

  // m5: the fresh-chat retry is gated again; when its answer differs, the chat says so.
  it("the fresh-chat retry repeats the notice when its answer differs from the first attempt's", async () => {
    const h = autonomous("auto-retry");
    const t = await boot(h);
    const agent = await t.agent({ harness: h.id, autonomy: true });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const send = async (text: string) => {
      const sent = await t.engine.threads.send(t.space, ref.threadId, { text, origin: owner(t.ownerId) });
      if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
      await t.done(sent.runId);
      return sent.runId;
    };
    h.script(fakeScripts.reply("It is 4."));
    await send("what is 2+2?");

    // The resume fails before any output, and the owner turned the setting off meanwhile.
    const resume = h.resume.bind(h);
    h.resume = async (req) => {
      await updateAgent(t.space, agent.id, { autonomy: false });
      return resume(req);
    };
    h.script([{ exit: { code: 1, signal: null, stderrTail: "chat not found" } }]);
    h.script(fakeScripts.reply("Sunny."));
    const runId = await send("and the weather?");
    h.resume = resume;

    expect(h.calls.filter((c) => c.req.runId === runId).map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(autonomyNotices(await t.events(runId))).toEqual([
      HOST_NO,
      "Asks as usual: work without asking was turned off for this agent.",
    ]);
  });

  it("the retry says nothing more when its answer is the same", async () => {
    const h = autonomous("auto-retry-same");
    const t = await boot(h);
    const agent = await t.agent({ harness: h.id, autonomy: true });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const send = async (text: string) => {
      const sent = await t.engine.threads.send(t.space, ref.threadId, { text, origin: owner(t.ownerId) });
      if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
      await t.done(sent.runId);
      return sent.runId;
    };
    h.script(fakeScripts.reply("It is 4."));
    await send("what is 2+2?");
    h.script([{ exit: { code: 1, signal: null, stderrTail: "chat not found" } }]);
    h.script(fakeScripts.reply("Sunny."));
    const runId = await send("and the weather?");
    expect(h.calls.filter((c) => c.req.runId === runId).map((c) => c.mode)).toEqual(["resume", "start"]);
    expect(autonomyNotices(await t.events(runId))).toEqual([HOST_NO]);
  });
  // #522: the fresh read of the agent's row failed for one message, and that message quietly asked
  // as usual (no notice) while its neighbours worked without asking. It keeps the setting the
  // message was queued with. SQLite only: Postgres cannot hold a row that fails to decode.
  it.skipIf(process.env.POLVO_TEST_DB !== "sqlite")(
    "a failed re-read of the agent's setting keeps the mode of the chat's other messages",
    async () => {
      const h = autonomous("auto-read-fails");
      const t = await boot(h);
      const agent = await t.agent({ harness: h.id, autonomy: true });
      const ref = await t.engine.threads.open(t.space, agent.id);
      const send = async (text: string) => {
        const sent = await t.engine.threads.send(t.space, ref.threadId, { text, origin: owner(t.ownerId) });
        if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
        await t.done(sent.runId);
        return sent.runId;
      };
      const noticesOf = async (runId: string) => autonomyNotices(await t.events(runId));
      h.script(fakeScripts.reply("one"));
      const first = await send("one");

      // The second message's grant is asked for just before the setting is read: the row cannot
      // be decoded from then until the harness starts.
      const lend = h.withUpstreamAuth!.bind(h);
      h.withUpstreamAuth = async (fn) => {
        await updateRows(t.space, "agents", { id: agent.id }, { character_look: "{not json" });
        return lend(fn);
      };
      const heal = () => updateRows(t.space, "agents", { id: agent.id }, { character_look: null });
      const start = h.start.bind(h);
      const resume = h.resume.bind(h);
      h.start = async (req) => (await heal(), start(req));
      h.resume = async (req) => (await heal(), resume(req));
      h.script(fakeScripts.reply("two"));
      const second = await send("two");
      h.withUpstreamAuth = lend;
      h.start = start;
      h.resume = resume;
      h.script(fakeScripts.reply("three"));
      const third = await send("three");

      expect(await noticesOf(first)).toEqual([HOST_NO]);
      expect(await noticesOf(second)).toEqual([
        HOST_NO,
        "Couldn't re-read this agent's Work without asking setting, so this message uses the setting it was queued with (on).",
      ]);
      expect(await noticesOf(third)).toEqual([HOST_NO]);
      expect(
        t.log.entries.some((e) => /could not read the agent's work-without-asking setting; using the one it had when the run was queued/.test(e.msg)),
      ).toBe(true);
    },
  );
});
