import type { Adapter } from "../scope.js";
import type { SpaceRef } from "../db.js";
import type { TenantContext } from "../tenant.js";
import { withLandlordDb, withLandlordDbTx, withSpaceDb, withSpaceTx } from "./pool.js";

const tenant = (space: SpaceRef): TenantContext => ({
  spaceId: space.id,
  schemaName: space.schemaName,
});

/** Postgres: a space is a schema; the pool pins `search_path` per borrowed client. */
export const pgAdapter: Adapter = {
  onSpace: (space, fn) => withSpaceDb(tenant(space), (db) => fn(db)),
  inSpaceTx: (space, fn) => withSpaceTx(tenant(space), (db) => fn(db)),
  onLandlord: (fn) => withLandlordDb((db) => fn(db)),
  inLandlordTx: (fn) => withLandlordDbTx((db) => fn(db)),
};
