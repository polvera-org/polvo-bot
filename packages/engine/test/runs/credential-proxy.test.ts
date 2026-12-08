// A run's credential proxy grants (#394), with a stand-in proxy and key list: which keys a run is
// offered, what its env and prompt get, and where spend and use go. The proxy itself is tested in
// test/egress/credential-proxy.test.ts; the whole path through a run in granted-keys.test.ts.
import { describe, expect, it } from "vitest";
import { createMemoryLogger } from "@polvo/kernel/testing";
import type { SpaceRef } from "@polvo/kernel";
import type { CredentialMeta } from "@polvo/db";

import { createRunMeter } from "../../src/budget/index.js";
import type { CredentialProxyGrant, IssuedCredentialGrant } from "../../src/egress/index.js";
import {
  NO_CREDENTIAL_PROXY,
  grantRunCredentials,
  proxyLimitsOf,
  type CredentialProxyPort,
  type RunCredentialsInput,
} from "../../src/runs/credential-proxy.js";
import { proxiedKeysBlock, runContext } from "../../src/runs/instructions.js";

const SPACE: SpaceRef = { id: "00000000-0000-4000-8000-000000000001", schemaName: "space_test", slug: "test", timezone: "UTC" };
const PROXY_URL = "http://127.0.0.1:4423";

let n = 0;
function key(over: Partial<CredentialMeta> = {}): CredentialMeta {
  n += 1;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    label: `Key ${n}`,
    type: "api_key",
    config: {},
    hints: {},
    notes: "",
    secretFields: ["value"],
    allowedHosts: ["openrouter.ai"],
    keyVersion: 1,
    metadata: {},
    pluginId: null,
    slot: null,
    lastUsedAt: null,
    createdAt: new Date(2026, 0, 1),
    updatedAt: new Date(2026, 0, 1),
    ...over,
  };
}

/** A stand-in proxy that records what it was asked to grant. */
function fakePort(available = true) {
  const grants: (CredentialProxyGrant & { issued: IssuedCredentialGrant; revoked: boolean })[] = [];
  let i = 0;
  const port: CredentialProxyPort = {
    credentialProxyAvailable: () => available,
    url: () => PROXY_URL,
    grantCredential(g) {
      i += 1;
      const id = String(i).padStart(16, "0");
      let release: () => void = () => {};
      const done = new Promise<void>((r) => (release = r));
      const entry = {
        ...g,
        revoked: false,
        release,
        issued: {
          id,
          token: `polvo-cred-${String(i).repeat(64).slice(0, 64)}`,
          baseUrl: `${PROXY_URL}/cred/${id}/v1`,
          revoke: () => {
            entry.revoked = true;
          },
          settled: () => done,
        },
      };
      grants.push(entry);
      return entry.issued;
    },
  };
  return { port, grants };
}

function input(o: Partial<RunCredentialsInput> & { keys: CredentialMeta[] }) {
  const notices: string[] = [];
  const audits: unknown[] = [];
  const meter = createRunMeter({ capMicrousd: 1_000_000 });
  const log = createMemoryLogger();
  const { port, grants } = fakePort();
  const base: RunCredentialsInput = {
    proxy: port,
    credentials: {
      list: () => Promise.resolve(o.keys),
      withProxyAuth: () => Promise.resolve(),
    },
    audit: {
      record: (_s, row) => {
        audits.push(row);
        return Promise.resolve();
      },
    },
    redact: (t) => t.replaceAll("sk-secret", "[redacted]"),
    log,
    space: SPACE,
    runId: "run-1",
    agentId: "agent-1",
    granted: o.keys.map((k) => k.id),
    reserved: [],
    meter,
    notice: (m) => notices.push(m),
    ...o,
  };
  return { base, notices, audits, meter, log, grants };
}

