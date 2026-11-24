import { arr, json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { CredentialType } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import type { Dialect } from "../sql.js";
import {
  at,
  atN,
  buf,
  insertValues,
  keysOf,
  list,
  listN,
  newId,
  num,
  parsed,
  setExcluded,
  setList,
  strN,
} from "./sql-write.js";
import type { Raw } from "./sql-write.js";
import { one } from "./util.js";

/**
 * Credential rows (SAFE-1). This package stores ciphertext; encryption and decryption live in
 * the engine (`packages/engine/src/secrets`). Read paths return {@link CredentialMeta}, which
 * has no ciphertext; only {@link getCredentialSecret} returns the encrypted bag.
 */

export interface Credential {
  id: string;
  label: string;
  type: string;
  config: unknown;
  hints: unknown;
  notes: string;
  secretFields: string[];
  allowedHosts: string[] | null;
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
  metadata: unknown;
  pluginId: string | null;
  slot: string | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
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

/** Every column but the encrypted bag. */
const META = sql`id, label, type, config, hints, notes, secret_fields, allowed_hosts, key_version,
  metadata, plugin_id, slot, last_used_at, created_at, updated_at`;

const toMeta = (r: Raw, d: Dialect): CredentialMeta => ({
  id: r.id as string,
  label: r.label as string,
  type: r.type as string,
  config: parsed(r.config, d),
  hints: parsed(r.hints, d),
  notes: r.notes as string,
  secretFields: list(r.secret_fields),
  allowedHosts: listN(r.allowed_hosts),
  keyVersion: num(r.key_version),
  metadata: parsed(r.metadata, d),
  pluginId: strN(r.plugin_id),
  slot: strN(r.slot),
  lastUsedAt: atN(r.last_used_at),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

/** Columns of a create or patch; `undefined` keys are left out. */
function credentialColumns(db: Db, c: Partial<CredentialCreate>): Raw {
  const j = (v: Record<string, unknown> | undefined) =>
    v === undefined ? undefined : json().enc(v, db.kind);
  return {
    label: c.label,
    type: c.type,
    config: j(c.config),
    hints: j(c.hints),
    notes: c.notes,
    secret_fields: c.secretFields === undefined ? undefined : arr.enc(c.secretFields, db.kind),
    allowed_hosts:
      c.allowedHosts === undefined ? undefined : nullable(arr).enc(c.allowedHosts, db.kind),
    ciphertext: c.ciphertext,
    iv: c.iv,
    auth_tag: c.authTag,
    key_version: c.keyVersion,
    metadata: j(c.metadata),
    plugin_id: c.pluginId,
    slot: c.slot,
  };
}

const now = (db: Db) => ts.enc(new Date(), db.kind);

/** Unique violation (23505) on a taken label, or a taken (plugin, slot). */
async function createCredentialImpl(db: Db, input: CredentialCreate): Promise<CredentialMeta> {
  const t = now(db);
  const values = insertValues({
    id: newId(),
    ...credentialColumns(db, input),
    created_at: t,
    updated_at: t,
  });
  return toMeta(
    one(await db.all(sql`INSERT INTO credentials ${values} RETURNING ${META}`), "insert credentials"),
    db.kind,
  );
}

async function getCredentialImpl(db: Db, id: string): Promise<CredentialMeta | null> {
  const row = await db.one(sql`SELECT ${META} FROM credentials WHERE id = ${id}`);
  return row ? toMeta(row, db.kind) : null;
}

/** The encrypted bag. Only the engine's secrets module calls this. */
async function getCredentialSecretImpl(db: Db, id: string): Promise<CredentialSecret | null> {
  const row = await db.one(
    sql`SELECT id, type, ciphertext, iv, auth_tag, key_version FROM credentials WHERE id = ${id}`,
  );
  if (!row) return null;
  return {
    id: row.id as string,
    type: row.type as string,
    ciphertext: buf(row.ciphertext),
    iv: buf(row.iv),
    authTag: buf(row.auth_tag),
    keyVersion: num(row.key_version),
  };
}

async function getCredentialBySlotImpl(
  db: Db,
  pluginId: string,
  slot: string,
): Promise<CredentialMeta | null> {
  const row = await db.one(
    sql`SELECT ${META} FROM credentials WHERE plugin_id = ${pluginId} AND slot = ${slot}`,
  );
  return row ? toMeta(row, db.kind) : null;
}

/** Owner credentials and plugin slots, by label. `pluginId` narrows to one plugin's slots. */
async function listCredentialsImpl(
  db: Db,
  opts: { pluginId?: string } = {},
): Promise<CredentialMeta[]> {
  const where = opts.pluginId ? sql`WHERE plugin_id = ${opts.pluginId}` : sql``;
  const rows = await db.all(sql`SELECT ${META} FROM credentials ${where} ORDER BY label`);
  return rows.map((r) => toMeta(r, db.kind));
}

async function updateCredentialImpl(
  db: Db,
  id: string,
  patch: CredentialPatch,
): Promise<CredentialMeta | null> {
  const set = setList({ ...credentialColumns(db, patch), updated_at: now(db) });
  const row = await db.one(sql`UPDATE credentials SET ${set} WHERE id = ${id} RETURNING ${META}`);
  return row ? toMeta(row, db.kind) : null;
}

/** Writes a plugin's secret settings field (PLG-9): one row per (plugin, slot). */
async function upsertSlotCredentialImpl(
  db: Db,
  input: CredentialCreate & { pluginId: string; slot: string },
): Promise<CredentialMeta> {
  const { pluginId: _p, slot: _s, label: _l, ...rest } = input;
  const t = now(db);
  const values = insertValues({
    id: newId(),
    ...credentialColumns(db, input),
    created_at: t,
    updated_at: t,
  });
  const set = setExcluded([...keysOf(credentialColumns(db, rest)), "updated_at"]);
  return toMeta(
    one(
      await db.all(
        sql`INSERT INTO credentials ${values}
            ON CONFLICT (plugin_id, slot) WHERE plugin_id IS NOT NULL DO UPDATE SET ${set}
            RETURNING ${META}`,
      ),
      "upsert slot credential",
    ),
    db.kind,
  );
}

async function deleteCredentialImpl(db: Db, id: string): Promise<boolean> {
  return (await db.run(sql`DELETE FROM credentials WHERE id = ${id}`)).changes > 0;
}

async function touchCredentialUsedImpl(db: Db, id: string): Promise<void> {
  await db.run(sql`UPDATE credentials SET last_used_at = ${now(db)} WHERE id = ${id}`);
}

export const createCredential = spaceFn(createCredentialImpl);
export const getCredential = spaceFn(getCredentialImpl);
export const getCredentialSecret = spaceFn(getCredentialSecretImpl);
export const getCredentialBySlot = spaceFn(getCredentialBySlotImpl);
export const listCredentials = spaceFn(listCredentialsImpl);
export const updateCredential = spaceFn(updateCredentialImpl);
export const upsertSlotCredential = spaceFn(upsertSlotCredentialImpl);
export const deleteCredential = spaceFn(deleteCredentialImpl);
export const touchCredentialUsed = spaceFn(touchCredentialUsedImpl);
