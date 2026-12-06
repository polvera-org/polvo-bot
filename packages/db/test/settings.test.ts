// Settings export and import (usecases/settings.ts). Every table of both schemas is classified
// (a new table fails here until someone decides whether it moves); a seeded instance exported and
// imported into a new one exports the same bundle again, on this leg's backend and across
// backends (Postgres → SQLite → Postgres, on the Postgres leg); history stays behind; a non-empty
// target, a wrong key and a foreign file are refused without writing. Each instance here is a
// database of its own (a fresh Postgres database, a fresh SQLite directory): an export reads
// every space, so the shared test database would see other files' spaces.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  addDelegationEdge,
  addPermissionRule,
  createAgent,
  createAutomation,
  createCredential,
  createSkill,
  createWorkspace,
  deleteAgent,
  exportSettings,
  getMainAgent,
  getOrCreateDefaultThread,
  getUserByEmail,
  hasAnyUser,
  importSettings,
  listAgents,
  listSpaces,
  provisionSpace,
  savePluginState,
  setAgentCredentials,
  setAgentSkills,
  setAgentWorkspaces,
  setPushPrefs,
  updateAgent,
  updateSpaceSettings,
} from "../src/index.js";
import type { SettingsBundle, Space } from "../src/index.js";
import { upsertGhRepo } from "../src/github.js";
import { setWatchlist } from "../src/research.js";
import type { DbConfig } from "../src/config.js";
import { closeDatabase, openDatabase } from "../src/lifecycle.js";
import { migrateLandlord } from "../src/pg/migrate.js";
import { closePool } from "../src/pg/pool.js";
import { onLandlord, onSpace } from "../src/scope.js";
import { ts } from "../src/codec.js";
import { sql } from "../src/sql.js";
import { useSpaceTemplate } from "../src/sqlite/adapter.js";
import { createTestUser, insertRow, prepareSqliteDir } from "../src/testing.js";
import {
  SETTINGS_TABLES,
  SettingsTransferError,
  schemaTables,
  unclassifiedTables,
} from "../src/usecases/settings.js";
import {
  BASE_URL,
  SKIP_MESSAGE,
  SQLITE,
  admin,
  pgOnly,
  postgresReachable,
  withDatabase,
} from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

type Kind = DbConfig["kind"];
const LEG: Kind = SQLITE ? "sqlite" : "postgres";

/** A new, empty instance of `kind`, open as this process's database until `close`. */
interface Instance {
  close(): Promise<void>;
}
const made: Instance[] = [];

