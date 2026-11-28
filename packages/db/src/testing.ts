/**
 * `@polvo/db/testing`: what the other packages' tests need from the database, so that no test
 * outside this package opens a connection, imports a driver or writes SQL. Test code only.
 *
 * - {@link openTestDatabase}: the open database for a test file, with throwaway spaces and users.
 * - Fixture rows: rows a test plants or inspects that no repository function writes or reads
 *   (`insertRow`, `updateRows`, `selectRows`, `countRows`), by table and column name. Values are
 *   encoded like the repositories' (dates, booleans, plain objects as JSON); rows come back as the
 *   driver returns them.
 * - Test servers: whole Postgres databases (`createDatabase`, `dropDatabase`, …), for suites that
 *   give each file a database of its own.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bool, json, ts } from "./codec.js";
import type { DbConfig } from "./config.js";
import type { Db, SpaceRef } from "./db.js";
import { closeDatabase, openDatabase } from "./lifecycle.js";
import type { OpenDatabase } from "./lifecycle.js";
import { migrateLandlord } from "./pg/migrate.js";
import { nextSeq } from "./repos/conversation-rows.js";
import { stamp } from "./repos/rows.js";
import { destroySpace, provisionSpace } from "./repos/landlord.js";
import type { Space } from "./repos/landlord.js";
import { onLandlord, onSpace } from "./scope.js";
import { sql } from "./sql.js";
import type { Sql } from "./sql.js";
import { LANDLORD_FILE, activeSqlite, openSqlite, useSpaceTemplate } from "./sqlite/adapter.js";
import { SQLITE_LANDLORD_MIGRATIONS, SQLITE_SPACE_MIGRATIONS } from "./sqlite/migrate.js";
import type { SessionKind } from "./types.js";

export {
  createDatabase,
  dropDatabase,
  listDatabases,
  pingServer,
  refuseConnections,
} from "./pg/admin.js";

// ── The test file's database ─────────────────────────────────────────────────────────────────

export interface TestDatabase {
  /** A fresh space with its own owner, migrated; destroyed by `close`. */
  space(o?: { name?: string; timezone?: string }): Promise<Space>;
  /** A landlord user; deleted by `close`. */
  user(o?: { name?: string; email?: string }): Promise<string>;
  /** Destroys what this file made, then closes the database. */
  close(): Promise<void>;
}

/**
 * Opens `cfg` for a test file (Postgres: the pool, landlord migrated; SQLite: the directory) and
 * tracks the spaces and users the file makes. `max`: the Postgres pool size. SQLite: `cfg.dir` is
 * the file's own (deleted by `close`), and its landlord and every new space start as copies of
 * migrated templates ({@link prepareSqliteDir}).
 */
export async function openTestDatabase(
  cfg: DbConfig,
  o: { max?: number } = {},
): Promise<TestDatabase> {
  await closeDatabase();
  if (cfg.kind === "postgres") await migrateLandlord(cfg.url);
  else await prepareSqliteDir(cfg.dir);
  const open: OpenDatabase = openDatabase(cfg, { max: o.max ?? 4 });
  const spaceIds: string[] = [];
  const userIds: string[] = [];
  const user = async (u: { name?: string; email?: string } = {}): Promise<string> => {
    const id = await createTestUser(u);
    userIds.push(id);
    return id;
  };
  return {
    user,
    async space(s = {}) {
      const ownerUserId = await user();
      const space = await provisionSpace({
        name: s.name ?? "Test",
        slug: `t-${randomBytes(5).toString("hex")}`,
        ownerUserId,
        ...(s.timezone ? { timezone: s.timezone } : {}),
      });
      spaceIds.push(space.id);
      return space;
    },
    async close() {
      if (cfg.kind === "sqlite") {
        await open.close();
        useSpaceTemplate(undefined);
        rmSync(cfg.dir, { recursive: true, force: true });
        return;
      }
      // ignore: best-effort teardown of a test's rows; the test database is dropped after
      for (const id of spaceIds) await destroySpace(id).catch(() => undefined);
      if (userIds.length > 0)
        await onLandlord((db) =>
          db.run(sql`DELETE FROM "user" WHERE id IN ${sql.in(userIds)}`),
        ).catch(() => undefined); // ignore: best-effort teardown, as above
      await open.close();
    },
  };
}

// ── SQLite templates ─────────────────────────────────────────────────────────────────────────

let templates: Promise<{ landlord: string; space: string }> | undefined;

/**
 * The migrated landlord and space files for this code's migrations: built once, then kept under
 * the temp dir in a folder named by a hash of the migration files (so any process, run or file
 * reuses it, and a changed migration gets a new one).
 */
