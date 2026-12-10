// How a key granted to an agent reaches its runs (AGT-5, #394, docs/security.md "Keys granted to an
// agent" and "The credential proxy"): as a credential id on the run's grants, which the app's own
// tools check, and for an OpenRouter or OpenAI key, as a base URL and a per-run token of the model
// proxy's credential routes. Never the key itself: the run's process can read and print its env,
// and a secret must never reach a transcript (docs/coding-standards.md, Secrets).
//
// The proxy sends credential requests to a loopback fake provider here (`credentialUpstreamUrl`,
// tests only); nothing calls a real provider, and every key is a fake.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRun, getSession, listAudit, listRunEgress, setAgentCredentials } from "@polvo/db";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import type { RunRequest, UpstreamAuth } from "@polvo/kernel";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

// Fake keys: never a real one in a test.
const OPENROUTER_KEY = "fake-openrouter-key-4f1c9a7e2b6d";
const OPENAI_KEY = "fake-openai-key-9d3e1b7c5a2f";
const PROXY_VARS = [
  "OPENROUTER_BASE_URL",
  "OPENROUTER_API_BASE",
  "OPENROUTER_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_API_BASE",
  "OPENAI_API_KEY",
];
const TOKEN = /^polvo-cred-[0-9a-f]{64}$/;
const HEADER = "Proxied API keys (host attaches the real key only for listed domains; env holds a per-run token, never the secret):";

/** The loopback fake provider: OpenRouter's answers carry their cost. */
let upstream: Server;
let upstreamUrl = "";
const upstreamSeen: { url: string; authorization: string | undefined }[] = [];

/** The keys nowhere in what the harness was given. */
function noKeyIn(req: RunRequest): void {
  const all = JSON.stringify(req);
  expect(all).not.toContain(OPENROUTER_KEY);
  expect(all).not.toContain(OPENAI_KEY);
}

/** A request with the run's token, as the agent's code would send it. */
async function callProxy(base: string, token: string, path = "/chat/completions"): Promise<number> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: '{"model":"m","messages":[]}',
  });
  await res.arrayBuffer();
  return res.status;
}

