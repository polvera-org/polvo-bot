import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { SpaceRef } from "@polvo/kernel";
import { getCredentialSecret, updateCredential } from "@polvo/db";

// A hook run right after the store's metadata read and before it decrypts: stands in for a PATCH
// that lands between the two.
const afterRead = vi.hoisted(() => ({ hook: null as null | (() => Promise<void>) }));
vi.mock("@polvo/db", async (original) => {
  const db = await original<typeof import("@polvo/db")>();
  return {
    ...db,
    getCredential: async (...args: Parameters<typeof db.getCredential>) => {
      const meta = await db.getCredential(...args);
      const hook = afterRead.hook;
      afterRead.hook = null;
      if (hook) await hook();
      return meta;
    },
  };
});

import {
  CredentialDecryptError,
  CredentialHostError,
  CredentialNotFoundError,
  CredentialNotGrantedError,
  CredentialTypeError,
  CredentialsNotConfiguredError,
  REDACTED,
  SecretLeakError,
  SlotEmptyError,
  createCredentialStore,
  createSecretRedactor,
} from "../../src/index.js";
import type { CredentialStore, SecretRedactor } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/engine secrets] ${SKIP_MESSAGE}\n`);


// Fake values, made at runtime. None has a vendor shape.
const FAKE_A = `fake-cred-a-${randomBytes(6).toString("hex")}`;
const FAKE_B = `fake-cred-b-${randomBytes(6).toString("hex")}`;
const FAKE_SLOT = `fake-slot-${randomBytes(6).toString("hex")}`;

describe.skipIf(!reachable)("credential store", () => {
  let db: TestDb;
  let space: SpaceRef;
  let other: SpaceRef;
  let redactor: SecretRedactor;
  let store: CredentialStore;

  beforeAll(async () => {
    db = await openTestDb();
    space = await db.space();
    other = await db.space();
    redactor = createSecretRedactor();
    store = createCredentialStore({ masterKey: randomBytes(32).toString("hex"), redactor });
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  it("creates a credential: metadata only, ciphertext at rest, hints computed", async () => {
    const meta = await store.create(space, {
      label: "Deploy token",
      secret: { type: "token", value: FAKE_A },
    });
    expect(meta.type).toBe("token");
    expect(meta.secretFields).toEqual(["value"]);
    expect(JSON.stringify(meta)).not.toContain(FAKE_A);
    expect(meta).not.toHaveProperty("ciphertext");
    expect(meta.hints).toEqual({ value: `…${FAKE_A.slice(-4)}` });

    const row = await getCredentialSecret(space, meta.id);
    expect(row!.ciphertext.toString("utf8")).not.toContain(FAKE_A);
    expect(row!.ciphertext.length).toBeGreaterThan(0);

    const listed = await store.list(space);
    expect(listed.map((c) => c.id)).toContain(meta.id);
    expect(JSON.stringify(listed)).not.toContain(FAKE_A);
  });

  it("withSecret decrypts only inside the callback and stamps last-used", async () => {
    const meta = await store.create(space, {
      label: "API",
      secret: { type: "api_key", value: FAKE_B },
    });
    expect(meta.lastUsedAt).toBeNull();
    const len = await store.withSecret(space, meta.id, (s) =>
      Promise.resolve(s.type === "api_key" ? s.value.length : 0),
    );
    expect(len).toBe(FAKE_B.length);
    expect((await store.get(space, meta.id))!.lastUsedAt).not.toBeNull();
  });

  it("refuses a callback that returns its own secret", async () => {
    const meta = await store.create(space, {
      label: "Leaky",
      secret: { type: "bearer", value: `fake-leak-${randomBytes(4).toString("hex")}` },
    });
    await expect(
      store.withSecret(space, meta.id, (s) => Promise.resolve(s)),
    ).rejects.toBeInstanceOf(SecretLeakError);
    await expect(
      store.withSecret(space, meta.id, (s) =>
        Promise.resolve({ out: `prefix ${s.type === "bearer" ? s.value : ""}` }),
      ),
    ).rejects.toBeInstanceOf(SecretLeakError);
  });

  it("feeds the redactor on every write and forgets on delete", async () => {
    const value = `fake-redact-${randomBytes(6).toString("hex")}`;
    const meta = await store.create(space, { label: "Redacted", secret: { type: "token", value } });
    expect(redactor.redact(`x ${value}`)).toBe(`x ${REDACTED}`);

    const next = `fake-redact-next-${randomBytes(6).toString("hex")}`;
    await store.update(space, meta.id, { secret: { type: "token", value: next } });
    expect(redactor.redact(next)).toBe(REDACTED);
    expect(redactor.redact(value)).toBe(value);

    expect(await store.delete(space, meta.id)).toBe(true);
    expect(redactor.redact(next)).toBe(next);

    // Without a key nothing can be decrypted, so nothing is loaded.
    expect(
      await createCredentialStore({ masterKey: null, redactor: createSecretRedactor() }).loadSpace(
        space,
      ),
    ).toBe(0);
  });

  it("loadSpace decrypts every credential of the space into the redactor", async () => {
    const key = randomBytes(32).toString("hex");
    const r1 = createSecretRedactor();
    const s1 = createCredentialStore({ masterKey: key, redactor: r1 });
    const sp = await db.space();
    const value = `fake-load-${randomBytes(6).toString("hex")}`;
    await s1.create(sp, {
      label: "L",
      secret: { type: "basic", username: "someone", password: value },
    });

    const r2 = createSecretRedactor();
    const s2 = createCredentialStore({ masterKey: key, redactor: r2 });
    expect(r2.redact(value)).toBe(value);
    expect(await s2.loadSpace(sp)).toBe(1);
    expect(r2.redact(value)).toBe(REDACTED);
    expect(r2.redact("someone")).toBe("someone");
    s2.unloadSpace(sp.id);
    expect(r2.redact(value)).toBe(value);
  });

  it("a ciphertext copied to another space or another row does not decrypt", async () => {
    const meta = await store.create(space, {
      label: "Bound",
      secret: { type: "token", value: `fake-bound-${randomBytes(4).toString("hex")}` },
    });
    const target = await store.create(other, {
      label: "Target",
      secret: { type: "token", value: "fake-target-value" },
    });
    const sealed = await getCredentialSecret(space, meta.id);
    await updateCredential(other, target.id, {
      ciphertext: sealed!.ciphertext,
      iv: sealed!.iv,
      authTag: sealed!.authTag,
    });
    await expect(
      store.withSecret(other, target.id, () => Promise.resolve(1)),
    ).rejects.toBeInstanceOf(CredentialDecryptError);
    // And the failed decrypt did not stamp last-used.
    expect((await store.get(other, target.id))!.lastUsedAt).toBeNull();
    await expect(store.withSecret(other, meta.id, () => Promise.resolve(1))).rejects.toBeInstanceOf(
      CredentialNotFoundError,
    );
  });

  it("plugin slots: one row per slot, has/use, upsert keeps the id", async () => {
    const one = await store.setSlot(space, {
      pluginId: "slack",
      slot: "botToken",
      secret: { type: "token", value: FAKE_SLOT },
    });
    const two = await store.setSlot(space, {
      pluginId: "slack",
      slot: "botToken",
      secret: { type: "token", value: `${FAKE_SLOT}-2` },
    });
    expect(two.id).toBe(one.id);
    expect(two.pluginId).toBe("slack");
    expect(two.slot).toBe("botToken");

    const secrets = store.pluginSecrets(space, "slack");
    expect(await secrets.has("botToken")).toBe(true);
    expect(await secrets.has("appToken")).toBe(false);
    const got = await secrets.use("botToken", (s) =>
      Promise.resolve(s.type === "token" && s.value.endsWith("-2")),
    );
    expect(got).toBe(true);
    await expect(secrets.use("appToken", () => Promise.resolve(1))).rejects.toBeInstanceOf(
      SlotEmptyError,
    );

    // Another plugin's view does not see it.
    expect(await store.pluginSecrets(space, "cursor").has("botToken")).toBe(false);

    expect(await store.clearSlot(space, "slack", "botToken")).toBe(true);
    expect(await secrets.has("botToken")).toBe(false);
  });

  it("grants: a tool's slots must resolve to granted credentials (AGT-5)", async () => {
    const key = await store.setSlot(space, {
      pluginId: "research",
      slot: "apiKey",
      secret: { type: "api_key", value: `fake-research-${randomBytes(4).toString("hex")}` },
    });

    expect(
      await store.checkGrant(space, {
        pluginId: "research",
        slots: ["apiKey", "other"],
        granted: [key.id],
      }),
    ).toEqual({
      ok: true,
      credentialIds: [key.id],
      unset: ["other"],
    });
    expect(
      await store.checkGrant(space, { pluginId: "research", slots: ["apiKey"], granted: [] }),
    ).toEqual({
      ok: false,
      missing: ["apiKey"],
      unset: [],
    });
    expect(
      (
        await store.checkGrant(space, {
          pluginId: "research",
          slots: ["apiKey"],
          granted: "plugin_slots",
        })
      ).ok,
    ).toBe(true);

    const denied = store.toolSecrets(space, "research", []);
    expect(await denied.has("apiKey")).toBe(false);
    await expect(denied.use("apiKey", () => Promise.resolve(1))).rejects.toBeInstanceOf(
      CredentialNotGrantedError,
    );
    const allowed = store.toolSecrets(space, "research", [key.id]);
    expect(await allowed.use("apiKey", () => Promise.resolve("ok"))).toBe("ok");
  });

  it("git auth for host actions, without a leak", async () => {
    const meta = await store.create(space, {
      label: "Push",
      secret: { type: "token", value: `fake-push-${randomBytes(4).toString("hex")}` },
      config: { username: "polvo-bot" },
    });
    const kind = await store.withGitAuth(space, meta.id, (a) =>
      Promise.resolve(a.kind === "token" ? a.username : "?"),
    );
    expect(kind).toBe("polvo-bot");
  });

  it("lends an https token for one callback, and refuses an SSH key or a kept token", async () => {
    const value = `fake-lend-${randomBytes(6).toString("hex")}`;
    const meta = await store.create(space, {
      label: "Lend",
      secret: { type: "token", value },
    });
    let seen = "";
    await store.lendToken(space, meta.id, "github.com", (lent) => {
      seen = `${lent.username}:${lent.token === value}`;
      return Promise.resolve();
    });
    expect(seen).toBe("x-access-token:true");
    // A callback that tries to hand the token back is refused like any other.
    await expect(
      store.lendToken(space, meta.id, "github.com", (lent) => Promise.resolve(lent.token as unknown as void)),
    ).rejects.toBeInstanceOf(SecretLeakError);
    const ssh = await store.create(space, {
      label: "Lend ssh",
      secret: { type: "ssh_key", privateKey: `fake-key-${randomBytes(6).toString("hex")}` },
    });
    await expect(store.lendToken(space, ssh.id, "github.com", () => Promise.resolve())).rejects.toBeInstanceOf(
      CredentialTypeError,
    );
  });

  it("lends only for a host on the credential's list, and never a basic credential (M2)", async () => {
    const value = `fake-lend-${randomBytes(6).toString("hex")}`;
    const scoped = await store.create(space, {
      label: "Lend scoped",
      secret: { type: "token", value },
      allowedHosts: ["github.com", "*.ghe.example"],
    });
    const ok = (host: string) => store.lendToken(space, scoped.id, host, () => Promise.resolve());
    await expect(ok("github.com")).resolves.toBeUndefined();
    await expect(ok("GitHub.com")).resolves.toBeUndefined();
    await expect(ok("api.ghe.example")).resolves.toBeUndefined();
    await expect(ok("api.github.com")).rejects.toBeInstanceOf(CredentialHostError);
    await expect(ok("ghe.example")).rejects.toBeInstanceOf(CredentialHostError);
    const empty = await store.create(space, {
      label: "Lend none",
      secret: { type: "token", value: `fake-lend-${randomBytes(6).toString("hex")}` },
      allowedHosts: [],
    });
    await expect(
      store.lendToken(space, empty.id, "github.com", () => Promise.resolve()),
    ).rejects.toBeInstanceOf(CredentialHostError);
    const basic = await store.create(space, {
      label: "Lend basic",
      secret: { type: "basic", username: "someone", password: `fake-pw-${randomBytes(6).toString("hex")}` },
    });
    let called = false;
    await expect(
      store.lendToken(space, basic.id, "github.com", () => {
        called = true;
        return Promise.resolve();
      }),
    ).rejects.toBeInstanceOf(CredentialTypeError);
    expect(called).toBe(false);
  });

  it("withProxyAuth hands a bearer header for one callback and stamps last-used", async () => {
    const value = `fake-proxy-${randomBytes(6).toString("hex")}`;
    const meta = await store.create(space, {
      label: "Proxy key",
      secret: { type: "api_key", value },
      allowedHosts: ["openrouter.ai", "*.openrouter.ai"],
    });
    expect(meta.lastUsedAt).toBeNull();
    const seen: string[] = [];
    await store.withProxyAuth(space, meta.id, "eu.OpenRouter.ai", (auth) => {
      seen.push(auth.headerName, auth.headerValue === `Bearer ${value}` ? "bearer-ok" : "bearer-wrong");
      expect(Object.isFrozen(auth)).toBe(true);
    });
    expect(seen).toEqual(["authorization", "bearer-ok"]);
    expect((await store.get(space, meta.id))!.lastUsedAt).not.toBeNull();
    // The token types are one header value too.
    for (const type of ["bearer", "token"] as const) {
      const other = await store.create(space, {
        label: `Proxy ${type}`,
        secret: { type, value: `fake-proxy-${randomBytes(6).toString("hex")}` },
        allowedHosts: ["api.openai.com"],
      });
      await expect(store.withProxyAuth(space, other.id, "api.openai.com", () => undefined)).resolves.toBeUndefined();
    }
  });

  it("withProxyAuth refuses a callback that keeps the key, the header or the value", async () => {
    const value = `fake-proxy-${randomBytes(6).toString("hex")}`;
    const meta = await store.create(space, {
      label: "Proxy leak",
      secret: { type: "bearer", value },
      allowedHosts: ["api.openai.com"],
    });
    const leak = (pick: (auth: { headerValue: string }) => unknown) =>
      store.withProxyAuth(space, meta.id, "api.openai.com", (auth) => pick(auth) as void);
    await expect(leak((a) => a.headerValue)).rejects.toBeInstanceOf(SecretLeakError);
    await expect(leak((a) => ({ h: a.headerValue }))).rejects.toBeInstanceOf(SecretLeakError);
    await expect(leak((a) => Promise.resolve(a.headerValue.slice("Bearer ".length)))).rejects.toBeInstanceOf(
      SecretLeakError,
    );
  });

  it("withProxyAuth refuses missing, plugin-owned, non-header and off-list keys before decrypting", async () => {
    // A store with another master key cannot decrypt these rows: a refusal that came after the
    // decrypt would surface as a decrypt error, and a stamp of last-used would show it too.
    const blind = createCredentialStore({ masterKey: randomBytes(32).toString("hex") });
    const make = (label: string, secret: Parameters<CredentialStore["create"]>[1]["secret"], allowedHosts?: string[] | null) =>
      store.create(space, { label, secret, allowedHosts: allowedHosts ?? null });
    const fake = () => `fake-proxy-${randomBytes(6).toString("hex")}`;
    const basic = await make("Proxy basic", { type: "basic", username: "someone", password: fake() }, ["api.openai.com"]);
    const ssh = await make("Proxy ssh", { type: "ssh_key", privateKey: fake() }, ["api.openai.com"]);
    const scoped = await make("Proxy scoped", { type: "api_key", value: fake() }, ["openrouter.ai"]);
    const open = await make("Proxy no list", { type: "api_key", value: fake() }, null);
    const none = await make("Proxy empty list", { type: "api_key", value: fake() }, []);
    const plugin = await store.setSlot(space, { pluginId: "research", slot: "proxyKey", secret: { type: "api_key", value: fake() } });
    await store.update(space, plugin.id, { allowedHosts: ["api.openai.com"] });

    let called = false;
    const call = (id: string, host = "api.openai.com") =>
      blind.withProxyAuth(space, id, host, () => {
        called = true;
      });
    await expect(call(randomUUID())).rejects.toBeInstanceOf(CredentialNotFoundError);
    await expect(call(plugin.id)).rejects.toBeInstanceOf(CredentialTypeError);
    await expect(call(basic.id)).rejects.toBeInstanceOf(CredentialTypeError);
    await expect(call(ssh.id)).rejects.toBeInstanceOf(CredentialTypeError);
    await expect(call(scoped.id, "api.openai.com")).rejects.toBeInstanceOf(CredentialHostError);
    await expect(call(scoped.id, "openrouter.ai.example.com")).rejects.toBeInstanceOf(CredentialHostError);
    await expect(call(scoped.id, "")).rejects.toBeInstanceOf(CredentialHostError);
    await expect(call(open.id)).rejects.toBeInstanceOf(CredentialHostError);
    await expect(call(none.id)).rejects.toBeInstanceOf(CredentialHostError);
    expect(called).toBe(false);
    for (const id of [plugin.id, basic.id, ssh.id, scoped.id, open.id, none.id])
      expect((await store.get(space, id))!.lastUsedAt, id).toBeNull();
    // And the same rows on the right host do reach the decrypt (which this store cannot do).
    await expect(call(scoped.id, "openrouter.ai")).rejects.toBeInstanceOf(CredentialDecryptError);
  });

  it("withProxyAuth re-checks the hosts of the row it decrypted", async () => {
    const meta = await store.create(space, {
      label: "Proxy narrowed",
      secret: { type: "api_key", value: `fake-proxy-${randomBytes(6).toString("hex")}` },
      allowedHosts: ["openrouter.ai", "*.openrouter.ai"],
    });
    let called = false;
    const call = () =>
      store.withProxyAuth(space, meta.id, "eu.openrouter.ai", () => {
        called = true;
      });
    // The owner drops the subdomains between the read and the decrypt.
    afterRead.hook = async () => {
      await updateCredential(space, meta.id, { allowedHosts: ["openrouter.ai"] });
    };
    await expect(call()).rejects.toBeInstanceOf(CredentialHostError);
    // Or removes the list.
    await updateCredential(space, meta.id, { allowedHosts: ["openrouter.ai", "*.openrouter.ai"] });
    afterRead.hook = async () => {
      await updateCredential(space, meta.id, { allowedHosts: null });
    };
    await expect(call()).rejects.toBeInstanceOf(CredentialHostError);
    expect(called).toBe(false);
    // With no change in between, the same call goes through.
    await updateCredential(space, meta.id, { allowedHosts: ["openrouter.ai", "*.openrouter.ai"] });
    await call();
    expect(called).toBe(true);
  });

  it("updates metadata without touching the secret, and refuses a type change", async () => {
    const meta = await store.create(space, {
      label: "Meta",
      secret: { type: "token", value: "fake-meta-value" },
    });
    const before = await getCredentialSecret(space, meta.id);
    const after = await store.update(space, meta.id, { label: "Meta 2", notes: "n" });
    expect(after!.label).toBe("Meta 2");
    const sealed = await getCredentialSecret(space, meta.id);
    expect(sealed!.iv.equals(before!.iv)).toBe(true);
    await expect(
      store.update(space, meta.id, { secret: { type: "api_key", value: "x" } }),
    ).rejects.toThrow(/cannot take/);
    expect(
      await store.update(space, "00000000-0000-0000-0000-000000000000", { label: "x" }),
    ).toBeNull();
  });

  it("without a master key: metadata works, writes and decrypts answer not_configured", async () => {
    const bare = createCredentialStore({ masterKey: undefined });
    expect(bare.configured).toBe(false);
    expect(Array.isArray(await bare.list(space))).toBe(true);
    await expect(
      bare.create(space, { label: "x", secret: { type: "token", value: "y" } }),
    ).rejects.toBeInstanceOf(CredentialsNotConfiguredError);
    const [any] = await bare.list(space);
    await expect(bare.withSecret(space, any!.id, () => Promise.resolve(1))).rejects.toBeInstanceOf(
      CredentialsNotConfiguredError,
    );
  });
});
