import { and, asc, eq, getTableColumns, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { credentials } from "../schema/tenant.js";
import type { CredentialType } from "../schema/tenant.js";
import { defined, one } from "./util.js";

/**
 * Credential rows (SAFE-1). This package stores ciphertext; encryption and decryption live in
 * the engine (`packages/engine/src/secrets`). Read paths return {@link CredentialMeta}, which
 * has no ciphertext; only {@link getCredentialSecret} returns the encrypted bag.
 */

export type Credential = typeof credentials.$inferSelect;
export type CredentialMeta = Omit<Credential, "ciphertext" | "iv" | "authTag">;
export type CredentialSecret = Pick<
  Credential,
  "id" | "type" | "ciphertext" | "iv" | "authTag" | "keyVersion"
>;

export interface CredentialCreate {
  label: string;
  type: CredentialType;
  config?: Record<string, unknown>;
  hints?: Record<string, unknown>;
  notes?: string;
  secretFields?: string[];
  allowedHosts?: string[] | null;
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion?: number;
  metadata?: Record<string, unknown>;
  pluginId?: string | null;
  slot?: string | null;
}
export type CredentialPatch = Partial<Omit<CredentialCreate, "pluginId" | "slot">>;

const { ciphertext: _c, iv: _i, authTag: _a, ...metaColumns } = getTableColumns(credentials);

/** Unique violation (23505) on a taken label, or a taken (plugin, slot). */
export async function createCredential(
  db: TenantDb,
  input: CredentialCreate,
): Promise<CredentialMeta> {
  return one(
    await db.insert(credentials).values(input).returning(metaColumns),
    "insert credentials",
  );
}

export async function getCredential(db: TenantDb, id: string): Promise<CredentialMeta | null> {
  const [row] = await db.select(metaColumns).from(credentials).where(eq(credentials.id, id));
  return row ?? null;
}

/** The encrypted bag. Only the engine's secrets module calls this. */
export async function getCredentialSecret(
  db: TenantDb,
  id: string,
): Promise<CredentialSecret | null> {
  const [row] = await db
    .select({
      id: credentials.id,
      type: credentials.type,
      ciphertext: credentials.ciphertext,
      iv: credentials.iv,
      authTag: credentials.authTag,
      keyVersion: credentials.keyVersion,
    })
    .from(credentials)
    .where(eq(credentials.id, id));
  return row ?? null;
}

export async function getCredentialBySlot(
  db: TenantDb,
  pluginId: string,
  slot: string,
): Promise<CredentialMeta | null> {
  const [row] = await db
    .select(metaColumns)
    .from(credentials)
    .where(and(eq(credentials.pluginId, pluginId), eq(credentials.slot, slot)));
  return row ?? null;
}

/** Owner credentials and plugin slots, by label. `pluginId` narrows to one plugin's slots. */
export function listCredentials(
  db: TenantDb,
  opts: { pluginId?: string } = {},
): Promise<CredentialMeta[]> {
  return db
    .select(metaColumns)
    .from(credentials)
    .where(opts.pluginId ? eq(credentials.pluginId, opts.pluginId) : undefined)
    .orderBy(asc(credentials.label));
}

export async function updateCredential(
  db: TenantDb,
  id: string,
  patch: CredentialPatch,
): Promise<CredentialMeta | null> {
  const [row] = await db
    .update(credentials)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(eq(credentials.id, id))
    .returning(metaColumns);
  return row ?? null;
}

/** Writes a plugin's secret settings field (PLG-9): one row per (plugin, slot). */
export async function upsertSlotCredential(
  db: TenantDb,
  input: CredentialCreate & { pluginId: string; slot: string },
): Promise<CredentialMeta> {
  const { pluginId: _p, slot: _s, label: _l, ...rest } = input;
  return one(
    await db
      .insert(credentials)
      .values(input)
      .onConflictDoUpdate({
        target: [credentials.pluginId, credentials.slot],
        targetWhere: sql`plugin_id is not null`,
        set: { ...rest, updatedAt: new Date() },
      })
      .returning(metaColumns),
    "upsert slot credential",
  );
}

export async function deleteCredential(db: TenantDb, id: string): Promise<boolean> {
  const rows = await db
    .delete(credentials)
    .where(eq(credentials.id, id))
    .returning({ id: credentials.id });
  return rows.length > 0;
}

export async function touchCredentialUsed(db: TenantDb, id: string): Promise<void> {
  await db.update(credentials).set({ lastUsedAt: new Date() }).where(eq(credentials.id, id));
}
