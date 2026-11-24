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
} from "./pg/pool.js";
export type { CreatePoolOptions, LandlordDb, PoolLogger, TenantDb } from "./pg/pool.js";

export { dbConfigFrom } from "./config.js";
export type { DbConfig, DbEnv } from "./config.js";
export { openDatabase } from "./lifecycle.js";
export type { OpenDatabase } from "./lifecycle.js";
export type { SpaceRef } from "./db.js";
export {
  IDENTITY_QUERIES,
  LIVE_SERVER_MESSAGE,
  createTestDatabases,
  sameServerAddress,
  serverIdentity,
  serverOf,
  testDbName,
} from "./testdb/index.js";
export type {
  TestDatabases,
  TestDatabasesDeps,
  TestDatabasesLogger,
  TestDatabasesRedactor,
} from "./testdb/index.js";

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
} from "./pg/migrate.js";
export type { TenantSeed } from "./pg/migrate.js";

export * from "./repos/landlord.js";
export * from "./repos/push.js";
export * from "./repos/auth.js";
export { AUTH_SCHEMA, authDatabase } from "./auth.js";
export type { AuthDatabase } from "./auth.js";
export * from "./repos/settings.js";
export * from "./repos/workspaces.js";
export * from "./repos/agents.js";
export * from "./repos/skills.js";
export * from "./repos/credentials.js";
export * from "./repos/plugin-state.js";
export * from "./repos/threads.js";
export * from "./repos/sessions.js";
export * from "./repos/messages.js";
export * from "./repos/runs.js";
export * from "./repos/approvals.js";
export * from "./repos/automations.js";
export * from "./repos/spend.js";
export * from "./repos/channels.js";
export * from "./repos/pages.js";
export * from "./repos/audit.js";
export * from "./repos/permission-rules.js";
export * from "./repos/orchestration.js";
export * from "./repos/review.js";
export * from "./repos/proposals.js";
export * from "./repos/work.js";
export * from "./repos/egress.js";

export * from "./usecases/api.js";
export * from "./usecases/engine.js";
export * from "./usecases/automations.js";
export * from "./usecases/pages.js";
export * from "./usecases/github.js";
export * from "./usecases/research.js";
