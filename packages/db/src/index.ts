/**
 * @polvo/db: Drizzle schemas, the pool and tenant context, migrations and repositories.
 * Research tables and their repositories are exported from `@polvo/db/research`.
 * See README.md for the schema map and conventions.
 */

export * as landlordSchema from "./schema/landlord.js";
export * as tenantSchema from "./schema/tenant.js";
export * from "./schema/landlord.js";
export * from "./schema/tenant.js";

export {
  SCHEMA_NAME_RE,
  TenantContextError,
  enterEmptyTenant,
  getTenant,
  requireTenant,
  runWithTenant,
  schemaNameForSpace,
  setTenant,
  tenantFor,
} from "./tenant.js";
export type { TenantContext } from "./tenant.js";

export {
  closePool,
  createPool,
  getDatabaseUrl,
  getPool,
  isUniqueViolation,
  landlordQ,
  pgErrorCode,
  q,
  withLandlordClient,
  withLandlordDb,
  withLandlordDbTx,
  withLandlordTx,
  withSpaceDb,
  withSpaceTx,
  withTenantClient,
  withTenantDb,
  withTenantDbTx,
  withTenantTx,
} from "./pool.js";
export type { CreatePoolOptions, LandlordDb, PoolLogger, TenantDb } from "./pool.js";

export {
  LANDLORD_MIGRATIONS,
  TENANT_MIGRATIONS,
  SpaceMigrationError,
  createSpaceSchema,
  dropSpaceSchema,
  migrateAll,
  migrateAllSpaces,
  migrateLandlord,
  migrateTenant,
} from "./migrate.js";
export type { TenantSeed } from "./migrate.js";