function sqliteTemplates(): Promise<{ landlord: string; space: string }> {
  templates ??= (async () => {
    const h = createHash("sha256");
    for (const folder of [SQLITE_LANDLORD_MIGRATIONS, SQLITE_SPACE_MIGRATIONS])
      for (const f of readdirSync(folder).sort()) h.update(f).update(readFileSync(join(folder, f)));
    const dir = join(tmpdir(), `polvo-sqlite-template-${h.digest("hex").slice(0, 16)}`);
    const files = { landlord: join(dir, LANDLORD_FILE), space: join(dir, "space.db") };
    if (existsSync(dir)) return files;
    const build = mkdtempSync(`${dir}-build-`);
    const db = openSqlite(build);
    const name = `space_${"0".repeat(32)}`;
    db.migrateSpace(name);
    const spaceFile = db.spacePath(name);
    await db.close();
    renameSync(spaceFile, join(build, "space.db"));
    rmSync(join(build, "spaces"), { recursive: true, force: true });
    try {
      renameSync(build, dir); // atomic: a folder that exists is complete
    } catch {
      // ignore: another process made it first
      rmSync(build, { recursive: true, force: true });
    }
    return files;
  })();
  return templates;
}

/**
 * Readies an empty SQLite test directory: the landlord file is a copy of the migrated template,
 * and spaces made while it is open start as copies of the space template.
 */
export async function prepareSqliteDir(dir: string): Promise<void> {
  const t = await sqliteTemplates();
  copyFileSync(t.landlord, join(dir, LANDLORD_FILE));
  useSpaceTemplate(t.space);
}

/** A landlord user (`test_<uuid>` unless `id` is given); returns its id. */
export async function createTestUser(
  u: { id?: string; name?: string; email?: string } = {},
): Promise<string> {
  const id = u.id ?? `test_${randomUUID()}`;
  await onLandlord((db) => {
    const at = stamp(db.kind);
    return db.run(sql`
      INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
      VALUES (${id}, ${u.name ?? "Test"}, ${u.email ?? `${id}@test.invalid`},
        ${bool.enc(false, db.kind)}, ${at}, ${at})`);
  });
  return id;
}

// ── Fixture rows ─────────────────────────────────────────────────────────────────────────────

/** Column name → value. */
export type Fields = Record<string, unknown>;

/** A space's tables, or the landlord's with `null`. */
const on = <T>(space: SpaceRef | null, fn: (db: Db) => Promise<T>): Promise<T> =>
  space ? onSpace(space, fn) : onLandlord(fn);

function enc(v: unknown, db: Db): unknown {
  if (v instanceof Date) return ts.enc(v, db.kind);
  if (typeof v === "boolean") return bool.enc(v, db.kind);
  if (v !== null && typeof v === "object" && !Array.isArray(v) && !Buffer.isBuffer(v))
    return json<unknown>().enc(v, db.kind);
  return v;
}

function where(db: Db, w: Fields): Sql {
  const parts = Object.entries(w).map(([k, v]) =>
    v === null ? sql`${sql.id(k)} IS NULL` : sql`${sql.id(k)} = ${enc(v, db)}`,
  );
  return parts.length === 0 ? sql`` : sql` WHERE ${sql.join(parts, sql` AND `)}`;
}

/** Inserts one row as given: no id, timestamp or default is filled in. */
export function insertRow(space: SpaceRef | null, table: string, row: Fields): Promise<void> {
  const cols = Object.keys(row);
  return on(space, async (db) => {
    await db.run(sql`INSERT INTO ${sql.id(table)} (${sql.join(cols.map((c) => sql`${sql.id(c)}`))})
      VALUES (${sql.join(cols.map((c) => sql`${enc(row[c], db)}`))})`);
  });
}

/** Sets `patch` on the rows matching `match` (equality; `null` matches NULL). Returns the count. */
export function updateRows(
  space: SpaceRef | null,
  table: string,
  match: Fields,
  patch: Fields,
): Promise<number> {
  return on(space, async (db) => {
    const set = sql.join(Object.entries(patch).map(([k, v]) => sql`${sql.id(k)} = ${enc(v, db)}`));
    return (await db.run(sql`UPDATE ${sql.id(table)} SET ${set}${where(db, match)}`)).changes;
  });
}

/** Deletes the rows matching `match` (every row when it is empty). Returns the count. */
export function deleteRows(
  space: SpaceRef | null,
  table: string,
  match: Fields = {},
): Promise<number> {
  return on(
    space,
    async (db) => (await db.run(sql`DELETE FROM ${sql.id(table)}${where(db, match)}`)).changes,
  );
}

/** The rows matching `match`, every column, as the driver returns them. */
export function selectRows<R = Fields>(
  space: SpaceRef | null,
  table: string,
  match: Fields = {},
): Promise<R[]> {
  return on(space, (db) => db.all<R>(sql`SELECT * FROM ${sql.id(table)}${where(db, match)}`));
}

/** How many rows match `match`. */
export async function countRows(
  space: SpaceRef | null,
  table: string,
  match: Fields = {},
): Promise<number> {
  const row = await on(space, (db) =>
    db.one<{ n: unknown }>(sql`SELECT count(*) AS n FROM ${sql.id(table)}${where(db, match)}`),
  );
  return Number(row?.n ?? 0);
}

