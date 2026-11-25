import pg from "pg";

import { sleep } from "@polvo/base";

import { DbError } from "../db-error.js";
/**
 * Server-level work on a test Postgres, for test suites (`@polvo/db/testing`): whole databases,
 * never rows. `url` is a role that may create databases. Names are checked before they reach SQL
 * (identifiers cannot be bound).
 */

const NAME_RE = /^[a-z_][a-z0-9_]*$/;
const CONNECT_TIMEOUT_MS = 5_000;

function checked(name: string): string {
  if (!NAME_RE.test(name)) throw new DbError("invalid", `invalid database name: ${name}`);
  return name;
}

async function withAdmin<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => undefined); // ignore: the client is done with either way
  }
}

/** Connects and runs `SELECT 1`; throws when the server does not answer. */
export async function pingServer(url: string): Promise<void> {
  await withAdmin(url, (c) => c.query("SELECT 1"));
}

/**
 * Creates `name`, empty or as a copy of `template` (`CREATE DATABASE … TEMPLATE`, a file copy).
 * A copy that collides with a connection still closing on the template is retried.
 */
export async function createDatabase(url: string, name: string, template?: string): Promise<void> {
  const from = template === undefined ? "" : ` TEMPLATE ${checked(template)}`;
  await withAdmin(url, async (c) => {
    for (let attempt = 1; ; attempt++) {
      try {
        await c.query(`CREATE DATABASE ${checked(name)}${from}`);
        return;
      } catch (err) {
        // 55006 object_in_use: "source database is being accessed by other users".
        if (!template || (err as { code?: string }).code !== "55006" || attempt >= 5) throw err;
        await sleep(200 * attempt);
      }
    }
  });
}

/** Drops `name`, ending its connections. Nothing when it does not exist. Irreversible. */
export async function dropDatabase(url: string, name: string): Promise<void> {
  await withAdmin(url, (c) => c.query(`DROP DATABASE IF EXISTS ${checked(name)} WITH (FORCE)`));
}

/** Databases whose name starts with `prefix`. */
export async function listDatabases(url: string, prefix: string): Promise<string[]> {
  return withAdmin(url, async (c) => {
    const { rows } = await c.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE starts_with(datname, $1) ORDER BY datname",
      [prefix],
    );
    return rows.map((r) => r.datname);
  });
}

/** Refuses new connections to `name`: a template must have none while it is copied. */
export async function refuseConnections(url: string, name: string): Promise<void> {
  await withAdmin(url, (c) =>
    c.query(`ALTER DATABASE ${checked(name)} WITH ALLOW_CONNECTIONS false`),
  );
}
