// Contract: the voice listener (`POST /v1/responses`, voice calls plan §4). The composed server
// with POLVO_VOICE_URL set, called over real HTTP the way ElevenLabs calls it: a bearer voice key
// and an `X-Conversation-Id` header. The plugin's side (the keys and the live calls) is the
// kernel's fakes, provided on the composed kernel as the ElevenLabs plugin does in `load` (the
// plugin is left out of this stack). A second stack runs the real Voice calls plugin with the
// kernel's fake fast model: a registered call's turn goes through the talker end to end. A third
// stack without POLVO_VOICE_URL shows the listener does not start and the app is as before.
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import { getSpace, listAudit, schemaNameForSpace } from "@polvo/db";
import { VoiceControl, VoiceKeys, createVoiceKey, rotateVoiceKey } from "@polvo/kernel";
import type { Disposable, SpaceRef, VoiceReply } from "@polvo/kernel";
import { createFakeFastModel, createFakeVoiceControl, createMemoryVoiceKeys } from "@polvo/kernel/testing";
import type { FakeVoiceControl, MemoryVoiceKeys } from "@polvo/kernel/testing";
import { ElevenLabsControl, createElevenLabsPlugin } from "@polvo/plugin-elevenlabs";
import { createFakeConversation, createFakeElevenLabs, overHttp } from "@polvo/plugin-elevenlabs/testing";
import type { FakeElevenLabs } from "@polvo/plugin-elevenlabs/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createVoiceApp } from "../../src/app.js";
import { spaceRefOf } from "../../src/spaces.js";
import {
  Client,
  SKIP_MESSAGE,
  dbReachable,
  removeDir,
  setupOwner,
  startStack,
  tempDir,
  throwawayDb,
} from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const RESPONSES_BODY = { model: "polvo", stream: true, input: [{ role: "user", content: "Hi there" }] };
const CONVERSATION = "conv_01jtestconversation";

