// Test databases per run slot (design 10.1). The local test Postgres (TEST_DATABASE_URL) stands
// in for the separate test server; the "live" address of these suites is a loopback address
// nothing listens on, except where a test needs the two to be the same server. Slots 50 and up
// are used so the roles and databases (`polvo_t<slot>`) do not meet anything else on that server,
// and every one of them is dropped at the end.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunEvent } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import pg from "pg";

import { createSecretRedactor } from "../../src/index.js";
import {
  IDENTITY_QUERIES,
  LIVE_SERVER_MESSAGE,
  createTestDatabases,
  serverIdentity,
  sameServerAddress,
  testDatabaseEnv,
  testDbName,
} from "../../src/testdb/index.js";
import type { TestDatabases } from "../../src/testdb/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, TEST_URL, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const LIVE_ELSEWHERE = "postgres://live:live-secret@127.0.0.9:6543/live";
const SLOTS = [50, 51, 52, 53, 54, 55, 60, 61];

const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

function withHost(url: string, host: string): string {
  const u = new URL(url);
  u.hostname = host;
  return u.toString();
}

async function query<T extends pg.QueryResultRow>(url: string, sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3000 });
  await c.connect();
  try {
    return await c.query<T>(sql, params);
  } finally {
    await c.end().catch(() => undefined);
  }
}

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

