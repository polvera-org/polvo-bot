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
  createAutomation,
  dropSpaceSchema,
  findManagedWorkspace,
  getWorkspace,
  insertManagedWorkspace,
  isUniqueViolation,
  listAutomationInstances,
  listAutomations,
  migrateLandlord,
  migrateTenant,
  schemaNameForSpace,
} from "../src/index.js";
import type { TenantDb } from "../src/index.js";
import * as researchSchema from "../src/schema/research.js";
import * as tenantSchema from "../src/schema/tenant.js";
import { BASE_URL, postgresReachable, SKIP_MESSAGE } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/**
 * Tenant 0004 (design §4): a space at 0003 with a bundled research automation and a workspace
 * is migrated to 0004; both rows read back unchanged, the single copy stays unique, instances
 * coexist, and managed workspaces are one per (plugin, key).
 */
describe.skipIf(!reachable)("tenant 0004: plugin instances", () => {
  const schemaName = schemaNameForSpace(randomUUID());
  const client = new pg.Client({ connectionString: BASE_URL });
  let db: TenantDb;
  let tmp: string;
  let automationId: string;
  let workspaceId: string;

  /** A copy of the tenant migrations folder holding only 0000–0003. */
  const upTo0003 = (): string => {
    tmp = mkdtempSync(join(tmpdir(), "polvo-0004-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(
      readFileSync(join(TENANT_MIGRATIONS, "meta/_journal.json"), "utf8"),
    ) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((e) => e.idx <= 3);
    expect(journal.entries.map((e) => e.tag).at(-1)).toBe("0003_agent_paused");
    writeFileSync(join(tmp, "meta/_journal.json"), JSON.stringify(journal));
    for (const e of journal.entries)
      copyFileSync(join(TENANT_MIGRATIONS, `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
    return tmp;
  };

  /** Runs `fn` in a transaction that is always rolled back. */
  const rolledBack = async (fn: () => Promise<void>) => {
    await client.query("BEGIN");
    try {
      await fn();
    } finally {
      await client.query("ROLLBACK");
    }
  };

  beforeAll(async () => {
    await migrateLandlord(BASE_URL);
    await client.connect();
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0003(), migrationsSchema: schemaName });

    const a = await client.query<{ id: string }>(
      `insert into automations (name, source_plugin, source_key, source_version, source_hash, content_hash)
       values ('Research digest', 'research', 'research/digest', '1.0.0', 'h1', 'h1') returning id`,
    );
    automationId = a.rows[0]!.id;
    const w = await client.query<{ id: string }>(
      `insert into workspaces (name, source_kind, clone_url, network, status)
       values ('polvo-bot', 'clone', 'https://github.com/polvera-org/polvo-bot.git', 'off', 'ready') returning id`,
    );
    workspaceId = w.rows[0]!.id;

    await migrateTenant(schemaName, undefined, BASE_URL);
    db = drizzle(client, { schema: { ...tenantSchema, ...researchSchema } });
  });

  afterAll(async () => {
    await client.end().catch(() => undefined);
    if (BASE_URL) await dropSpaceSchema(schemaName, BASE_URL);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("keeps the bundled automation and the workspace as they were", async () => {
    const autos = await listAutomations(db);
    expect(autos).toHaveLength(1);
    expect(autos[0]).toMatchObject({
      id: automationId,
      sourcePlugin: "research",
      sourceKey: "research/digest",
      sourceInstance: null,
      sourceParams: null,
    });
    // The lookup install() does still finds the same single copy.
    expect(
      autos.find((x) => x.sourcePlugin === "research" && x.sourceKey === "research/digest")?.id,
    ).toBe(automationId);
    expect(await listAutomationInstances(db, "research")).toEqual([]);

    const ws = await getWorkspace(db, workspaceId);
    expect(ws).toMatchObject({
      name: "polvo-bot",
      sourceKind: "clone",
      network: "off",
      status: "ready",
      managedByPlugin: null,
      managedKey: null,
    });
  });

  it("still allows one single copy per (plugin, key)", async () => {
    await rolledBack(async () => {
      const err = await createAutomation(db, {
        name: "Research digest again",
        sourcePlugin: "research",
        sourceKey: "research/digest",
      }).catch((e: unknown) => e);
      expect(isUniqueViolation(err)).toBe(true);
    });
  });

  it("allows one copy per instance, each unique", async () => {
    await rolledBack(async () => {
      const base = { sourcePlugin: "github", sourceKey: "github/review-prs" };
      const a = await createAutomation(db, {
        ...base,
        name: "Review new PRs · o/a",
        sourceInstance: "o/a",
        sourceParams: { repo: "o/a" },
      });
      await createAutomation(db, { ...base, name: "Review new PRs · o/b", sourceInstance: "o/b" });
      expect(a.sourceParams).toEqual({ repo: "o/a" });
      const all = await listAutomationInstances(db, "github");
      expect(all.map((x) => x.sourceInstance)).toEqual(["o/a", "o/b"]);
      expect(await listAutomationInstances(db, "github", "github/other")).toEqual([]);
      const err = await createAutomation(db, {
        ...base,
        name: "dup",
        sourceInstance: "o/a",
      }).catch((e: unknown) => e);
      expect(isUniqueViolation(err)).toBe(true);
    });
  });

  it("frees the instance key once the copy is deleted", async () => {
    await rolledBack(async () => {
      const q = { sourcePlugin: "github", sourceKey: "github/review-prs", sourceInstance: "o/c" };
      const first = await createAutomation(db, { ...q, name: "one" });
      await client.query("update automations set deleted_at = now() where id = $1", [first.id]);
      await createAutomation(db, { ...q, name: "two" });
      expect((await listAutomationInstances(db, "github")).map((x) => x.name)).toEqual(["two"]);
    });
  });

  it("keeps managed workspaces to one per (plugin, key)", async () => {
    await rolledBack(async () => {
      const q = {
        pluginId: "github",
        key: "o/r",
        name: "o/r",
        cloneUrl: "https://github.com/o/r.git",
      };
      const made = await insertManagedWorkspace(db, q);
      expect(made).toMatchObject({
        managedByPlugin: "github",
        managedKey: "o/r",
        sourceKind: "clone",
        network: "off",
        status: "cloning",
      });
      expect(await insertManagedWorkspace(db, { ...q, name: "o/r 2" })).toBeNull();
      expect((await findManagedWorkspace(db, "github", "o/r"))?.id).toBe(made!.id);
      expect(await findManagedWorkspace(db, "github", "o/x")).toBeNull();
      // The owner's own workspaces stay unconstrained by the managed index.
      await client.query(
        `insert into workspaces (name, source_kind, source_path) values ('mine-2', 'path', '/tmp/x')`,
      );
    });
  });
});
