import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  TENANT_MIGRATIONS,
  dropSpaceSchema,
  migrateLandlord,
  migrateTenant,
  schemaNameForSpace,
} from "../src/index.js";
import type { TenantDb } from "../src/index.js";
import { tenantDrizzle } from "../src/pg/pool.js";
import { BASE_URL, postgresReachable, SKIP_MESSAGE, pgOnly } from "./helpers.js";
import {
  getAgentWithGrants,
  listAgentWorkspaceIds,
  setAgentWorkspaces,
} from "../src/repos/agents.js";
import {
  getSessionWorkspace,
  isSessionPr,
  listSessionWorkspaces,
  moveSessionWorkspaces,
  updateSessionWorkspace,
  upsertSessionWorkspace,
} from "../src/repos/sessions.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/**
 * Tenant 0006 (multi-folder design): a space at 0005 with an agent working in one folder is
 * migrated; the agent keeps that folder as its default and has no extras. Then extras and a
 * session's extra checkouts are written, read, and moved to the next segment.
 */
describe.skipIf(!reachable || pgOnly)("tenant 0006: agent folders", () => {
  const schemaName = schemaNameForSpace(randomUUID());
  const client = new pg.Client({ connectionString: BASE_URL });
  let db: TenantDb;
  let tmp: string;
  let agentId: string;
  const ws: string[] = [];

  const upTo0005 = (): string => {
    tmp = mkdtempSync(join(tmpdir(), "polvo-0006-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(
      readFileSync(join(TENANT_MIGRATIONS, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 5);
    expect(journal.entries.map((e) => e.tag).at(-1)).toBe("0005_github");
    writeFileSync(join(tmp, "meta/_journal.json"), JSON.stringify(journal));
    for (const e of journal.entries)
      copyFileSync(join(TENANT_MIGRATIONS, `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
    return tmp;
  };

  const session = async (): Promise<string> => {
    const r = await client.query<{ id: string }>(
      `insert into sessions (agent_id, workspace_id) values ($1, $2) returning id`,
      [agentId, ws[0]],
    );
    return r.rows[0]!.id;
  };

  beforeAll(async () => {
    await migrateLandlord(BASE_URL);
    await client.connect();
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0005(), migrationsSchema: schemaName });
    for (const name of ["api", "web", "docs"]) {
      const w = await client.query<{ id: string }>(
        `insert into workspaces (name, source_kind, source_path, status, base_branch)
         values ($1, 'path', $2, 'ready', 'main') returning id`,
        [name, `/src/${name}`],
      );
      ws.push(w.rows[0]!.id);
    }
    const a = await client.query<{ id: string }>(
      `insert into agents (name, slug, default_workspace_id) values ('Builder', 'builder', $1) returning id`,
      [ws[0]],
    );
    agentId = a.rows[0]!.id;
    await migrateTenant(schemaName, undefined, BASE_URL);
    db = tenantDrizzle(client);
  });

  afterAll(async () => {
    await client.end().catch(() => undefined);
    if (BASE_URL) await dropSpaceSchema(schemaName, BASE_URL);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("keeps the agent's one folder as its default, with no extras", async () => {
    const g = await getAgentWithGrants(db, agentId);
    expect(g?.agent.defaultWorkspaceId).toBe(ws[0]);
    expect(g?.extraWorkspaceIds).toEqual([]);
  });

  it("stores extras in order and never the default", async () => {
    await setAgentWorkspaces(db, agentId, [ws[2]!, ws[0]!, ws[1]!, ws[2]!], ws[0]!);
    expect(await listAgentWorkspaceIds(db, agentId)).toEqual([ws[2], ws[1]]);
    await setAgentWorkspaces(db, agentId, [], ws[0]!);
    expect(await listAgentWorkspaceIds(db, agentId)).toEqual([]);
  });

  it("records an extra checkout, updates it, and moves it to the next segment", async () => {
    const first = await session();
    const second = await session();
    const row = await upsertSessionWorkspace(db, {
      sessionId: first,
      workspaceId: ws[1]!,
      slug: "fix-dates",
      branch: "agent/fix-dates",
      baseSha: "a".repeat(40),
      checkoutPath: `/data/checkouts/x/${first}--${ws[1]}`,
    });
    expect(row).toMatchObject({ changes: "none", tipSha: "a".repeat(40), prUrl: null });
    await updateSessionWorkspace(db, first, ws[1]!, { changes: "uncommitted" });
    await moveSessionWorkspaces(db, first, second);
    expect(await listSessionWorkspaces(db, first)).toEqual([]);
    const moved = await getSessionWorkspace(db, second, ws[1]!);
    expect(moved).toMatchObject({ changes: "uncommitted", branch: "agent/fix-dates" });
  });

  it("knows a pull request a chat opened, from its default folder or another one", async () => {
    // Live run: PR #9, opened from a chat, was not taken for Polvo's own by the GitHub fixer.
    const s = await session();
    await upsertSessionWorkspace(db, {
      sessionId: s,
      workspaceId: ws[2]!,
      slug: "extra",
      branch: "agent/extra",
      baseSha: "c".repeat(40),
      checkoutPath: "/x",
    });
    await updateSessionWorkspace(db, s, ws[2]!, { prUrl: "https://github.com/o/r/pull/9" });
    await client.query(`update sessions set pr_url = $1 where id = $2`, [
      "https://github.com/o/r/pull/11",
      s,
    ]);
    expect(await isSessionPr(db, "https://github.com/O/R/pull/9")).toBe(true);
    expect(await isSessionPr(db, "https://github.com/o/r/pull/11")).toBe(true);
    expect(await isSessionPr(db, "https://github.com/o/r/pull/10")).toBe(false);
    expect(await isSessionPr(db, "https://github.com/o/r/pull/1")).toBe(false);
  });

  it("refuses a branch outside agent/*", async () => {
    const s = await session();
    const err = await upsertSessionWorkspace(db, {
      sessionId: s,
      workspaceId: ws[2]!,
      slug: "x",
      branch: "main",
      baseSha: "b".repeat(40),
      checkoutPath: "/x",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
  });
});
