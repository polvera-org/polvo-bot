import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SpaceRef } from "@polvo/kernel";
import { getCredentialSecret, listAudit, updateCredential } from "@polvo/db";
import type { CredentialMeta } from "@polvo/db";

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
import type { CredentialPatchInput, CredentialStore, SecretRedactor } from "../../src/index.js";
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

  it("withProxyAuth checks the host list again on the row it decrypts", async () => {
    const meta = await store.create(space, {
      label: "Proxy narrowed",
      secret: { type: "api_key", value: `fake-proxy-${randomBytes(6).toString("hex")}` },
      allowedHosts: ["api.openai.com"],
    });
    // A host that passes the check before the decrypt and fails every later one: what a request
    // sees when the owner removes its domain between the two reads of the row.
    let reads = 0;
    const shifting = {
      trim: () => (reads++ === 0 ? "api.openai.com" : "removed.example"),
    } as unknown as string;
    let called = false;
    await expect(
      store.withProxyAuth(space, meta.id, shifting, () => {
        called = true;
      }),
    ).rejects.toBeInstanceOf(CredentialHostError);
    expect(reads).toBe(2);
    expect(called).toBe(false);

    // The list the decrypt reads is the live one: narrowed after the first use, the key is refused.
    await expect(store.withProxyAuth(space, meta.id, "api.openai.com", () => undefined)).resolves.toBeUndefined();
    await store.update(space, meta.id, { allowedHosts: ["openrouter.ai"] });
    await expect(
      store.withProxyAuth(space, meta.id, "api.openai.com", () => {
        called = true;
      }),
    ).rejects.toBeInstanceOf(CredentialHostError);
    expect(called).toBe(false);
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

  it("a plan sees the row as its write finds it: two updates at once keep both changes (#406)", async () => {
    const meta = await store.create(space, {
      label: "Planned",
      secret: { type: "token", value: "fake-planned-value" },
      config: { kept: true },
    });
    const add =
      (key: string) =>
      (current: CredentialMeta): CredentialPatchInput => ({
        config: { ...(current.config as Record<string, unknown>), [key]: true },
      });
    const [a, b] = await Promise.all([
      store.update(space, meta.id, add("a")),
      store.update(space, meta.id, add("b")),
    ]);
    // Whichever wrote second built its config on the first one's.
    expect([a!.config, b!.config]).toContainEqual({ kept: true, a: true, b: true });
    expect((await store.get(space, meta.id))!.config).toEqual({ kept: true, a: true, b: true });
  });

  it("a plan's audit row is written in the update's transaction: a refused row undoes the update (#406)", async () => {
    const meta = await store.create(space, {
      label: "Audited",
      secret: { type: "token", value: "fake-audited-value" },
    });
    const before = await getCredentialSecret(space, meta.id);
    const audit = (kind: string) => ({
      actor: { kind: kind as "owner" },
      action: "credential.updated",
      target: meta.id,
      detail: { changedFields: ["name", "secret"] },
    });
    await expect(
      store.update(space, meta.id, () => ({
        label: "Audited 2",
        secret: { type: "token", value: "fake-audited-next" },
        audit: audit("nobody"),
      })),
    ).rejects.toThrow();
    expect((await store.get(space, meta.id))!.label).toBe("Audited");
    expect((await getCredentialSecret(space, meta.id))!.iv.equals(before!.iv)).toBe(true);
    expect(await listAudit(space, { target: meta.id })).toEqual([]);

    const after = await store.update(space, meta.id, () => ({
      label: "Audited 2",
      secret: { type: "token", value: "fake-audited-next" },
      audit: audit("owner"),
    }));
    expect(after!.label).toBe("Audited 2");
    const rows = await listAudit(space, { target: meta.id });
    expect(rows.map((r) => [r.actorKind, r.action, r.detail])).toEqual([
      ["owner", "credential.updated", { changedFields: ["name", "secret"] }],
    ]);
    expect(JSON.stringify(rows)).not.toContain("fake-audited");
    // A plan that throws writes nothing at all.
    await expect(
      store.update(space, meta.id, () => {
        throw new Error("refused");
      }),
    ).rejects.toThrow("refused");
    expect(await listAudit(space, { target: meta.id })).toHaveLength(1);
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