describe.skipIf(!reachable)("a key granted to an agent", () => {
  let db: TestDb;
  let t: TestEngine;
  const harness = createFakeHarness();
  // Codex-like: keeps the OpenAI variables for its own sign-in.
  const reserving = createFakeHarness({ id: "reserving", reservedEnv: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE"] });
  // Throws after the run's tokens were issued, before the harness starts (execute.ts).
  let thrownOn: RunRequest | null = null;
  const throwing = Object.assign(createFakeHarness({ id: "throwing" }), {
    permissionToolFor(req: RunRequest): boolean {
      thrownOn = req;
      throw new Error("the harness could not say");
    },
  });

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      upstreamSeen.push({ url: req.url ?? "", authorization: req.headers.authorization });
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [], usage: { cost: 0.0025, prompt_tokens: 10, completion_tokens: 5 } }));
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    db = await openTestDb();
    t = await startEngine({
      space: await db.space(),
      harnesses: [harness, reserving, throwing],
      secrets: [OPENROUTER_KEY, OPENAI_KEY],
      credentialUpstreamUrl: upstreamUrl,
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
    upstream?.closeAllConnections();
    await new Promise<void>((r) => (upstream ? upstream.close(() => r()) : r()));
  });

  let made = 0;
  /** An OpenRouter and an OpenAI key; labels are unique in a space, so the second pair is "… 2". */
  async function keys() {
    made += 1;
    const n = made === 1 ? "" : ` ${made}`;
    const openrouter = await t.credentials.create(t.space, {
      label: `Team OpenRouter${n}`,
      allowedHosts: ["openrouter.ai"],
      secret: { type: "api_key", value: OPENROUTER_KEY },
    });
    const openai = await t.credentials.create(t.space, {
      label: `OpenAI${n}`,
      allowedHosts: ["api.openai.com"],
      secret: { type: "api_key", value: OPENAI_KEY },
    });
    return { openrouter, openai };
  }

  async function run(agentId: string, h: FakeHarness = harness, steps: FakeStep[] = fakeScripts.reply("ok")) {
    h.script(steps);
    const started = await t.engine.runs.start(t.space, { agentId, prompt: "Use the key.", origin: owner(t.ownerId) });
    return { started, req: () => h.calls.find((c) => c.req.runId === started.runId)!.req };
  }

  it("reaches a run as proxy variables and a prompt line, never as the key", async () => {
    const agent = await t.agent();
    const { openrouter, openai } = await keys();
    await setAgentCredentials(t.space, agent.id, [openrouter.id, openai.id]);
    const { started, req } = await run(agent.id);
    await t.done(started.runId);

    // The app's tools still find it on the run's grants.
    const grants = (await getRun(t.space, started.runId))?.grants as { credentials: string[] };
    expect([...grants.credentials].sort()).toEqual([openrouter.id, openai.id].sort());
    const r = req();
    const proxyUrl = r.credentialProxy?.url;
    expect(proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    for (const provider of ["OPENROUTER", "OPENAI"]) {
      const base = r.env[`${provider}_BASE_URL`]!;
      expect(base).toMatch(new RegExp(`^${proxyUrl}/cred/[0-9a-f]{16}/v1$`));
      expect(r.env[`${provider}_API_BASE`]).toBe(base);
      expect(r.env[`${provider}_API_KEY`]).toMatch(TOKEN);
    }
    expect(r.env.OPENROUTER_API_KEY).not.toBe(r.env.OPENAI_API_KEY);
    noKeyIn(r);
    expect(r.context).toContain(
      [
        HEADER,
        "- Team OpenRouter (openrouter.ai): `OPENROUTER_BASE_URL` (also `OPENROUTER_API_BASE`) + `OPENROUTER_API_KEY`; pass base URL in code for OpenAI SDK, `@openrouter/sdk`, and `@openrouter/ai-sdk-provider`.",
        "- OpenAI (api.openai.com): `OPENAI_BASE_URL` (also `OPENAI_API_BASE`) + `OPENAI_API_KEY`; auto-read by OpenAI SDKs, `@ai-sdk/openai`, LangChain, and LiteLLM.",
      ].join("\n"),
    );
    // Not in the cached instructions: a grant can change mid-conversation.
    expect(r.instructions).not.toContain("Proxied API keys");
    // The run is over: its tokens are refused.
    expect(await callProxy(r.env.OPENROUTER_BASE_URL!, r.env.OPENROUTER_API_KEY!)).toBe(401);
  });

  it("the run uses it: cost on the run, its egress counted, one audit row per host", async () => {
    const agent = await t.agent();
    const { openrouter } = await keys();
    await setAgentCredentials(t.space, agent.id, [openrouter.id]);
    const { started, req } = await run(agent.id, harness, [{ hang: true }]);
    await until(() => harness.calls.some((c) => c.req.runId === started.runId), "the run's request");
    const r = req();
    const seen = upstreamSeen.length;
    expect(await callProxy(r.env.OPENROUTER_BASE_URL!, r.env.OPENROUTER_API_KEY!)).toBe(200);
    expect(await callProxy(r.env.OPENROUTER_BASE_URL!, r.env.OPENROUTER_API_KEY!)).toBe(200);
    // The provider got the key, the run never did.
    expect(upstreamSeen.slice(seen).map((s) => [s.url, s.authorization])).toEqual([
      ["/api/v1/chat/completions", `Bearer ${OPENROUTER_KEY}`],
      ["/api/v1/chat/completions", `Bearer ${OPENROUTER_KEY}`],
    ]);
    await t.engine.runs.stop(t.space, started.runId, { userId: t.ownerId });
    await t.done(started.runId);

    expect((await getRun(t.space, started.runId))?.toolCostMicrousd).toBe(5000);
    expect(await listRunEgress(t.space, started.runId)).toEqual([
      expect.objectContaining({ host: "openrouter.ai", port: 443, allowed: true, connects: 2 }),
    ]);
    const audit = await listAudit(t.space, { action: "credential.proxy_use" });
    expect(audit.filter((a) => (a.detail as { runId?: string }).runId === started.runId)).toEqual([
      expect.objectContaining({ actorKind: "agent", actorRef: agent.id, target: openrouter.id, detail: { runId: started.runId, host: "openrouter.ai" } }),
    ]);
  });

  it("a cancelled run's tokens are refused once it has ended", async () => {
    const agent = await t.agent();
    const { openrouter } = await keys();
    await setAgentCredentials(t.space, agent.id, [openrouter.id]);
    const { started, req } = await run(agent.id, harness, [{ hang: true }]);
    await until(() => harness.calls.some((c) => c.req.runId === started.runId), "the run's request");
    const r = req();
    expect(await callProxy(r.env.OPENROUTER_BASE_URL!, r.env.OPENROUTER_API_KEY!)).toBe(200);
    await t.engine.runs.stop(t.space, started.runId, { userId: t.ownerId });
    expect((await t.done(started.runId)).state).toBe("cancelled");
    expect(await callProxy(r.env.OPENROUTER_BASE_URL!, r.env.OPENROUTER_API_KEY!)).toBe(401);
  });

  it("a run that fails after its tokens were issued, before its harness starts: the tokens are refused", async () => {
    const agent = await t.agent({ harness: "throwing" });
    const { openrouter } = await keys();
    await setAgentCredentials(t.space, agent.id, [openrouter.id]);
    thrownOn = null;
    const started = await t.engine.runs.start(t.space, { agentId: agent.id, prompt: "Use the key.", origin: owner(t.ownerId) });
    expect((await t.done(started.runId)).state).toBe("failed");
    const r = thrownOn as RunRequest | null;
    expect(r?.runId).toBe(started.runId);
    expect(r!.env.OPENROUTER_API_KEY).toMatch(TOKEN);
    expect(throwing.calls).toEqual([]);
    expect(await callProxy(r!.env.OPENROUTER_BASE_URL!, r!.env.OPENROUTER_API_KEY!)).toBe(401);
  });

  it("a key nobody granted, a plugin's key or one no provider takes: no variable, no prompt line", async () => {
    const agent = await t.agent();
    await keys(); // saved in the space, granted to nobody
    const plugin = await t.credentials.setSlot(t.space, {
      pluginId: "research",
      slot: "apiKey",
      label: "Research OpenRouter",
      secret: { type: "api_key", value: `${OPENROUTER_KEY}-plugin` },
    });
    await t.credentials.update(t.space, plugin.id, { allowedHosts: ["openrouter.ai"] });
    const elsewhere = await t.credentials.create(t.space, {
      label: "Example API",
      allowedHosts: ["api.example.com"],
      secret: { type: "api_key", value: "fake-example-key-123456" },
    });
    await setAgentCredentials(t.space, agent.id, [plugin.id, elsewhere.id]);
    const { started, req } = await run(agent.id);
    await t.done(started.runId);
    const r = req();
    expect(Object.keys(r.env).filter((k) => PROXY_VARS.includes(k))).toEqual([]);
    expect(r.credentialProxy).toBeUndefined();
    expect(r.context).not.toContain("Proxied API keys");
    noKeyIn(r);
  });

  it("a harness that keeps a provider's variables gets the other provider only", async () => {
    const agent = await t.agent({ harness: "reserving" });
    const { openrouter, openai } = await keys();
    await setAgentCredentials(t.space, agent.id, [openrouter.id, openai.id]);
    const { started, req } = await run(agent.id, reserving);
    await t.done(started.runId);
    const r = req();
    expect(Object.keys(r.env).filter((k) => PROXY_VARS.includes(k)).sort()).toEqual([
      "OPENROUTER_API_BASE",
      "OPENROUTER_API_KEY",
      "OPENROUTER_BASE_URL",
    ]);
    expect(r.context).toMatch(/\n- Team OpenRouter \d+ \(openrouter\.ai\)/);
    expect(r.context).not.toContain("OPENAI_");
  });

  it("a short ask gets none", async () => {
    const agent = await t.agent();
    const { openrouter } = await keys();
    await setAgentCredentials(t.space, agent.id, [openrouter.id]);
    const ref = await t.engine.threads.open(t.space, agent.id);
    harness.script(fakeScripts.reply("hi"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "hello", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("expected a run");
    await t.done(sent.runId);
    expect(harness.calls.at(-1)!.req.env.OPENROUTER_API_KEY).toMatch(TOKEN);
    expect((await getSession(t.space, sent.sessionId))?.conversationId).toBeTruthy();
    harness.script(fakeScripts.reply("a summary"));
    await t.engine.runs.ask(t.space, sent.sessionId, { prompt: "sum up", ref: "test:ask" });
    const asked = harness.calls.at(-1)!.req;
    expect(Object.keys(asked.env).filter((k) => PROXY_VARS.includes(k))).toEqual([]);
    expect(asked.credentialProxy).toBeUndefined();
  });
});

describe.skipIf(!reachable)("a granted key when the proxy is not there", () => {
  let db: TestDb;
  let busy: Server;

  beforeAll(async () => {
    db = await openTestDb();
    busy = createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
  });
  afterAll(async () => {
    await db?.cleanup();
    await new Promise<void>((r) => busy.close(() => r()));
  });

  it("the proxy cannot start: the run gets no variable and never the key (fail closed)", async () => {
    const harness = createFakeHarness();
    const t = await startEngine({
      space: await db.space(),
      harnesses: [harness],
      config: { modelProxyPort: (busy.address() as AddressInfo).port },
    });
    try {
      const agent = await t.agent();
      const key = await t.credentials.create(t.space, {
        label: "OpenRouter",
        allowedHosts: ["openrouter.ai"],
        secret: { type: "api_key", value: OPENROUTER_KEY },
      });
      await setAgentCredentials(t.space, agent.id, [key.id]);
      harness.script(fakeScripts.reply("ok"));
      const started = await t.engine.runs.start(t.space, { agentId: agent.id, prompt: "x", origin: owner(t.ownerId) });
      await t.done(started.runId);
      const r = harness.calls.at(-1)!.req;
      expect(Object.keys(r.env).filter((k) => PROXY_VARS.includes(k))).toEqual([]);
      expect(r.credentialProxy).toBeUndefined();
      expect(r.context).not.toContain("Proxied API keys");
      noKeyIn(r);
    } finally {
      await t.dispose();
    }
  });

  it("POLVO_MODEL_PROXY=off: harnesses lose the S-01 proxy, granted keys keep theirs", async () => {
    const harness = createFakeHarness();
    // A harness that could lend its own credential to the model proxy (S-01).
    const lending = Object.assign(harness, {
      withUpstreamAuth: <T,>(fn: (auth: UpstreamAuth) => T | Promise<T>) =>
        Promise.resolve(fn({ baseUrl: "https://api.anthropic.com", routes: ["POST /v1/messages"], headers: { "x-api-key": "fake-anthropic-key-1234" } })),
    });
    const t = await startEngine({ space: await db.space(), harnesses: [lending], config: { modelProxyOff: true } });
    try {
      const agent = await t.agent();
      const key = await t.credentials.create(t.space, {
        label: "OpenRouter",
        allowedHosts: ["openrouter.ai"],
        secret: { type: "api_key", value: OPENROUTER_KEY },
      });
      await setAgentCredentials(t.space, agent.id, [key.id]);
      harness.script(fakeScripts.reply("ok"));
      const started = await t.engine.runs.start(t.space, { agentId: agent.id, prompt: "x", origin: owner(t.ownerId) });
      await t.done(started.runId);
      const r = harness.calls.at(-1)!.req;
      expect(r.modelProxy ?? null).toBeNull();
      expect(r.env.OPENROUTER_API_KEY).toMatch(TOKEN);
      expect(r.credentialProxy?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    } finally {
      await t.dispose();
    }
  });
});

describe.skipIf(!reachable)("a granted key and a fresh-chat retry", () => {
  let db: TestDb;
  let t: TestEngine;
  const harness = createFakeHarness();

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [harness] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("the first attempt's tokens are revoked before the retry, which gets fresh ones", async () => {
    const agent = await t.agent();
    const key = await t.credentials.create(t.space, {
      label: "OpenRouter",
      allowedHosts: ["openrouter.ai"],
      secret: { type: "api_key", value: OPENROUTER_KEY },
    });
    await setAgentCredentials(t.space, agent.id, [key.id]);
    const ref = await t.engine.threads.open(t.space, agent.id);
    harness.script(fakeScripts.reply("first"));
    const first = await t.engine.threads.send(t.space, ref.threadId, { text: "hi", origin: owner(t.ownerId) });
    if (first.kind !== "started") throw new Error("expected a run");
    await t.done(first.runId);

    // The resume fails with nothing said. The retry tries the first attempt's token as it starts.
    let firstStatus: Promise<number> = Promise.resolve(0);
    harness.script([{ exit: { code: 1, signal: null, stderrTail: "chat not found" } }]);
    harness.script((req) => {
      const resumed = harness.calls.filter((c) => c.req.runId === req.runId)[0]!.req;
      firstStatus = callProxy(resumed.env.OPENROUTER_BASE_URL!, resumed.env.OPENROUTER_API_KEY!);
      return [{ sleepMs: 200 }, ...fakeScripts.reply("second")];
    });
    const second = await t.engine.threads.send(t.space, ref.threadId, { text: "again", origin: owner(t.ownerId) });
    if (second.kind !== "started") throw new Error("expected a run");
    await t.done(second.runId);
    const calls = harness.calls.filter((c) => c.req.runId === second.runId);
    expect(calls.map((c) => c.mode)).toEqual(["resume", "start"]);
    const [resumed, retried] = calls.map((c) => c.req);
    expect(resumed!.env.OPENROUTER_API_KEY).toMatch(TOKEN);
    expect(retried!.env.OPENROUTER_API_KEY).toMatch(TOKEN);
    expect(retried!.env.OPENROUTER_API_KEY).not.toBe(resumed!.env.OPENROUTER_API_KEY);
    expect(retried!.env.OPENROUTER_BASE_URL).not.toBe(resumed!.env.OPENROUTER_BASE_URL);
    expect(await firstStatus).toBe(401);
  });
});
