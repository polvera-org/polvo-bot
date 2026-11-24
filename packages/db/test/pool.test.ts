import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createPool,
  getDatabaseUrl,
  getPool,
  getTenant,
  landlordQ,
  q,
  runWithTenant,
  schemaNameForSpace,
  skills,
  TenantContextError,
  withLandlordTx,
  withTenantClient,
  withTenantDb,
  withTenantDbTx,
  withTenantTx,
} from "../src/index.js";
import type { TenantContext } from "../src/index.js";
import { BASE_URL, openTestDb, postgresReachable, SKIP_MESSAGE, pgOnly } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/** Ported from dex's tenancy suite: a pooled client always leaves clean. */
describe.skipIf(!reachable || pgOnly)("pool and tenant clients against real Postgres", () => {
  let t: TestSpaces;
  let A: TenantContext;
  let B: TenantContext;

  beforeAll(async () => {
    // Space creation needs more than one connection; the pool tests below need exactly one.
    t = await openTestDb({ max: 4 });
    A = (await t.space("pool-a")).ctx;
    B = (await t.space("pool-b")).ctx;
    await t.reopen({ max: 1 });
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("tx commits and rolls back inside the pinned client", async () => {
    await runWithTenant(B, () =>
      withTenantTx((c) => c.query("insert into skills (name, description) values ('tx-ok', 'd')")),
    );
    await expect(
      runWithTenant(B, () =>
        withTenantDbTx(async (d) => {
          await d.insert(skills).values({ name: "tx-bad", description: "d" });
          throw new Error("boom");
        }),
      ),
    ).rejects.toThrow("boom");
    const rows = await runWithTenant(B, () => q<{ name: string }>("select name from skills"));
    expect(rows.rows.map((r) => r.name)).toEqual(["tx-ok"]);
  });

  it("tenant helpers with no context throw TenantContextError", async () => {
    expect(getTenant()).toBeUndefined();
    await expect(q("select 1")).rejects.toBeInstanceOf(TenantContextError);
    await expect(withTenantClient(() => Promise.resolve(1))).rejects.toBeInstanceOf(
      TenantContextError,
    );
    await expect(withTenantDb(() => Promise.resolve(1))).rejects.toBeInstanceOf(TenantContextError);
  });

  it("search_path does not leak to the pool after tenant calls", async () => {
    await runWithTenant(A, () => q("select 1"));
    const sp = await landlordQ<{ search_path: string }>("show search_path");
    expect(sp.rows[0]!.search_path).not.toContain("space_");
  });

  it("an open tx left by fn is rolled back at release; the next borrower is clean", async () => {
    await expect(
      runWithTenant(A, () =>
        withTenantClient(async (c) => {
          await c.query("begin");
          await c.query("insert into skills (name, description) values ('leak-a', 'd')");
          throw new Error("validation failed after insert");
        }),
      ),
    ).rejects.toThrow(/validation failed/);
    const next = await landlordQ<{ tx: string | null; sp: string }>(
      "select txid_current_if_assigned()::text as tx, current_setting('search_path') as sp",
    );
    expect(next.rows[0]!.tx).toBeNull();
    expect(next.rows[0]!.sp).toBe('"$user", public');
    await withLandlordTx(async (c) => {
      await c.query("select 1");
      throw new Error("landlord op failed");
    }).catch(() => undefined);
    const leaked = await runWithTenant(A, () => q("select 1 from skills where name = 'leak-a'"));
    expect(leaked.rowCount).toBe(0);
  });

  it("a plain app error keeps the backend; a pg error and a failed cleanup destroy it", async () => {
    const pidOf = async (): Promise<number> =>
      Number((await landlordQ<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid);
    const base = await pidOf();
    await runWithTenant(A, () =>
      withTenantClient(() => Promise.reject(new Error("routine 4xx"))),
    ).catch(() => undefined);
    expect(await pidOf()).toBe(base);

    await expect(
      runWithTenant(A, () => withTenantClient((c) => c.query("select * from no_such_table"))),
    ).rejects.toThrow(/no_such_table/);
    const afterPg = await pidOf();
    expect(afterPg).not.toBe(base);

    await runWithTenant(A, () =>
      withTenantClient(async (c) => {
        const pid = (await c.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid;
        const killer = new pg.Client({ connectionString: getDatabaseUrl() });
        await killer.connect();
        await killer.query("select pg_terminate_backend($1)", [pid]);
        await killer.end();
        await new Promise((r) => setTimeout(r, 100));
        throw new Error("app error after kill");
      }),
    ).catch(() => undefined);
    expect(await pidOf()).not.toBe(afterPg);
  });

  it("withTenantTx pins search_path transaction-locally", async () => {
    await runWithTenant(A, () =>
      withTenantTx(async (c) => {
        const r = await c.query<{ s: string }>("select current_schema() as s");
        expect(r.rows[0]!.s).toBe(A.schemaName);
      }),
    );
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
    const evil = { spaceId: randomUUID(), schemaName: 'space_x"; DROP SCHEMA public CASCADE; --' };
    const pool = getPool();
    let connects = 0;
    const connect = pool.connect.bind(pool) as (...a: unknown[]) => unknown;
    pool.connect = ((...args: unknown[]) => {
      connects++;
      return connect(...args);
    }) as typeof pool.connect;
    try {
      await expect(runWithTenant(evil, () => q("select 1"))).rejects.toThrow(
        /invalid tenant schema name/,
      );
      const upper = { ...evil, schemaName: schemaNameForSpace(randomUUID()).toUpperCase() };
      await expect(runWithTenant(upper, () => q("select 1"))).rejects.toThrow(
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