describe("which keys a run is offered", () => {
  it("granted OpenRouter and OpenAI keys: base URLs and per-run tokens, never the key", async () => {
    const or = key({ label: "OpenRouter", allowedHosts: ["openrouter.ai", "eu.openrouter.ai"] });
    const oa = key({ label: "OpenAI", allowedHosts: ["api.openai.com"] });
    const t = input({ keys: [or, oa] });
    const got = await grantRunCredentials(t.base);
    expect(got.url).toBe(PROXY_URL);
    const [g1, g2] = t.grants;
    expect(got.env).toEqual({
      OPENROUTER_BASE_URL: g1!.issued.baseUrl,
      OPENROUTER_API_BASE: g1!.issued.baseUrl,
      OPENROUTER_API_KEY: g1!.issued.token,
      OPENAI_BASE_URL: g2!.issued.baseUrl,
      OPENAI_API_BASE: g2!.issued.baseUrl,
      OPENAI_API_KEY: g2!.issued.token,
    });
    expect(t.grants.map((g) => [g.provider, g.credentialId, g.primaryHost, g.allowedHosts])).toEqual([
      ["openrouter", or.id, "openrouter.ai", ["openrouter.ai", "eu.openrouter.ai"]],
      ["openai", oa.id, "api.openai.com", ["api.openai.com"]],
    ]);
    expect(got.keys).toEqual([
      { provider: "openrouter", label: "OpenRouter", hosts: ["openrouter.ai", "eu.openrouter.ai"] },
      { provider: "openai", label: "OpenAI", hosts: ["api.openai.com"] },
    ]);
  });

  it("only keys the run's own grant names; never 'plugin_slots', a plugin's key or a key no provider takes", async () => {
    const granted = key();
    const other = key({ allowedHosts: ["openrouter.ai"] });
    const plugin = key({ pluginId: "research", allowedHosts: ["openrouter.ai"] });
    const elsewhere = key({ allowedHosts: ["api.example.com"] });
    const basic = key({ type: "basic", allowedHosts: ["api.openai.com"] });
    const t = input({ keys: [granted, other, plugin, elsewhere, basic], granted: [plugin.id, elsewhere.id, basic.id] });
    expect(await grantRunCredentials(t.base)).toBe(NO_CREDENTIAL_PROXY);
    expect(t.grants).toEqual([]);
    const all = input({ keys: [granted, other], granted: "plugin_slots" });
    expect(await grantRunCredentials(all.base)).toBe(NO_CREDENTIAL_PROXY);
    const one = input({ keys: [granted, other], granted: [granted.id] });
    await grantRunCredentials(one.base);
    expect(one.grants.map((g) => g.credentialId)).toEqual([granted.id]);
  });

  it("one key per provider: the newest, the other logged", async () => {
    const old = key({ updatedAt: new Date(2026, 0, 1) });
    const fresh = key({ updatedAt: new Date(2026, 5, 1) });
    for (const keys of [[old, fresh], [fresh, old]]) {
      const t = input({ keys });
      await grantRunCredentials(t.base);
      expect(t.grants.map((g) => g.credentialId)).toEqual([fresh.id]);
      expect(t.log.entries.some((e) => e.level === "warn" && (e.data as { skipped?: string }).skipped === old.id)).toBe(true);
    }
  });

  it("a provider whose variables the harness keeps (or the env already sets) is left out", async () => {
    const or = key();
    const oa = key({ allowedHosts: ["api.openai.com"] });
    const t = input({ keys: [or, oa], reserved: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE"] });
    const got = await grantRunCredentials(t.base);
    expect(Object.keys(got.env).sort()).toEqual(["OPENROUTER_API_BASE", "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL"]);
    expect(got.keys.map((k) => k.provider)).toEqual(["openrouter"]);
    const both = input({ keys: [or, oa], reserved: ["OPENROUTER_API_BASE", "OPENAI_API_KEY"] });
    expect(await grantRunCredentials(both.base)).toBe(NO_CREDENTIAL_PROXY);
  });

  it("fails closed: no proxy listening, or no proxy at all, gives nothing, never the key", async () => {
    const t = input({ keys: [key()] });
    const down = fakePort(false);
    expect(await grantRunCredentials({ ...t.base, proxy: down.port })).toBe(NO_CREDENTIAL_PROXY);
    expect(down.grants).toEqual([]);
    expect(await grantRunCredentials({ ...t.base, proxy: undefined })).toBe(NO_CREDENTIAL_PROXY);
  });

  it("a grant the proxy refuses, or a key list that cannot be read, leaves the key out and the run going", async () => {
    const t = input({ keys: [key()] });
    const refusing: CredentialProxyPort = { ...t.base.proxy!, grantCredential: () => { throw new Error("no"); } };
    expect(await grantRunCredentials({ ...t.base, proxy: refusing })).toBe(NO_CREDENTIAL_PROXY);
    const unreadable = { ...t.base.credentials, list: () => Promise.reject(new Error("db down")) };
    expect(await grantRunCredentials({ ...t.base, credentials: unreadable })).toBe(NO_CREDENTIAL_PROXY);
  });

  it("the key's own limits reach the grant; settings of another shape leave the key out", async () => {
    const limited = key({
      config: { proxy: { maxRequestsPerRun: 5, maxRequestsPerMinute: 2, maxRunSpendMicrousd: 1000, allowedRoutes: ["POST /v1/chat/completions"] } },
    });
    const t = input({ keys: [limited] });
    await grantRunCredentials(t.base);
    expect(t.grants[0]).toMatchObject({
      maxRequestsPerRun: 5,
      maxRequestsPerMinute: 2,
      maxRunSpendMicrousd: 1000,
      allowedRoutes: ["POST /v1/chat/completions"],
    });
    // Defaults: none set here, so the proxy's own (200 a run, 60 a minute, 8 at once, no spend cap).
    const plain = input({ keys: [key()] });
    await grantRunCredentials(plain.base);
    expect(plain.grants[0]!.maxRequestsPerRun).toBeUndefined();
    expect(plain.grants[0]!.maxRunSpendMicrousd).toBeUndefined();
    const odd = input({ keys: [key({ config: { proxy: { maxRequestsPerRun: 999_999 } } })] });
    expect(await grantRunCredentials(odd.base)).toBe(NO_CREDENTIAL_PROXY);
  });
});

describe("proxyLimitsOf", () => {
  it("reads the API's shape, and refuses anything else", () => {
    expect(proxyLimitsOf({})).toEqual({});
    expect(proxyLimitsOf({ proxy: null })).toEqual({});
    expect(proxyLimitsOf({ proxy: { maxRunSpendMicrousd: null } })).toEqual({ maxRunSpendMicrousd: null });
    expect(proxyLimitsOf({ proxy: "x" })).toBeNull();
    expect(proxyLimitsOf({ proxy: { maxRequestsPerRun: 0 } })).toBeNull();
    expect(proxyLimitsOf({ proxy: { maxRequestsPerMinute: 1.5 } })).toBeNull();
    expect(proxyLimitsOf({ proxy: { allowedRoutes: [] } })).toBeNull();
    expect(proxyLimitsOf({ proxy: { maxConcurrent: 100 } })).toBeNull();
  });
});

describe("spend, use and revocation", () => {
  it("a cost goes to the run's meter; an unknown one is said once per key, never counted as 0", async () => {
    const t = input({ keys: [key({ label: "Team OpenRouter" })] });
    await grantRunCredentials(t.base);
    const g = t.grants[0]!;
    g.onUsage!({ runId: "run-1", credentialId: g.credentialId, costMicrousd: 1234, inputTokens: 1, outputTokens: 2 });
    expect(t.meter.state().toolMicrousd).toBe(1234);
    expect(g.isBudgetCapped!()).toBe(false);
    g.onUsage!({ runId: "run-1", credentialId: g.credentialId, costMicrousd: null, inputTokens: 0, outputTokens: 0 });
    g.onUsage!({ runId: "run-1", credentialId: g.credentialId, costMicrousd: null, inputTokens: 0, outputTokens: 0 });
    expect(t.meter.state().toolMicrousd).toBe(1234);
    expect(t.notices).toEqual([
      "The cost of an answer through Team OpenRouter could not be read, so this run's spend may be higher than shown. " +
        "Team OpenRouter is stopped for the rest of this run.",
    ]);
    // The run's cap can no longer be kept through this key, so it stops (429 budget_exceeded).
    expect(g.isBudgetCapped!()).toBe(true);
    t.meter.addTool(1_000_000);
    expect(g.isBudgetCapped!()).toBe(true);
  });

  it("the run's cap reached stops every key; an unknown cost stops only its own key", async () => {
    const t = input({ keys: [key(), key({ allowedHosts: ["api.openai.com"] })] });
    await grantRunCredentials(t.base);
    const [or, oa] = t.grants;
    expect(or!.isBudgetCapped!()).toBe(false);
    expect(oa!.isBudgetCapped!()).toBe(false);
    or!.onUsage!({ runId: "run-1", credentialId: or!.credentialId, costMicrousd: null, inputTokens: 0, outputTokens: 0 });
    expect(or!.isBudgetCapped!()).toBe(true);
    expect(oa!.isBudgetCapped!()).toBe(false);
    t.meter.addTool(1_000_000);
    expect(oa!.isBudgetCapped!()).toBe(true);
  });

  it("with no cap at all (subscription run, key without one) an unknown cost is said, and the key goes on", async () => {
    // A subscription harness's run has an infinite cap (budget/billing.ts harnessCostCap).
    const meter = createRunMeter({ capMicrousd: Number.POSITIVE_INFINITY });
    const t = input({ keys: [key({ label: "Team OpenRouter" })], meter });
    await grantRunCredentials(t.base);
    const g = t.grants[0]!;
    g.onUsage!({ runId: "run-1", credentialId: g.credentialId, costMicrousd: null, inputTokens: 0, outputTokens: 0 });
    expect(t.notices).toEqual([
      "The cost of an answer through Team OpenRouter could not be read, so this run's spend may be higher than shown. " +
        "This run and Team OpenRouter have no spend cap, so Team OpenRouter goes on, within its request limits.",
    ]);
    expect(g.isBudgetCapped!()).toBe(false);
  });

  it("on an uncapped run, a key with its own spend cap stops at an unknown cost", async () => {
    const meter = createRunMeter({ capMicrousd: Number.POSITIVE_INFINITY });
    const t = input({ keys: [key({ label: "Capped", config: { proxy: { maxRunSpendMicrousd: 5000 } } })], meter });
    await grantRunCredentials(t.base);
    const g = t.grants[0]!;
    expect(g.isBudgetCapped!()).toBe(false);
    g.onUsage!({ runId: "run-1", credentialId: g.credentialId, costMicrousd: null, inputTokens: 0, outputTokens: 0 });
    expect(t.notices).toEqual([
      "The cost of an answer through Capped could not be read, so this run's spend may be higher than shown. " +
        "Capped is stopped for the rest of this run.",
    ]);
    expect(g.isBudgetCapped!()).toBe(true);
  });

  it("the first use per host is one audit row, by the agent, naming the key and the run", async () => {
    const k = key({ allowedHosts: ["openrouter.ai", "eu.openrouter.ai"] });
    const t = input({ keys: [k] });
    await grantRunCredentials(t.base);
    const g = t.grants[0]!;
    g.onUse!("openrouter.ai");
    g.onUse!("openrouter.ai");
    g.onUse!("eu.openrouter.ai");
    expect(t.audits).toEqual([
      { actor: { kind: "agent", ref: "agent-1" }, action: "credential.proxy_use", target: k.id, detail: { runId: "run-1", host: "openrouter.ai" } },
      { actor: { kind: "agent", ref: "agent-1" }, action: "credential.proxy_use", target: k.id, detail: { runId: "run-1", host: "eu.openrouter.ai" } },
    ]);
  });

  it("revoke ends every grant; settled waits for all of them", async () => {
    const t = input({ keys: [key(), key({ allowedHosts: ["api.openai.com"] })] });
    const got = await grantRunCredentials(t.base);
    got.revoke();
    expect(t.grants.map((g) => g.revoked)).toEqual([true, true]);
    let done = false;
    const settled = got.settled().then(() => (done = true));
    await Promise.resolve();
    (t.grants[0] as unknown as { release(): void }).release();
    await Promise.resolve();
    expect(done).toBe(false);
    (t.grants[1] as unknown as { release(): void }).release();
    await settled;
  });

  it("the label in the prompt is one line, redacted and clipped", async () => {
    const t = input({ keys: [key({ label: `My\nsk-secret ${"x".repeat(120)}` })] });
    const got = await grantRunCredentials(t.base);
    const label = got.keys[0]!.label;
    expect(label).not.toMatch(/\n|sk-secret/);
    expect(label.startsWith("My [redacted] x")).toBe(true);
    expect(label.length).toBe(80);
  });
});

describe("the prompt note", () => {
  const KEYS = [
    { provider: "openrouter" as const, label: "Team OpenRouter", hosts: ["openrouter.ai", "eu.openrouter.ai"] },
    { provider: "openai" as const, label: "OpenAI", hosts: ["api.openai.com"] },
  ];

  it("one header line and one line per key, exactly", () => {
    expect(proxiedKeysBlock(KEYS)).toBe(
      [
        "Proxied API keys (host attaches the real key only for listed domains; env holds a per-run token, never the secret):",
        "- Team OpenRouter (openrouter.ai, eu.openrouter.ai): `OPENROUTER_BASE_URL` (also `OPENROUTER_API_BASE`) + `OPENROUTER_API_KEY`; pass base URL in code for OpenAI SDK, `@openrouter/sdk`, and `@openrouter/ai-sdk-provider`.",
        "- OpenAI (api.openai.com): `OPENAI_BASE_URL` (also `OPENAI_API_BASE`) + `OPENAI_API_KEY`; auto-read by OpenAI SDKs, `@ai-sdk/openai`, LangChain, and LiteLLM.",
      ].join("\n"),
    );
    expect(proxiedKeysBlock([])).toBe("");
  });

  it("is in the run's context with keys, and adds not a byte without", () => {
    const base = { session: { summary: null }, timezone: "UTC", now: new Date(Date.UTC(2026, 11, 8, 12)), carrySummary: false };
    const without = runContext(base);
    expect(runContext({ ...base, proxiedKeys: [] })).toBe(without);
    const withKeys = runContext({ ...base, proxiedKeys: KEYS });
    expect(withKeys).toContain(proxiedKeysBlock(KEYS));
    expect(withKeys.startsWith(without)).toBe(true);
  });
});
