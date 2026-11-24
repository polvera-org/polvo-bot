// Test database access, the same rules as `@polvo/db`'s own tests: Postgres from
// `TEST_DATABASE_URL` only (the `polvo` database is refused), or SQLite with `POLVO_TEST_DB=sqlite`
// (vitest.shared.ts); every space a file creates has a random id and is dropped by `cleanup()`.
// Without a reachable Postgres the database suites skip and say so.
import { openTestDatabase } from "@polvo/db/testing";
import type { SpaceRef } from "@polvo/kernel";

import { testDbConfig, testDbConfigured } from "../../../../vitest.shared.js";

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_automations). Database tests skipped.";

/** True on SQLite, or when TEST_DATABASE_URL is set. With `POLVO_REQUIRE_TEST_DB=1`, throws
 * instead of `false`; an unreachable database then fails in `openTestDb`. */
export function databaseAvailable(): boolean {
  return testDbConfigured(SKIP_MESSAGE);
}

export interface TestDb {
  /** A fresh space with its schema migrated. */
  space(o?: { timezone?: string }): Promise<{ space: SpaceRef }>;
  cleanup(): Promise<void>;
}

export async function openTestDb(): Promise<TestDb> {
  const cfg = testDbConfig(SKIP_MESSAGE);
  if (!cfg) throw new Error(SKIP_MESSAGE);
  const db = await openTestDatabase(cfg, { max: 8 });
  return {
    async space(o = {}) {
      const row = await db.space({ name: "Automations test", timezone: o.timezone ?? "UTC" });
      return {
        space: { id: row.id, schemaName: row.schemaName, slug: row.slug, timezone: row.timezone },
      };
    },
    cleanup: () => db.close(),
  };
}
