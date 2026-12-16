// Tenant 0050 / space 0026 (#623): the GitHub plugin's bundled review automations and their steps
// are gone. Every copy installed from them is deleted (switched off, kept); an automation of the
// owner's own that uses one of the removed steps is switched off with a reason; anything else, and
// what was already deleted or off, is left as it was.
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
import { SQLITE_SPACE_MIGRATIONS, latestSqliteVersion, migrateSqlite, schemaVersion } from "../src/sqlite/migrate.js";
import { BASE_URL, postgresReachable, SKIP_MESSAGE, pgOnly } from "./helpers.js";

const REASON =
  "It uses a GitHub step that was removed: review, ask me, fix or bring up to date. Replace that step, then switch it on again.";

/** One automation row before the upgrade. `graph` is stored JSON text. */
interface Row {
  name: string;
  enabled: boolean;
  graph: string;
  sourcePlugin?: string;
  sourceKey?: string;
  sourceInstance?: string;
  deleted?: boolean;
  disabledReason?: string;
}

/** What the upgrade left of a row. */
interface After {
  enabled: boolean;
  deleted: boolean;
  disabledReason: string | null;
}

const step = (type: string) => ({ id: type.replace(".", "_"), type, config: {} });
const graphOf = (...types: string[]) =>
  JSON.stringify({ nodes: [step("github.pull_request"), ...types.map(step)], edges: [] });

const ROWS: Row[] = [
  // The three managed copies, one of them edited and one switched off: all deleted.
  { name: "review", enabled: true, graph: graphOf("github.review"), sourcePlugin: "github", sourceKey: "github/review-prs", sourceInstance: "acme/app" },
  { name: "fix", enabled: false, graph: graphOf("github.review", "github.fix"), sourcePlugin: "github", sourceKey: "github/review-fix-prs", sourceInstance: "acme/app" },
  { name: "resolve", enabled: true, graph: graphOf("github.comment"), sourcePlugin: "github", sourceKey: "github/review-resolve-prs", sourceInstance: "acme/site" },
  // A duplicate the owner made of one: no source, so it is switched off and says why.
  { name: "mine", enabled: true, graph: graphOf("github.review", "github.escalate") },
  { name: "mine sync", enabled: true, graph: graphOf("github.sync") },
  // Already off: left off, with its own reason.
  { name: "mine off", enabled: false, graph: graphOf("github.fix"), disabledReason: "plugin_disabled" },
  // Only the steps that stay, a core automation, another plugin's copy: untouched.
  { name: "kept github", enabled: true, graph: graphOf("github.comment", "github.label", "github.list_prs") },
  { name: "core", enabled: true, graph: JSON.stringify({ nodes: [{ id: "t", type: "core.manual", config: {} }], edges: [] }), sourcePlugin: "bundles", sourceKey: "core/morning-brief" },
  { name: "slack copy", enabled: true, graph: graphOf("github.review"), sourcePlugin: "slack", sourceKey: "github/review-prs" },
  // A step whose name only mentions a removed type in its config: untouched.
  { name: "words", enabled: true, graph: JSON.stringify({ nodes: [{ id: "t", type: "core.send_message", config: { text: "github.review" } }], edges: [] }) },
  // A graph with no node list, or a node list that is not a list: untouched. Odd items in a list
  // are passed over.
  { name: "odd", enabled: true, graph: JSON.stringify({ edges: [] }) },
  { name: "odd map", enabled: true, graph: JSON.stringify({ nodes: { a: { type: "github.fix" } }, edges: [] }) },
  { name: "odd items", enabled: true, graph: JSON.stringify({ nodes: ["github.fix", 3, null, { type: "github.fix" }], edges: [] }) },
  // A deleted copy: untouched.
  { name: "gone", enabled: false, graph: graphOf("github.review"), sourcePlugin: "github", sourceKey: "github/review-prs", sourceInstance: "acme/old", deleted: true },
];

