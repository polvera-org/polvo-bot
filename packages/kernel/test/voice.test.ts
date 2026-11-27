import { describe, expect, it } from "vitest";

import {
  VOICE_KEY_LENGTH,
  checkVoiceKey,
  createVoiceKey,
  rotateVoiceKey,
  voiceKeyIdOf,
} from "../src/index.js";
import { createFakeServices, createMemoryVoiceKeys, testSpace } from "../src/testing/index.js";

const space = testSpace();

/** Makes the space's key through `rotateVoiceKey`, as Set up does, and answers it. */
async function setUp(store = createMemoryVoiceKeys(), keyId?: string): Promise<{ key: string; keyId: string }> {
  let key = "";
  const r = await rotateVoiceKey({
    store,
    space,
    ...(keyId ? { keyId } : {}),
    actor: { kind: "system" },
    publish: (k) => {
      key = k;
      return Promise.resolve();
    },
  });
  return { key, keyId: r.keyId };
}

describe("voice keys", () => {
  it("are pvk_<key id>_<secret>: 16 hex, then 32 random bytes", () => {
    const { key, entry } = createVoiceKey();
    expect(key).toMatch(/^pvk_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    expect(key).toHaveLength(VOICE_KEY_LENGTH);
    expect(voiceKeyIdOf(key)).toBe(entry.keyId);
    expect(createVoiceKey().key).not.toBe(key);
  });

  it("store only a SHA-256 hash, never the key or its secret", async () => {
    const store = createMemoryVoiceKeys();
    const { key } = await setUp(store);
    const stored = JSON.stringify([...store.entries.values()]);
    expect(stored).not.toContain(key);
    expect(stored).not.toContain(key.slice(-43));
    expect(store.entries.get(space.id)?.entry.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("pass with the right key, and name the space", async () => {
    const store = createMemoryVoiceKeys();
    const { key, keyId } = await setUp(store);
    expect(await checkVoiceKey(store, key)).toEqual({ ok: true, space, keyId });
  });

  it("refuse a malformed key before reading the store", async () => {
    const store = createMemoryVoiceKeys();
    const { key } = await setUp(store);
    let lookups = 0;
    const counting = {
      ...store,
      lookup: (keyId: string) => {
        lookups++;
        return store.lookup(keyId);
      },
    };
    const id = key.slice(4, 20);
    const secret = key.slice(-43);
    const bad = [
      "",
      "pvk_",
      key.slice(0, -1),
      `${key}x`,
      `pvx_${id}_${secret}`,
      `pvk_${"G".repeat(16)}_${secret}`,
      `pvk_${id}-${secret}`,
      `pvk_${id}_${secret.slice(0, -1)}=`,
    ];
    for (const b of bad)
      expect(await checkVoiceKey(counting, b)).toEqual({ ok: false, reason: "malformed" });
    expect(lookups).toBe(0);
  });

  it("refuse an unknown key id and a wrong secret", async () => {
    const store = createMemoryVoiceKeys();
    const { key, keyId } = await setUp(store);
    expect(await checkVoiceKey(store, createVoiceKey().key)).toEqual({ ok: false, reason: "unknown" });
    const wrong = createVoiceKey({ keyId }).key;
    expect(wrong).not.toBe(key);
    expect(await checkVoiceKey(store, wrong)).toEqual({ ok: false, reason: "wrong" });
  });

  it("stop the old key at once on regenerate, keeping the key id", async () => {
    const store = createMemoryVoiceKeys();
    const first = await setUp(store);
    const second = await setUp(store, first.keyId);
    expect(second.keyId).toBe(first.keyId);
    expect(await checkVoiceKey(store, first.key)).toEqual({ ok: false, reason: "wrong" });
    expect((await checkVoiceKey(store, second.key)).ok).toBe(true);
  });

  it("keep the old key when publishing the new one fails", async () => {
    const store = createMemoryVoiceKeys();
    const first = await setUp(store);
    await expect(
      rotateVoiceKey({
        store,
        space,
        keyId: first.keyId,
        actor: { kind: "system" },
        publish: () => Promise.reject(new Error("ElevenLabs said no")),
      }),
    ).rejects.toThrow("ElevenLabs said no");
    expect((await checkVoiceKey(store, first.key)).ok).toBe(true);
  });

  it("write an audit row for each create and regenerate, without the key", async () => {
    const { audit } = createFakeServices();
    const store = createMemoryVoiceKeys();
    const keys: string[] = [];
    const make = (keyId?: string) =>
      rotateVoiceKey({
        store,
        space,
        ...(keyId ? { keyId } : {}),
        audit,
        actor: { kind: "owner", userId: "u1" },
        publish: (k) => {
          keys.push(k);
          return Promise.resolve();
        },
      });
    const { keyId } = await make();
    await make(keyId);
    expect(audit.rows.map((r) => [r.action, r.target])).toEqual([
      ["voice.key_created", keyId],
      ["voice.key_regenerated", keyId],
    ]);
    const text = JSON.stringify(audit.rows);
    for (const k of keys) expect(text).not.toContain(k);
  });
});
