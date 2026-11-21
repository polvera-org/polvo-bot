// One migrated template database per test run (vitest `globalSetup`). Every test file used to
// migrate a fresh database from scratch; now `createTestDatabase()` copies the template
// (`CREATE DATABASE x TEMPLATE polvo_tpl_…`, a file copy; see ./test-db.ts) and the migrations
// run once. Nothing here may import `vitest` at runtime: globalSetup runs outside the workers.
//
// The template is named `polvo_tpl_<unix seconds>_<hex>`, migrated, closed to connections (a copy
// fails while anyone is connected to its source) and dropped at teardown. A run that crashed
// before its teardown leaves its template behind: the next run drops templates older than
// STALE_AFTER_S, which no live run reaches. Without TEST_DATABASE_URL, or when Postgres does not
// answer, nothing is created and the files create and migrate their own database as before.
import { randomBytes } from "node:crypto";

import { migrateAll } from "@polvo/db";
import pg from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** The run's migrated template database, or null when there is none (copy nothing). */
    polvoTemplateDb: string | null;
  }
}

const TEST_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;
const TEMPLATE_RE = /^polvo_tpl_(\d+)_[0-9a-f]+$/;
const STALE_AFTER_S = 6 * 3600;

// Both the api config and the e2e config list this file, so a run of both projects calls `setup`
// twice in one process (each project loads its own copy of this module): the second reuses the
// first's template, and only the first drops it.
const SHARED = Symbol.for("polvo.api-tests.template-db");
type Shared = { [SHARED]?: string | null };

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: TEST_URL, connectionTimeoutMillis: 5000 });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => undefined);
  }
}

/** Drops the templates of runs that ended without their teardown. */
async function dropStale(c: pg.Client): Promise<void> {
  const { rows } = await c.query<{ datname: string }>("select datname from pg_database where datname like 'polvo\\_tpl\\_%'");
  const now = Date.now() / 1000;
  for (const { datname } of rows) {
    const m = TEMPLATE_RE.exec(datname);
    if (m && now - Number(m[1]) > STALE_AFTER_S) await c.query(`drop database if exists ${datname} with (force)`);
  }
}

/**
 * Whether the database TEST_DATABASE_URL names may hold this run's templates. Creating and dropping
 * `polvo_tpl_*` databases is only for a test server: the name must say so (`test`, `ci` or
 * `check`, as `polvo_ci` in CI and `polvo_check_*` on the homelab), and the live database's name,
 * `polvo`, is refused outright. Refused: no template, and every file migrates its own database.
 */
export function templateAllowed(database: string): boolean {
  const name = database.toLowerCase();
  if (name === "polvo") return false;
  return /test|ci|check/.test(name);
}

async function createTemplate(): Promise<string | null> {
  if (!TEST_URL) return null;
  const database = decodeURIComponent(new URL(TEST_URL).pathname.slice(1));
  if (!templateAllowed(database)) {
    console.warn(
      `[api tests] no template database: "${database}" does not look like a test database (its name needs test, ci or check); each file migrates its own`,
    );
    return null;
  }
  const name = `polvo_tpl_${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString("hex")}`;
  const started = Date.now();
  try {
    await admin(async (c) => {
      await dropStale(c);
      await c.query(`create database ${name}`);
    });
  } catch {
    // Not reachable: the suites decide whether that skips or fails (POLVO_REQUIRE_TEST_DB).
    return null;
  }
  const url = new URL(TEST_URL);
  url.pathname = `/${name}`;
  try {
    await migrateAll(url.toString());
    await admin((c) => c.query(`alter database ${name} with allow_connections false`));
  } catch (err) {
    await dropTemplate(name);
    throw err;
  }
  console.log(`[api tests] template database ${name} migrated in ${Date.now() - started} ms`);
  return name;
}

async function dropTemplate(name: string): Promise<void> {
  await admin((c) => c.query(`drop database if exists ${name} with (force)`));
}

export default async function setup(project: TestProject): Promise<(() => Promise<void>) | undefined> {
  const shared = globalThis as Shared;
  if (shared[SHARED] !== undefined) {
    project.provide("polvoTemplateDb", shared[SHARED]);
    return undefined;
  }
  const name = await createTemplate();
  shared[SHARED] = name;
  project.provide("polvoTemplateDb", name);
  if (!name) return undefined;
  return async () => {
    await dropTemplate(name);
    console.log(`[api tests] template database ${name} dropped`);
  };
}
