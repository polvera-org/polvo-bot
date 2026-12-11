// Postgres and SQLite schemas stay the same shape. Both are hand-written (drizzle/** and
// migrations/sqlite/**): this migrates a throwaway Postgres database and a fresh SQLite directory,
// reads back tables, columns, nullability, primary keys, foreign keys with their ON DELETE,
// unique constraints and indexes, and CHECK names, and compares them. Types differ on purpose
// (SQLite keeps timestamps and JSON as TEXT, booleans as INTEGER): each Postgres type maps to the
// SQLite type it must become, and ALLOWED lists the deliberate exceptions. Runs on the Postgres leg.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrateLandlord, migrateTenant } from "../src/pg/migrate.js";
import { LANDLORD_FILE, openSqlite } from "../src/sqlite/adapter.js";
import { BASE_URL, SKIP_MESSAGE, admin, pgOnly, postgresReachable, withDatabase } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/** One schema as both backends describe it: a sorted list of facts, one string each. */
type Shape = string[];

/** Postgres type → the SQLite declared type its column must have. */
const TYPE_MAP: Record<string, string> = {
  text: "TEXT",
  varchar: "TEXT",
  bpchar: "TEXT",
  uuid: "TEXT",
  citext: "TEXT",
  timestamptz: "TEXT",
  timestamp: "TEXT",
  date: "TEXT",
  jsonb: "TEXT",
  json: "TEXT",
  _text: "TEXT",
  _int8: "TEXT", // a JSON array
  vector: "TEXT", // pgvector: a JSON array; KNN goes through sqlite-vec's rs_embeddings_vec
  bool: "INTEGER",
  int2: "INTEGER",
  int4: "INTEGER",
  int8: "INTEGER",
  float4: "REAL",
  float8: "REAL",
  numeric: "REAL",
  bytea: "BLOB",
};

/**
 * Facts that differ between the two on purpose; anything else that differs fails the test.
 * `permission_rules_uq` is `UNIQUE NULLS NOT DISTINCT` on Postgres; SQLite has no such clause, so
 * its index folds the two nullable columns through `ifnull(…, '')`. (`transcript_seq`, below,
 * replaces a Postgres sequence on SQLite.)
 */
const ALLOWED: { pgOnly: string[]; sqliteOnly: string[] } = {
  pgOnly: ["unique permission_rules(scope,agent_id,workspace_id,tool_name,pattern)"],
  sqliteOnly: ["unique permission_rules(scope,<expr>,<expr>,tool_name,pattern)"],
};
const SQLITE_ONLY_TABLES = new Set(["transcript_seq"]);
const IGNORED_TABLES = /^(__drizzle_migrations|sqlite_.*|rs_embeddings_vec(_.*)?)$/;

const DELETE_ACTIONS: Record<string, string> = {
  a: "NO ACTION",
  r: "RESTRICT",
  c: "CASCADE",
  n: "SET NULL",
  d: "SET DEFAULT",
};