async function freshInstance(kind: Kind): Promise<Instance> {
  await closeDatabase();
  await closePool(); // a pool another file's helpers opened without openDatabase
  if (kind === "sqlite") {
    const dir = mkdtempSync(join(tmpdir(), "polvo-settings-"));
    await prepareSqliteDir(dir);
    const open = openDatabase({ kind: "sqlite", dir });
    const inst = {
      close: async () => {
        await open.close();
        useSpaceTemplate(undefined);
        rmSync(dir, { recursive: true, force: true });
      },
    };
    made.push(inst);
    return inst;
  }
  const base = new URL(BASE_URL!);
  const name = `${base.pathname.slice(1)}_set_${randomBytes(4).toString("hex")}`;
  const url = withDatabase(BASE_URL!, name);
  await admin(BASE_URL!, (c) => c.query(`CREATE DATABASE "${name}"`));
  await migrateLandlord(url);
  const open = openDatabase({ kind: "postgres", url }, { max: 2 });
  let closed = false;
  const inst = {
    close: async () => {
      if (closed) return;
      closed = true;
      await open.close();
      await admin(BASE_URL!, (c) => c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
    },
  };
  made.push(inst);
  return inst;
}

afterAll(async () => {
  for (const inst of made) await inst.close().catch(() => undefined);
});

/** One of everything the bundle carries, plus history that must stay behind. */
async function seed(tag: string): Promise<{ space: Space; email: string }> {
  const email = `owner-${tag}@test.invalid`;
  const userId = await createTestUser({ email, name: `Owner ${tag}` });
  const at = new Date();
  await insertRow(null, "account", {
    id: randomUUID(),
    account_id: userId,
    provider_id: "credential",
    user_id: userId,
    password: `scrypt-hash-${tag}`,
    created_at: at,
    updated_at: at,
  });
  await insertRow(null, "session", {
    id: randomUUID(),
    token: `tok-${tag}`,
    user_id: userId,
    expires_at: new Date(Date.now() + 3_600_000),
    created_at: at,
    updated_at: at,
  });
  await setPushPrefs(userId, { approvals: false });
  const space = await provisionSpace({
    name: `Home ${tag}`,
    slug: `home-${tag}`,
    ownerUserId: userId,
  });
  const cred = await createCredential(space, {
    label: `GitHub ${tag}`,
    type: "token",
    config: { b: 2, a: [1, "x"] },
    secretFields: ["value"],
    allowedHosts: ["api.github.com", "github.com"],
    ciphertext: randomBytes(40),
    iv: randomBytes(12),
    authTag: randomBytes(16),
  });
  const ws = await createWorkspace(space, {
    name: `repo-${tag}`,
    sourceKind: "path",
    sourcePath: "/srv/repo",
  });
  const lead = await createAgent(space, {
    name: "Lead",
    slug: `lead-${tag}`,
    allowedTools: ["Read", "Bash"],
    directChat: true,
    canLead: true,
    defaultWorkspaceId: ws.id,
  });
  const helper = await createAgent(space, { name: "Helper", slug: `helper-${tag}` });
  const skill = await createSkill(space, {
    name: `skill-${tag}`,
    description: "d",
    body: "# body",
  });
  await setAgentSkills(space, lead.id, [skill.id]);
  await setAgentCredentials(space, lead.id, [cred.id]);
  await setAgentWorkspaces(space, helper.id, [ws.id], null);
  await addDelegationEdge(space, lead.id, helper.id);
  await addPermissionRule(space, {
    scope: "agent",
    agentId: lead.id,
    workspaceId: null,
    toolName: "Bash",
    pattern: "git *",
    createdBy: userId,
  });
  await updateSpaceSettings(space, { defaultAgentId: lead.id, weekCapMicrousd: 1234 });
  await createAutomation(space, {
    name: `daily-${tag}`,
    graph: { nodes: [{ id: "n1", kind: "agent" }], edges: [] },
    triggerType: "schedule",
    requiresPlugins: ["github"],
    enabled: true,
  });
  await savePluginState(space, { pluginId: "github", enabled: true, config: { repos: ["a/b"] } });
  await upsertGhRepo(space, "a/b", { paused: true, workspaceId: ws.id, etag: 'W/"x"' });
  await setWatchlist(space, [{ symbol: "SPY", label: "S&P 500", kind: "etf" }]);
  // History: none of this moves.
  await getOrCreateDefaultThread(space, lead.id);
  return { space, email };
}

/** A bundle in a form two exports can be compared in: rows sorted, JSON text parsed. */
function comparable(b: SettingsBundle): unknown {
  const value = (v: unknown): unknown => {
    if (typeof v === "string" && /^[[{]/.test(v)) {
      try {
        return JSON.parse(v) as unknown;
      } catch {
        return v; // text that only starts like JSON
      }
    }
    return v;
  };
  const tables = (t: Record<string, Record<string, unknown>[]>) =>
    Object.fromEntries(
      Object.entries(t).map(([name, rows]) => [
        name,
        rows
          .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, value(v)])))
          .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
      ]),
    );
  return {
    landlord: tables(b.landlord),
    spaces: [...b.spaces]
      .sort((x, y) => x.id.localeCompare(y.id))
      .map((s) => ({ ...s, tables: tables(s.tables) })),
  };
}

/** The bundle as a file would carry it. */
const viaJson = (b: SettingsBundle): unknown => JSON.parse(JSON.stringify(b)) as unknown;

/** Imports `bundle` into a fresh `kind` instance, checks it, and exports it again. */
async function importInto(
  kind: Kind,
  bundle: SettingsBundle,
  email: string,
): Promise<SettingsBundle> {
  await freshInstance(kind);
  const summary = await importSettings(viaJson(bundle));
  expect(summary.spaces).toBe(bundle.spaces.length);
  expect(summary.users).toBe(bundle.landlord.user!.length);
  // Sign-in survives: the user and their password row.
  const user = await getUserByEmail(email);
  expect(user).not.toBeNull();
  const account = await onLandlord((db) =>
    db.one<{ password: string }>(sql`SELECT password FROM account WHERE user_id = ${user!.id}`),
  );
  expect(account?.password).toMatch(/^scrypt-hash-/);
  // History stayed behind; the space works through the repositories.
  const sessions = await onLandlord((db) => db.all(sql`SELECT id FROM session`));
  expect(sessions).toEqual([]);
  for (const space of await listSpaces({ includeArchived: true })) {
    expect(await onSpace(space, (db) => db.all(sql`SELECT id FROM threads`))).toEqual([]);
    expect((await listAgents(space)).length).toBeGreaterThan(0);
  }
  return exportSettings();
}

