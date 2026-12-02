// The voice key (voice calls plan §4): `VoiceKeys` for the voice route, and the Set up and
// Regenerate key buttons.
//
// Where a key id leads. The kernel's key id is 16 random hex characters, so it cannot carry the
// space. Instead each space's entry lives in its own `ctx.data`, and the plugin keeps a
// process-wide index, key id -> space id, filled when a space's scope starts and on every new key.
// `lookup` is then one map read and one `ctx.data` read: no scan across spaces, and a space where
// the plugin is off (no scope) finds nothing, so its key stops working with it.
//
// Set up and Regenerate both go through the kernel's `rotateVoiceKey`: the new key is handed to
// ElevenLabs first (`publish`: the workspace secret every agent's custom LLM points at), and only
// then is its hash stored, so a failed ElevenLabs call leaves the old key working. When storing the
// hash fails after ElevenLabs took the new key, neither key works until the next press, and the
// answer says so. Presses in one space run one after the other, so two at once cannot leave the
// stored hash and ElevenLabs' secret holding different keys.
import {
  Audit,
  rotateVoiceKey,
  voiceKeyIdOf,
  type SpaceRef,
  type VoiceKeyEntry,
  type VoiceKeyStore,
} from "@polvo/kernel";

import { isElevenLabsError, upstreamStatus } from "./errors.js";
import { hasApiKey, scopeOf, withApi, type PluginState, type Scope } from "./scope.js";
import { DATA, readKey, readSecret } from "./store.js";

export interface ActionAnswer {
  ok: boolean;
  message: string;
}

export function createKeyStore(state: PluginState): VoiceKeyStore {
  return {
    lookup(keyId) {
      const spaceId = state.keyIndex.get(keyId);
      const s = spaceId ? state.scopes.get(spaceId) : undefined;
      const entry = s ? readKey(s.ctx.data) : null;
      if (!s || !entry || entry.keyId !== keyId) return Promise.resolve(null);
      return Promise.resolve({ space: s.space, entry });
    },
    async put(space: SpaceRef, entry: VoiceKeyEntry) {
      const s = scopeOf(state, space);
      const old = readKey(s.ctx.data);
      await s.ctx.data.set(DATA.key, entry);
      if (old && old.keyId !== entry.keyId && state.keyIndex.get(old.keyId) === space.id) state.keyIndex.delete(old.keyId);
      state.keyIndex.set(entry.keyId, space.id);
    },
  };
}

/** Indexes the space's stored key when its scope starts. */
export function indexKey(state: PluginState, s: Scope): void {
  const entry = readKey(s.ctx.data);
  if (entry) state.keyIndex.set(entry.keyId, s.space.id);
}

/** The workspace secret's name: one per space, so spaces that share an ElevenLabs account do not clash. */
export const secretNameOf = (keyId: string) => `polvo_voice_key_${keyId}`;

/** Hands a new key to ElevenLabs: the space's secret updated in place, or a new one (stored at once). */
async function publishKey(s: Scope, key: string): Promise<void> {
  const keyId = voiceKeyIdOf(key)!;
  const secret = readSecret(s.ctx.data);
  await withApi(s, async (api) => {
    if (secret) {
      try {
        await api.updateSecret(secret.id, { name: secret.name, value: key });
        return;
      } catch (err) {
        // Deleted on ElevenLabs' side: make a new one below. Agents follow on their next update,
        // since the secret's id is part of what they are sent.
        if (upstreamStatus(err) !== 404) throw err;
        s.ctx.log.warn({ err }, "elevenlabs: the voice key's secret is gone on ElevenLabs; making a new one");
      }
    }
    const name = secret?.name ?? secretNameOf(keyId);
    const made = await api.createSecret({ name, value: key });
    await s.ctx.data.set(DATA.secret, { id: made.secretId, name });
  });
}

/** How far a key change got: `published`, ElevenLabs holds the new key; `stored`, Polvo accepts it. */
interface Progress {
  published: boolean;
  stored: boolean;
}

/** Key changes per scope: a press waits for the one before it in the same space. */
const changing = new WeakMap<Scope, Promise<unknown>>();

