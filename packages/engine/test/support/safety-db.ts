// Test database access for the safety suites. Same rules as @polvo/db's tests: Postgres from
// TEST_DATABASE_URL only (never DATABASE_URL; the `polvo` database is refused), or SQLite with
// POLVO_TEST_DB=sqlite (vitest.shared.ts). Without a reachable database the suites are skipped and
// say so (with POLVO_REQUIRE_TEST_DB=1, as in CI, they fail instead).
import type { SpaceRef } from "@polvo/kernel";
import { openTestDatabase, pingServer } from "@polvo/db/testing";

import { TEST_DATABASE_URL, testDbConfig, testDbReachable } from "../../../../vitest.shared.js";

/** The Postgres test server (Postgres-only suites: the test-database feature). */
export const TEST_URL = TEST_DATABASE_URL;

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_engine_safety). DB tests skipped.";

/** True on SQLite, or when the Postgres test database answers. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`. */
export function postgresReachable(): Promise<boolean> {
  return testDbReachable(SKIP_MESSAGE, pingServer);
}

export interface TestDb {
  space(opts?: { timezone?: string }): Promise<SpaceRef>;
  cleanup(): Promise<void>;
}

export async function openTestDb(): Promise<TestDb> {
  const cfg = testDbConfig(SKIP_MESSAGE);
  if (!cfg) throw new Error(SKIP_MESSAGE);
  const db = await openTestDatabase(cfg);
  return {
    async space(opts = {}) {
      const s = await db.space({ name: "Safety", timezone: opts.timezone ?? "UTC" });
      return { id: s.id, schemaName: s.schemaName, slug: s.slug, timezone: s.timezone };
    },
    cleanup: () => db.close(),
  };
}
