import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { schemaNameForSpace } from "../src/index.js";
import { createPool, getDatabaseUrl, getPool } from "../src/pg/pool.js";
import { inLandlordTx, inSpaceTx, onSpace } from "../src/scope.js";
import { sql } from "../src/sql.js";
import {
  BASE_URL,
  landlordQ,
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  pgOnly,
} from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import type { SpaceRef } from "../src/db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const names = async (space: SpaceRef): Promise<string[]> =>
  (await onSpace(space, (db) => db.all<{ name: string }>(sql`SELECT name FROM skills`))).map(
    (r) => r.name,
  );

/** Ported from ref-a's tenancy suite: a pooled client always leaves clean. */
describe.skipIf(!reachable || pgOnly)("the Postgres adapter against real Postgres", () => {
  let t: TestSpaces;
  let A: SpaceRef;
  let B: SpaceRef;

  beforeAll(async () => {
    // Space creation needs more than one connection; the pool tests below need exactly one.
    t = await openTestDb({ max: 4 });
    A = (await t.space("pool-a")).space;
    B = (await t.space("pool-b")).space;
    await t.reopen({ max: 1 });
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("a transaction commits, and rolls back when fn throws", async () => {
    await inSpaceTx(B, (db) =>
      db.run(sql`INSERT INTO skills (name, description) VALUES ('tx-ok', 'd')`),
    );
    await expect(
      inSpaceTx(B, async (db) => {
        await db.run(sql`INSERT INTO skills (name, description) VALUES ('tx-bad', 'd')`);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await names(B)).toEqual(["tx-ok"]);
  });

  it("search_path does not leak to the pool after a space call", async () => {
    await onSpace(A, (db) => db.one(sql`SELECT 1`));
    const sp = await landlordQ<{ search_path: string }>("show search_path");
    expect(sp.rows[0]!.search_path).not.toContain("space_");
  });

  it("an open transaction left by fn is rolled back at release; the next borrower is clean", async () => {
    await expect(
      onSpace(A, async (db) => {
        await db.run(sql`BEGIN`);
        await db.run(sql`INSERT INTO skills (name, description) VALUES ('leak-a', 'd')`);
        throw new Error("validation failed after insert");
      }),
    ).rejects.toThrow(/validation failed/);
    const next = await landlordQ<{ tx: string | null; sp: string }>(
      "select txid_current_if_assigned()::text as tx, current_setting('search_path') as sp",
    );
    expect(next.rows[0]!.tx).toBeNull();
    expect(next.rows[0]!.sp).toBe('"$user", public');
    await inLandlordTx(async (db) => {
      await db.one(sql`SELECT 1`);
      throw new Error("landlord op failed");
    }).catch(() => undefined);
    expect(await names(A)).not.toContain("leak-a");
  });

  it("a plain app error keeps the backend; a pg error and a failed cleanup destroy it", async () => {
    const pidOf = async (): Promise<number> =>
      Number((await landlordQ<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid);
    const base = await pidOf();
    await onSpace(A, () => Promise.reject(new Error("routine 4xx"))).catch(() => undefined);
    expect(await pidOf()).toBe(base);

    await expect(onSpace(A, (db) => db.all(sql`SELECT * FROM no_such_table`))).rejects.toThrow(
      /no_such_table/,
    );
    const afterPg = await pidOf();
    expect(afterPg).not.toBe(base);

    await onSpace(A, async (db) => {
      const pid = (await db.one<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))!.pid;
      const killer = new pg.Client({ connectionString: getDatabaseUrl() });
      await killer.connect();
      await killer.query("select pg_terminate_backend($1)", [pid]);
      await killer.end();
      await new Promise((r) => setTimeout(r, 100));
      throw new Error("app error after kill");
    }).catch(() => undefined);
    expect(await pidOf()).not.toBe(afterPg);
  });

  it("a space transaction pins search_path transaction-locally", async () => {
    await inSpaceTx(A, async (db) => {
      const r = await db.one<{ s: string }>(sql`SELECT current_schema() AS s`);
      expect(r!.s).toBe(A.schemaName);
    });
    const sp = await landlordQ<{ sp: string }>("select current_setting('search_path') as sp");
    expect(sp.rows[0]!.sp).toBe('"$user", public');
  });

  it("pool connections carry idle_in_transaction_session_timeout", async () => {
    const r = await landlordQ<{ t: string }>(
      "select current_setting('idle_in_transaction_session_timeout') as t",
    );
    expect(r.rows[0]!.t).toBe("30s");
  });

  it("a malicious schema name is rejected before any connection is taken", async () => {
    const evil = { id: randomUUID(), schemaName: 'space_x"; DROP SCHEMA public CASCADE; --' };
    const pool = getPool();
    let connects = 0;
    const connect = pool.connect.bind(pool) as (...a: unknown[]) => unknown;
    pool.connect = ((...args: unknown[]) => {
      connects++;
      return connect(...args);
    }) as typeof pool.connect;
    try {
      await expect(onSpace(evil, (db) => db.one(sql`SELECT 1`))).rejects.toThrow(
        /invalid tenant schema name/,
      );
      const upper = { ...evil, schemaName: schemaNameForSpace(randomUUID()).toUpperCase() };
      await expect(inSpaceTx(upper, (db) => db.one(sql`SELECT 1`))).rejects.toThrow(
        /invalid tenant schema name/,
      );
      expect(connects).toBe(0);
    } finally {
      pool.connect = connect as typeof pool.connect;
    }
  });

  it("createPool twice without closePool throws", () => {
    expect(() => createPool(BASE_URL!)).toThrow(/already created/);
  });
});