describe.skipIf(!reachable)("contract: voice listener", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let space: SpaceRef;
  let keys: MemoryVoiceKeys;
  let control: FakeVoiceControl;
  let provided: Disposable[] = [];
  let key = "";
  let keyId = "";
  const logLines: string[] = [];

  /** A request as ElevenLabs sends it. `o.key: null` sends no Authorization header. */
  const call = (o: { key?: string | null; conversationId?: string | null; body?: string; path?: string; method?: string } = {}) =>
    fetch(new URL(o.path ?? "/v1/responses", stack.urls.voice!), {
      method: o.method ?? "POST",
      headers: {
        "content-type": "application/json",
        ...(o.key === null ? {} : { authorization: `Bearer ${o.key ?? key}` }),
        ...(o.conversationId === null ? {} : { "x-conversation-id": o.conversationId ?? CONVERSATION }),
      },
      ...((o.method ?? "POST") === "POST" ? { body: o.body ?? JSON.stringify(RESPONSES_BODY) } : {}),
    });

  const expectError = async (res: Response, status: number, code: string) => {
    expect(res.status).toBe(status);
    expect(errorBody.parse(await res.json()).error.code).toBe(code);
  };

  const provide = () => {
    provided = [
      stack.composed.kernel.services.provide(VoiceKeys, keys),
      stack.composed.kernel.services.provide(VoiceControl, control),
    ];
  };
  const withdraw = async () => {
    for (const p of provided) await p.dispose();
    provided = [];
  };

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    const logs = new Writable({
      write(chunk: Buffer, _enc, done) {
        logLines.push(chunk.toString("utf8"));
        done();
      },
    });
    stack = await startStack({
      dbUrl: db.url,
      dataDir,
      env: { POLVO_VOICE_URL: "https://voice.example.test", POLVO_VOICE_PORT: "0" },
      // The voice services are the kernel's fakes here, provided below: without the plugin.
      voicePlugin: null,
      logDestination: logs,
      logLevel: "debug",
    });
    const c = new Client(stack.urls.api);
    const { spaceId } = await setupOwner(c);
    space = spaceRefOf((await getSpace(spaceId))!);
    keys = createMemoryVoiceKeys();
    control = createFakeVoiceControl();
    const made = await rotateVoiceKey({
      store: keys,
      space,
      actor: { kind: "system" },
      publish: (k) => {
        key = k;
        return Promise.resolve();
      },
    });
    keyId = made.keyId;
    provide();
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("listens on its own port when POLVO_VOICE_URL is set", () => {
    expect(stack.urls.voice).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(stack.urls.voice).not.toBe(stack.urls.api);
  });

  it("streams the plugin's answer for the right key and a live call, and records the visit", async () => {
    control.open(space.id, CONVERSATION);
    const before = control.requests.length;
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(await res.text()).toBe(
      'data: {"type":"response.output_text.delta","delta":"hello"}\n\ndata: {"type":"response.completed"}\n\n',
    );
    const req = control.requests.at(-1)!;
    expect(control.requests.length).toBe(before + 1);
    expect(req.space.id).toBe(space.id);
    expect(req.conversationId).toBe(CONVERSATION);
    expect(req.body).toEqual(RESPONSES_BODY);
    expect(control.lastReached.get(space.id)).toBeInstanceOf(Date);
    control.end(space.id, CONVERSATION);
  });

  it("sends a JSON answer as the plugin gave it", async () => {
    const reply: VoiceReply = { status: 200, contentType: "application/json", body: JSON.stringify({ id: "resp_1" }) };
    control.open(space.id, "conv_json", () => reply);
    const res = await call({ conversationId: "conv_json" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "resp_1" });
    control.end(space.id, "conv_json");
  });

  it("answers 404 for the right key with no live call, or no conversation id, and still records the visit", async () => {
    control.lastReached.delete(space.id);
    await expectError(await call({ conversationId: "conv_nobody" }), 404, "not_found");
    await expectError(await call({ conversationId: null }), 404, "not_found");
    await expectError(await call({ conversationId: "not a conversation id" }), 404, "not_found");
    expect(control.lastReached.get(space.id)).toBeInstanceOf(Date);
  });

  it("ends a call: the same conversation is a 404 once the plugin says it is over", async () => {
    control.open(space.id, "conv_ending");
    expect((await call({ conversationId: "conv_ending" })).status).toBe(200);
    control.end(space.id, "conv_ending");
    await expectError(await call({ conversationId: "conv_ending" }), 404, "not_found");
  });

  it("refuses a missing, malformed, unknown or wrong key with 401, before the plugin sees it", async () => {
    control.open(space.id, CONVERSATION);
    const seen = control.requests.length;
    await expectError(await call({ key: null }), 401, "unauthenticated");
    await expectError(await call({ key: "pvk_short" }), 401, "unauthenticated");
    await expectError(await call({ key: key.replace("pvk_", "sk-") }), 401, "unauthenticated");
    await expectError(await call({ key: createVoiceKey().key }), 401, "unauthenticated");
    await expectError(await call({ key: createVoiceKey({ keyId }).key }), 401, "unauthenticated");
    const basic = await fetch(new URL("/v1/responses", stack.urls.voice!), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${key}`, "x-conversation-id": CONVERSATION },
      body: JSON.stringify(RESPONSES_BODY),
    });
    await expectError(basic, 401, "unauthenticated");
    expect(control.requests.length).toBe(seen);
    control.end(space.id, CONVERSATION);
  });

  it("stops the old key at once when the key is regenerated", async () => {
    control.open(space.id, CONVERSATION);
    const old = key;
    await rotateVoiceKey({
      store: keys,
      space,
      keyId,
      actor: { kind: "owner", userId: "u1" },
      publish: (k) => {
        key = k;
        return Promise.resolve();
      },
    });
    expect(key).not.toBe(old);
    await expectError(await call({ key: old }), 401, "unauthenticated");
    expect((await call()).status).toBe(200);
    control.end(space.id, CONVERSATION);
  });

  it("writes one audit row per conversation per minute for a key that passed, and none for a refused key", async () => {
    const before = (await listAudit(space, { action: "voice.key_used", limit: 1000 })).length;
    await call({ conversationId: "conv_audit" });
    await call({ conversationId: "conv_audit" });
    await call({ key: createVoiceKey().key, conversationId: "conv_audit" });
    const rows = await listAudit(space, { action: "voice.key_used", limit: 1000 });
    expect(rows.length).toBe(before + 1);
    const mine = rows.filter((r) => (r.detail as { conversationId?: string } | null)?.conversationId === "conv_audit");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ actorKind: "system", target: keyId });
    expect(JSON.stringify(rows)).not.toContain(key);
    // Another conversation is its own row.
    await call({ conversationId: "conv_audit_2" });
    expect((await listAudit(space, { action: "voice.key_used", limit: 1000 })).length).toBe(before + 2);
  });

  it("aborts the turn when ElevenLabs drops the request before the plugin answers", async () => {
    const original = control.reached.bind(control);
    let entered!: () => void;
    const inReached = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    control.reached = async (s, at) => {
      entered();
      await held;
      return original(s, at);
    };
    let signal = null as AbortSignal | null;
    control.open(space.id, "conv_dropped", (req) => {
      signal = req.signal;
      return { contentType: "application/json", body: "{}" };
    });
    try {
      const gone = new AbortController();
      const sent = fetch(new URL("/v1/responses", stack.urls.voice!), {
        method: "POST",
        signal: gone.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "x-conversation-id": "conv_dropped" },
        body: JSON.stringify(RESPONSES_BODY),
      }).catch(() => null);
      await inReached;
      gone.abort();
      await sent;
      // The server sees the socket close a moment after the client gives up.
      await new Promise((r) => setTimeout(r, 200));
      release();
      await vi.waitFor(() => expect(signal).not.toBeNull());
      expect(signal!.aborted).toBe(true);
    } finally {
      control.reached = original;
      control.end(space.id, "conv_dropped");
    }
  });

  it("answers 401, not 500, when the audit row cannot be written (the key's space is gone)", async () => {
    const id = randomUUID();
    const gone: SpaceRef = { ...space, id, schemaName: schemaNameForSpace(id), slug: "gone" };
    const made = createVoiceKey();
    await keys.put(gone, made.entry);
    const lines = logLines.length;
    try {
      control.open(id, CONVERSATION);
      await expectError(await call({ key: made.key }), 401, "unauthenticated");
      expect(control.requests.some((r) => r.space.id === id)).toBe(false);
      const logged = logLines.slice(lines).join("");
      expect(logged).toContain("the audit row could not be written");
      expect(logged).not.toContain(made.key.slice(-43));
    } finally {
      control.end(id, CONVERSATION);
      keys.entries.delete(id);
    }
  });

  it("refuses a body over 1 MiB with 413, and reads none without a good key", async () => {
    // Injected into a voice app of its own over the same packages: a server that answers 413
    // before the upload ends can cut the socket under a real client.
    const app = createVoiceApp(stack.composed.deps);
    control.open(space.id, CONVERSATION);
    const seen = control.requests.length;
    try {
      const send = (bearer: string, payload: string) =>
        app.inject({
          method: "POST",
          url: "/v1/responses",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-conversation-id": CONVERSATION },
          payload,
        });
      const big = JSON.stringify({ input: "x".repeat(1024 * 1024) });
      expect((await send(key, big)).statusCode).toBe(413);
      expect((await send(createVoiceKey().key, big)).statusCode).toBe(401);
      expect((await send(key, JSON.stringify(RESPONSES_BODY))).statusCode).toBe(200);
      expect(control.requests.length).toBe(seen + 1);
    } finally {
      control.end(space.id, CONVERSATION);
      await app.close();
    }
  });

  it("answers 404 for every other path and method, with or without the key", async () => {
    for (const o of [
      { path: "/v1/chat/completions" },
      { path: "/api/setup" },
      { path: "/health", method: "GET" },
      { path: "/", method: "GET" },
      { method: "GET" },
      { path: "/v1/responses/", key: null },
    ])
      await expectError(await call(o), 404, "not_found");
  });

  it("answers 404 to everything while no plugin provides the keys and the calls", async () => {
    control.open(space.id, CONVERSATION);
    await withdraw();
    try {
      await expectError(await call(), 404, "not_found");
      await expectError(await call({ key: null }), 404, "not_found");
    } finally {
      provide();
      control.end(space.id, CONVERSATION);
    }
  });

  it("limits refused keys per client address and accepted ones per key: bad keys never lock out the good one", async () => {
    // A voice app of its own over the same packages, with a small limit, so the shared listener
    // above is not slowed for the rest of this file. Every injected request comes from one
    // address, as every caller does behind Tailscale Funnel on a desktop.
    const app = createVoiceApp(stack.composed.deps, { rateLimit: 3 });
    control.open(space.id, CONVERSATION);
    try {
      const inject = (bearer: string) =>
        app.inject({
          method: "POST",
          url: "/v1/responses",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-conversation-id": CONVERSATION },
          payload: JSON.stringify(RESPONSES_BODY),
        });
      for (let i = 0; i < 3; i++) expect((await inject(createVoiceKey().key)).statusCode).toBe(401);
      const limited = await inject(createVoiceKey().key);
      expect(limited.statusCode).toBe(429);
      expect(limited.json<{ error: { code: string } }>().error.code).toBe("rate_limited");
      expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);

      // The real key still gets through from the same address, up to its own limit.
      for (let i = 0; i < 3; i++) expect((await inject(key)).statusCode).toBe(200);
      expect((await inject(key)).statusCode).toBe(429);
    } finally {
      control.end(space.id, CONVERSATION);
      await app.close();
    }
  });

  it("does not serve the voice route on the app's own port, and the app works as before", async () => {
    expect(stack.composed.app.polvoRoutes.some((r) => r.url.startsWith("/v1"))).toBe(false);
    const res = await fetch(new URL("/v1/responses", stack.urls.api), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, "x-conversation-id": CONVERSATION },
      body: JSON.stringify(RESPONSES_BODY),
    });
    expect(res.status).toBe(404);
    expect((await fetch(new URL("/health", stack.urls.api))).status).toBe(200);
  });

  it("never writes a voice key to the log", () => {
    const text = logLines.join("");
    expect(text).toContain("voice request refused");
    expect(text).not.toMatch(/pvk_[0-9a-f]{16}_[A-Za-z0-9_-]{43}/);
    expect(text).not.toContain(key.slice(-43));
  });
});

describe.skipIf(!reachable)("contract: voice listener with the Voice calls plugin", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let elevenLabs: FakeElevenLabs;
  let space: SpaceRef;
  let agentId = "";
  let key = "";
  const fastModel = createFakeFastModel();
  const CALL = "conv_01jtalkerturn";
  const talkTo = (conversationId: string) =>
    createFakeConversation({ send: overHttp({ url: stack.urls.voice!, key, conversationId }) });

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    elevenLabs = await createFakeElevenLabs();
    stack = await startStack({
      dbUrl: db.url,
      dataDir,
      env: { POLVO_VOICE_URL: "https://voice.example.test", POLVO_VOICE_PORT: "0" },
      // The real plugin; ElevenLabs and the fast model are fakes, so nothing leaves the machine.
      voicePlugin: createElevenLabsPlugin({ apiBase: elevenLabs.apiBase, fastModel }),
    });
    const c = new Client(stack.urls.api);
    // A bundled first agent, so the talker reads a real agent row (its name and instructions).
    const owner = await setupOwner(c, "core/pixel");
    space = spaceRefOf((await getSpace(owner.spaceId))!);
    agentId = owner.agentId!;
    expect((await c.call("PATCH", "/api/plugins/elevenlabs", { enabled: true })).status).toBe(200);
    await rotateVoiceKey({
      store: stack.composed.kernel.services.get(VoiceKeys),
      space,
      actor: { kind: "system" },
      publish: (k) => {
        key = k;
        return Promise.resolve();
      },
    });
  });
  afterAll(async () => {
    await stack?.stop();
    await elevenLabs?.close();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("answers a registered call's turn through the talker, and only while the call is live", async () => {
    const control = stack.composed.kernel.services.get(ElevenLabsControl);
    control.registerCall(space, { conversationId: CALL, agentId });
    fastModel.push({ text: "Hello from Polvo." });
    const talk = talkTo(CALL);
    const [turn] = await talk.say("Hi there");
    expect(turn).toMatchObject({ text: "Hello from Polvo.", done: true, functionCalls: [] });
    expect(turn!.frames.map((f) => f.event).slice(0, 2)).toEqual(["response.created", "response.in_progress"]);
    expect(turn!.frames.at(-1)!.event).toBe("response.completed");
    const asked = fastModel.calls.at(-1)!;
    expect(asked).toMatchObject({ spaceId: space.id, agentId });
    expect(asked.messages.at(-1)).toEqual({ role: "user", content: "Hi there" });
    expect(asked.messages[0]).toMatchObject({ role: "system", content: expect.stringContaining("# How you speak on a call") as unknown });
    expect(String(asked.messages[0]!.content)).not.toContain(key);

    await expect(talkTo("conv_not_live").say("Hi")).rejects.toThrow(/404/);
    control.endCall(space, CALL);
    await expect(talk.say("Still there?")).rejects.toThrow(/404/);
  });
});

describe.skipIf(!reachable)("contract: voice listener off", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("does not start without POLVO_VOICE_URL, and the app's port does not answer for it", async () => {
    expect(stack.urls.voice).toBeNull();
    const res = await fetch(new URL("/v1/responses", stack.urls.api), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${createVoiceKey().key}` },
      body: "{}",
    });
    expect(res.status).toBe(404);
    expect((await fetch(new URL("/health", stack.urls.api))).status).toBe(200);
  });
});
