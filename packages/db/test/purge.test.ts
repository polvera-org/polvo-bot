// `purgeSpace`: one space's schema and landlord rows go in one transaction; the others stay.
// (`purgeInstance` empties the whole database, so it is tested on a throwaway database in the API's
// contract tests, never on the shared test database.)
import { existsSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { purgeSpace } from "../src/index.js";
import { activeSqlite } from "../src/sqlite/adapter.js";
import {
  landlordQ,
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  SQLITE,
  withLandlordDb,
} from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { getMembership, getSpace } from "../src/repos/landlord.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** The space's storage: its schema on Postgres, its file on SQLite. */
const schemaExists = async (name: string): Promise<boolean> =>
  SQLITE
    ? existsSync(activeSqlite().spacePath(name))
    : (
        await landlordQ<{ n: number }>(
          "select count(*)::int as n from information_schema.schemata where schema_name = $1",
          [name],
        )
      ).rows[0]!.n > 0;

describe.skipIf(!reachable)("purgeSpace", () => {
  let t: TestSpaces;
  beforeAll(async () => {
    t = await openTestDb();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("drops the schema and the rows of that space only", async () => {
    const { space } = await t.space("gone");
    const { space: kept } = await t.space("kept");
    expect(await schemaExists(space.schemaName)).toBe(true);

    const deleted = await purgeSpace(space.id);
    expect(deleted?.id).toBe(space.id);
    expect(await schemaExists(space.schemaName)).toBe(false);
    expect(await withLandlordDb((db) => getSpace(db, space.id))).toBeNull();
    expect(await withLandlordDb((db) => getMembership(db, space.id, space.ownerUserId))).toBeNull();

    expect(await schemaExists(kept.schemaName)).toBe(true);
    expect(await withLandlordDb((db) => getSpace(db, kept.id))).not.toBeNull();
  });

  it("answers null for a space that is not there", async () => {
    expect(await purgeSpace("00000000-0000-4000-8000-00000000dead")).toBeNull();
  });
});
