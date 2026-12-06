// Tenant 0035 / space 0011 (#235): the open pull requests stored before the upgrade get labels []
// and every repo's stored list ETag is dropped. Their labels are unknown until the open list is read
// again; with the old ETag GitHub answers 304 and they would stay [] until some PR changes, so a
// repo's "Only pull requests labelled" would match none of the PRs already labelled.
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

const REPOS = [
  { fullName: "acme/quiet", etag: 'W/"list-etag"' },
  { fullName: "acme/never-polled", etag: null },
];

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe.skipIf(!reachable || pgOnly)("tenant 0035: github pr labels", () => {
  const client = new pg.Client({ connectionString: BASE_URL });
  const schemas: string[] = [];
  let tmp: string;

  const upTo0034 = (): string => {
    if (tmp) return tmp;
    tmp = mkdtempSync(join(tmpdir(), "polvo-0035-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(
      readFileSync(join(TENANT_MIGRATIONS, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 34);
    expect(journal.entries.map((e) => e.tag).at(-1)).toBe("0034_github_run_dismissed");
    writeFileSync(join(tmp, "meta/_journal.json"), JSON.stringify(journal));
    for (const e of journal.entries)
      copyFileSync(join(TENANT_MIGRATIONS, `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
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

  it("stored PRs get labels [] and every stored list ETag is dropped", async () => {
    const schemaName = schemaNameForSpace(randomUUID());
    schemas.push(schemaName);
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0034(), migrationsSchema: schemaName });
    for (const r of REPOS) await client.query(`insert into gh_repos (full_name, etag) values ($1, $2)`, [r.fullName, r.etag]);
    await client.query(
      `insert into gh_prs (full_name, number, head_sha, head_ref, base_ref, from_fork, draft, title, url, author_login, event, first_seen_head_at)
       values ('acme/quiet', 7, 'abc', 'feature', 'main', false, false, 'A PR', 'https://github.com/acme/quiet/pull/7', 'dev', 'opened', now())`,
    );
    await migrateTenant(schemaName, BASE_URL);
    const repos = await client.query<{ full_name: string; etag: string | null }>(
      `select full_name, etag from "${schemaName}".gh_repos order by full_name`,
    );
    expect(repos.rows).toEqual([
      { full_name: "acme/never-polled", etag: null },
      { full_name: "acme/quiet", etag: null },
    ]);
    const prs = await client.query<{ labels: unknown }>(`select labels from "${schemaName}".gh_prs`);
    expect(prs.rows).toEqual([{ labels: [] }]);
  });
});

describe("space 0011: github pr labels", () => {
  let dir: string;
  let folder: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "polvo-0011-"));
    folder = join(dir, "upto-0010");
    mkdirSync(folder);
    const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
    for (const f of files.filter((f) => f < "0011")) copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("stored PRs get labels [] and every stored list ETag is dropped", () => {
    const db = new DatabaseSync(join(dir, `${randomUUID()}.db`));
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.function("regexp", { deterministic: true }, regexp);
      migrateSqlite(db, folder);
      expect(schemaVersion(db)).toBe(11);
      const insert = db.prepare("INSERT INTO gh_repos (full_name, etag) VALUES (?, ?)");
      for (const r of REPOS) insert.run(r.fullName, r.etag);
      db.exec(
        `INSERT INTO gh_prs (full_name, number, head_sha, head_ref, base_ref, from_fork, draft, title, url, author_login, event, first_seen_head_at)
         VALUES ('acme/quiet', 7, 'abc', 'feature', 'main', 0, 0, 'A PR', 'https://github.com/acme/quiet/pull/7', 'dev', 'opened', '2026-12-01T00:00:00.000Z')`,
      );
      migrateSqlite(db, SQLITE_SPACE_MIGRATIONS);
      const rows = (q: string) => db.prepare(q).all().map((r) => ({ ...r }));
      expect(rows("SELECT full_name, etag FROM gh_repos ORDER BY full_name")).toEqual([
        { full_name: "acme/never-polled", etag: null },
        { full_name: "acme/quiet", etag: null },
      ]);
      expect(rows("SELECT labels FROM gh_prs")).toEqual([{ labels: "[]" }]);
    } finally {
      db.close();
    }
  });
});
