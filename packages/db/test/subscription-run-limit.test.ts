// Tenant 0032 / space 0008: a harness plugin's "Subscription: longest run, in minutes" saved at the
// old default (30) moves to the new one (120). A save stores every default, so a saved 30 cannot be
// told from a chosen one; every 30 of the four harness plugins moves. Other values, other plugins
// and other settings are kept.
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

/** Before the migration: plugin id → its saved config. */
const BEFORE: Record<string, Record<string, unknown>> = {
  claude: { billing: "subscription", subscriptionMaxTurns: 80, subscriptionTimeoutMin: 30 },
  codex: { billing: "metered", subscriptionTimeoutMin: 30 },
  cursor: { billing: "subscription", subscriptionTimeoutMin: 45, defaultModel: "" },
  antigravity: { subscriptionMaxTurns: 40 },
  github: { subscriptionTimeoutMin: 30, pollMinutes: 30 },
};

/** After it: only the harness plugins' 30s moved. */
const AFTER: Record<string, Record<string, unknown>> = {
  ...BEFORE,
  claude: { billing: "subscription", subscriptionMaxTurns: 80, subscriptionTimeoutMin: 120 },
  codex: { billing: "metered", subscriptionTimeoutMin: 120 },
};

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe.skipIf(!reachable || pgOnly)("tenant 0032: subscription run limit", () => {
  const schemaName = schemaNameForSpace(randomUUID());
  const client = new pg.Client({ connectionString: BASE_URL });
  let tmp: string;

  const upTo0031 = (): string => {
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

  beforeAll(async () => {
    await migrateLandlord(BASE_URL);
    await client.connect();
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0031(), migrationsSchema: schemaName });
    for (const [id, config] of Object.entries(BEFORE))
      await client.query(`insert into plugin_state (plugin_id, enabled, config) values ($1, true, $2)`, [id, config]);
    await migrateTenant(schemaName, BASE_URL);
  });

  afterAll(async () => {
    await client.end().catch(() => undefined);
    if (BASE_URL) await dropSpaceSchema(schemaName, BASE_URL);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("moves the harness plugins' saved 30 to 120 and keeps everything else", async () => {
    const rows = await client.query<{ plugin_id: string; config: Record<string, unknown> }>(
      `select plugin_id, config from plugin_state order by plugin_id`,
    );
    expect(Object.fromEntries(rows.rows.map((r) => [r.plugin_id, r.config]))).toEqual(AFTER);
  });
});

describe("space 0008: subscription run limit", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "polvo-0008-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("moves the harness plugins' saved 30 to 120 and keeps everything else", () => {
    const folder = join(dir, "upto-0007");
    mkdirSync(folder);
    const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
    for (const f of files.filter((f) => f < "0008")) copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
    const db = new DatabaseSync(join(dir, "space-0007.db"));
    db.exec("PRAGMA foreign_keys = ON");
    db.function("regexp", { deterministic: true }, regexp);
    migrateSqlite(db, folder);
    expect(schemaVersion(db)).toBe(8);
    const insert = db.prepare("INSERT INTO plugin_state (plugin_id, enabled, config) VALUES (?, 1, ?)");
    for (const [id, config] of Object.entries(BEFORE)) insert.run(id, JSON.stringify(config));

    migrateSqlite(db, SQLITE_SPACE_MIGRATIONS);
    const rows = db.prepare("SELECT plugin_id, config FROM plugin_state ORDER BY plugin_id").all() as {
      plugin_id: string;
      config: string;
    }[];
    expect(Object.fromEntries(rows.map((r) => [r.plugin_id, JSON.parse(r.config)]))).toEqual(AFTER);
    db.close();
  });
});
