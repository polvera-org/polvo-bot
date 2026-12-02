// The voice route's two locks (voice calls plan §4). ElevenLabs reaches `POST /v1/responses` on the
// API's voice listener with a key Polvo made, `pvk_<key id>_<secret>`; the key id finds the space
// with no scan, and only a SHA-256 hash of the key is kept. A key that passes still starts nothing:
// the route asks `VoiceControl` for a live call with the request's ElevenLabs conversation id.
//
// The plugin that talks to ElevenLabs owns both: it keeps each space's hash in its `ctx.data` and
// provides `VoiceKeys` and `VoiceControl` in `load`. The host's route reads them with
// `services.maybe`; absent, it answers 404. The key helpers live here, beside the contract, so the
// route and the plugin hash and compare in one way.
import { randomBytes, timingSafeEqual } from "node:crypto";

import { sha256Hex } from "@polvo/base/node";

import { serviceKey, type SpaceRef } from "../kernel.js";
import type { AuditLog } from "../services.js";
import type { Author } from "../types.js";

export const VOICE_KEY_PREFIX = "pvk_";

/** The key id: 8 random bytes in hex. It names the key, so it carries no `_`. */
const KEY_ID_RE = /^[0-9a-f]{16}$/;
/** The secret: 32 random bytes, base64url without padding. */
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
/** `pvk_` + 16 + `_` + 43. Anything longer is refused before it is split. */
export const VOICE_KEY_LENGTH = VOICE_KEY_PREFIX.length + 16 + 1 + 43;

/** What is stored for a space's key. Never the key itself. */
export interface VoiceKeyEntry {
  keyId: string;
  /** SHA-256 of the whole key, hex. */
  hash: string;
  /** ISO time the key was made. */
  createdAt: string;
}

/**
 * Where the voice keys are kept (the ElevenLabs plugin: its `ctx.data`, one entry per space).
 * `lookup` finds a key id in any space, so the route needs no scan; `put` replaces the space's
 * entry at once, so the key it replaces stops working on the next request.
 */
export interface VoiceKeyStore {
  lookup(keyId: string): Promise<{ space: SpaceRef; entry: VoiceKeyEntry } | null>;
  put(space: SpaceRef, entry: VoiceKeyEntry): Promise<void>;
}

/** Provided in `load` by the plugin that owns the keys. Absent: no key passes. */
export const VoiceKeys = serviceKey<VoiceKeyStore>("voice-keys");

/** A new key and the entry to store for it. `keyId` keeps a space's id across a regenerate. */
export function createVoiceKey(o: { keyId?: string; now?: Date } = {}): { key: string; entry: VoiceKeyEntry } {
  const keyId = o.keyId && KEY_ID_RE.test(o.keyId) ? o.keyId : randomBytes(8).toString("hex");
  const key = `${VOICE_KEY_PREFIX}${keyId}_${randomBytes(32).toString("base64url")}`;
  return { key, entry: { keyId, hash: sha256Hex(key), createdAt: (o.now ?? new Date()).toISOString() } };
}

/** The key id of a well-formed key; null for anything else. Reads no store. */
export function voiceKeyIdOf(key: string): string | null {
  if (key.length !== VOICE_KEY_LENGTH || !key.startsWith(VOICE_KEY_PREFIX)) return null;
  const rest = key.slice(VOICE_KEY_PREFIX.length);
  const keyId = rest.slice(0, 16);
  if (rest[16] !== "_" || !KEY_ID_RE.test(keyId) || !SECRET_RE.test(rest.slice(17))) return null;
  return keyId;
}

export type VoiceKeyCheck =
  | { ok: true; space: SpaceRef; keyId: string }
  | { ok: false; reason: "malformed" | "unknown" | "wrong" };

/** Checks a presented key against the store: its shape, its key id, then its hash in constant time. */
export async function checkVoiceKey(store: VoiceKeyStore, key: string): Promise<VoiceKeyCheck> {
  const keyId = voiceKeyIdOf(key);
  if (!keyId) return { ok: false, reason: "malformed" };
  const found = await store.lookup(keyId);
  if (!found || found.entry.keyId !== keyId) return { ok: false, reason: "unknown" };
  const want = Buffer.from(found.entry.hash, "hex");
  const got = Buffer.from(sha256Hex(key), "hex");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "wrong" };
  return { ok: true, space: found.space, keyId };
}

/**
 * Makes a space's key, or a new one in place of the old (Set up, Regenerate). `publish` gets the
 * key and hands it to where it is used (the ElevenLabs workspace secret); only after it resolves
 * is the new hash stored, so a failed publish leaves the old key working. Writes one audit row.
 * The key is never returned: it exists only inside `publish`.
 */
export async function rotateVoiceKey(o: {
  store: VoiceKeyStore;
  space: SpaceRef;
  /** The space's current key id, kept for the new key. Absent: a new id. */
  keyId?: string;
  publish: (key: string) => Promise<void>;
  audit?: AuditLog;
  actor: Author;
  now?: Date;
}): Promise<{ keyId: string }> {
  const { key, entry } = createVoiceKey({ ...(o.keyId ? { keyId: o.keyId } : {}), ...(o.now ? { now: o.now } : {}) });
  await o.publish(key);
  await o.store.put(o.space, entry);
  await o.audit?.write(o.space, {
    actor: o.actor,
    action: o.keyId ? "voice.key_regenerated" : "voice.key_created",
    target: entry.keyId,
  });
  return { keyId: entry.keyId };
}

// --- the second lock: a live call -----------------------------------------------------------

/** One request to the voice route, after its key passed. */
export interface VoiceRequest {
  space: SpaceRef;
  /** The `X-Conversation-Id` header: the ElevenLabs conversation the request belongs to. */
  conversationId: string;
  /** The parsed JSON body (the OpenAI Responses shape). Not validated by the host. */
  body: unknown;
  /** Aborts when the caller goes away. */
  signal: AbortSignal;
}

/** What the route sends back. `body` may be a stream (server-sent events), written as it comes. */
export interface VoiceReply {
  /** Default 200. */
  status?: number;
  /** `text/event-stream` for a streamed answer, `application/json` for one at once. */
  contentType: string;
  body: string | AsyncIterable<string | Uint8Array>;
}

/**
 * The plugin's side of the voice route, provided in `load`. The route calls `reached` for every
 * request whose key passed (health: "ElevenLabs last reached Polvo at"), then `respond`. `respond`
 * answers null when the space has no live call with that conversation id, and the route sends 404.
 */
export interface VoiceControlService {
  reached(space: SpaceRef, at: Date): void | Promise<void>;
  respond(req: VoiceRequest): Promise<VoiceReply | null>;
}

export const VoiceControl = serviceKey<VoiceControlService>("voice-control");
