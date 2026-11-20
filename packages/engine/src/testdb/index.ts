// A throwaway test database per run slot (design 10.1), on a SEPARATE Postgres
// (`POLVO_TEST_PG_URL`), never the live one. Each slot has its own login role and database, both
// named `polvo_t<slot>`; a slot's role is not a superuser and cannot connect to another slot's
// database. Everything the slot's last run left is dropped before the next run gets the address.
import { randomBytes } from "node:crypto";

import type { Logger } from "@polvo/kernel";
import pg from "pg";

import type { EnvProvider } from "../runs/index.js";
import type { SecretRedactor } from "../redact/index.js";

export interface TestDatabases {
  /** Throws when the test server is the live one. Prepares template1. Call once at start. */
  start(): Promise<void>;
  /** Drops what the slot's last run left, makes the slot's role and database, returns the address. */
  prepare(slot: number): Promise<{ url: string }>;
  stop(): Promise<void>;
}

export interface TestDatabasesDeps {
  /** `POLVO_TEST_PG_URL`: a superuser of the test server. */
  adminUrl: string;
  /** `DATABASE_URL`: the live database. Only compared against, never handed out. */
  liveUrl: string;
  redactor: SecretRedactor;
  log: Logger;
}

export const LIVE_SERVER_MESSAGE =
  "POLVO_TEST_PG_URL points at the live database server. It must be a separate Postgres.";

/** Slots go up to `POLVO_MAX_RUNS`, at most 64. */
const MAX_SLOT = 63;
const CONNECT_TIMEOUT_MS = 5_000;
const REDACTOR_SOURCE = "test-databases";
/** Passwords per slot the redactor keeps masking after the slot moved on. */
const KEEP_PASSWORDS = 4;
/** How often the CONNECT sweep runs while started. */
const SWEEP_MS = 60_000;

/** The role and database name of a slot. */
export const testDbName = (slot: number): string => `polvo_t${slot}`;

/** Host (lower case, no brackets) and port (default 5432) of a Postgres URL. */
export function serverOf(url: string): { host: string; port: number } {
  const u = new URL(url);
  return {
    host: u.hostname.toLowerCase().replace(/^\[|\]$/g, ""),
    port: u.port ? Number(u.port) : 5432,
  };
}

/** True when the two URLs name the same host and port (design 10.1, `start` step 1). */
export function sameServerAddress(a: string, b: string): boolean {
  const x = serverOf(a);
  const y = serverOf(b);
  return x.host === y.host && x.port === y.port;
}

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => undefined);
  }
}

/**
 * Admin work on the test server, one at a time across every engine on it: provisioning a slot also
 * revokes CONNECT on every open slot database, and two of those at once update the same catalog
 * row ("tuple concurrently updated"). A session advisory lock, released when the client ends.
 */
const ADMIN_LOCK = 0x706f6c766f74; // "polvot"
async function withAdminClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  return withClient(url, async (c) => {
    await c.query("select pg_advisory_lock($1)", [ADMIN_LOCK]);
    return fn(c);
  });
}

/** `url` with another database name. */
function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

/** Queries that tell two servers apart, each returning one column `v`. */
export const IDENTITY_QUERIES = {
  cluster: "select system_identifier::text as v from pg_control_system()",
  started: "select pg_postmaster_start_time()::text as v",
} as const;

/** One value that tells two servers apart. Throws when the query returns no value, so an empty
 * answer can never make two servers look the same. */
export async function serverIdentity(url: string, query: string): Promise<string> {
  return withClient(url, async (c) => {
    const r = await c.query<{ v: string | null }>(query);
    const v = r.rows[0]?.v;
    if (v === undefined || v === null || v === "") throw new Error("no server identity");
    return String(v);
  });
}