describe.skipIf(!reachable)(`main agent (${LEG})`, () => {
  let space: Space;
  let n = 0;
  beforeAll(async () => {
    await freshInstance(LEG);
  });
  beforeEach(async () => {
    n += 1;
    const owner = await createTestUser({ email: `main-${n}@test.invalid`, name: `Main ${n}` });
    space = await provisionSpace({ name: `Main ${n}`, slug: `main-${n}`, ownerUserId: owner });
  });

  /** An agent created `minutesAgo` minutes ago, so "oldest" does not hang on clock resolution. */
  async function agentAged(
    slug: string,
    minutesAgo: number,
    flags: { canLead?: boolean; directChat?: boolean } = {},
  ) {
    const a = await createAgent(space, { name: slug, slug, ...flags });
    const created = new Date(Date.now() - minutesAgo * 60_000);
    await onSpace(space, (db) =>
      db.run(sql`UPDATE agents SET created_at = ${ts.enc(created, db.kind)} WHERE id = ${a.id}`),
    );
    return a;
  }

  it("is the stored agent when it is live, even when an older agent can lead", async () => {
    await agentAged("old-lead", 10, { canLead: true, directChat: true });
    const stored = await agentAged("stored", 1, { directChat: true });
    await updateSpaceSettings(space, { defaultAgentId: stored.id });
    expect((await getMainAgent(space))?.id).toBe(stored.id);
  });

  it("falls back to the oldest lead when the stored agent is deleted", async () => {
    const old = await agentAged("old-lead", 10, { canLead: true, directChat: true });
    const stored = await agentAged("stored", 20, { canLead: true, directChat: true });
    await updateSpaceSettings(space, { defaultAgentId: stored.id });
    await deleteAgent(space, stored.id);
    expect((await getMainAgent(space))?.id).toBe(old.id);
  });

  it("falls back to the oldest lead when the stored agent's direct chat is turned off", async () => {
    const old = await agentAged("old-lead", 10, { canLead: true, directChat: true });
    const stored = await agentAged("stored", 20, { canLead: true, directChat: true });
    await updateSpaceSettings(space, { defaultAgentId: stored.id });
    expect((await getMainAgent(space))?.id).toBe(stored.id);
    await updateAgent(space, stored.id, { directChat: false });
    expect((await getMainAgent(space))?.id).toBe(old.id);
  });

  it("with none stored, is the oldest live agent with Can lead and direct chat", async () => {
    await agentAged("no-chat", 30, { canLead: true, directChat: false });
    await agentAged("no-lead", 20, { canLead: false, directChat: true });
    const gone = await agentAged("gone", 15, { canLead: true, directChat: true });
    await deleteAgent(space, gone.id);
    const older = await agentAged("older", 10, { canLead: true, directChat: true });
    await agentAged("newer", 5, { canLead: true, directChat: true });
    expect((await getMainAgent(space))?.id).toBe(older.id);
  });

  it("is null when no agent qualifies", async () => {
    expect(await getMainAgent(space)).toBeNull();
    await agentAged("helper", 1, { directChat: true });
    expect(await getMainAgent(space)).toBeNull();
  });
});

describe.skipIf(!reachable)(`settings tables (${LEG})`, () => {
  let space: Space;
  beforeAll(async () => {
    await freshInstance(LEG);
    ({ space } = await seed("cls"));
  });

  it("classifies every table of the landlord and of a space once, and names no table that is gone", async () => {
    const landlord = await onLandlord((db) => schemaTables(db, "public"));
    const spaceTables = await onSpace(space, (db) => schemaTables(db, space.schemaName));
    expect(landlord.length).toBeGreaterThan(5);
    expect(spaceTables.length).toBeGreaterThan(40);
    expect(unclassifiedTables("landlord", landlord)).toEqual([]);
    expect(unclassifiedTables("space", spaceTables)).toEqual([]);
    for (const [scope, have] of [
      ["landlord", landlord],
      ["space", spaceTables],
    ] as const) {
      const c = SETTINGS_TABLES[scope];
      const named = [...c.exported, ...Object.keys(c.excluded)];
      expect(new Set(named).size, `${scope}: a table classified twice`).toBe(named.length);
      // transcript_seq is SQLite's stand-in for a Postgres sequence.
      const missing = named.filter((t) => !have.includes(t) && t !== "transcript_seq");
      expect(missing, `${scope}: classified but not in the schema`).toEqual([]);
    }
  });

  it("refuses to export while a table is unclassified", async () => {
    await onSpace(space, (db) => db.run(sql`CREATE TABLE zz_unclassified (id TEXT PRIMARY KEY)`));
    try {
      const err = await exportSettings().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SettingsTransferError);
      expect((err as SettingsTransferError).code).toBe("unclassified_table");
      expect((err as Error).message).toContain("zz_unclassified");
    } finally {
      await onSpace(space, (db) => db.run(sql`DROP TABLE zz_unclassified`));
    }
  });
});

