// Test databases per run slot (design 10.1). The local test Postgres (TEST_DATABASE_URL) stands
// in for the separate test server; the "live" address of these suites is a loopback address
// nothing listens on, except where a test needs the two to be the same server. Slots 50 and up
// are used so the roles and databases (`polvo_t<slot>`) do not meet anything else on that server,
// and every one of them is dropped at the end.
//
// The pure Postgres side of `createTestDatabases`; the engine's wiring of it into runs is tested
// in packages/engine/test/testdb.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import {
  IDENTITY_QUERIES,
  LIVE_SERVER_MESSAGE,
  createTestDatabases,
  sameServerAddress,
  serverIdentity,
  testDbName,
} from "../src/index.js";
import type { TestDatabases, TestDatabasesRedactor } from "../src/index.js";
import { BASE_URL as TEST_URL, SKIP_MESSAGE, pgOnly, postgresReachable } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** The engine's redactor, as far as these tests look: every registered value is masked. */
function createSecretRedactor(): TestDatabasesRedactor & { redact(text: string): string } {
  const sources = new Map<string, string[]>();
  const redact = (text: string) => {
    let out = text;
    for (const v of [...sources.values()].flat()) if (v) out = out.split(v).join("[redacted]");
    return out;
  };
  return {
    setSource: (key, values) => void sources.set(key, [...values]),
    redactError: (err) => redact(err instanceof Error ? err.message : String(err)),
    redact,
  };
}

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

describe.skipIf(!reachable || pgOnly)("test databases on a test server", () => {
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