export function createTestDatabases(d: TestDatabasesDeps): TestDatabases {
  /** Per slot, its recent passwords, newest last (the redactor keeps masking an old run's). */
  const passwords = new Map<number, string[]>();
  const chains = new Map<number, Promise<unknown>>();
  /** The test server's `pg_postmaster_start_time()` when template1 was prepared. */
  let templateFor: string | null = null;
  let started = false;
  let stopped = false;
  let sweeper: NodeJS.Timeout | null = null;

  // The admin password is never handed out, but a driver error may quote the URL.
  const adminPassword = decodeURIComponent(new URL(d.adminUrl).password);
  const registerSecrets = () =>
    d.redactor.setSource(
      REDACTOR_SOURCE,
      [adminPassword, ...[...passwords.values()].flat()].filter(Boolean),
    );
  registerSecrets();

  async function prepareTemplate(): Promise<void> {
    await withClient(withDatabase(d.adminUrl, "template1"), async (c) => {
      // Every database made afterwards has them, so a slot's role need not be a superuser.
      await c.query("create extension if not exists vector");
      await c.query("create extension if not exists pgcrypto");
    });
  }

  /**
   * Revokes CONNECT from PUBLIC on every database a slot role owns (review m5). Postgres has no
   * default privilege for databases, so one a run makes (`create database`, or a later `grant`
   * by its owner) is open to every other slot's role until this runs: at each prepare and every
   * SWEEP_MS while started.
   */
  async function closeSlotDatabases(c: pg.Client): Promise<void> {
    const open = await c.query<{ datname: string }>(
      `select d.datname from pg_database d join pg_roles r on r.oid = d.datdba
        where r.rolname ~ '^polvo_t[0-9]+$'
          and (d.datacl is null
               or exists (select 1 from aclexplode(d.datacl) a
                           where a.grantee = 0 and a.privilege_type = 'CONNECT'))`,
    );
    for (const row of open.rows)
      await c.query(`revoke all on database ${ident(row.datname)} from public`);
  }

  async function sweep(): Promise<void> {
    if (stopped || !started) return;
    await withAdminClient(d.adminUrl, closeSlotDatabases).catch((err: unknown) =>
      d.log.warn({ err: d.redactor.redactError(err) }, "test databases: the CONNECT sweep failed"),
    );
  }

  async function startTimeOf(c: pg.Client): Promise<string> {
    const r = await c.query<{ t: string }>("select pg_postmaster_start_time()::text as t");
    return r.rows[0]!.t;
  }

  async function provision(slot: number): Promise<{ url: string }> {
    const name = testDbName(slot);
    // A fresh password for every run (review m4): a process the slot's last run left behind, or
    // that run's copy of the address, cannot reach the next run's data.
    const password = randomBytes(24).toString("hex");
    passwords.set(slot, [...(passwords.get(slot) ?? []), password].slice(-KEEP_PASSWORDS));
    registerSecrets();
    await withAdminClient(d.adminUrl, async (c) => {
      // The test server restarted since start (tmpfs: empty again): template1 needs its
      // extensions back before the slot's database is copied from it.
      if (templateFor !== null) {
        const now = await startTimeOf(c);
        if (now !== templateFor) {
          await prepareTemplate();
          templateFor = now;
        }
      }
      const exists = await c.query("select 1 from pg_roles where rolname = $1", [name]);
      const attrs = `login createdb nosuperuser nocreaterole noreplication nobypassrls password ${c.escapeLiteral(password)}`;
      await c.query(`${exists.rowCount ? "alter" : "create"} role ${ident(name)} ${attrs}`);
      // The new password is set: end every session the role still has, on any database.
      await c.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where usename = $1 and pid <> pg_backend_pid()",
        [name],
      );
      const owned = await c.query<{ datname: string }>(
        "select d.datname from pg_database d join pg_roles r on r.oid = d.datdba where r.rolname = $1",
        [name],
      );
      for (const row of owned.rows)
        await c.query(`drop database if exists ${ident(row.datname)} with (force)`);
      await c.query(`create database ${ident(name)} owner ${ident(name)}`);
      // By default every role may connect to every database: another slot's role must not.
      await c.query(`revoke all on database ${ident(name)} from public`);
      await closeSlotDatabases(c);
    });
    const u = new URL(d.adminUrl);
    u.username = name;
    u.password = password;
    u.pathname = `/${name}`;
    return { url: u.toString() };
  }

  return {
    async start() {
      if (sameServerAddress(d.adminUrl, d.liveUrl)) throw new Error(LIVE_SERVER_MESSAGE);
      let same: boolean;
      try {
        const q = IDENTITY_QUERIES.cluster;
        same = (await serverIdentity(d.adminUrl, q)) === (await serverIdentity(d.liveUrl, q));
      } catch {
        // The live database's user may not be allowed to call pg_control_system().
        const q = IDENTITY_QUERIES.started;
        same = (await serverIdentity(d.adminUrl, q)) === (await serverIdentity(d.liveUrl, q));
      }
      if (same) throw new Error(LIVE_SERVER_MESSAGE);
      await prepareTemplate();
      templateFor = await withClient(d.adminUrl, startTimeOf);
      started = true;
      sweeper = setInterval(() => void sweep(), SWEEP_MS);
      sweeper.unref?.();
      d.log.info({ server: serverOf(d.adminUrl) }, "test databases ready");
    },

    prepare(slot) {
      if (stopped) return Promise.reject(new Error("test databases are stopped"));
      if (!Number.isInteger(slot) || slot < 0 || slot > MAX_SLOT)
        return Promise.reject(new Error(`no such slot: ${slot}`));
      // Never hand out an address on the live server, even if `start` was skipped.
      if (sameServerAddress(d.adminUrl, d.liveUrl))
        return Promise.reject(new Error(LIVE_SERVER_MESSAGE));
      // Serialised per slot.
      const next = (chains.get(slot) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => provision(slot));
      chains.set(slot, next);
      return next;
    },

    async stop() {
      stopped = true;
      if (sweeper) clearInterval(sweeper);
      sweeper = null;
      await Promise.allSettled([...chains.values()]);
      chains.clear();
      if (started) d.log.info({}, "test databases stopped");
    },
  };
}

