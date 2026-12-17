import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrateAll } from "../src/index.js";
import { closePool, createPool } from "../src/pg/pool.js";
import type { TenantContext } from "./helpers.js";
import {
  admin,
  BASE_URL,
  landlordQ,
  postgresReachable,
  SKIP_MESSAGE,
  spaceQ,
  withDatabase,
  withSpaceDb,
  pgOnly,
} from "./helpers.js";
import { openTestSpaceIn } from "./space.js";
import { regexp } from "../src/sqlite/adapter.js";
import { SQLITE_SPACE_MIGRATIONS, migrateSqlite, schemaVersion } from "../src/sqlite/migrate.js";
import { createAgent, getAgent, listAgents } from "../src/repos/agents.js";
import { appendMessage } from "../src/repos/messages.js";
import {
  ensureCurrentSegment,
  getOrCreateAgentThread,
  getThread,
  listThreads,
  pageThread,
} from "../src/repos/threads.js";

const run = promisify(execFile);
const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/**
 * From an empty database to current, in one command, twice; then tenant isolation between
 * two spaces. Uses a throwaway database named after the test database (`<db>_mig_<hex>`),
 * dropped at the end, because "empty" cannot be had inside the shared test database.
 */
describe.skipIf(!reachable || pgOnly)("migrations from an empty database", () => {
  const base = new URL(BASE_URL ?? "postgres://invalid/x");
  const dbName = `${base.pathname.slice(1)}_mig_${randomBytes(4).toString("hex")}`;
  const url = withDatabase(BASE_URL ?? "postgres://invalid/x", dbName);
  let A: TenantContext;
  let B: TenantContext;

  beforeAll(async () => {
    await admin(BASE_URL!, (c) => c.query(`CREATE DATABASE "${dbName}"`));
  });

  afterAll(async () => {
    await closePool();
    await admin(BASE_URL!, (c) => c.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`));
  });

  const cli = async (): Promise<string> => {
    const { stdout } = await run(resolve(pkgRoot, "node_modules/.bin/tsx"), ["src/cli.ts"], {
      cwd: pkgRoot,
      env: { ...process.env, DATABASE_URL: url },
    });
    return stdout.trim();
  };

  /** Every column of every table in public and the space schemas, plus migration counts. */
  const snapshot = async (): Promise<unknown> => {
    const cols = await landlordQ<{ s: string }>(
      `select table_schema || '.' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') as s
       from information_schema.columns
       where table_schema = 'public' or table_schema like 'space\\_%'
       order by 1`,
    );
    const idx = await landlordQ<{ s: string }>(
      `select schemaname || '.' || indexname || ':' || indexdef as s from pg_indexes
       where schemaname = 'public' or schemaname like 'space\\_%' order by 1`,
    );
    const migs = await landlordQ<{ n: string }>(
      "select count(*)::text as n from drizzle.__drizzle_migrations",
    );
    return {
      cols: cols.rows.map((r) => r.s),
      idx: idx.rows.map((r) => r.s),
      landlord: migs.rows[0]!.n,
    };
  };

  it("one command migrates an empty database; extensions are installed", async () => {
    expect(await cli()).toBe("migrations applied (landlord + 0 spaces)");
    createPool(url, { max: 4 });
    const ext = await landlordQ<{ extname: string }>(
      "select extname from pg_extension where extname in ('vector', 'pgcrypto') order by 1",
    );
    expect(ext.rows.map((r) => r.extname)).toEqual(["pgcrypto", "vector"]);
    const tables = await landlordQ<{ t: string }>(
      "select table_name as t from information_schema.tables where table_schema = 'public' order by 1",
    );
    expect(tables.rows.map((r) => r.t)).toEqual([
      "account",
      "bootstrap",
      "invitations",
      "nav_prefs",
      "push_prefs",
      "push_subscriptions",
      "session",
      "space_members",
      "spaces",
      "tab_layouts",
      "user",
      "verification",
    ]);
  });

  it("creating a space creates and migrates its schema", async () => {
    A = await openTestSpaceIn("alpha");
    B = await openTestSpaceIn("beta");
    const t = await landlordQ<{ t: string }>(
      "select table_name as t from information_schema.tables where table_schema = $1 order by 1",
      [A.schemaName],
    );
    expect(t.rows.map((r) => r.t)).toEqual(
      [
        "__drizzle_migrations",
        // core (architecture 11.2 + threads)
        "agent_credentials",
        "agent_prompt_versions",
        "agent_skills",
        "agent_workspaces",
        "agents",
        "approvals",
        "attachments",
        "audit_log",
        "automation_node_runs",
        "automation_runs",
        "automations",
        "change_proposals",
        "channel_bindings",
        "channel_inbound",
        "children",
        "credentials",
        "delegation_edges",
        "eval_defect_links",
        "eval_results",
        "messages",
        "permission_rules",
        "plugin_state",
        "review_decisions",
        "review_items",
        "run_egress",
        "run_events",
        "runs",
        "session_folders",
        "session_work",
        "session_workspaces",
        "sessions",
        "skills",
        "space_settings",
        "spend",
        "threads",
        "workspaces",
        // research (rs_*)
        "rs_clusters",
        "rs_dossier_days",
        "rs_dossiers",
        "rs_embeddings",
        "rs_item_metrics",
        "rs_item_texts",
        "rs_items",
        "rs_mkt_headlines",
        "rs_mkt_quotes",
        "rs_mkt_series",
        "rs_mkt_watchlist",
        "rs_run_sources",
        "rs_runs",
        "rs_signals",
        "rs_source_stats",
        "rs_sources",
        "rs_stories",
        "rs_story_items",
        "rs_story_sources",
        "rs_story_tickers",
        // github (gh_*, tenant 0005 and 0016)
        "gh_checks",
        "gh_daily",
        "gh_identity",
        "gh_prs",
        "gh_questions",
        "gh_repos",
        "gh_runs",
      ].sort(),
    );
    const settings = await spaceQ<{ id: number }>(A, "select id from space_settings");
    expect(settings.rows).toEqual([{ id: 1 }]);
  });

  it("re-running is idempotent (twice, and concurrently)", async () => {
    const before = await snapshot();
    expect(await cli()).toBe("migrations applied (landlord + 2 spaces)");
    await Promise.all([migrateAll(url), migrateAll(url), migrateAll(url)]);
    expect(await snapshot()).toEqual(before);
  });

  it("a query in one space's context cannot see the other's rows", async () => {
    const agent = await withSpaceDb(A, (db) =>
      createAgent(db, { name: "Only in A", slug: "only-a" }),
    );
    await withSpaceDb(A, async (db) => {
      const thread = await getOrCreateAgentThread(db, agent.id);
      const seg = await ensureCurrentSegment(db, thread.id);
      await appendMessage(db, {
        sessionId: seg.id,
        author: { kind: "owner", ref: "u" },
        text: "secret of A",
      });
    });
    await spaceQ(A, "insert into skills (name, description) values ('raw-a', 'x')");

    // Raw SQL and repositories, all from B.
    expect((await spaceQ(B, "select * from agents")).rows).toEqual([]);
    expect((await spaceQ(B, "select * from messages")).rows).toEqual([]);
    expect((await spaceQ(B, "select * from skills")).rows).toEqual([]);
    expect(await withSpaceDb(B, (db) => listAgents(db, { includeDeleted: true }))).toEqual([]);
    expect(await withSpaceDb(B, (db) => listThreads(db))).toEqual([]);
    // Knowing A's ids does not help from B.
    expect(await withSpaceDb(B, (db) => getAgent(db, agent.id))).toBeNull();
    const threadA = (await withSpaceDb(A, (db) => listThreads(db)))[0]!.thread;
    expect(await withSpaceDb(B, (db) => getThread(db, threadA.id))).toBeNull();
    expect((await withSpaceDb(B, (db) => pageThread(db, threadA.id))).items).toEqual([]);

    // A still sees its own.
    expect((await withSpaceDb(A, (db) => listAgents(db))).map((a) => a.slug)).toEqual(["only-a"]);
    const page = await withSpaceDb(A, (db) => pageThread(db, threadA.id));
    expect(page.items.map((i) => (i.kind === "message" ? i.message.text : ""))).toEqual([
      "secret of A",
    ]);
  });

  it("the same unqualified sequence is per space", async () => {
    const a = await spaceQ<{ v: string }>(A, "select nextval('transcript_seq')::text as v");
    const b = await spaceQ<{ v: string }>(B, "select nextval('transcript_seq')::text as v");
    // A has used its sequence (a message); B has not.
    expect(Number(a.rows[0]!.v)).toBeGreaterThan(1);
    expect(b.rows[0]!.v).toBe("1");
  });
});

/**
 * Space 0024 (tenant 0048 on Postgres) widens `change_proposals.kind` for `agent_hire`. On SQLite
 * that rebuilds the table: every row, every reference to it and every index must survive.
 */
describe("space 0024: change proposals of kind agent_hire", () => {
  it("rebuilds change_proposals with its rows, references and indexes kept", () => {
    const dir = mkdtempSync(join(tmpdir(), "polvo-mig-hire-"));
    try {
      const folder = join(dir, "upto-0023");
      mkdirSync(folder);
      const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
      for (const f of files.filter((f) => f < "0024"))
        copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
      const db = new DatabaseSync(join(dir, "space.db"));
      db.exec("PRAGMA foreign_keys = ON");
      db.function("regexp", { deterministic: true }, regexp);
      migrateSqlite(db, folder);
      expect(schemaVersion(db)).toBe(24);
      const run = (q: string) => () => db.exec(q);
      // The old constraint refuses the new kind.
      expect(
        run(`INSERT INTO change_proposals (id, kind, title, reason, payload)
             VALUES ('x', 'agent_hire', 't', 'r', '{}')`),
      ).toThrow(/CHECK constraint failed/);
      db.exec(`
        INSERT INTO agents (id, name, slug) VALUES ('a1', 'Ada', 'ada');
        INSERT INTO change_proposals (id, kind, target_id, state, title, reason, payload, proposer_agent_id)
          VALUES ('p1', 'agent_prompt', 'a1', 'approved', 'First', 'Why', '{"instructions":"x"}', 'a1');
        INSERT INTO change_proposals (id, kind, title, reason, payload, proposer_agent_id, supersedes_id)
          VALUES ('p2', 'skill', 'Second', 'Why', '{}', 'a1', 'p1');
        INSERT INTO agent_prompt_versions (id, agent_id, version, instructions, content_hash, source, proposal_id)
          VALUES ('v1', 'a1', 1, 'x', 'h', 'proposal', 'p1');
      `);

      expect(migrateSqlite(db, SQLITE_SPACE_MIGRATIONS)).toBe(files.length - 24);
      const all = (q: string) => db.prepare(q).all();
      expect(
        all("SELECT id, kind, state, supersedes_id AS s FROM change_proposals ORDER BY id"),
      ).toEqual([
        { id: "p1", kind: "agent_prompt", state: "approved", s: null },
        { id: "p2", kind: "skill", state: "open", s: "p1" },
      ]);
      expect(all("SELECT id, proposal_id AS p FROM agent_prompt_versions")).toEqual([
        { id: "v1", p: "p1" },
      ]);
      expect(
        all(`SELECT "table" AS t FROM pragma_foreign_key_list('agent_prompt_versions')`),
      ).toContainEqual({ t: "change_proposals" });
      expect(
        all(`SELECT "table" AS t FROM pragma_foreign_key_list('change_proposals')`),
      ).toContainEqual({ t: "change_proposals" });
      expect(all("PRAGMA foreign_key_check")).toEqual([]);
      expect(db.prepare("PRAGMA legacy_alter_table").get()).toEqual({ legacy_alter_table: 0 });
      expect(all("SELECT name FROM sqlite_master WHERE name LIKE '%_old'")).toEqual([]);
      expect(
        all(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'change_proposals'
              AND name NOT LIKE 'sqlite_%' ORDER BY name`),
      ).toEqual(
        [
          "change_proposals_agent_created_idx",
          "change_proposals_state_created_idx",
          "change_proposals_target_state_idx",
        ].map((name) => ({ name })),
      );

      // The new kind passes; an unknown one still fails; references still hold.
      run(`INSERT INTO change_proposals (id, kind, title, reason, payload, proposer_agent_id)
           VALUES ('p3', 'agent_hire', 'Hire', 'Why', '{}', 'a1')`)();
      expect(
        run(`INSERT INTO change_proposals (id, kind, title, reason, payload)
             VALUES ('x', 'bogus', 't', 'r', '{}')`),
      ).toThrow(/CHECK constraint failed/);
      expect(
        run(`INSERT INTO change_proposals (id, kind, title, reason, payload, supersedes_id)
             VALUES ('y', 'skill', 't', 'r', '{}', 'nope')`),
      ).toThrow(/FOREIGN KEY/);
      db.exec("DELETE FROM change_proposals WHERE id = 'p1'");
      expect(all("SELECT id, proposal_id AS p FROM agent_prompt_versions")).toEqual([
        { id: "v1", p: null },
      ]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Space 0025 (tenant 0049 on Postgres) drops the page tables (#620): Pages are gone, and their rows
 * go with them. A live page (the two tables reference each other) must not stop the upgrade.
 */
describe("space 0025: pages dropped", () => {
  it("drops pages and page_deployments with their rows and leaves no broken reference", () => {
    const dir = mkdtempSync(join(tmpdir(), "polvo-mig-pages-"));
    try {
      const folder = join(dir, "upto-0024");
      mkdirSync(folder);
      const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
      for (const f of files.filter((f) => f < "0025"))
        copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
      const db = new DatabaseSync(join(dir, "space.db"));
      db.exec("PRAGMA foreign_keys = ON");
      db.function("regexp", { deterministic: true }, regexp);
      migrateSqlite(db, folder);
      expect(schemaVersion(db)).toBe(25);
      db.exec(`
        INSERT INTO pages (id, name, title) VALUES ('pg1', 'landing', 'Landing');
        INSERT INTO page_deployments (id, page_id, version, checksum, size_bytes, file_count)
          VALUES ('d1', 'pg1', 1, 'c', 1, 1);
        UPDATE pages SET status = 'live', live_deployment_id = 'd1' WHERE id = 'pg1';
      `);

      expect(migrateSqlite(db, SQLITE_SPACE_MIGRATIONS)).toBe(files.length - 25);
      const all = (q: string) => db.prepare(q).all();
      expect(
        all(`SELECT name FROM sqlite_master WHERE name LIKE 'page%' ORDER BY name`),
      ).toEqual([]);
      expect(all("PRAGMA foreign_key_check")).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Tenant 0049 on Postgres, where foreign keys are always checked: `pages` and `page_deployments`
 * reference each other, so the drop must take both in one statement. A schema migrated to 0048 by
 * the migration files themselves, with a live page, then 0049.
 */
describe.skipIf(!reachable || pgOnly)("tenant 0049: pages dropped on Postgres", () => {
  it("drops pages and page_deployments with a live page and leaves the schema's other tables", async () => {
    const dir = join(pkgRoot, "drizzle", "tenant");
    const files = readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    const run = (c: import("pg").Client, f: string) =>
      readFileSync(join(dir, f), "utf8")
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean)
        .reduce((p, s) => p.then(() => c.query(s)).then(() => undefined), Promise.resolve());
    const schema = `mig_pages_${randomBytes(4).toString("hex")}`;
    await admin(BASE_URL!, async (c) => {
      await c.query(`CREATE SCHEMA "${schema}"`);
      try {
        await c.query(`SET search_path TO "${schema}", public`);
        for (const f of files.filter((f) => f < "0049")) await run(c, f);
        await c.query(`INSERT INTO pages (name, title) VALUES ('landing', 'Landing')`);
        await c.query(`INSERT INTO page_deployments (page_id, version, checksum, size_bytes, file_count)
          SELECT id, 1, 'c', 1, 1 FROM pages WHERE name = 'landing'`);
        await c.query(`UPDATE pages SET status = 'live',
          live_deployment_id = (SELECT id FROM page_deployments LIMIT 1) WHERE name = 'landing'`);
        await run(c, "0049_drop_pages.sql");
        const left = await c.query<{ t: string }>(
          "select table_name as t from information_schema.tables where table_schema = $1 order by 1",
          [schema],
        );
        const names = left.rows.map((r) => r.t);
        expect(names.filter((n) => n.startsWith("page"))).toEqual([]);
        expect(names).toContain("runs");
      } finally {
        await c.query(`DROP SCHEMA "${schema}" CASCADE`);
      }
    });
  });
});

/**
 * Space 0027 (tenant 0051 on Postgres) drops `pr_proposals` (#651): the proposal feature is gone,
 * so its rows go with its table, indexes and constraints, also a proposal still waiting on the
 * owner. A pull request one opened on GitHub is not Polvo's to touch, and stays.
 */
describe("space 0027: pull request proposals dropped", () => {
  it("drops pr_proposals with its rows and indexes, and leaves the tables that referenced it", () => {
    const dir = mkdtempSync(join(tmpdir(), "polvo-mig-proposals-"));
    try {
      const folder = join(dir, "upto-0026");
      mkdirSync(folder);
      const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
      for (const f of files.filter((f) => f < "0027"))
        copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
      const db = new DatabaseSync(join(dir, "space.db"));
      db.exec("PRAGMA foreign_keys = ON");
      db.function("regexp", { deterministic: true }, regexp);
      migrateSqlite(db, folder);
      expect(schemaVersion(db)).toBe(27);
      // A proposal waiting on the owner, and one whose pull request is open on GitHub.
      db.exec(`
        INSERT INTO agents (id, name, slug) VALUES ('a1', 'Ada', 'ada');
        INSERT INTO threads (id, kind, agent_id) VALUES ('lead', 'agent', 'a1'), ('chat', 'agent', 'a1');
        INSERT INTO workspaces (id, name, source_kind, source_path) VALUES ('w1', 'repo', 'path', '/tmp/repo'), ('w2', 'other', 'path', '/tmp/other');
        INSERT INTO pr_proposals (id, lead_thread_id, source_thread_id, workspace_id, branch,
          base_branch, tip_sha, base_sha, title, state, proposed_by, pr_url, pr_number)
          VALUES ('p1', 'lead', 'chat', 'w1', 'agent/one', 'v0.5.4', 'tip1', 'base1', 'One', 'proposed', 'agent', NULL, NULL),
                 ('p2', 'lead', 'chat', 'w2', 'agent/two', 'v0.5.4', 'tip2', 'base2', 'Two', 'open', 'owner', 'https://github.com/acme/app/pull/7', 7);
      `);
      const indexes = (q: string) => db.prepare(q).all();
      expect(
        indexes(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'pr_proposals'
                  AND name NOT LIKE 'sqlite_%' ORDER BY name`),
      ).toEqual(
        ["pr_proposals_lead_idx", "pr_proposals_live_uq", "pr_proposals_open_idx", "pr_proposals_parent_idx"].map(
          (name) => ({ name }),
        ),
      );

      expect(migrateSqlite(db, SQLITE_SPACE_MIGRATIONS)).toBe(files.length - 27);
      // Gone, with everything that made it: no table, no index, nothing referencing it.
      expect(
        indexes(`SELECT name FROM sqlite_master WHERE tbl_name = 'pr_proposals' OR name LIKE 'pr_proposals%'`),
      ).toEqual([]);
      expect(
        indexes(`SELECT "table" AS t FROM pragma_foreign_key_list('children') WHERE "table" = 'pr_proposals'`),
      ).toEqual([]);
      expect(indexes("PRAGMA foreign_key_check")).toEqual([]);
      // What shared its history stays: the chat, its threads, the folder.
      expect(indexes(`SELECT count(*) AS n FROM threads`)).toEqual([{ n: 2 }]);
      expect(indexes(`SELECT count(*) AS n FROM workspaces`)).toEqual([{ n: 2 }]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Tenant 0051 on Postgres, where foreign keys are always checked: a schema migrated to 0050 by the
 * migration files themselves, with live proposal rows, then 0051. The rows go with the table.
 */
describe.skipIf(!reachable || pgOnly)("tenant 0051: pull request proposals dropped on Postgres", () => {
  it("drops pr_proposals with its rows and leaves the schema's other tables", async () => {
    const dir = join(pkgRoot, "drizzle", "tenant");
    const files = readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    const run = (c: import("pg").Client, f: string) =>
      readFileSync(join(dir, f), "utf8")
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean)
        .reduce((p, s) => p.then(() => c.query(s)).then(() => undefined), Promise.resolve());
    const schema = `mig_proposals_${randomBytes(4).toString("hex")}`;
    await admin(BASE_URL!, async (c) => {
      await c.query(`CREATE SCHEMA "${schema}"`);
      try {
        await c.query(`SET search_path TO "${schema}", public`);
        for (const f of files.filter((f) => f < "0051")) await run(c, f);
        const [agent, lead, chat, folder] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
        await c.query(`INSERT INTO agents (id, name, slug) VALUES ($1, 'Ada', 'ada')`, [agent]);
        await c.query(`INSERT INTO threads (id, kind, agent_id) VALUES ($1, 'agent', $3), ($2, 'agent', $3)`, [lead, chat, agent]);
        await c.query(`INSERT INTO workspaces (id, name, source_kind, source_path) VALUES ($1, 'repo', 'path', '/tmp/repo')`, [folder]);
        await c.query(`INSERT INTO pr_proposals (lead_thread_id, source_thread_id, workspace_id, branch,
          base_branch, tip_sha, base_sha, title, state, proposed_by)
          VALUES ($1, $2, $3, 'agent/one', 'v0.5.4', 'tip1', 'base1', 'One', 'proposed', 'agent')`, [lead, chat, folder]);
        await run(c, "0051_drop_pr_proposals.sql");
        const left = await c.query<{ t: string }>(
          "select table_name as t from information_schema.tables where table_schema = $1 order by 1",
          [schema],
        );
        const names = left.rows.map((r) => r.t);
        expect(names.filter((n) => n.startsWith("pr_proposals"))).toEqual([]);
        expect(names).toContain("threads");
        expect(names).toContain("runs");
        const rows = await c.query<{ n: number }>("select count(*)::int as n from threads");
        expect(rows.rows[0]!.n).toBe(2);
      } finally {
        await c.query(`DROP SCHEMA "${schema}" CASCADE`);
      }
    });
  });
});
