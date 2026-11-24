// The engine's wiring of the run slots' test databases (design 10.1): each run gets its slot's
// database, a notice when it cannot, and the engine starts without them. The local test Postgres
// (TEST_DATABASE_URL) stands in for the separate test server; `createTestDatabases` itself is
// tested in packages/db/test/testdb.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunEvent } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { LIVE_SERVER_MESSAGE, createTestDatabases } from "@polvo/db";
import { pingServer } from "@polvo/db/testing";
import type { TestDatabases } from "@polvo/db";

import { createSecretRedactor } from "../../src/index.js";
import { testDatabaseEnv } from "../../src/testdb/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, TEST_URL, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { pgOnly } from "../../../../vitest.shared.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const LIVE_ELSEWHERE = "postgres://live:live-secret@127.0.0.9:6543/live";

const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

/** True when the address takes a connection and answers a query. */
const connects = (url: string) =>
  pingServer(url).then(
    () => true,
    () => false,
  );


// ── The engine's wiring ─────────────────────────────────────────────────────────────────────

const reqOf = (fake: FakeHarness, runId: string) => fake.runs.find((r) => r.runId === runId);

async function run(t: TestEngine, text: string): Promise<string> {
  const agent = await t.agent();
  const ref = await t.engine.threads.open(t.space, agent.id);
  const sent = await t.engine.threads.send(t.space, ref.threadId, { text, origin: owner(t.ownerId) });
  if (sent.kind !== "started") throw new Error("expected the run to start");
  return sent.runId;
}

const notices = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === "notice" ? [{ code: e.code, message: e.message }] : []));

// pgOnly: the feature makes Postgres databases on a Postgres test server.
describe.skipIf(!reachable || pgOnly)("the engine gives each run its slot's test database", () => {
  let db: TestDb;
  const engines: TestEngine[] = [];

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    for (const t of engines) await t.dispose();
    // Slots 60 and 61 stay on the test server; the next prepare of a slot starts it empty, and
    // packages/db's suite drops them.
    await db?.cleanup();
  });

  it("gives nothing without POLVO_TEST_PG_URL", async () => {
    const fake = createFakeHarness({ defaultScript: () => fakeScripts.reply("done") });
    const t = await startEngine({ space: await db.space(), harnesses: [fake] });
    engines.push(t);
    const runId = await run(t, "hello");
    await t.done(runId);
    const env = reqOf(fake, runId)!.env;
    expect(env.POLVO_RUN_SLOT).toBe("0");
    expect(env).not.toHaveProperty("POLVO_TEST_DATABASE_URL");
  });

  it("gives a run the database of its own slot", async () => {
    const real = createTestDatabases({
      adminUrl: TEST_URL!,
      liveUrl: LIVE_ELSEWHERE,
      redactor: createSecretRedactor(),
      log: silent,
    });
    const asked: number[] = [];
    // Slots 0 and 1 of this engine map to 60 and 61 on the shared server.
    const injected: TestDatabases = {
      start: () => Promise.resolve(),
      prepare: (slot) => {
        asked.push(slot);
        return real.prepare(slot + 60);
      },
      stop: () => real.stop(),
    };
    const fake = createFakeHarness({
      defaultScript: (req) => (req.prompt.startsWith("hang") ? fakeScripts.hang() : fakeScripts.reply("done")),
    });
    const t = await startEngine({ space: await db.space(), harnesses: [fake], config: { maxRuns: 2 } });
    engines.push(t);
    t.engine.runs.addEnvProvider(testDatabaseEnv(injected, t.redactor));

    const r1 = await run(t, "hang 1");
    const r2 = await run(t, "hang 2");
    await until(() => reqOf(fake, r1) && reqOf(fake, r2), "two runs to start");
    const urls = [r1, r2].map((id) => reqOf(fake, id)!.env);
    for (const env of urls) {
      const slot = Number(env.POLVO_RUN_SLOT);
      expect(new URL(env.POLVO_TEST_DATABASE_URL!).pathname).toBe(`/polvo_t${slot + 60}`);
      expect(await connects(env.POLVO_TEST_DATABASE_URL!)).toBe(true);
    }
    expect(asked.sort()).toEqual([0, 1]);
    for (const id of [r1, r2]) await t.engine.runs.stop(t.space, id, { userId: t.ownerId });
    await t.engine.idle();
  });

  it("starts the run with a notice when the database cannot be prepared", async () => {
    const failing: TestDatabases = {
      start: () => Promise.resolve(),
      prepare: () => Promise.reject(new Error("test server down")),
      stop: () => Promise.resolve(),
    };
    const fake = createFakeHarness({ defaultScript: () => fakeScripts.reply("done") });
    const t = await startEngine({ space: await db.space(), harnesses: [fake] });
    engines.push(t);
    t.engine.runs.addEnvProvider(testDatabaseEnv(failing, t.redactor));
    const runId = await run(t, "hello");
    const outcome = await t.done(runId);
    expect(outcome.state).toBe("succeeded");
    expect(reqOf(fake, runId)!.env).not.toHaveProperty("POLVO_TEST_DATABASE_URL");
    expect(notices(await t.events(runId))).toContainEqual({
      code: "test_db_unavailable",
      message: expect.stringContaining("test server down"),
    });
  });

  // Through `createEngine`: the engine's own provider, made from the config, fails `start`.
  it("refuses to start when POLVO_TEST_PG_URL is the live server", async () => {
    const fake = createFakeHarness({ defaultScript: () => fakeScripts.reply("done") });
    await expect(
      startEngine({ space: await db.space(), harnesses: [fake], config: { testPgUrl: TEST_URL! } }),
    ).rejects.toThrow(LIVE_SERVER_MESSAGE);
  });

  // W6: in the workspace container the test server can only start after the API, and an engine
  // that failed its start on it took the whole container down (and the namespace test-db lives in).
  it("starts without test databases when the test server does not answer; runs get the notice", async () => {
    const fake = createFakeHarness({ defaultScript: () => fakeScripts.reply("done") });
    const t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      config: { testPgUrl: "postgres://postgres:pw@127.0.0.1:1/postgres" },
    });
    engines.push(t);
    const runId = await run(t, "hello");
    expect((await t.done(runId)).state).toBe("succeeded");
    expect(reqOf(fake, runId)!.env).not.toHaveProperty("POLVO_TEST_DATABASE_URL");
    expect(notices(await t.events(runId))).toContainEqual({
      code: "test_db_unavailable",
      message: expect.stringMatching(/not answering .*ECONNREFUSED.*polvo keeps trying/),
    });
  });
});
