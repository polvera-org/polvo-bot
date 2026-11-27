// The voice key: Set up, Regenerate key, and the lookup the voice route makes (voice calls plan §4).
import { sha256Hex } from "@polvo/base/node";
import { checkVoiceKey } from "@polvo/kernel";
import { afterEach, describe, expect, it } from "vitest";

import { secretNameOf } from "../src/index.js";
import { setup, type Env } from "./support.js";

let env: Env;
afterEach(() => env.close());

describe("Set up", () => {
  it("makes the key, gives it to one new ElevenLabs secret and keeps only its hash", async () => {
    env = await setup();
    const r = await env.action("setUp");
    expect(r).toMatchObject({ ok: true });
    expect(r.message).toMatch(/set up/i);
    expect(r.message).toMatch(/only Regenerate key replaces it/);

    const posts = env.fake.calls("POST", "/v1/convai/secrets");
    expect(posts).toHaveLength(1);
    const key = env.voiceKey();
    expect(key).toMatch(/^pvk_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    const data = env.data();
    const entry = data.key as { keyId: string; hash: string };
    expect(entry.hash).toBe(sha256Hex(key));
    expect(posts[0]!.body).toMatchObject({ type: "new", name: secretNameOf(entry.keyId) });
    expect(data.secret).toMatchObject({ name: secretNameOf(entry.keyId) });
    expect(JSON.stringify(data)).not.toContain(key);

    const checked = await checkVoiceKey(env.keys, key);
    expect(checked).toMatchObject({ ok: true, keyId: entry.keyId });
    expect(checked.ok && checked.space.id).toBe(env.host.space.id);
    expect(env.host.fakes.audit.rows.map((a) => a.action)).toContain("voice.key_created");
  });

  it("does nothing a second time", async () => {
    env = await setup();
    await env.action("setUp");
    const key = env.voiceKey();
    const r = await env.action("setUp");
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/already set up/) as unknown });
    expect(env.fake.calls("POST", "/v1/convai/secrets")).toHaveLength(1);
    expect(env.voiceKey()).toBe(key);
  });

  it("asks for the API key first", async () => {
    env = await setup({ noApiKey: true });
    expect(await env.action("setUp")).toMatchObject({ ok: false, message: expect.stringMatching(/API key/) as unknown });
    expect(env.fake.requests).toHaveLength(0);
  });

  it("stores nothing when ElevenLabs refuses the secret", async () => {
    env = await setup();
    env.fake.failNext("POST", "/v1/convai/secrets", 403, "missing permission");
    const r = await env.action("setUp");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/lacks a permission/);
    expect(env.data().key).toBeUndefined();
    expect(env.data().secret).toBeUndefined();
  });
});

