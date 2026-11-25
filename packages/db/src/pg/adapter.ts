import type { PoolClient } from "pg";

import { DbError } from "../db-error.js";
import type { Adapter } from "../scope.js";
import type { SpaceRef } from "../db.js";
import { SCHEMA_NAME_RE } from "../tenant.js";
import { pgDb } from "./db.js";
import { withCleanClient } from "./pool.js";

/**
 * Postgres: a space is a schema. Each call borrows a pool client, pins its `search_path` to the
 * space (session level; a transaction pins it with `set_config(…, true)`, so it cannot outlive
 * it), and hands `fn` the `Db` port over it. The pool resets the client on release.
 */

function schemaOf(space: SpaceRef): string {
  // Identifiers cannot be parameterized: validate before any SQL (and before acquiring).
  if (!SCHEMA_NAME_RE.test(space.schemaName))
    throw new DbError("invalid", `invalid tenant schema name: ${space.schemaName}`);
  return space.schemaName;
}

async function inTx<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  const result = await fn();
  await client.query("COMMIT");
  return result;
}

export const pgAdapter: Adapter = {
  async onSpace(space, fn) {
    const schema = schemaOf(space);
    return await withCleanClient(
      async (c) => void (await c.query(`SET search_path TO "${schema}", public`)),
      (c) => fn(pgDb(c)),
    );
  },
  async inSpaceTx(space, fn) {
    const schema = schemaOf(space);
    return await withCleanClient(undefined, (c) =>
      inTx(c, async () => {
        await c.query("SELECT set_config('search_path', $1, true)", [`"${schema}", public`]);
        return fn(pgDb(c));
      }),
    );
  },
  onLandlord: (fn) => withCleanClient(undefined, (c) => fn(pgDb(c))),
  inLandlordTx: (fn) => withCleanClient(undefined, (c) => inTx(c, () => fn(pgDb(c)))),
};
