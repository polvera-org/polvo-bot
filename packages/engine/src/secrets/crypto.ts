// Envelope encryption for credentials (SAFE-1). Ported from
// `ref-a:apps/api/src/services/credentials/crypto.ts`.
//
// - Per-space key: HKDF-SHA256(ikm = master key, salt = space id, info = HKDF_INFO), 32 bytes. The
//   master key never encrypts anything directly; a leaked space key exposes one space.
// - AES-256-GCM, a fresh random 12-byte IV per write, a 16-byte tag.
// - AAD = `<space id>:<credential id>`: a row copied to another space, or swapped onto another
//   row, fails authentication instead of decrypting.
// - Plaintext = JSON of the set secret fields. Plaintext buffers are zeroed after use (best effort:
//   JS strings handed to callers cannot be wiped).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

import { CredentialDecryptError } from "./errors.js";

export const KEY_VERSION = 1;
const HKDF_INFO = "polvo/credentials/v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MASTER_KEY_RE = /^[0-9a-fA-F]{64}$/;

/** The secret fields a credential can hold. Which ones are set depends on its type. */
export const SECRET_FIELD_NAMES = [
  "value",
  "username",
  "password",
  "privateKey",
  "passphrase",
] as const;
export type SecretFieldName = (typeof SECRET_FIELD_NAMES)[number];
export type SecretBag = Partial<Record<SecretFieldName, string>>;

export interface SealedSecrets {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
}

/** What a ciphertext is bound to. */
export interface SealBinding {
  spaceId: string;
  credentialId: string;
}

/** The env variable that holds the master key: 64 hex characters. */
export const MASTER_KEY_ENV = "CREDENTIALS_MASTER_KEY";

/** 64 hex characters to a 32-byte key. Throws without echoing the value. */
export function parseMasterKey(hex: string): Buffer {
  if (!MASTER_KEY_RE.test(hex)) throw new Error(`${MASTER_KEY_ENV} must be 64 hex characters`);
  return Buffer.from(hex, "hex");
}

/** The master key from an env record, or null when it is not set. A malformed value throws. */
export function masterKeyFromEnv(env: Readonly<Record<string, string | undefined>>): Buffer | null {
  const raw = env[MASTER_KEY_ENV];
  return raw ? parseMasterKey(raw.trim()) : null;
}

function deriveSpaceKey(masterKey: Buffer, spaceId: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", masterKey, Buffer.from(spaceId, "utf8"), HKDF_INFO, KEY_BYTES),
  );
}

const aadOf = (b: SealBinding): Buffer => Buffer.from(`${b.spaceId}:${b.credentialId}`, "utf8");

/** Set secret fields, in canonical order. */
export function secretFieldsOf(bag: SecretBag): SecretFieldName[] {
  return SECRET_FIELD_NAMES.filter((name) => typeof bag[name] === "string");
}

export function sealSecrets(
  masterKey: Buffer,
  binding: SealBinding,
  bag: SecretBag,
): SealedSecrets {
  const clean: SecretBag = {};
  for (const name of secretFieldsOf(bag)) clean[name] = bag[name];
  const key = deriveSpaceKey(masterKey, binding.spaceId);
  const plaintext = Buffer.from(JSON.stringify(clean), "utf8");
  try {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(aadOf(binding));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { ciphertext, iv, authTag: cipher.getAuthTag(), keyVersion: KEY_VERSION };
  } finally {
    plaintext.fill(0);
    key.fill(0);
  }
}

function toBag(value: unknown): SecretBag {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CredentialDecryptError();
  }
  const record = value as Record<string, unknown>;
  const bag: SecretBag = {};
  for (const name of SECRET_FIELD_NAMES) {
    const v = record[name];
    if (typeof v === "string") bag[name] = v;
  }
  return bag;
}

/** Decrypts and authenticates. Any failure (wrong space or row, tamper, version) is one error. */
export function openSecrets(
  masterKey: Buffer,
  binding: SealBinding,
  sealed: SealedSecrets,
): SecretBag {
  if (
    sealed.keyVersion !== KEY_VERSION ||
    sealed.iv.length !== IV_BYTES ||
    sealed.authTag.length !== TAG_BYTES
  ) {
    throw new CredentialDecryptError();
  }
  const key = deriveSpaceKey(masterKey, binding.spaceId);
  const chunks: Buffer[] = [];
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadOf(binding));
    decipher.setAuthTag(sealed.authTag);
    const head = decipher.update(sealed.ciphertext);
    chunks.push(head);
    const tail = decipher.final();
    chunks.push(tail);
    const plaintext = Buffer.concat([head, tail]);
    chunks.push(plaintext);
    return toBag(JSON.parse(plaintext.toString("utf8")));
  } catch {
    throw new CredentialDecryptError();
  } finally {
    for (const c of chunks) c.fill(0);
    key.fill(0);
  }
}

/** Drops references to plaintext strings (they cannot be wiped; this is best effort). */
export function forget(bag: Record<string, unknown>): void {
  for (const k of Object.keys(bag)) delete bag[k];
}