async function connectError(url: string): Promise<string | null> {
  try {
    await query(url, "select 1");
    return null;
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
}

/** Drops every database the slot roles own, then the roles. */
async function dropSlots(adminUrl: string): Promise<void> {
  for (const slot of SLOTS) {
    const name = testDbName(slot);
    const owned = await query<{ datname: string }>(
      adminUrl,
      "select d.datname from pg_database d join pg_roles r on r.oid = d.datdba where r.rolname = $1",
      [name],
    );
    for (const r of owned.rows) await query(adminUrl, `drop database if exists "${r.datname}" with (force)`);
    await query(adminUrl, `drop role if exists "${name}"`);
  }
}

describe("the address check", () => {
  it("compares host and port, with Postgres's default port", () => {
    expect(sameServerAddress("postgres://a@127.0.0.1:5432/x", "postgres://b:p@127.0.0.1/y")).toBe(true);
    expect(sameServerAddress("postgres://a@DB.local:5442/x", "postgres://b@db.local:5442/y")).toBe(true);
    expect(sameServerAddress("postgres://a@127.0.0.1:5442/x", "postgres://b@127.0.0.1:5432/y")).toBe(false);
  });

  it("refuses a test server at the live address, before connecting anywhere", async () => {
    const dbs = createTestDatabases({
      adminUrl: "postgres://postgres:pw-admin-1@127.0.0.1:5432/postgres",
      liveUrl: "postgres://polvo:pw-live-1@127.0.0.1:5432/polvo",
      redactor: createSecretRedactor(),
      log: silent,
    });
    await expect(dbs.start()).rejects.toThrow(LIVE_SERVER_MESSAGE);
    // prepare never hands out an address on the live server, even without start.
    await expect(dbs.prepare(0)).rejects.toThrow(LIVE_SERVER_MESSAGE);
  });
});

describe.skipIf(!reachable)("test databases on a test server", () => {
  const adminUrl = TEST_URL!;
  const redactor = createSecretRedactor();
  let dbs: TestDatabases;

  beforeAll(async () => {
    await dropSlots(adminUrl);
    dbs = createTestDatabases({ adminUrl, liveUrl: LIVE_ELSEWHERE, redactor, log: silent });
  });
  afterAll(async () => {
    await dbs?.stop();
    await dropSlots(adminUrl);
  });

  it("refuses the live server reached under another name (system identifier)", async () => {
    const other = createTestDatabases({
      adminUrl: withHost(adminUrl, "localhost"),
      liveUrl: withHost(adminUrl, "127.0.0.1"),
      redactor: createSecretRedactor(),
      log: silent,
    });
    await expect(other.start()).rejects.toThrow(LIVE_SERVER_MESSAGE);
  });

  it("reads a real identity from a server, never an empty one (release 2026-11-12)", async () => {
    // The first version read `undefined` for both servers, so two separate servers looked the same.
    const cluster = await serverIdentity(adminUrl, IDENTITY_QUERIES.cluster);
    expect(cluster).toMatch(/^-?\d+$/);
    const started = await serverIdentity(adminUrl, IDENTITY_QUERIES.started);
    expect(started).toMatch(/^\d{4}-\d{2}-\d{2} /);
    await expect(serverIdentity(adminUrl, "select null::text as v")).rejects.toThrow("no server identity");
  });

  it("gives a slot its own role and database, on the test server, never the live one", async () => {
    const { url } = await dbs.prepare(50);
    const u = new URL(url);
    const admin = new URL(adminUrl);
    expect(u.username).toBe("polvo_t50");
    expect(u.pathname).toBe("/polvo_t50");
    expect(u.password).toMatch(/^[0-9a-f]{48}$/);
    expect(`${u.hostname}:${u.port}`).toBe(`${admin.hostname}:${admin.port}`);
    expect(sameServerAddress(url, LIVE_ELSEWHERE)).toBe(false);

    const who = await query<{ db: string; usr: string }>(url, "select current_database() as db, current_user as usr");
    expect(who.rows[0]).toEqual({ db: "polvo_t50", usr: "polvo_t50" });

    const role = await query<{ rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean }>(
      adminUrl,
      "select rolsuper, rolcreatedb, rolcreaterole from pg_roles where rolname = 'polvo_t50'",
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolcreatedb: true, rolcreaterole: false });

    // The password is masked wherever the engine redacts.
    expect(redactor.redact(url)).not.toContain(u.password);
  });

  it("gives two slots two databases, and one slot's role cannot connect to the other's", async () => {
    const [a, b] = await Promise.all([dbs.prepare(51), dbs.prepare(52)]);
    expect(new URL(a.url).pathname).toBe("/polvo_t51");
    expect(new URL(b.url).pathname).toBe("/polvo_t52");
    expect(new URL(a.url).password).not.toBe(new URL(b.url).password);

    const crossed = new URL(b.url);
    crossed.pathname = "/polvo_t51";
    expect(await connectError(crossed.toString())).toBe("42501"); // insufficient_privilege
    expect(await connectError(b.url)).toBeNull();
  });

  it("starts each run of a slot with an empty database, and drops what the last run made", async () => {
    const first = await dbs.prepare(53);
    await query(first.url, "create table leftover (id int)");
    await query(first.url, "insert into leftover values (1)");
    // This repository's API tests create one database per test file: the role owns them.
    await query(first.url, 'create database "polvo_t53_file_a"');
    await query(first.url, 'create database "polvo_t53_file_b"');
    // A connection the last run left open does not keep anything alive.
    const lingering = new pg.Client({ connectionString: first.url });
    await lingering.connect();
    lingering.on("error", () => undefined);

    const second = await dbs.prepare(53);
    // A new password each run (review m4): the last run's address no longer works, and its
    // lingering session was ended.
    expect(new URL(second.url).password).not.toBe(new URL(first.url).password);
    expect(await connectError(first.url)).toBe("28P01"); // invalid_password
    await expect(lingering.query("select 1")).rejects.toThrow();
    // Both passwords stay masked: the old run's transcript may still quote its address.
    expect(redactor.redact(first.url)).not.toContain(new URL(first.url).password);
    expect(redactor.redact(second.url)).not.toContain(new URL(second.url).password);
    const tables = await query<{ n: string }>(
      second.url,
      "select count(*)::text as n from pg_tables where schemaname = 'public'",
    );
    expect(tables.rows[0]!.n).toBe("0");
    const left = await query<{ datname: string }>(
      adminUrl,
      "select datname from pg_database where datname like 'polvo_t53%' order by datname",
    );
    expect(left.rows.map((r) => r.datname)).toEqual(["polvo_t53"]);
    await lingering.end().catch(() => undefined);
  });

  it("serialises prepares of one slot: the last one's address is the one that works", async () => {
    const results = await Promise.all([dbs.prepare(54), dbs.prepare(54), dbs.prepare(54)]);
    expect(new Set(results.map((r) => r.url)).size).toBe(3);
    expect(await connectError(results[2].url)).toBeNull();
    expect(await connectError(results[0].url)).toBe("28P01");
  });

  it("closes CONNECT on databases a slot's role makes, for every other slot's role (review m5)", async () => {
    const a = await dbs.prepare(55);
    await query(a.url, 'create database "polvo_t55_extra"');
    // The owner re-opens it on purpose: the next prepare closes it again.
    await query(withDatabase(a.url, "polvo_t55_extra"), 'grant connect on database "polvo_t55_extra" to public');
    const b = await dbs.prepare(60);
    expect(await connectError(withDatabase(b.url, "polvo_t55_extra"))).toBe("42501");
    // Its owner still connects.
    expect(await connectError(withDatabase(a.url, "polvo_t55_extra"))).toBeNull();
  });

  it("refuses a slot out of range", async () => {
    await expect(dbs.prepare(-1)).rejects.toThrow(/no such slot/);
    await expect(dbs.prepare(64)).rejects.toThrow(/no such slot/);
    await expect(dbs.prepare(1.5)).rejects.toThrow(/no such slot/);
  });
});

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

describe.skipIf(!reachable)("the engine gives each run its slot's test database", () => {
  let db: TestDb;
  const engines: TestEngine[] = [];

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    for (const t of engines) await t.dispose();
    await db?.cleanup();
    await dropSlots(TEST_URL!);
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
      expect(await connectError(env.POLVO_TEST_DATABASE_URL!)).toBeNull();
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