/**
 * Renames `table` out of the way (a broken space for error-path tests); the returned function
 * puts it back.
 */
export async function hideTable(space: SpaceRef, table: string): Promise<() => Promise<void>> {
  const hidden = `${table}_hidden`;
  await onSpace(space, (db) =>
    db.run(sql`ALTER TABLE ${sql.id(table)} RENAME TO ${sql.id(hidden)}`),
  );
  return async () => {
    await onSpace(space, (db) =>
      db.run(sql`ALTER TABLE ${sql.id(hidden)} RENAME TO ${sql.id(table)}`),
    );
  };
}

/** The storage names of every space that exists: Postgres schemas, SQLite files. */
export async function listSpaceStorage(): Promise<string[]> {
  const kind = await onLandlord((db) => Promise.resolve(db.kind));
  if (kind === "sqlite")
    return readdirSync(join(activeSqlite().dir, "spaces"))
      .filter((f) => f.endsWith(".db"))
      .map((f) => f.slice(0, -3))
      .sort();
  const rows = await onLandlord((db) =>
    db.all<{ s: string }>(sql`SELECT schema_name AS s FROM information_schema.schemata
      WHERE schema_name LIKE 'space\\_%' ORDER BY schema_name`),
  );
  return rows.map((r) => r.s);
}

/**
 * Every row of every table, the landlord's and each space's, as text (`<table>` and the row as
 * JSON): for tests that look for a secret anywhere in the database.
 */
export async function dumpRows(): Promise<{ table: string; text: string }[]> {
  const out: { table: string; text: string }[] = [];
  const dump = async (db: Db, prefix: string): Promise<void> => {
    const tables =
      db.kind === "pg"
        ? await db.all<{ t: string }>(sql`SELECT table_name AS t FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY 1`)
        : await db.all<{ t: string }>(sql`SELECT name AS t FROM sqlite_master
            WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY 1`);
    for (const { t } of tables) {
      if (!/^[a-z_][a-z0-9_]*$/.test(t)) continue;
      for (const row of await db.all(sql`SELECT * FROM ${sql.id(t)}`))
        out.push({ table: `${prefix}${t}`, text: JSON.stringify(row) });
    }
  };
  const spaces = await onLandlord(async (db) => {
    await dump(db, "");
    return db.all<{ id: string; schema_name: string }>(sql`SELECT id, schema_name FROM spaces`);
  });
  for (const s of spaces)
    await onSpace({ id: s.id, schemaName: s.schema_name }, (db) => dump(db, `${s.schema_name}.`));
  return out;
}

// ── Engine-shaped rows ───────────────────────────────────────────────────────────────────────
// Tests against fake engine services get ids of sessions, runs and messages that only exist in
// memory; these write matching rows (once) so foreign keys to them hold.

/** A session row with a given id; nothing when it exists. */
export function insertFixtureSession(
  space: SpaceRef,
  s: {
    id: string;
    kind?: SessionKind;
    agentId: string | null;
    automationId?: string;
    originKind?: string;
  },
): Promise<void> {
  return onSpace(space, async (db) => {
    const at = stamp(db.kind);
    await db.run(sql`
      INSERT INTO sessions (id, kind, agent_id, origin_kind, automation_id, last_activity_at,
        created_at, updated_at)
      VALUES (${s.id}, ${s.kind ?? "chat"}, ${s.agentId}, ${s.originKind ?? "owner"},
        ${s.automationId ?? null}, ${at}, ${at}, ${at})
      ON CONFLICT DO NOTHING`);
  });
}

/** A run row with a given id; nothing when it exists. */
export function insertFixtureRun(
  space: SpaceRef,
  r: { id: string; sessionId: string; agentId: string; harness: string; status: string },
): Promise<void> {
  return onSpace(space, async (db) => {
    const at = stamp(db.kind);
    await db.run(sql`
      INSERT INTO runs (id, session_id, seq, agent_id, harness, status, root_run_id, created_at,
        updated_at)
      VALUES (${r.id}, ${r.sessionId}, ${await nextSeq(db)}, ${r.agentId}, ${r.harness},
        ${r.status}, ${r.id}, ${at}, ${at})
      ON CONFLICT DO NOTHING`);
  });
}

/** A message row with a given id; nothing when it exists. */
export function insertFixtureMessage(
  space: SpaceRef,
  m: { id: string; sessionId: string; authorKind: string; text: string; card: unknown },
): Promise<void> {
  return onSpace(space, async (db) => {
    const at = stamp(db.kind);
    await db.run(sql`
      INSERT INTO messages (id, session_id, seq, author_kind, text, card, created_at, updated_at)
      VALUES (${m.id}, ${m.sessionId}, ${await nextSeq(db)}, ${m.authorKind}, ${m.text},
        ${m.card == null ? null : json<unknown>().enc(m.card, db.kind)}, ${at}, ${at})
      ON CONFLICT DO NOTHING`);
  });
}
