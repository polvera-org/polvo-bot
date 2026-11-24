import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  agents,
  closePool,
  createPool,
  landlordQ,
  migrateAll,
  q,
  runWithTenant,
  withTenantDb,
} from "../src/index.js";
import type { TenantContext } from "../src/index.js";
import {
  admin,
  BASE_URL,
  postgresReachable,
  SKIP_MESSAGE,
  withDatabase,
  withSpaceDb,
  pgOnly,
} from "./helpers.js";
import { openTestSpaceIn } from "./space.js";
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
      "push_prefs",
      "push_subscriptions",
      "session",
      "space_members",
      "spaces",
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
        "agent_skills",
        "agent_workspaces",
        "agents",
        "approvals",
        "audit_log",
        "automation_node_runs",
        "automation_runs",
        "automations",
        "channel_bindings",
        "channel_inbound",
        "children",
        "credentials",
        "delegation_edges",
        "messages",
        "page_deployments",
        "pages",
        "permission_rules",
        "plugin_state",
        "pr_proposals",
        "review_items",
        "run_egress",
        "run_events",
        "runs",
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
    const settings = await runWithTenant(A, () =>
      q<{ id: number }>("select id from space_settings"),
    );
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
    await runWithTenant(A, () => q("insert into skills (name, description) values ('raw-a', 'x')"));

    // Raw SQL, drizzle and repositories, all from B.
    expect((await runWithTenant(B, () => q("select * from agents"))).rows).toEqual([]);
    expect((await runWithTenant(B, () => q("select * from messages"))).rows).toEqual([]);
    expect((await runWithTenant(B, () => q("select * from skills"))).rows).toEqual([]);
    expect(await runWithTenant(B, () => withTenantDb((db) => db.select().from(agents)))).toEqual(
      [],
    );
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
    const a = await runWithTenant(A, () =>
      q<{ v: string }>("select nextval('transcript_seq')::text as v"),
    );
    const b = await runWithTenant(B, () =>
      q<{ v: string }>("select nextval('transcript_seq')::text as v"),
    );
    // A has used its sequence (a message); B has not.
    expect(Number(a.rows[0]!.v)).toBeGreaterThan(1);
    expect(b.rows[0]!.v).toBe("1");
  });
});
