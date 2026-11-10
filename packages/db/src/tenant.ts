import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Tenant routing through AsyncLocalStorage, ported from `dex:packages/db/src/tenant.ts`.
 * Every tenant query reads the active context from this store (see `./pool.ts`). Landlord
 * queries never touch it.
 */

/** The active space: its id and its schema, `space_<32 hex>`. */
export interface TenantContext {
  spaceId: string;
  schemaName: string;
}

/** A tenant query ran with no resolved tenant context. */
export class TenantContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantContextError";
  }
}

/** One store per process. */
export const tenantStorage = new AsyncLocalStorage<TenantContext>();

/**
 * Guards `schemaName` before it is interpolated into `SET search_path` (identifiers cannot
 * be parameterized): `space_` + uuid without dashes.
 */
export const SCHEMA_NAME_RE = /^space_[0-9a-f]{32}$/;

/** `space_` + uuid without dashes. Asserts the result matches {@link SCHEMA_NAME_RE}. */
export function schemaNameForSpace(spaceId: string): string {
  const name = `space_${spaceId.replace(/-/g, "").toLowerCase()}`;
  if (!SCHEMA_NAME_RE.test(name)) {
    throw new Error(`invalid space id, cannot derive schema name: ${spaceId}`);
  }
  return name;
}

/** The context for a space id. */
export function tenantFor(spaceId: string): TenantContext {
  return { spaceId, schemaName: schemaNameForSpace(spaceId) };
}

/** Active, resolved context or undefined. An empty (not yet resolved) context counts as none. */
export function getTenant(): TenantContext | undefined {
  const ctx = tenantStorage.getStore();
  return ctx && ctx.schemaName !== "" ? ctx : undefined;
}

/** Active context or throws {@link TenantContextError}. Tenant queries fail loud without one. */
export function requireTenant(): TenantContext {
  const ctx = getTenant();
  if (!ctx) {
    throw new TenantContextError(
      "no active tenant context: tenant query outside runWithTenant / unresolved request context",
    );
  }
  return ctx;
}

/** Runs `fn` with `ctx` active for its async scope. Background jobs, SSE callbacks, runs. */
export function runWithTenant<T>(ctx: TenantContext, fn: () => T): T {
  return tenantStorage.run(ctx, fn);
}

/**
 * Request hook, BEFORE the first `await`: enters an empty mutable context for the rest of
 * this async execution and returns the live object. `setTenant` fills it in place once the
 * space resolves. Never re-enter mid-request: `enterWith` after an await can fail to
 * propagate to the handler.
 */
export function enterEmptyTenant(): TenantContext {
  const ctx: TenantContext = { spaceId: "", schemaName: "" };
  tenantStorage.enterWith(ctx);
  return ctx;
}

/** Fills the live context (from {@link enterEmptyTenant}) in place. Validates the schema name. */
export function setTenant(ctx: TenantContext): TenantContext {
  const live = tenantStorage.getStore();
  if (!live) throw new TenantContextError("setTenant called with no entered tenant context");
  if (!SCHEMA_NAME_RE.test(ctx.schemaName)) {
    throw new Error(`invalid tenant schema name: ${ctx.schemaName}`);
  }
  live.spaceId = ctx.spaceId;
  live.schemaName = ctx.schemaName;
  return live;
}