describe("Regenerate key", () => {
  it("puts a new key in the same secret, and the old key is refused at once", async () => {
    env = await setup();
    await env.action("setUp");
    const old = env.voiceKey();
    const { keyId } = env.data().key as { keyId: string };
    const secret = env.data().secret as { id: string };

    expect(await env.action("regenerate")).toMatchObject({ ok: true, message: expect.stringMatching(/old key no longer works/) as unknown });
    const patches = env.fake.calls("PATCH", `/v1/convai/secrets/${secret.id}`);
    expect(patches).toHaveLength(1);
    expect(patches[0]!.body).toMatchObject({ type: "update", name: secretNameOf(keyId) });
    expect(env.fake.calls("POST", "/v1/convai/secrets")).toHaveLength(1);

    const fresh = env.voiceKey();
    expect(fresh).not.toBe(old);
    expect(await checkVoiceKey(env.keys, old)).toEqual({ ok: false, reason: "wrong" });
    expect(await checkVoiceKey(env.keys, fresh)).toMatchObject({ ok: true, keyId });
    expect(env.data().secret).toEqual(secret);
    expect(env.host.fakes.audit.rows.map((a) => a.action)).toEqual(["voice.key_created", "voice.key_regenerated"]);
  });

  it("keeps the old key when ElevenLabs fails", async () => {
    env = await setup();
    await env.action("setUp");
    const old = env.voiceKey();
    const before = env.data().key;
    env.fake.failNext("PATCH", "/v1/convai/secrets", 500);
    const r = await env.action("regenerate");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/old key still works/);
    expect(env.data().key).toEqual(before);
    expect(env.voiceKey()).toBe(old);
    expect(await checkVoiceKey(env.keys, old)).toMatchObject({ ok: true });
    expect(env.host.fakes.audit.rows.map((a) => a.action)).toEqual(["voice.key_created"]);
  });

  it("says calls are down until the next press when ElevenLabs took the new key but Polvo could not store it", async () => {
    env = await setup();
    await env.action("setUp");
    const old = env.voiceKey();
    const before = env.data().key;
    env.host.store.failDataWith = new Error("the store is full");
    const r = await env.action("regenerate");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Calls do not work until you press Regenerate key again/);
    expect(r.message).not.toMatch(/old key still works/);
    // ElevenLabs holds the new key, Polvo the old hash: neither key passes.
    const sent = env.voiceKey();
    expect(sent).not.toBe(old);
    expect(env.data().key).toEqual(before);
    expect(await checkVoiceKey(env.keys, sent)).toEqual({ ok: false, reason: "wrong" });

    // The next press puts it right.
    env.host.store.failDataWith = null;
    expect(await env.action("regenerate")).toMatchObject({ ok: true });
    expect(await checkVoiceKey(env.keys, env.voiceKey())).toMatchObject({ ok: true });
  });

  it("runs two presses at once one after the other: the stored hash matches the key ElevenLabs holds", async () => {
    env = await setup();
    await env.action("setUp");
    const secret = env.data().secret as { id: string };
    // How many updates ElevenLabs had seen when each new hash was stored.
    const seen: number[] = [];
    const save = env.host.store.saveData.bind(env.host.store);
    env.host.store.saveData = (space, pluginId, data) => {
      seen.push(env.fake.calls("PATCH", `/v1/convai/secrets/${secret.id}`).length);
      return save(space, pluginId, data);
    };
    const answers = await Promise.all([env.action("regenerate"), env.action("regenerate")]);
    expect(answers.map((a) => a.ok)).toEqual([true, true]);
    expect(seen).toEqual([1, 2]);
    expect(await checkVoiceKey(env.keys, env.voiceKey())).toMatchObject({ ok: true });
  });

  it("makes a new secret when ElevenLabs lost the old one", async () => {
    env = await setup();
    await env.action("setUp");
    const secret = env.data().secret as { id: string };
    env.fake.secrets.delete(secret.id);
    expect(await env.action("regenerate")).toMatchObject({ ok: true });
    const next = env.data().secret as { id: string };
    expect(next.id).not.toBe(secret.id);
    expect(await checkVoiceKey(env.keys, env.voiceKey())).toMatchObject({ ok: true });
  });

  it("asks for Set up first", async () => {
    env = await setup();
    expect(await env.action("regenerate")).toMatchObject({ ok: false, message: expect.stringMatching(/Set up first/) as unknown });
  });
});

describe("the key id leads to its space", () => {
  it("finds each space's key, and none in a space where the plugin is off", async () => {
    env = await setup();
    const other = await env.host.openSpace();
    await env.action("setUp");
    await env.action("setUp", other);
    const a = env.voiceKey();
    const b = env.voiceKey(other);
    expect(a.slice(4, 20)).not.toBe(b.slice(4, 20));

    const ca = await checkVoiceKey(env.keys, a);
    const cb = await checkVoiceKey(env.keys, b);
    expect(ca.ok && ca.space.id).toBe(env.host.space.id);
    expect(cb.ok && cb.space.id).toBe(other.id);
    // A key with another space's key id but this one's secret is not a match.
    expect(await checkVoiceKey(env.keys, `${b.slice(0, 21)}${a.slice(21)}`)).toEqual({ ok: false, reason: "wrong" });

    await env.host.kernel.disable(other.id, "elevenlabs");
    expect(await checkVoiceKey(env.keys, b)).toEqual({ ok: false, reason: "unknown" });
    expect(await checkVoiceKey(env.keys, a)).toMatchObject({ ok: true });
    await env.host.kernel.enable(other.id, "elevenlabs");
    expect(await checkVoiceKey(env.keys, b)).toMatchObject({ ok: true });
  });
});
