// Test database access for the safety suites. Same rules as @polvo/db's tests: only
// TEST_DATABASE_URL is read (never DATABASE_URL), the `polvo` database is refused, and without a
// reachable database the suites are skipped and say so (with POLVO_REQUIRE_TEST_DB=1, as in CI,
// they fail instead).
import type { SpaceRef } from "@polvo/kernel";
import { openTestDatabase, pingServer } from "@polvo/db/testing";

import { reachableOrFail, skipOrFail } from "../../../../vitest.shared.js";

export const TEST_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_engine_safety). DB tests skipped.";

/** True when the test database answers. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`. */
export async function postgresReachable(): Promise<boolean> {
  if (!TEST_URL) return skipOrFail(SKIP_MESSAGE);
  const url = TEST_URL;
  const name = new URL(url).pathname.slice(1);
  if (name === "polvo")
    throw new Error(`TEST_DATABASE_URL points at "polvo", which tests must never use`);
  return reachableOrFail(() => pingServer(url), SKIP_MESSAGE);
}

export interface TestDb {
  space(opts?: { timezone?: string }): Promise<SpaceRef>;
  cleanup(): Promise<void>;
}

export async function openTestDb(): Promise<TestDb> {
  if (!TEST_URL) throw new Error(SKIP_MESSAGE);
  const db = await openTestDatabase({ kind: "postgres", url: TEST_URL });
  return {
    async space(opts = {}) {
      const s = await db.space({ name: "Safety", timezone: opts.timezone ?? "UTC" });
      return { id: s.id, schemaName: s.schemaName, slug: s.slug, timezone: s.timezone };
    },
    cleanup: () => db.close(),
  };
}
