// Test-side half of ./global-db.ts: a test file's own database, on Postgres a copy of the run's
// template, on SQLite (`POLVO_TEST_DB=sqlite`, vitest.shared.ts) a fresh directory.
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";

import { createDatabase, dropDatabase, prepareSqliteDir } from "@polvo/db/testing";
import { inject } from "vitest";

import { TEST_DATABASE_URL, testDbConfig } from "../../../../vitest.shared.js";
import type { TestDbConfig } from "../../../../vitest.shared.js";

/**
 * Creates `name` on the test server `adminUrl` names: a copy of the run's template when there is
 * one (already migrated: `migrated` is true), else an empty database.
 */
export async function createTestDatabase(adminUrl: string, name: string): Promise<{ migrated: boolean }> {
  let template: string | null = null;
  try {
    template = inject("polvoTemplateDb");
  } catch {
    // Not under the runner's globalSetup (a config without it): no template.
  }
  await createDatabase(adminUrl, name, template ?? undefined);
  return { migrated: template !== null };
}

export interface ThrowawayDb {
  /** The database as `POLVO_DB` takes it: `postgres://…` or `sqlite:/dir`. */
  url: string;
  config: TestDbConfig;
  /** Migrated already (a template copy); else whoever opens it migrates. */
  migrated: boolean;
  drop(): Promise<void>;
}

/** A database of its own for one test file, named `<prefix><hex>` on Postgres; removed by `drop`. */
export async function throwawayDb(prefix: string, skipMessage: string): Promise<ThrowawayDb> {
  const cfg = testDbConfig(skipMessage);
  if (!cfg) throw new Error(skipMessage);
  if (cfg.kind === "sqlite") {
    await prepareSqliteDir(cfg.dir);
    return {
      url: `sqlite:${cfg.dir}`,
      config: cfg,
      migrated: true,
      drop: () => Promise.resolve(rmSync(cfg.dir, { recursive: true, force: true })),
    };
  }
  const name = `${prefix}${randomBytes(6).toString("hex")}`;
  const { migrated } = await createTestDatabase(TEST_DATABASE_URL!, name);
  const url = new URL(TEST_DATABASE_URL!);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    config: { kind: "postgres", url: url.toString() },
    migrated,
    drop: () => dropDatabase(TEST_DATABASE_URL!, name),
  };
}