const EXPECTED: Record<string, After> = {
  review: { enabled: false, deleted: true, disabledReason: null },
  fix: { enabled: false, deleted: true, disabledReason: null },
  resolve: { enabled: false, deleted: true, disabledReason: null },
  mine: { enabled: false, deleted: false, disabledReason: REASON },
  "mine sync": { enabled: false, deleted: false, disabledReason: REASON },
  "mine off": { enabled: false, deleted: false, disabledReason: "plugin_disabled" },
  "kept github": { enabled: true, deleted: false, disabledReason: null },
  core: { enabled: true, deleted: false, disabledReason: null },
  "slack copy": { enabled: false, deleted: false, disabledReason: REASON },
  words: { enabled: true, deleted: false, disabledReason: null },
  odd: { enabled: true, deleted: false, disabledReason: null },
  "odd map": { enabled: true, deleted: false, disabledReason: null },
  "odd items": { enabled: false, deleted: false, disabledReason: REASON },
  gone: { enabled: false, deleted: true, disabledReason: null },
};

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe.skipIf(!reachable || pgOnly)("tenant 0050: the GitHub plugin's bundled automations retire", () => {
  const client = new pg.Client({ connectionString: BASE_URL });
  const schemas: string[] = [];
  let tmp: string;

  const upTo0049 = (): string => {
    if (tmp) return tmp;
    tmp = mkdtempSync(join(tmpdir(), "polvo-0050-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(readFileSync(join(TENANT_MIGRATIONS, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((e) => e.idx <= 49);
    expect(journal.entries.map((e) => e.tag).at(-1)).toBe("0049_drop_pages");
    writeFileSync(join(tmp, "meta/_journal.json"), JSON.stringify(journal));
    for (const e of journal.entries) copyFileSync(join(TENANT_MIGRATIONS, `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
    return tmp;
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

  it("deletes the copies, switches off the owner's automations that use a removed step, and leaves the rest", async () => {
    const schemaName = schemaNameForSpace(randomUUID());
    schemas.push(schemaName);
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0049(), migrationsSchema: schemaName });
    for (const r of ROWS)
      await client.query(
        `insert into automations (name, enabled, graph, source_plugin, source_key, source_instance, deleted_at, disabled_reason)
         values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8)`,
        [r.name, r.enabled, r.graph, r.sourcePlugin ?? null, r.sourceKey ?? null, r.sourceInstance ?? null, r.deleted ? new Date("2026-01-01T00:00:00Z") : null, r.disabledReason ?? null],
      );
    await migrateTenant(schemaName, BASE_URL);
    const after = await client.query<{ name: string; enabled: boolean; deleted_at: Date | null; disabled_reason: string | null }>(
      `select name, enabled, deleted_at, disabled_reason from "${schemaName}".automations`,
    );
    expect(
      Object.fromEntries(after.rows.map((r) => [r.name, { enabled: r.enabled, deleted: r.deleted_at !== null, disabledReason: r.disabled_reason }])),
    ).toEqual(EXPECTED);
    // A row deleted before keeps the time it was deleted.
    expect(after.rows.find((r) => r.name === "gone")!.deleted_at).toEqual(new Date("2026-01-01T00:00:00Z"));
  });
});

describe("space 0026: the GitHub plugin's bundled automations retire", () => {
  let dir: string;
  let folder: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "polvo-0026-"));
    folder = join(dir, "upto-0025");
    mkdirSync(folder);
    const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
    for (const f of files.filter((f) => f < "0026")) copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("deletes the copies, switches off the owner's automations that use a removed step, and leaves the rest", () => {
    const db = new DatabaseSync(join(dir, `${randomUUID()}.db`));
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.function("regexp", { deterministic: true }, regexp);
      migrateSqlite(db, folder);
      expect(schemaVersion(db)).toBe(26);
      const insert = db.prepare(
        `INSERT INTO automations (id, name, enabled, graph, source_plugin, source_key, source_instance, deleted_at, disabled_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of ROWS)
        insert.run(randomUUID(), r.name, r.enabled ? 1 : 0, r.graph, r.sourcePlugin ?? null, r.sourceKey ?? null, r.sourceInstance ?? null, r.deleted ? "2026-01-01T00:00:00.000Z" : null, r.disabledReason ?? null);
      // SQLite only (Postgres `jsonb` cannot hold it): a graph that is not JSON stays as it is.
      insert.run(randomUUID(), "not json", 1, "{not json", null, null, null, null, null);
      migrateSqlite(db, SQLITE_SPACE_MIGRATIONS);
      expect(schemaVersion(db)).toBe(latestSqliteVersion(SQLITE_SPACE_MIGRATIONS));
      const after = db.prepare("SELECT name, enabled, deleted_at, disabled_reason FROM automations").all() as {
        name: string;
        enabled: number;
        deleted_at: string | null;
        disabled_reason: string | null;
      }[];
      expect(
        Object.fromEntries(after.map((r) => [r.name, { enabled: r.enabled === 1, deleted: r.deleted_at !== null, disabledReason: r.disabled_reason }])),
      ).toEqual({ ...EXPECTED, "not json": { enabled: true, deleted: false, disabledReason: null } });
      expect(after.find((r) => r.name === "gone")!.deleted_at).toBe("2026-01-01T00:00:00.000Z");
      // Deleted as the app deletes: an ISO time the codec reads back.
      expect(after.find((r) => r.name === "review")!.deleted_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    } finally {
      db.close();
    }
  });
});
