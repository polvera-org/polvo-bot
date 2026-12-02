// Tenant 0032 and 0033 / space 0008 and 0009: a harness plugin's "Subscription: longest run, in
// minutes" saved at the old default (30) moves to the new one (120), and its "Subscription: most
// turns per run" saved at 80 moves to 320. A save stores every default, so a saved default cannot
// be told from a chosen one; every one of the four harness plugins moves. Other values, other
// plugins and other settings are kept.
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { schemaNameForSpace } from "../src/index.js";
import { dropSpaceSchema, migrateLandlord, migrateTenant, TENANT_MIGRATIONS } from "../src/pg/migrate.js";
import { regexp } from "../src/sqlite/adapter.js";
import { SQLITE_SPACE_MIGRATIONS, migrateSqlite, schemaVersion } from "../src/sqlite/migrate.js";
import { BASE_URL, postgresReachable, SKIP_MESSAGE, pgOnly } from "./helpers.js";

/**
 * One space's plugin rows: plugin id → its saved config as stored JSON text, before and after.
 * The plugin id is the key of `plugin_state`, so each case is a space of its own.
 */
interface Case {
  name: string;
  before: Record<string, string>;
  after: Record<string, string>;
}

const j = (v: unknown): string => JSON.stringify(v);

const SAVED_DEFAULTS: Case = {
  name: "saved 30s and 80s of the harness plugins move; other values, plugins and keys stay",
  before: {
    claude: j({ billing: "subscription", subscriptionMaxTurns: 80, subscriptionTimeoutMin: 30 }),
    codex: j({ billing: "metered", subscriptionTimeoutMin: 30 }),
    cursor: j({ billing: "subscription", subscriptionMaxTurns: 81, subscriptionTimeoutMin: 45, defaultModel: "" }),
    antigravity: j({ subscriptionMaxTurns: 80 }),
    github: j({ subscriptionTimeoutMin: 30, subscriptionMaxTurns: 80, pollMinutes: 30 }),
  },
  after: {
    claude: j({ billing: "subscription", subscriptionMaxTurns: 320, subscriptionTimeoutMin: 120 }),
    codex: j({ billing: "metered", subscriptionTimeoutMin: 120 }),
    cursor: j({ billing: "subscription", subscriptionMaxTurns: 81, subscriptionTimeoutMin: 45, defaultModel: "" }),
    antigravity: j({ subscriptionMaxTurns: 320 }),
    github: j({ subscriptionTimeoutMin: 30, subscriptionMaxTurns: 80, pollMinutes: 30 }),
  },
};

/** The text "30" or "80" is not the number: it stays. 30.0 and 80.0 are: they move. */
const ODD_NUMBERS: Case = {
  name: "a string \"30\" or \"80\" stays; 30.0 and 80.0 move",
  before: {
    claude: '{"subscriptionTimeoutMin":"30","subscriptionMaxTurns":"80"}',
    codex: '{"subscriptionTimeoutMin":30.0,"subscriptionMaxTurns":80.0}',
  },
  after: {
    claude: '{"subscriptionTimeoutMin":"30","subscriptionMaxTurns":"80"}',
    codex: '{"subscriptionTimeoutMin":120,"subscriptionMaxTurns":320}',
  },
};

/** SQLite only (Postgres `jsonb` cannot hold it): a config that is not JSON stays as it is. */
const NOT_JSON: Case = {
  name: "a config that is not JSON stays as it is, and the upgrade goes on",
  before: { cursor: "{not json", claude: j({ subscriptionTimeoutMin: 30, subscriptionMaxTurns: 80 }) },
  after: { cursor: "{not json", claude: j({ subscriptionTimeoutMin: 120, subscriptionMaxTurns: 320 }) },
};

/** Parsed when it is JSON, so stored formatting does not matter; the text itself otherwise. */
const value = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};
const values = (rows: Record<string, string>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(rows).map(([id, text]) => [id, value(text)]));

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe.skipIf(!reachable || pgOnly)("tenant 0032: subscription run limit", () => {
  const client = new pg.Client({ connectionString: BASE_URL });
  const schemas: string[] = [];
  let tmp: string;

  const upTo0031 = (): string => {
    if (tmp) return tmp;
    tmp = mkdtempSync(join(tmpdir(), "polvo-0032-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(
      readFileSync(join(TENANT_MIGRATIONS, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 31);
    expect(journal.entries.map((e) => e.tag).at(-1)).toBe("0031_github_fork_reviews");
    writeFileSync(join(tmp, "meta/_journal.json"), JSON.stringify(journal));
    for (const e of journal.entries)
      copyFileSync(join(TENANT_MIGRATIONS, `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
    return tmp;
  };

  /** A space at 0031 with `rows`, migrated to the latest; its rows after. */
  const migrated = async (rows: Record<string, string>): Promise<Record<string, unknown>> => {
    const schemaName = schemaNameForSpace(randomUUID());
    schemas.push(schemaName);
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0031(), migrationsSchema: schemaName });
    for (const [id, config] of Object.entries(rows))
      await client.query(`insert into plugin_state (plugin_id, enabled, config) values ($1, true, $2::jsonb)`, [
        id,
        config,
      ]);
    await migrateTenant(schemaName, BASE_URL);
    const after = await client.query<{ plugin_id: string; config: unknown }>(
      `select plugin_id, config from "${schemaName}".plugin_state order by plugin_id`,
    );
    return Object.fromEntries(after.rows.map((r) => [r.plugin_id, r.config]));
  };

  beforeAll(async () => {
    await migrateLandlord(BASE_URL);
    await client.connect();
  });

  afterAll(async () => {
    await client.end().catch(() => undefined);
    if (BASE_URL) for (const s of schemas) await dropSpaceSchema(s, BASE_URL);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  for (const c of [SAVED_DEFAULTS, ODD_NUMBERS])
    it(c.name, async () => {
      expect(await migrated(c.before)).toEqual(values(c.after));
    });
});

describe("space 0008: subscription run limit", () => {
  let dir: string;
  let folder: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "polvo-0008-"));
    folder = join(dir, "upto-0007");
    mkdirSync(folder);
    const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
    for (const f of files.filter((f) => f < "0008")) copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** A space at 0007 with `rows`, migrated to the latest; its rows after, as stored text. */
  const migrated = (rows: Record<string, string>): Record<string, string> => {
    const db = new DatabaseSync(join(dir, `${randomUUID()}.db`));
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.function("regexp", { deterministic: true }, regexp);
      migrateSqlite(db, folder);
      expect(schemaVersion(db)).toBe(8);
      const insert = db.prepare("INSERT INTO plugin_state (plugin_id, enabled, config) VALUES (?, 1, ?)");
      for (const [id, config] of Object.entries(rows)) insert.run(id, config);
      migrateSqlite(db, SQLITE_SPACE_MIGRATIONS);
      const after = db.prepare("SELECT plugin_id, config FROM plugin_state ORDER BY plugin_id").all() as {
        plugin_id: string;
        config: string;
      }[];
      return Object.fromEntries(after.map((r) => [r.plugin_id, r.config]));
    } finally {
      db.close();
    }
  };

  for (const c of [SAVED_DEFAULTS, ODD_NUMBERS, NOT_JSON])
    it(c.name, () => {
      expect(values(migrated(c.before))).toEqual(values(c.after));
    });
});