function oneAtATime<T>(s: Scope, fn: () => Promise<T>): Promise<T> {
  const done = (changing.get(s) ?? Promise.resolve()).then(fn);
  changing.set(s, done.catch(() => undefined)); // ignore: the press that failed answers for it
  return done;
}

async function rotate(s: Scope, keys: VoiceKeyStore, keyId: string | undefined, progress: Progress): Promise<void> {
  const audit = s.ctx.services.maybe(Audit);
  await rotateVoiceKey({
    store: {
      lookup: (id) => keys.lookup(id),
      async put(space, entry) {
        await keys.put(space, entry);
        progress.stored = true;
      },
    },
    space: s.space,
    ...(keyId ? { keyId } : {}),
    async publish(key) {
      await publishKey(s, key);
      progress.published = true;
    },
    ...(audit ? { audit } : {}),
    // A settings button does not say who pressed it.
    actor: { kind: "system" },
    now: s.deps.now(),
  });
}

/** Said after each new key: switching the plugin off pauses a key, it does not revoke it (review note 5). */
const REVOKE =
  "Switching the plugin off stops the key only until it is on again; only Regenerate key replaces it.";

/** What went wrong, for the owner. ElevenLabs' messages are scrubbed already; anything else is logged. */
function failure(s: Scope, err: unknown, what: string): string {
  if (isElevenLabsError(err)) return err.message;
  s.ctx.log.error({ err }, "elevenlabs: a key change failed");
  return `Polvo could not ${what}. Try again.`;
}

/** The Set up button: the space's voice key and the ElevenLabs secret holding it. */
export function setUp(s: Scope, keys: VoiceKeyStore): Promise<ActionAnswer> {
  return oneAtATime(s, async () => {
    if (!(await hasApiKey(s))) return { ok: false, message: "Save your ElevenLabs API key first, then press Set up." };
    const key = readKey(s.ctx.data);
    if (key && readSecret(s.ctx.data))
      return { ok: true, message: "Voice calls are already set up. To replace the key, press Regenerate key." };
    const progress: Progress = { published: false, stored: false };
    try {
      await rotate(s, keys, key?.keyId, progress);
    } catch (err) {
      if (!progress.stored) return { ok: false, message: `Set up did not finish: ${failure(s, err, "save the key")}` };
      s.ctx.log.warn({ err }, "elevenlabs: the voice key is in place, but its audit row was not written");
    }
    const next = s.deps.env().voiceUrl ? "Press Check next." : "Set POLVO_VOICE_URL so ElevenLabs can reach Polvo, then press Check.";
    return {
      ok: true,
      message: `Voice calls are set up: ElevenLabs holds the new voice key, and Polvo keeps only a hash of it. ${REVOKE} ${next}`,
    };
  });
}

/** The Regenerate key button: a new key in the same secret; the old one stops at once. */
export function regenerate(s: Scope, keys: VoiceKeyStore): Promise<ActionAnswer> {
  return oneAtATime(s, async () => {
    const key = readKey(s.ctx.data);
    if (!key || !readSecret(s.ctx.data)) return { ok: false, message: "Voice calls are not set up yet. Press Set up first." };
    const progress: Progress = { published: false, stored: false };
    try {
      await rotate(s, keys, key.keyId, progress);
    } catch (err) {
      if (progress.stored) {
        s.ctx.log.warn({ err }, "elevenlabs: the new voice key is in place, but its audit row was not written");
      } else if (progress.published) {
        // ElevenLabs sends the new key, and Polvo still holds the old key's hash: both fail.
        s.ctx.log.error({ err }, "elevenlabs: ElevenLabs took the new voice key, but its hash was not stored");
        return {
          ok: false,
          message:
            "Calls do not work until you press Regenerate key again: ElevenLabs now holds a new key, but Polvo could not store it.",
        };
      } else {
        return { ok: false, message: `The key was not changed, and the old key still works. ${failure(s, err, "change the key")}` };
      }
    }
    return { ok: true, message: `A new voice key is in place on ElevenLabs. The old key no longer works. ${REVOKE}` };
  });
}