describe.skipIf(!reachable)(`settings export and import (${LEG})`, () => {
  let source: Instance;
  let bundle: SettingsBundle;
  let email: string;
  beforeAll(async () => {
    source = await freshInstance(LEG);
    ({ email } = await seed("rt"));
    await seed("rt2");
    bundle = await exportSettings();
  });

  it("exports the settings tables, and none of the history", () => {
    expect(bundle.format).toBe("polvo-settings");
    expect(bundle.version).toBe(1);
    expect(Object.keys(bundle.landlord).sort()).toEqual(
      [...SETTINGS_TABLES.landlord.exported].sort(),
    );
    expect(bundle.landlord.user).toHaveLength(2);
    expect(bundle.landlord.spaces).toHaveLength(2);
    expect(bundle.spaces).toHaveLength(2);
    for (const s of bundle.spaces) {
      expect(Object.keys(s.tables).sort()).toEqual([...SETTINGS_TABLES.space.exported].sort());
      expect(s.tables.threads).toBeUndefined();
      expect(s.tables.agents).toHaveLength(2);
      const cred = s.tables.credentials![0]!;
      expect(cred.ciphertext).toEqual({ $base64: expect.any(String) as string });
      // The poll cache is reset; the setting is kept.
      expect(s.tables.gh_repos![0]).toMatchObject({ full_name: "a/b", paused: 1, etag: null });
      expect(s.tables.space_settings![0]).toMatchObject({ week_cap_microusd: 1234 });
    }
  });

  it("imports into a new instance, which exports the same bundle", async () => {
    await source.close();
    const again = await importInto(LEG, bundle, email);
    expect(comparable(again)).toEqual(comparable(bundle));
  });

  it("refuses an instance that already has users, and writes nothing", async () => {
    // The instance the last test imported into.
    const before = await listSpaces({ includeArchived: true });
    const err = await importSettings(viaJson(bundle)).catch((e: unknown) => e);
    expect((err as SettingsTransferError).code).toBe("target_not_empty");
    expect(await listSpaces({ includeArchived: true })).toEqual(before);
  });

  it("refuses a bundle the key cannot open, before writing", async () => {
    await freshInstance(LEG);
    const seen: string[] = [];
    const err = await importSettings(viaJson(bundle), {
      verifyCredential: (c) => {
        seen.push(`${c.spaceId}:${c.credentialId}:${c.iv.length}:${c.authTag.length}`);
        throw new Error("unable to authenticate data");
      },
    }).catch((e: unknown) => e);
    expect((err as SettingsTransferError).code).toBe("credentials_key_mismatch");
    expect((err as Error).cause).toBeInstanceOf(Error);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/:12:16$/);
    expect(await hasAnyUser()).toBe(false);
  });

  it("refuses files that are not a bundle of this version", async () => {
    const codeOf = async (v: unknown) =>
      ((await importSettings(v).catch((e: unknown) => e)) as SettingsTransferError).code;
    expect(await codeOf({ hello: 1 })).toBe("bundle_invalid");
    expect(await codeOf({ ...bundle, version: 99 })).toBe("bundle_incompatible");
    expect(await codeOf({ ...bundle, spaces: [] })).toBe("bundle_invalid");
    expect(await hasAnyUser()).toBe(false);
  });

  it("a failed import leaves the instance empty", async () => {
    const broken = viaJson(bundle) as SettingsBundle;
    broken.spaces[1]!.tables.agents![0]!.no_such_column = "x";
    const err = await importSettings(broken).catch((e: unknown) => e);
    expect((err as SettingsTransferError).code).toBe("bundle_incompatible");
    expect(await hasAnyUser()).toBe(false);
    expect(await listSpaces({ includeArchived: true })).toEqual([]);
  });
});

describe.skipIf(!reachable || pgOnly)("settings across backends", () => {
  it("Postgres → SQLite → Postgres keeps every setting", async () => {
    await freshInstance("postgres");
    const { email } = await seed("pg");
    const fromPg = await exportSettings();
    expect(fromPg.source).toBe("pg");
    await closeDatabase();

    const fromSqlite = await importInto("sqlite", fromPg, email);
    expect(fromSqlite.source).toBe("sqlite");
    expect(comparable(fromSqlite)).toEqual(comparable(fromPg));

    // Settings written on SQLite itself (its own encodings), then on to Postgres.
    const more = await seed("lite");
    const fromSqlite2 = await exportSettings();
    expect(fromSqlite2.spaces).toHaveLength(2);
    await closeDatabase();

    const backOnPg = await importInto("postgres", fromSqlite2, more.email);
    expect(backOnPg.source).toBe("pg");
    expect(comparable(backOnPg)).toEqual(comparable(fromSqlite2));
  });
});