/** Waits between attempts to start the test databases after a failure, the last one repeated. */
export const START_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000] as const;

export interface TestDatabasesStarter {
  /** Why runs get no test database right now, or null once started. For the run's notice. */
  unavailable(): string | null;
  /** Stops retrying. Idempotent. */
  stop(): void;
}

/**
 * Starts the test databases without making the API depend on them. The first attempt is awaited:
 * a test server that is the live one throws (`LIVE_SERVER_MESSAGE`, never retried; that is a
 * setting to fix). Any other failure, such as the test server not answering yet (in the workspace
 * container it shares the API's network namespace and can only start after it), is logged and
 * retried in the background with backoff (`START_RETRY_MS`) until it starts or `stop` is called.
 * Until then runs get no test database and a `test_db_unavailable` notice (`testDatabaseEnv`).
 * `onReady` is called once, when a start succeeded.
 */
export async function startTestDatabases(
  dbs: Pick<TestDatabases, "start">,
  o: {
    log: Logger;
    redactor: SecretRedactor;
    onReady: () => void;
    delaysMs?: readonly number[];
    setTimer?: (fn: () => void, ms: number) => { unref?(): void };
    clearTimer?: (t: unknown) => void;
  },
): Promise<TestDatabasesStarter> {
  const delays = o.delaysMs ?? START_RETRY_MS;
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  let reason: string | null = "the test databases have not started yet";
  let stopped = false;
  let timer: unknown = null;
  let failures = 0;

  const ready = () => {
    reason = null;
    if (failures > 0)
      o.log.info({ attempts: failures + 1 }, "test databases: started after retrying");
    o.onReady();
  };
  const failed = (err: unknown) => {
    if (err instanceof Error && err.message === LIVE_SERVER_MESSAGE) throw err;
    const why = o.redactor.redactError(err);
    const wait = delays[Math.min(failures, delays.length - 1)]!;
    failures++;
    reason = `the test database server is not answering (${why}); polvo keeps trying`;
    const msg = `test databases unavailable: the API runs on without them (runs get no POLVO_TEST_DATABASE_URL) and tries again in ${wait / 1000} s`;
    if (failures === 1) o.log.error({ err: why }, msg);
    else o.log.warn({ err: why, attempt: failures }, msg);
    if (stopped) return;
    const t = setTimer(() => {
      timer = null;
      if (stopped) return;
      dbs.start().then(ready, (e: unknown) => {
        try {
          failed(e);
        } catch (live) {
          // The server answered and turned out to be the live one: say so, and stop trying.
          reason = LIVE_SERVER_MESSAGE;
          o.log.error({ err: o.redactor.redactError(live) }, "test databases: not started");
        }
      });
    }, wait);
    t.unref?.();
    timer = t;
  };

  try {
    await dbs.start();
    ready();
  } catch (err) {
    failed(err);
  }
  return {
    unavailable: () => reason,
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}

/**
 * The env provider of design 10.1: `POLVO_TEST_DATABASE_URL` for the run's slot. When `prepare`
 * throws, the run's log gets a `test_db_unavailable` notice and the run starts without it.
 * `ready()` false (the engine has not started the test databases): nothing, with the same notice
 * when `unavailable()` says why (the start failed and is being retried, `startTestDatabases`).
 */
export function testDatabaseEnv(
  dbs: Pick<TestDatabases, "prepare">,
  redactor: SecretRedactor,
  ready: () => boolean = () => true,
  unavailable: () => string | null = () => null,
): EnvProvider {
  return async (ctx): Promise<Record<string, string>> => {
    if (!ready()) {
      const why = unavailable();
      if (why)
        ctx.log.append({
          type: "notice",
          code: "test_db_unavailable",
          message: `No test database for this run: ${why}`,
        });
      return {};
    }
    try {
      const { url } = await dbs.prepare(ctx.slot);
      return { POLVO_TEST_DATABASE_URL: url };
    } catch (err) {
      ctx.log.append({
        type: "notice",
        code: "test_db_unavailable",
        message: `No test database for this run: ${redactor.redactError(err)}`,
      });
      return {};
    }
  };
}