async function pgShape(c: pg.Client, schema: string): Promise<Shape> {
  const out: Shape = [];
  const cols = await c.query<{ t: string; col: string; nullable: string; type: string }>(
    `SELECT table_name AS t, column_name AS col, is_nullable AS nullable, udt_name AS type
       FROM information_schema.columns c
       JOIN information_schema.tables USING (table_schema, table_name)
      WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
    [schema],
  );
  for (const r of cols.rows) {
    if (IGNORED_TABLES.test(r.t)) continue;
    out.push(`table ${r.t}`);
    out.push(`column ${r.t}.${r.col} ${TYPE_MAP[r.type] ?? `pg:${r.type}`}`);
    out.push(`${r.nullable === "YES" ? "null" : "not null"} ${r.t}.${r.col}`);
  }
  const cons = await c.query<{ t: string; kind: string; name: string; cols: string[]; ref: string | null; refcols: string[] | null; del: string }>(
    `SELECT rel.relname::text AS t, con.contype::text AS kind, con.conname::text AS name,
            ARRAY(SELECT attname::text FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n ORDER BY k.i) AS cols,
            fr.relname::text AS ref,
            ARRAY(SELECT attname::text FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                    JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n ORDER BY k.i) AS refcols,
            con.confdeltype::text AS del
       FROM pg_constraint con
       JOIN pg_class rel ON rel.oid = con.conrelid
       JOIN pg_namespace ns ON ns.oid = rel.relnamespace
       LEFT JOIN pg_class fr ON fr.oid = con.confrelid
      WHERE ns.nspname = $1 AND con.contype IN ('f', 'c')`,
    [schema],
  );
  for (const r of cons.rows) {
    if (IGNORED_TABLES.test(r.t)) continue;
    if (r.kind === "c") out.push(`check ${r.t} ${r.name}`);
    else
      out.push(
        `fk ${r.t}(${r.cols.join(",")}) -> ${r.ref}(${r.refcols!.join(",")}) on delete ${DELETE_ACTIONS[r.del]}`,
      );
  }
  const idx = await c.query<{ t: string; primary: boolean; partial: boolean; cols: (string | null)[] }>(
    `SELECT t.relname::text AS t, i.indisprimary AS primary, i.indpred IS NOT NULL AS partial,
            ARRAY(SELECT a.attname::text FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(n, o)
                    LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n ORDER BY k.o) AS cols
       FROM pg_index i
       JOIN pg_class t ON t.oid = i.indrelid
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
      WHERE ns.nspname = $1 AND i.indisunique`,
    [schema],
  );
  for (const r of idx.rows) {
    if (IGNORED_TABLES.test(r.t)) continue;
    const cols = r.cols.map((x) => x ?? "<expr>").join(",");
    out.push(r.primary ? `pk ${r.t}(${cols})` : `unique ${r.t}(${cols})${r.partial ? " partial" : ""}`);
  }
  return [...new Set(out)].sort();
}

interface SqliteCol {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

function sqliteShape(file: string): Shape {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const out: Shape = [];
    const tables = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string; sql: string }[];
    for (const { name: t, sql } of tables) {
      if (IGNORED_TABLES.test(t) || SQLITE_ONLY_TABLES.has(t)) continue;
      out.push(`table ${t}`);
      const cols = db.prepare("SELECT * FROM pragma_table_info(?)").all(t) as unknown as SqliteCol[];
      const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
      for (const c of cols) {
        out.push(`column ${t}.${c.name} ${c.type.toUpperCase()}`);
        // SQLite lets a non-INTEGER primary key column hold NULL unless declared NOT NULL;
        // the repositories never write one, so a key column counts as NOT NULL like Postgres's.
        out.push(`${c.notnull || c.pk ? "not null" : "null"} ${t}.${c.name}`);
      }
      if (pk.length > 0) out.push(`pk ${t}(${pk.map((c) => c.name).join(",")})`);
      for (const m of sql.matchAll(/CONSTRAINT\s+"?(\w+)"?\s+CHECK/gi)) out.push(`check ${t} ${m[1]}`);
      const fks = db.prepare("SELECT * FROM pragma_foreign_key_list(?)").all(t) as unknown as {
        id: number;
        table: string;
        from: string;
        to: string | null;
        on_delete: string;
      }[];
      for (const id of new Set(fks.map((f) => f.id))) {
        const parts = fks.filter((f) => f.id === id);
        const ref = parts[0]!.table;
        const to = parts.map(
          (f, i) => f.to ?? sqlitePk(db, ref)[i] ?? "?",
        );
        out.push(
          `fk ${t}(${parts.map((f) => f.from).join(",")}) -> ${ref}(${to.join(",")}) on delete ${parts[0]!.on_delete}`,
        );
      }
      const indexes = db.prepare("SELECT * FROM pragma_index_list(?)").all(t) as unknown as {
        name: string;
        unique: number;
        origin: string;
        partial: number;
      }[];
      for (const ix of indexes) {
        if (!ix.unique || ix.origin === "pk") continue;
        const info = db.prepare("SELECT * FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno").all(ix.name) as unknown as { name: string | null }[];
        out.push(`unique ${t}(${info.map((x) => x.name ?? "<expr>").join(",")})${ix.partial ? " partial" : ""}`);
      }
    }
    return [...new Set(out)].sort();
  } finally {
    db.close();
  }
}

function sqlitePk(db: DatabaseSync, table: string): string[] {
  const cols = db.prepare("SELECT name, pk FROM pragma_table_info(?)").all(table) as unknown as SqliteCol[];
  return cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
}

/** What one side has and the other does not, minus the allowed differences. */
function diff(pgSide: Shape, sqliteSide: Shape) {
  const p = new Set(pgSide);
  const s = new Set(sqliteSide);
  return {
    pgOnly: pgSide.filter((x) => !s.has(x) && !ALLOWED.pgOnly.includes(x)),
    sqliteOnly: sqliteSide.filter((x) => !p.has(x) && !ALLOWED.sqliteOnly.includes(x)),
  };
}

describe.skipIf(!reachable || pgOnly)("Postgres and SQLite schema parity", () => {
  const base = new URL(BASE_URL ?? "postgres://invalid/x");
  const dbName = `${base.pathname.slice(1)}_par_${randomBytes(4).toString("hex")}`;
  const url = withDatabase(BASE_URL ?? "postgres://invalid/x", dbName);
  const schema = `space_${"0".repeat(31)}1`;
  let dir: string;
  let client: pg.Client;

  beforeAll(async () => {
    await admin(BASE_URL!, (c) => c.query(`CREATE DATABASE "${dbName}"`));
    await migrateLandlord(url);
    await migrateTenant(schema, url);
    client = new pg.Client({ connectionString: url });
    await client.connect();
    dir = mkdtempSync(join(tmpdir(), "polvo-parity-"));
    const s = openSqlite(dir);
    s.migrateSpace(schema);
    await s.close();
  });

  afterAll(async () => {
    await client?.end();
    if (dir) rmSync(dir, { recursive: true, force: true });
    await admin(BASE_URL!, (c) => c.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`));
  });

  /** Both sides read something real: tables, foreign keys, uniques and checks. */
  const nonTrivial = (shape: Shape) => {
    for (const kind of ["table", "fk", "unique", "check", "not null"])
      expect(shape.some((x) => x.startsWith(`${kind} `)), kind).toBe(true);
  };

  it("the landlord", async () => {
    const pgSide = await pgShape(client, "public");
    const sqliteSide = sqliteShape(join(dir, LANDLORD_FILE));
    nonTrivial(pgSide);
    nonTrivial(sqliteSide);
    expect(diff(pgSide, sqliteSide)).toEqual({ pgOnly: [], sqliteOnly: [] });
  });

  it("a space", async () => {
    const pgSide = await pgShape(client, schema);
    const sqliteSide = sqliteShape(join(dir, "spaces", `${schema}.db`));
    nonTrivial(pgSide);
    nonTrivial(sqliteSide);
    expect(diff(pgSide, sqliteSide)).toEqual({ pgOnly: [], sqliteOnly: [] });
  });
});

it("keeps change proposal kinds and states in wire order", async () => {
  const db = await import("../src/types.js");
  const wire = await import("../../shared/src/change-proposals.js");
  expect(db.CHANGE_PROPOSAL_KINDS).toEqual(wire.CHANGE_PROPOSAL_KINDS);
  expect(db.CHANGE_PROPOSAL_STATES).toEqual(wire.CHANGE_PROPOSAL_STATES);
});

it("keeps prompt version sources in wire order", async () => {
  const db = await import("../src/types.js");
  const wire = await import("../../shared/src/agents.js");
  expect(db.PROMPT_VERSION_SOURCES).toEqual(wire.PROMPT_VERSION_SOURCES);
});
