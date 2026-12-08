// The calls contract (`modules/calls/calls.routes.ts`, issue #64), live: the composed server with
// the real Voice calls plugin pointed at the fake ElevenLabs (`@polvo/plugin-elevenlabs/testing`,
// through POLVO_ELEVENLABS_API_BASE), driven by the web app's own client (`apps/web/src/api/calls.ts`,
// and `plugins.ts` and `agents.ts` to switch the plugin, save its key and change an agent's voice).
// Every answer is parsed with the shared schemas. No test reaches ElevenLabs.
//
// The call itself (start, its event stream, hang-up, the reaper) runs the real plugin on the fake
// ElevenLabs and the kernel's fake fast model: a turn comes in over the real voice listener, with
// the voice key and conversation header, the way ElevenLabs sends it.
//
// An agent's voice reaches its ElevenLabs agent lazily: the agents route knows nothing of the
// plugin, and the plugin's `ensureAgent` runs before every conversation token, sending the agent
// again when its voice (or the default voice) changed. The last tests prove that path.
import { Writable } from "node:stream";

import {
  addDelegationEdge,
  addMember,
  appendMessage,
  clearThread,
  createRun,
  finishRun,
  getRun,
  getSession,
  getSpace,
  listAudit,
  listSessionMessages,
  updateSession,
  type AuthorKind,
  type MessageStatus,
} from "@polvo/db";
import { createTestUser } from "@polvo/db/testing";
import { Audit, FastModel, type SpaceRef } from "@polvo/kernel";
import { createFakeFastModel, fakeScripts, type FakeFastModel } from "@polvo/kernel/testing";
import { DEFAULT_MODEL, createElevenLabsPlugin } from "@polvo/plugin-elevenlabs";
import {
  FAKE_VOICE_URL,
  createFakeConversation,
  createFakeElevenLabs,
  overHttp,
  type FakeElevenLabs,
} from "@polvo/plugin-elevenlabs/testing";
import {
  CALL_SCREEN_REPORTS_PER_MINUTE,
  MAX_CALL_SCREEN_BYTES,
  MAX_CALL_SCREEN_CARDS,
  MAX_LIVE_CALLS,
  agentSchema,
  callDetailSchema,
  callEventSchema,
  callListSchema,
  callRefusalSchema,
  callStartSchema,
  callVoicesSchema,
  dictationRefusalSchema,
} from "@polvo/shared";
import type {
  AgentCreateInput,
  AgentPatch,
  CallCard,
  CallEvent,
  CallScreen,
  CallStartInput,
  PluginActionResult,
  PluginPatchInput,
} from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CALL_SUMMARY_PROMPT } from "../../src/call-summary.js";
import { writeUpLeftCalls } from "../../src/call-write-up.js";
import type { CallReaperTimings } from "../../src/modules/calls/live-calls.js";
import { ElevenLabsControl } from "../../src/plugins/registry.js";
import { spaceRefOf } from "../../src/spaces.js";
import { Client, SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface CallsClient {
  getCallVoices(): Promise<unknown>;
  dictationRefusalOf(err: unknown): string | null;
}
interface PluginsClient {
  updatePlugin(id: string, body: PluginPatchInput): Promise<unknown>;
  runPluginAction(id: string, action: string): Promise<PluginActionResult>;
}
interface AgentsClient {
  createAgent(body: AgentCreateInput): Promise<unknown>;
  updateAgent(id: string, body: AgentPatch): Promise<unknown>;
}

const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const voices = (v: unknown) => callVoicesSchema.parse(v);
/**
 * The ceiling of a wait on a hand-off's run: it goes through the engine's run queue and the fake
 * harness, so it takes as long as the machine is busy (measured 2026-12-07: about 0.2 s idle,
 * just over 1 s on 4 cores with 6 busy loops beside it: past `vi.waitFor`'s 1 s default). Each
 * wait still returns the moment its state holds.
 */
const RUN_WAIT = { timeout: 15_000 };

describe.skipIf(!reachable)("calls contract (web client against the composed server, fake ElevenLabs)", () => {
  let fake: FakeElevenLabs;
  let m: Manage;
  let web: CallsClient;
  let plugins: PluginsClient;
  let agents: AgentsClient;
  let space: SpaceRef;
  let apiKey = "";
  const logLines: string[] = [];

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    apiKey = fake.addKey();
    const logs = new Writable({
      write(chunk: Buffer, _enc, done) {
        logLines.push(chunk.toString("utf8"));
        done();
      },
    });
    m = await startManage({
      mode: "fake",
      env: {
        POLVO_ELEVENLABS_API_BASE: fake.apiBase,
        // `ensureAgent` needs the voice address; the voice listener takes any free port.
        POLVO_VOICE_URL: "https://voice.example.test",
        POLVO_VOICE_PORT: "0",
        // A token needs a fast-model key the agent may use (only looked up, never sent here).
        POLVO_OPENROUTER_API_KEY: "sk-or-fake-contract-key",
        POLVO_LOG_LEVEL: "debug",
      },
      logDestination: logs,
    });
    web = await m.web<CallsClient>("api/calls.ts");
    plugins = await m.web<PluginsClient>("api/plugins.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
    space = spaceRefOf((await getSpace(m.spaceId))!);
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  it("GET /api/calls/voices: 409 off while the plugin is off, and ElevenLabs is not asked", async () => {
    const err = await refusal(web.getCallVoices());
    expect(err.status).toBe(409);
    expect(err.code).toBe("conflict");
    expect(dictationRefusalSchema.parse(err.details)).toEqual({ reason: "off" });
    expect(web.dictationRefusalOf(err)).toBe("off");
    expect(err.message).toMatch(/Voice calls plugin/);
    expect(fake.calls("GET", "/v2/voices")).toEqual([]);
  });

  it("on without a key: 409 no_api_key", async () => {
    await plugins.updatePlugin("elevenlabs", { enabled: true });
    const err = await refusal(web.getCallVoices());
    expect(err.status).toBe(409);
    expect(web.dictationRefusalOf(err)).toBe("no_api_key");
    expect(err.message).toMatch(/ElevenLabs API key/);
    expect(fake.calls("GET", "/v2/voices")).toEqual([]);
  });

  it("with a key: the voices in order, HTTPS samples only, and no default voice yet", async () => {
    await plugins.updatePlugin("elevenlabs", { secrets: { apiKey } });
    fake.voices = [
      { voice_id: "voice_rachel", name: "Rachel", category: "premade", preview_url: "https://cdn.example.test/rachel.mp3" },
      { voice_id: "voice_adam", name: "Adam", category: "cloned" },
      { voice_id: "voice_plain", name: "Plain", preview_url: "http://cdn.example.test/plain.mp3" },
      { voice_id: "voice_odd", name: "Odd", category: "generated", preview_url: "javascript:alert(1)" },
    ];
    const v = voices(await web.getCallVoices());
    expect(v).toEqual({
      items: [
        { voiceId: "voice_rachel", name: "Rachel", category: "premade", previewUrl: "https://cdn.example.test/rachel.mp3" },
        { voiceId: "voice_adam", name: "Adam", category: "cloned", previewUrl: null },
        { voiceId: "voice_plain", name: "Plain", category: null, previewUrl: null },
        { voiceId: "voice_odd", name: "Odd", category: "generated", previewUrl: null },
      ],
      truncated: false,
      defaultVoiceId: null,
    });
    expect(fake.calls("GET", "/v2/voices").at(-1)!.keyOk).toBe(true);
  });

  it("says the plugin's Default voice setting", async () => {
    await plugins.updatePlugin("elevenlabs", { config: { defaultVoice: "  voice_adam " } });
    expect(voices(await web.getCallVoices()).defaultVoiceId).toBe("voice_adam");
  });

  it("reads at most 5 pages of 100 and says when there are more", async () => {
    fake.voices = Array.from({ length: 501 }, (_, i) => ({ voice_id: `voice_${i}`, name: `Voice ${i}` }));
    const before = fake.calls("GET", "/v2/voices").length;
    const v = voices(await web.getCallVoices());
    expect(v.items).toHaveLength(500);
    expect(v.items.at(-1)!.voiceId).toBe("voice_499");
    expect(v.truncated).toBe(true);
    expect(fake.calls("GET", "/v2/voices").length - before).toBe(5);

    fake.voices = fake.voices.slice(0, 120);
    const all = voices(await web.getCallVoices());
    expect(all.items).toHaveLength(120);
    expect(all.truncated).toBe(false);
  });

  it("an empty account is an empty list", async () => {
    fake.voices = [];
    expect(voices(await web.getCallVoices())).toMatchObject({ items: [], truncated: false });
  });

  it("ElevenLabs failing is a 502 in plain words, without its reason or the key", async () => {
    fake.failNext("GET", "/v2/voices", 500, `upstream broke for ${apiKey}`);
    const broke = await refusal(web.getCallVoices());
    expect(broke.status).toBe(502);
    expect(broke.code).toBe("upstream_error");
    expect(broke.message).toBe("ElevenLabs could not list the voices. Try again.");

    fake.failNext("GET", "/v2/voices", 401, "Invalid API key");
    const refused = await refusal(web.getCallVoices());
    expect(refused.status).toBe(502);
    expect(refused.message).toBe("ElevenLabs refused the API key. Check it in the Voice calls plugin's settings.");
    expect(JSON.stringify([broke, refused, broke.details, refused.details])).not.toContain(apiKey);
    expect(logLines.join("")).not.toContain(apiKey);
  });

  it("refuses without a session (401) and asks ElevenLabs nothing", async () => {
    const before = fake.calls("GET", "/v2/voices").length;
    // An absolute URL passes the test's cookie jar by: a browser that is not signed in.
    const res = await fetch(new URL("/api/calls/voices", m.api), { headers: { "x-space-id": m.spaceId } });
    expect(res.status).toBe(401);
    expect(errorBody.parse(await res.json()).error.code).toBe("unauthenticated");
    expect(fake.calls("GET", "/v2/voices").length).toBe(before);
  });

  describe("an agent's voice reaches its ElevenLabs agent at the next call", () => {
    let agentId = "";
    const control = () => m.composed.kernel.services.get(ElevenLabsControl);
    /** The voice the agent's ElevenLabs agent was last sent with, as the fake keeps it. */
    const voiceOnElevenLabs = (elevenAgentId: string) =>
      (fake.agents.get(elevenAgentId) as { conversation_config: { tts: { voice_id: string } } }).conversation_config.tts.voice_id;

    beforeAll(async () => {
      expect((await plugins.runPluginAction("elevenlabs", "setUp")).ok).toBe(true);
      agentId = agentSchema.parse(await agents.createAgent({ name: "Caller", job: "Answers the phone" })).id;
    });

    it("a new agent with no voice speaks with the default voice", async () => {
      const t = await control().conversationToken(space, agentId);
      expect(voiceOnElevenLabs(t.elevenAgentId)).toBe("voice_adam");
      expect(fake.calls("POST", "/v1/convai/agents/create")).toHaveLength(1);
    });

    it("a voice saved through PATCH /api/agents/:id is sent to ElevenLabs before the next token", async () => {
      const saved = agentSchema.parse(await agents.updateAgent(agentId, { voiceId: "voice_rachel" }));
      expect(saved.voiceId).toBe("voice_rachel");
      // Saving the agent alone asks ElevenLabs nothing.
      expect(fake.calls("PATCH", "/v1/convai/agents/")).toHaveLength(0);

      const t = await control().conversationToken(space, agentId);
      expect(fake.calls("PATCH", `/v1/convai/agents/${t.elevenAgentId}`)).toHaveLength(1);
      expect(voiceOnElevenLabs(t.elevenAgentId)).toBe("voice_rachel");
      expect(fake.tokens.at(-1)!.agentId).toBe(t.elevenAgentId);
      expect(fake.calls("POST", "/v1/convai/agents/create")).toHaveLength(1);

      // Unchanged: no second update.
      await control().conversationToken(space, agentId);
      expect(fake.calls("PATCH", `/v1/convai/agents/${t.elevenAgentId}`)).toHaveLength(1);
    });

    it("back to the default (null): the default voice again", async () => {
      expect(agentSchema.parse(await agents.updateAgent(agentId, { voiceId: null })).voiceId).toBeNull();
      const t = await control().conversationToken(space, agentId);
      expect(voiceOnElevenLabs(t.elevenAgentId)).toBe("voice_adam");
      expect(fake.calls("PATCH", `/v1/convai/agents/${t.elevenAgentId}`)).toHaveLength(2);
    });
  });
});

/* ---- the call itself (voice calls plan §8) ---- */

interface CallClient {
  startCall(input: CallStartInput): Promise<unknown>;
  endCall(callId: string, o?: { keepalive?: boolean }): Promise<void>;
  callRefusalOf(err: unknown): string | null;
  listCalls(q?: { agentId?: string; before?: string; limit?: number }): Promise<unknown>;
  getCall(callId: string): Promise<unknown>;
  deleteCall(callId: string): Promise<void>;
}
interface ProfileClient {
  setAgentPaused(id: string, body: { paused: boolean }): Promise<unknown>;
}

/** A call's event stream as the browser reads it, frame by frame, until the server closes it. */
interface Followed {
  status: number;
  events: CallEvent[];
  /** Resolves when the server ends the stream. */
  closed: Promise<void>;
  /** Stops reading (the tab closed). */
  close(): void;
}

/** Everything the voice calls plugin needs to say yes, against the fake ElevenLabs. */
async function callsReady(o: { fake: FakeElevenLabs; plugins: PluginsClient; apiKey: string }): Promise<string> {
  await o.plugins.updatePlugin("elevenlabs", { enabled: true, secrets: { apiKey: o.apiKey } });
  expect((await o.plugins.runPluginAction("elevenlabs", "setUp")).ok).toBe(true);
  expect((await o.plugins.runPluginAction("elevenlabs", "check")).ok).toBe(true);
  // Agents speak with the plugin's default voice unless they chose one.
  await o.plugins.updatePlugin("elevenlabs", { config: { calls: true, defaultVoice: "voice_adam" } });
  // The voice key, as ElevenLabs keeps it in the workspace secret Set up made.
  return [...o.fake.secrets.values()].at(-1)!.value;
}

/** Calls the plugin up with the real plugin on the fake ElevenLabs and the fake fast model. */
async function startCallStack(o: {
  fake: FakeElevenLabs;
  fastModel: FakeFastModel;
  callReaper?: Partial<CallReaperTimings>;
  /** A fake web for `search_web`, with a fake Tavily key in the env. */
  webFetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
  /** Where the server's log lines go, at debug level. */
  logDestination?: Writable;
}) {
  return startManage({
    mode: "fake",
    env: {
      POLVO_VOICE_URL: FAKE_VOICE_URL,
      POLVO_VOICE_PORT: "0",
      ...(o.webFetch ? { POLVO_TAVILY_API_KEY: "tvly-fake-contract-key" } : {}),
      ...(o.logDestination ? { POLVO_LOG_LEVEL: "debug" } : {}),
    },
    ...(o.logDestination ? { logDestination: o.logDestination } : {}),
    voicePlugin: createElevenLabsPlugin({ apiBase: o.fake.apiBase, fastModel: o.fastModel }),
    ...(o.callReaper ? { callReaper: o.callReaper } : {}),
    ...(o.webFetch ? { webFetch: o.webFetch } : {}),
  });
}

async function follow(api: string, spaceId: string, callId: string, cookie: string): Promise<Followed> {
  const ac = new AbortController();
  const res = await fetch(new URL(`/api/calls/${callId}/events?space=${spaceId}`, api), {
    headers: { cookie, accept: "text/event-stream" },
    signal: ac.signal,
  });
  const events: CallEvent[] = [];
  if (!res.ok || !res.body) {
    await res.text();
    return { status: res.status, events, closed: Promise.resolve(), close: () => undefined };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const closed = (async () => {
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        let cut: number;
        while ((cut = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          const data = frame.split("\n").find((l) => l.startsWith("data: "));
          if (data) events.push(callEventSchema.parse(JSON.parse(data.slice(6))));
        }
      }
    } catch {
      // aborted: the test closed it
    }
  })();
  return { status: res.status, events, closed, close: () => ac.abort() };
}

describe.skipIf(!reachable)("calls contract: start, follow and end a call (fake ElevenLabs, fake fast model)", () => {
  let fake: FakeElevenLabs;
  const fastModel = createFakeFastModel();
  let m: Manage;
  let web: CallClient;
  let plugins: PluginsClient;
  let agents: AgentsClient;
  let profile: ProfileClient;
  let space: SpaceRef;
  let agentId = "";
  let voiceKey = "";
  const control = () => m.composed.kernel.services.get(ElevenLabsControl);
  const started = (v: unknown) => callStartSchema.parse(v);
  const sessionOf = async (callId: string) => (await m.composed.engine.sessions.getCall(space, callId))!;

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    m = await startCallStack({ fake, fastModel });
    web = await m.web<CallClient>("api/calls.ts");
    plugins = await m.web<PluginsClient>("api/plugins.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
    profile = await m.web<ProfileClient>("api/agentProfile.ts");
    space = spaceRefOf((await getSpace(m.spaceId))!);
    agentId = agentSchema.parse(await agents.createAgent({ name: "Caller", job: "Answers the phone" })).id;
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  const refusedFor = async (p: Promise<unknown>, reason: string) => {
    const err = await refusal(p);
    expect(err.status).toBe(409);
    expect(callRefusalSchema.parse(err.details)).toEqual({ reason });
    expect(web.callRefusalOf(err)).toBe(reason);
    return err;
  };

  it("refuses while calls are off (plugin off, no key, Calls on not switched on), and asks ElevenLabs nothing", async () => {
    const off = await refusedFor(web.startCall({ agentId }), "calls_off");
    expect(off.message).toMatch(/Voice calls plugin/);
    await plugins.updatePlugin("elevenlabs", { enabled: true });
    expect((await refusedFor(web.startCall({ agentId }), "calls_off")).message).toMatch(/API key/);
    await plugins.updatePlugin("elevenlabs", { secrets: { apiKey: fake.addKey() } });
    expect((await refusedFor(web.startCall({ agentId }), "calls_off")).message).toMatch(/Calls are off/);
    expect(fake.tokens).toEqual([]);
    voiceKey = await callsReady({ fake, plugins, apiKey: fake.addKey() });
    expect(voiceKey).toMatch(/^pvk_/);
  });

  it("refuses an agent that cannot be called: work from agents only, paused, missing, a chat not its own", async () => {
    const helper = agentSchema.parse(await agents.createAgent({ name: "Helper", job: "Only for agents", directChat: false }));
    expect((await refusedFor(web.startCall({ agentId: helper.id }), "no_direct_chat")).message).toMatch(/Helper/);
    await profile.setAgentPaused(agentId, { paused: true });
    try {
      expect((await refusedFor(web.startCall({ agentId }), "paused")).message).toMatch(/paused/);
    } finally {
      await profile.setAgentPaused(agentId, { paused: false });
    }
    expect((await refusal(web.startCall({ agentId: "00000000-0000-4000-8000-000000000000" }))).status).toBe(404);
    expect((await refusal(web.startCall({ agentId, threadId: "00000000-0000-4000-8000-000000000000" }))).status).toBe(404);
    expect(fake.tokens).toEqual([]);
  });

  it("refuses an agent with no fast-model key it may use, in the fast model's words, before ElevenLabs is asked", async () => {
    const said = "The OpenRouter key under Keys & logins is not granted to this agent. Grant it to this agent on the agent's page, or call an agent that has it.";
    fastModel.setReady(said);
    try {
      expect((await refusedFor(web.startCall({ agentId }), "no_key")).message).toBe(said);
    } finally {
      fastModel.setReady(true);
    }
    expect(fake.tokens).toEqual([]);
    expect(await listAudit(space, { action: "call.started", limit: 10 })).toEqual([]);
  });

  it("a full call: start, a turn through the real voice route, its events on the stream, the transcript, hang-up", async () => {
    const call = started(await web.startCall({ agentId }));
    expect(call.agent).toMatchObject({ id: agentId, name: "Caller" });
    expect(call.token).toBe(fake.tokens.at(-1)!.token);
    expect(call.conversationId).toBe(fake.tokens.at(-1)!.conversationId);
    expect(control().liveCall(space, call.conversationId)).toMatchObject({ agentId });
    const session = await sessionOf(call.callId);
    expect(session.session).toMatchObject({ kind: "call", endedAt: null });
    const audit = await listAudit(space, { action: "call.started", limit: 10 });
    expect(audit.at(-1)).toMatchObject({ target: call.callId });

    const stream = await follow(m.api, m.spaceId, call.callId, m.c.cookie);
    expect(stream.status).toBe(200);

    fastModel.push({ text: "Hello from Polvo." });
    const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId: call.conversationId }) });
    const [turn] = await talk.say("Hi there");
    expect(turn).toMatchObject({ text: "Hello from Polvo.", done: true });
    await vi.waitFor(() => expect(stream.events.map((e) => e.type)).toContain("thinking"));

    // The talker wrote both lines into the call session: the owner's, then the agent's.
    await vi.waitFor(async () => {
      const lines = (await sessionOf(call.callId)).messages;
      expect(lines.map((l) => [l.authorKind, l.text])).toEqual([
        ["owner", "Hi there"],
        ["agent", "Hello from Polvo."],
      ]);
    });

    await web.endCall(call.callId);
    await stream.closed;
    expect(stream.events.at(-1)).toEqual({ type: "ended" });
    expect(control().liveCall(space, call.conversationId)).toBeNull();
    expect((await sessionOf(call.callId)).session.endedAt).not.toBeNull();
    expect((await listAudit(space, { action: "call.ended", limit: 10 })).at(-1)).toMatchObject({
      target: call.callId,
      detail: expect.objectContaining({ by: "owner" }) as unknown,
    });
    // ElevenLabs asking again after the hang-up: the call is not live.
    await expect(talk.say("Still there?")).rejects.toThrow(/404/);
    // A second hang-up is fine, and the stream of an ended call is a 404.
    await web.endCall(call.callId);
    expect((await follow(m.api, m.spaceId, call.callId, m.c.cookie)).status).toBe(404);
  });

  it("starts with the agent's memory and its team for the talker; a call with no chat or an empty chat has no chat part; a failed memory read is left out", async () => {
    const scout = agentSchema.parse(await agents.createAgent({ name: "Scout", job: "Finds things on the web" }));
    await addDelegationEdge(space, agentId, scout.id);
    const empty = await m.composed.engine.threads.create(space, agentId, { title: "Nothing yet" });
    const memory = vi.spyOn(m.composed.engine.memory, "index");
    try {
      memory.mockResolvedValueOnce({ text: "# Memory\n- the owner drinks tea\n", truncated: false });
      const call = started(await web.startCall({ agentId, threadId: empty.threadId }));
      expect(memory).toHaveBeenLastCalledWith(expect.objectContaining({ id: space.id }), agentId, expect.any(Object));
      const live = control().liveCall(space, call.conversationId)!;
      expect(live.memory).toEqual({ text: "# Memory\n- the owner drinks tea\n", cut: false });
      expect(live.team).toContainEqual({ name: "Scout", description: "Finds things on the web" });
      expect(Object.keys(live).sort()).toEqual(
        ["agentId", "chat", "conversationId", "lastTurnAt", "memory", "sessionId", "startedAt", "team", "userId"].sort(),
      );
      // An empty chat gives no chat part.
      expect(live.chat).toBeNull();
      await web.endCall(call.callId);

      // A memory read that fails does not stop the call; with no chat there is no chat part.
      memory.mockRejectedValueOnce(new Error("EIO: the disk said no"));
      const bare = started(await web.startCall({ agentId }));
      const bareLive = control().liveCall(space, bare.conversationId)!;
      expect(bareLive).toMatchObject({ memory: null, chat: null });
      expect(bareLive.team).toContainEqual({ name: "Scout", description: "Finds things on the web" });
      await web.endCall(bare.callId);
    } finally {
      memory.mockRestore();
    }
  });

  it("a call from a chat starts with that chat's summary and newest lines, shown to the talker after the team, with no model asked at the start", async () => {
    const chat = await m.composed.engine.threads.create(space, agentId, { title: "Porto" });
    const userId = (await getSpace(m.spaceId))!.ownerUserId;
    await m.composed.engine.sessions.post(space, chat.sessionId, { author: { kind: "owner", userId }, text: "Before the clear: Lisbon instead." });
    // `/clear` hides the line above; the new segment carries a summary, as a compaction leaves one.
    const segment = (await clearThread(space, chat.threadId))!;
    await updateSession(space, segment.id, { summary: "We are planning a trip to Porto next week." });
    const say = (author: { kind: AuthorKind; ref?: string }, text: string, more: { status?: MessageStatus; card?: unknown } = {}) =>
      appendMessage(space, { sessionId: segment.id, author, text, ...more });
    const owner = { kind: "owner" as const, ref: userId };
    const runOf = async (end: Parameters<typeof finishRun>[2] | null) => {
      const r = await createRun(space, { sessionId: segment.id, agentId, harness: "claude-code" });
      if (!r.ok) throw new Error(`run not created: ${r.reason}`);
      if (end) await finishRun(space, r.run.id, end);
      return r.run.id;
    };
    await say(owner, "Book the train to Porto.");
    await runOf({ status: "succeeded", report: { summary: "Booked, the 9:10 from Lisbon." } });
    await say(owner, "Try the hotel too.");
    await runOf({ status: "failed", errorMessage: "boom", report: { summary: "Error: the hotel site broke." } });
    await say(owner, "Queued for later.", { status: "queued" });
    await say(owner, "Never mind that.", { status: "cancelled" });
    await say({ kind: "agent", ref: agentId }, "", { card: { kind: "call", title: "An earlier call" } });
    await say({ kind: "automation", ref: "digest" }, "Morning digest: two invoices open.");
    await say(owner, "And a hotel near the river?");
    const going = await runOf(null);

    const asked = fastModel.calls.length;
    try {
      const call = started(await web.startCall({ agentId, threadId: chat.threadId }));
      const live = control().liveCall(space, call.conversationId)!;
      expect(live.chat).toEqual({
        summary: "We are planning a trip to Porto next week.",
        lines: [
          { who: "owner", text: "Book the train to Porto." },
          { who: "agent", text: "Booked, the 9:10 from Lisbon." },
          { who: "owner", text: "Try the hotel too." },
          { who: "other", text: "Morning digest: two invoices open." },
          { who: "owner", text: "And a hotel near the river?" },
        ],
      });
      // No request reached the fast model between the start and the first turn.
      expect(fastModel.calls.length).toBe(asked);

      fastModel.push({ text: "Sure." }, { text: "Still here." });
      const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId: call.conversationId }) });
      await talk.say("Where were we?");
      await talk.say("Go on.");
      const prompt = String(fastModel.calls[asked]!.messages[0]!.content);
      expect(fastModel.calls[asked + 1]!.messages[0]!.content).toBe(prompt);
      const at = (s: string) => prompt.indexOf(s);
      expect(at("# Your team")).toBeLessThan(at("# The chat you were called from"));
      const block = prompt.slice(at("# The chat you were called from"));
      expect(block).toContain("We are planning a trip to Porto next week.");
      expect(block).toMatch(/The last message, from the owner:\n<chat-[0-9a-f]{16}>\nAnd a hotel near the river\?\n<\/chat-/);
      expect(block).toContain("You: Booked, the 9:10 from Lisbon.");
      expect(block).toContain("Other: Morning digest: two invoices open.");
      for (const hidden of ["Lisbon instead", "the hotel site broke", "Queued for later", "Never mind that", "An earlier call"])
        expect(prompt).not.toContain(hidden);
      await web.endCall(call.callId);
    } finally {
      await finishRun(space, going, { status: "cancelled" });
    }
  });

  it("another member of the space can neither follow nor end someone else's call", async () => {
    const call = started(await web.startCall({ agentId }));
    const otherId = await createTestUser({ name: "Member", email: "member@test.invalid" });
    const authCtx = await m.composed.auth.$context;
    await authCtx.internalAdapter.linkAccount({
      userId: otherId,
      providerId: "credential",
      accountId: otherId,
      password: await authCtx.password.hash("correct horse battery"),
    });
    await addMember({ spaceId: m.spaceId, userId: otherId, role: "member" });
    const other = new Client(m.api);
    expect((await other.post("/api/auth/sign-in", { email: "member@test.invalid", password: "correct horse battery" })).status).toBe(200);
    other.space = m.spaceId;

    expect((await follow(m.api, m.spaceId, call.callId, other.cookie)).status).toBe(404);
    const end = await other.post(`/api/calls/${call.callId}/end`);
    expect(end.status).toBe(404);
    expect(errorBody.parse(end.json).error.message).toBe("That call was not found.");
    expect(control().liveCall(space, call.conversationId)).not.toBeNull();

    await web.endCall(call.callId);
    // Ended: still a 404 for the other member, and a 204 for the owner.
    expect((await other.post(`/api/calls/${call.callId}/end`)).status).toBe(404);
    await web.endCall(call.callId);
  });

  it(`refuses a call over the space's cap of ${MAX_LIVE_CALLS} live calls, and takes one again after a hang-up`, async () => {
    const calls = [];
    for (let i = 0; i < MAX_LIVE_CALLS; i++) calls.push(started(await web.startCall({ agentId })));
    const tokens = fake.tokens.length;
    // A refused start reads none of the talker's context, the chat's included.
    const chat = await m.composed.engine.threads.create(space, agentId, { title: "Over the cap" });
    const memory = vi.spyOn(m.composed.engine.memory, "index");
    try {
      expect((await refusedFor(web.startCall({ agentId, threadId: chat.threadId }), "too_many_calls")).message).toMatch(/Hang up/);
      expect(memory).not.toHaveBeenCalled();
    } finally {
      memory.mockRestore();
    }
    expect(fake.tokens.length).toBe(tokens);
    await web.endCall(calls[0]!.callId);
    calls.push(started(await web.startCall({ agentId })));
    for (const c of calls) await web.endCall(c.callId);
  });

  it("a start that fails part way leaves nothing behind: no live call, no open session, no place taken", async () => {
    fake.failNext("GET", "/v1/convai/conversation/token", 500);
    const upstream = await refusal(web.startCall({ agentId }));
    expect(upstream.status).toBe(502);
    expect(upstream.message).toBe("ElevenLabs could not start the call. Try again in a minute.");

    // A step after the session and the live call: the audit row.
    const write = vi.spyOn(m.composed.kernel.services.get(Audit), "write").mockRejectedValueOnce(new Error("disk full"));
    try {
      expect((await refusal(web.startCall({ agentId }))).status).toBe(500);
    } finally {
      write.mockRestore();
    }
    const conversationId = fake.tokens.at(-1)!.conversationId;
    expect(control().liveCall(space, conversationId)).toBeNull();
    const open = (await m.composed.engine.sessions.listCalls(space)).filter((s) => s.endedAt === null);
    expect(open).toEqual([]);
    // Both places are free.
    const calls = [started(await web.startCall({ agentId })), started(await web.startCall({ agentId }))];
    for (const c of calls) await web.endCall(c.callId);
  });

  it("the agent deleted: its ElevenLabs agent goes too", async () => {
    const gone = agentSchema.parse(await agents.createAgent({ name: "Gone", job: "Leaves" }));
    const t = await control().conversationToken(space, gone.id);
    expect(fake.agents.has(t.elevenAgentId)).toBe(true);
    expect((await m.c.call("DELETE", `/api/agents/${gone.id}`, undefined, { "x-space-id": m.spaceId })).status).toBeLessThan(300);
    await vi.waitFor(() => expect(fake.agents.has(t.elevenAgentId)).toBe(false));
  });
});

describe.skipIf(!reachable)("calls contract: work handed off from a call (fake harness, fake fast model)", () => {
  let fake: FakeElevenLabs;
  // After the hand-off, the fake fast model says what the talker's note hands it: the result.
  const fastModel = createFakeFastModel({
    reply(req) {
      const note = req.messages.findLast((msg) => msg.role === "system")?.content ?? "";
      const result = /<handoff-result-[0-9a-f]+>\n([^\n]+)/.exec(note)?.[1];
      return { text: result ? `It is back: ${result}` : "Still with you." };
    },
  });
  let m: Manage;
  let web: CallClient;
  let space: SpaceRef;
  let agentId = "";
  let voiceKey = "";

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    m = await startCallStack({ fake, fastModel });
    web = await m.web<CallClient>("api/calls.ts");
    const plugins = await m.web<PluginsClient>("api/plugins.ts");
    const agents = await m.web<AgentsClient>("api/agents.ts");
    space = spaceRefOf((await getSpace(m.spaceId))!);
    agentId = agentSchema.parse(await agents.createAgent({ name: "Caller", job: "Answers the phone", harness: "claude" })).id;
    voiceKey = await callsReady({ fake, plugins, apiKey: fake.addKey() });
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  it("a turn asks, a child run starts under the call as the owner on the agent's harness, and the next turn says its result", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const stream = await follow(m.api, m.spaceId, call.callId, m.c.cookie);
    const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId: call.conversationId }) });

    m.fake!.script(fakeScripts.reply("There are 4 open invoices."));
    fastModel.push(
      { toolCalls: [{ name: "ask_agent", arguments: { title: "Open invoices", brief: "Count the open invoices" } }] },
      { text: "I'm on it." },
    );
    const [turn] = await talk.say("Can you count the open invoices?");
    expect(turn).toMatchObject({ text: "I'm on it.", done: true });

    // The run: a child session of the call, started as the owner, on the agent's own harness.
    const child = await vi.waitFor(async () => {
      const read = (await m.composed.engine.sessions.getCall(space, call.callId))!;
      expect(read.children).toHaveLength(1);
      expect(read.children[0]!.run?.status).toBe("succeeded");
      return read.children[0]!;
    }, RUN_WAIT);
    expect(child.session).toMatchObject({
      parentSessionId: call.callId,
      rootSessionId: call.callId,
      agentId,
      harness: "claude",
      originKind: "owner",
      originRef: { kind: "owner", userId: expect.any(String) as unknown },
      title: "Open invoices",
    });
    expect(child.run).toMatchObject({ origin: "owner", harness: "claude" });
    expect(m.fake!.runs.at(-1)!.prompt).toContain("Count the open invoices");
    // Marked as the voice model's brief, with the owner's own words beside it (SF-4).
    expect(m.fake!.runs.at(-1)!.prompt).toContain("Handed off from a voice call.");
    expect(m.fake!.runs.at(-1)!.prompt).toContain("«Can you count the open invoices?»");

    // The page heard it start and finish.
    await vi.waitFor(
      () => expect(stream.events).toContainEqual({ type: "task", id: child.run!.id, state: "done", title: "Open invoices" }),
      RUN_WAIT,
    );
    expect(stream.events).toContainEqual({ type: "task", id: child.run!.id, state: "running", title: "Open invoices" });

    // The page's nudge: the next reply carries the run's result.
    const [next] = await talk.nudge();
    expect(next!.text).toBe("It is back: There are 4 open invoices.");
    // Told once: the turn after does not repeat it.
    const [after] = await talk.say("Thanks.");
    expect(after!.text).toBe("Still with you.");

    await web.endCall(call.callId);
    await stream.closed;
    // The write-up lists the work with its result, and the card names it with its child session.
    const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
    const written = d.messages.at(-1)!.text.split("\n");
    expect(written.slice(-2)).toEqual(["Work started in the call:", "- Open invoices: done. There are 4 open invoices."]);
    const main = await m.composed.engine.sessions.agentThread(space, agentId);
    const card = (await listSessionMessages(space, main.sessionId)).find(
      (msg) => (msg.card as { kind?: string } | null)?.kind === "call",
    )!.card;
    expect(card).toMatchObject({ tasks: [{ title: "Open invoices", state: "done", sessionId: child.session.id }] });
    const read = callDetailSchema.parse(await web.getCall(call.callId));
    expect(read.tasks).toEqual([{ sessionId: child.session.id, title: "Open invoices", state: "done" }]);
    expect(read.taskCount).toBe(1);
  });

  /** A call with one hand-off whose run keeps going until it is stopped; the run's id. */
  async function longHandOff(title: string) {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const stream = await follow(m.api, m.spaceId, call.callId, m.c.cookie);
    const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId: call.conversationId }) });
    m.fake!.script(fakeScripts.hang());
    fastModel.push({ toolCalls: [{ name: "ask_agent", arguments: { title, brief: `Do this: ${title}` } }] }, { text: "I'm on it." });
    await talk.say(`Please ${title}.`);
    const child = await vi.waitFor(async () => {
      const read = (await m.composed.engine.sessions.getCall(space, call.callId))!;
      expect(read.children[0]?.run?.status).toBe("running");
      return read.children[0]!;
    }, RUN_WAIT);
    await vi.waitFor(() => expect(m.fake!.runs.some((r) => r.runId === child.run!.id)).toBe(true), RUN_WAIT);
    return { call, stream, talk, child, runId: child.run!.id };
  }

  it("stop_work stops a hand-off still running: its run is cancelled, the page sees it stopped, a turn of silence stays silent", async () => {
    const { call, stream, talk, child, runId } = await longHandOff("Draft the newsletter");
    fastModel.push({ toolCalls: [{ name: "stop_work", arguments: {} }] }, { text: "Stopped it." });
    const [turn] = await talk.say("Never mind the newsletter.");
    expect(turn!.text).toBe("Stopped it.");
    expect(fastModel.calls.at(-1)!.messages.filter((msg) => msg.role === "tool").map((msg) => msg.content)).toEqual([
      'Stopped "Draft the newsletter", with any work it had passed on. Say in a few words that it is stopped.',
    ]);
    await vi.waitFor(
      async () => expect(await getRun(space, runId)).toMatchObject({ status: "cancelled", endReason: "user" }),
      RUN_WAIT,
    );
    await vi.waitFor(
      () => expect(stream.events).toContainEqual({ type: "task", id: runId, state: "stopped", title: "Draft the newsletter" }),
      RUN_WAIT,
    );
    // Never news: no "failed" or "done" for it, and a turn of silence asks the model nothing.
    expect(stream.events.filter((e) => e.type === "task" && (e.state === "failed" || e.state === "done"))).toEqual([]);
    const before = fastModel.calls.length;
    const [quiet] = await talk.say("...");
    expect(quiet!.text).toBe("");
    expect(fastModel.calls).toHaveLength(before);

    await web.endCall(call.callId);
    await stream.closed;
    const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
    expect(d.messages.at(-1)!.text.split("\n").at(-1)).toMatch(/^- Draft the newsletter: stopped before it finished\./);
    const read = callDetailSchema.parse(await web.getCall(call.callId));
    expect(read.tasks).toEqual([{ sessionId: child.session.id, title: "Draft the newsletter", state: "stopped" }]);
  });

  it("hanging up stops a hand-off still running; the write-up says it stopped when the call ended, not finished", async () => {
    const { call, stream, child, runId } = await longHandOff("Count the stock");
    await web.endCall(call.callId);
    await stream.closed;
    await vi.waitFor(
      async () => expect(await getRun(space, runId)).toMatchObject({ status: "cancelled", endReason: "parent" }),
      RUN_WAIT,
    );
    const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
    expect(d.messages.at(-1)!.text.split("\n").slice(-2)).toEqual([
      "Work started in the call:",
      expect.stringMatching(/^- Count the stock: stopped when the call ended, not finished\./) as unknown,
    ]);
    const main = await m.composed.engine.sessions.agentThread(space, agentId);
    const card = (await listSessionMessages(space, main.sessionId))
      .map((msg) => msg.card as CallCard | null)
      .find((c) => c?.kind === "call" && c.callSessionId === call.callId)!;
    expect(card.tasks).toEqual([{ title: "Count the stock", state: "stopped", sessionId: child.session.id }]);
  });
});

describe.skipIf(!reachable)("calls contract: a read tool on a call (fake ElevenLabs, fake fast model, fake web)", () => {
  let fake: FakeElevenLabs;
  const searched: string[] = [];
  const webFetch = (url: string | URL) => {
    searched.push(String(url));
    const body = { results: [{ title: "Espresso guide", url: "https://example.com/espresso", content: "Grind fine." }], usage: { credits: 1 } };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  };
  // After the search, the fake fast model says the first title the tool returned.
  const fastModel = createFakeFastModel({
    reply(req) {
      const last = req.messages.at(-1);
      const title = last?.role === "tool" ? /"title":"([^"]+)"/.exec(last.content)?.[1] : undefined;
      return { text: title ? `I found ${title}.` : "Still with you." };
    },
  });
  let m: Manage;
  let web: CallClient;
  let space: SpaceRef;
  let agentId = "";
  let voiceKey = "";

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    m = await startCallStack({ fake, fastModel, webFetch });
    web = await m.web<CallClient>("api/calls.ts");
    const plugins = await m.web<PluginsClient>("api/plugins.ts");
    const agents = await m.web<AgentsClient>("api/agents.ts");
    space = spaceRefOf((await getSpace(m.spaceId))!);
    agentId = agentSchema.parse(await agents.createAgent({ name: "Caller", job: "Answers the phone" })).id;
    voiceKey = await callsReady({ fake, plugins, apiKey: fake.addKey() });
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  it("a turn searches the web through the tool pipeline and says what it found, in the same turn", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const stream = await follow(m.api, m.spaceId, call.callId, m.c.cookie);
    const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId: call.conversationId }) });

    fastModel.push({ toolCalls: [{ id: "call_web", name: "search_web", arguments: { query: "espresso guide" } }] });
    const [turn] = await talk.say("Find me an espresso guide");
    expect(turn).toMatchObject({ text: "Let me look that up. I found Espresso guide.", done: true, functionCalls: [] });
    // Offered beside the talker's own tools, and run by Polvo, not handed back to ElevenLabs.
    expect(fastModel.calls.at(-2)!.tools!.map((t) => t.name)).toContain("search_web");
    expect(searched).toHaveLength(1);
    expect(searched[0]).toContain("tavily");
    expect(stream.events).toContainEqual({ type: "tool", callId: "call_web", name: "search_web" });

    // Audited as the agent's, from this call, for the owner on it.
    const rows = await listAudit(space, { action: "tool.search_web", limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorKind: "agent",
      actorRef: agentId,
      target: call.callId,
      detail: { ok: true, via: "call", callSessionId: call.callId },
    });

    await web.endCall(call.callId);
    await stream.closed;
  });
});

describe.skipIf(!reachable)("calls contract: the reaper ends a call the page left", () => {
  let fake: FakeElevenLabs;
  let m: Manage;
  let web: CallClient;
  let space: SpaceRef;
  let agentId = "";
  let voiceKey = "";

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    m = await startCallStack({ fake, fastModel: createFakeFastModel(), callReaper: { graceMs: 300, quietMs: 300, everyMs: 50 } });
    web = await m.web<CallClient>("api/calls.ts");
    const plugins = await m.web<PluginsClient>("api/plugins.ts");
    const agents = await m.web<AgentsClient>("api/agents.ts");
    space = spaceRefOf((await getSpace(m.spaceId))!);
    agentId = agentSchema.parse(await agents.createAgent({ name: "Caller", job: "Answers the phone" })).id;
    voiceKey = await callsReady({ fake, plugins, apiKey: fake.addKey() });
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  it("keeps a call the page follows, and ends it once the page is gone and ElevenLabs is quiet", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const stream = await follow(m.api, m.spaceId, call.callId, m.c.cookie);
    await new Promise((r) => setTimeout(r, 800));
    const control = m.composed.kernel.services.get(ElevenLabsControl);
    expect(control.liveCall(space, call.conversationId)).not.toBeNull();

    stream.close();
    await vi.waitFor(() => expect(control.liveCall(space, call.conversationId)).toBeNull(), { timeout: 5000 });
    await vi.waitFor(async () => {
      // Nobody spoke: the hang-up leaves nothing behind.
      expect(await m.composed.engine.sessions.getCall(space, call.callId)).toBeNull();
      expect((await listAudit(space, { action: "call.ended", limit: 10 })).at(-1)).toMatchObject({
        target: call.callId,
        actorKind: "system",
        detail: expect.objectContaining({ by: "abandoned" }) as unknown,
      });
    });
    // Hanging up afterwards (the page came back) is still fine for its owner.
    await web.endCall(call.callId);
  });

  it("a call whose page never opened its stream ends too", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const control = m.composed.kernel.services.get(ElevenLabsControl);
    await vi.waitFor(() => expect(control.liveCall(space, call.conversationId)).toBeNull(), { timeout: 5000 });
  });

  it("a call the reaper ends is written up once: the transcript in the call and in the agent's main chat", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId: call.conversationId }) });
    await talk.say("Remind me about the dentist");
    await vi.waitFor(async () => expect(await m.composed.engine.sessions.getCall(space, call.callId)).toBeTruthy());
    await vi.waitFor(async () => {
      const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
      expect(d.session.endedAt).not.toBeNull();
      expect(d.messages.at(-1)!.idempotencyKey).toBe(`call:${call.callId}:transcript`);
    }, { timeout: 5000 });
    const main = await m.composed.engine.sessions.agentThread(space, agentId);
    const cards = (await listSessionMessages(space, main.sessionId)).filter(
      (msg) => (msg.card as { kind?: string } | null)?.kind === "call",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text).toMatch(/^Call transcript: Voice call with Caller, /);
    expect(cards[0]!.text).toContain("Owner: Remind me about the dentist");
    // A hang-up afterwards writes nothing again.
    await web.endCall(call.callId);
    const again = (await listSessionMessages(space, main.sessionId)).filter(
      (msg) => (msg.card as { kind?: string } | null)?.kind === "call",
    );
    expect(again).toHaveLength(1);
  });
});

describe.skipIf(!reachable)("calls contract: the hang-up's write-up and the Calls list", () => {
  let fake: FakeElevenLabs;
  const fastModel = createFakeFastModel();
  let m: Manage;
  let web: CallClient;
  let agents: AgentsClient;
  let plugins: PluginsClient;
  let space: SpaceRef;
  let agentId = "";
  let voiceKey = "";

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    // The reaper looks often but ends only calls the plugin no longer has (switched off, agent deleted).
    m = await startCallStack({ fake, fastModel, callReaper: { graceMs: 600_000, quietMs: 600_000, everyMs: 50 } });
    web = await m.web<CallClient>("api/calls.ts");
    plugins = await m.web<PluginsClient>("api/plugins.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
    space = spaceRefOf((await getSpace(m.spaceId))!);
    agentId = agentSchema.parse(await agents.createAgent({ name: "Caller", job: "Answers the phone" })).id;
    voiceKey = await callsReady({ fake, plugins, apiKey: fake.addKey() });
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  const say = async (conversationId: string, words: string, reply: string) => {
    fastModel.push({ text: reply });
    const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId }) });
    await talk.say(words);
  };
  const cardsIn = async (sessionId: string) =>
    (await listSessionMessages(space, sessionId)).filter((msg) => (msg.card as { kind?: string } | null)?.kind === "call");
  const transcriptOf = async (threadId: string) =>
    z.object({ items: z.array(z.looseObject({ kind: z.string() })) }).parse(
      (await m.c.call("GET", `/api/threads/${threadId}/messages`, undefined, { "x-space-id": m.spaceId })).json,
    ).items;

  it("posts the transcript in the chat the call came from, once, with a call card; the call session ends with it", async () => {
    const chat = await m.composed.engine.threads.create(space, agentId, { title: "Trip" });
    const call = callStartSchema.parse(await web.startCall({ agentId, threadId: chat.threadId }));
    // The chat it came from is kept in the call session's origin: a restart's write-up reads it there.
    expect((await getSession(space, call.callId))!.originRef).toMatchObject({ userId: expect.any(String) as unknown, threadId: chat.threadId });
    await say(call.conversationId, "Book the train to Porto", "On it.");
    await vi.waitFor(async () => expect((await m.composed.engine.sessions.getCall(space, call.callId))!.messages).toHaveLength(2));
    await web.endCall(call.callId);

    const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
    expect(d.session.endedAt).not.toBeNull();
    const last = d.messages.at(-1)!;
    expect(last).toMatchObject({ authorKind: "agent", authorRef: agentId, idempotencyKey: `call:${call.callId}:transcript` });
    const lines = last.text.split("\n");
    expect(lines[0]).toMatch(/^Voice call with Caller, .+, \d+ s\.$/);
    expect(lines[1]).toMatch(/^\[0:\d{2}\] Owner: Book the train to Porto$/);
    expect(lines[2]).toMatch(/^\[0:\d{2}\] Caller: On it\.$/);
    expect(lines).toHaveLength(3);

    const cards = await cardsIn(chat.sessionId);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ authorKind: "agent", authorRef: agentId, text: `Call transcript: ${last.text}` });
    expect(cards[0]!.card).toEqual({
      kind: "call",
      callSessionId: call.callId,
      startedAt: d.session.createdAt.toISOString(),
      durationMs: expect.any(Number) as unknown,
      tasks: [],
      carried: false,
    });
    // Not in the agent's main chat.
    const main = await m.composed.engine.sessions.agentThread(space, agentId);
    expect(await cardsIn(main.sessionId)).toHaveLength(0);
    // The chat draws it as a call item.
    const item = (await transcriptOf(chat.threadId)).find((i) => i.kind === "call");
    expect(item).toMatchObject({ kind: "call", agentId, gone: false, card: { callSessionId: call.callId } });

    // A second hang-up writes nothing twice.
    await web.endCall(call.callId);
    expect(await cardsIn(chat.sessionId)).toHaveLength(1);
    expect((await m.composed.engine.sessions.getCall(space, call.callId))!.messages).toHaveLength(3);
  });

  it("a call nobody spoke in leaves nothing: its session is deleted, nothing is posted, and hanging up again is fine", async () => {
    const main = await m.composed.engine.sessions.agentThread(space, agentId);
    const before = (await cardsIn(main.sessionId)).length;
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    await web.endCall(call.callId);
    expect(await m.composed.engine.sessions.getCall(space, call.callId)).toBeNull();
    expect(await cardsIn(main.sessionId)).toHaveLength(before);
    await web.endCall(call.callId);
  });

  /** Lines of a call long enough to be summarised, written into its session as the talker does. */
  const sayLong = async (callId: string, n = 30) => {
    const userId = (await getSpace(m.spaceId))!.ownerUserId;
    for (let i = 0; i < n; i++)
      await m.composed.engine.sessions.post(space, callId, {
        author: i % 2 === 0 ? { kind: "owner", userId } : { kind: "agent", agentId },
        text: `Line ${i}: the train to Porto, the hotel near the river, and the invoices for March.`,
        idempotencyKey: `call:${callId}:test-line:${i}`,
      });
  };
  /** The host's FastModel replaced by `fm` (the summary's), until the returned undo. */
  const summariesBy = (fm: FakeFastModel) => {
    const services = m.composed.kernel.services;
    const real = services.maybe.bind(services);
    const spy = vi
      .spyOn(services, "maybe")
      .mockImplementation((key: Parameters<typeof real>[0]) => (key === FastModel ? fm : real(key)));
    return () => spy.mockRestore();
  };

  it("summarises a long call for its agent: on the call session and the card, asked once, as the agent", async () => {
    const summaries = createFakeFastModel({ turns: [{ text: "The owner asked to book the train to Porto and a hotel." }] });
    const undo = summariesBy(summaries);
    try {
      const chat = await m.composed.engine.threads.create(space, agentId, { title: "Porto" });
      const call = callStartSchema.parse(await web.startCall({ agentId, threadId: chat.threadId }));
      await sayLong(call.callId);
      await web.endCall(call.callId);

      expect(summaries.calls).toHaveLength(1);
      expect(summaries.calls[0]).toMatchObject({ agentId, model: DEFAULT_MODEL, reasoning: false, ref: `call:${call.callId}:summary` });
      expect(summaries.calls[0]!.messages[0]).toEqual({ role: "system", content: CALL_SUMMARY_PROMPT });
      expect((await getSession(space, call.callId))!.summary).toBe("The owner asked to book the train to Porto and a hotel.");
      const cards = await cardsIn(chat.sessionId);
      expect(cards).toHaveLength(1);
      expect(cards[0]!.card).toMatchObject({ kind: "call", callSessionId: call.callId, summary: "The owner asked to book the train to Porto and a hotel." });
      // The transcript is still stored whole: the chat message and the call session's last message.
      expect(cards[0]!.text).toContain("Line 29: the train to Porto");
      const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
      expect(d.messages.at(-1)!.text).toContain("Line 0: the train to Porto");
      // The chat draws it with its summary.
      const item = (await transcriptOf(chat.threadId)).find((i) => i.kind === "call");
      expect(item).toMatchObject({ card: { summary: "The owner asked to book the train to Porto and a hotel." } });

      await web.endCall(call.callId);
      expect(summaries.calls).toHaveLength(1);
    } finally {
      undo();
    }
  });

  it("no key for the fast model: the long call is written up all the same, without a summary", async () => {
    // The host's own FastModel: the stack has no OpenRouter key, so nothing is asked.
    const chat = await m.composed.engine.threads.create(space, agentId, { title: "No key" });
    const call = callStartSchema.parse(await web.startCall({ agentId, threadId: chat.threadId }));
    await sayLong(call.callId);
    await web.endCall(call.callId);
    expect((await getSession(space, call.callId))!.summary).toBeNull();
    const cards = await cardsIn(chat.sessionId);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.card).not.toHaveProperty("summary");
    expect((await m.composed.engine.sessions.getCall(space, call.callId))!.messages.at(-1)!.idempotencyKey).toBe(`call:${call.callId}:transcript`);
  });

  it("a short call is not summarised: the model is not asked", async () => {
    const summaries = createFakeFastModel();
    const undo = summariesBy(summaries);
    try {
      const call = callStartSchema.parse(await web.startCall({ agentId }));
      await say(call.conversationId, "Remember the dentist", "Will do.");
      await vi.waitFor(async () => expect((await m.composed.engine.sessions.getCall(space, call.callId))!.messages).toHaveLength(2));
      await web.endCall(call.callId);
      expect(summaries.calls).toHaveLength(0);
      expect((await getSession(space, call.callId))!.summary).toBeNull();
    } finally {
      undo();
    }
  });

  it("the start-up write-up summarises a call left without one, and keeps a summary already stored", async () => {
    const summaries = createFakeFastModel({ turns: [{ text: "Left behind: the owner wants the hotel." }] });
    const undo = summariesBy(summaries);
    try {
      const sessions = m.composed.engine.sessions;
      const userId = (await getSpace(m.spaceId))!.ownerUserId;
      // Cut off by a crash: lines said, never written up (the routes never held it).
      const left = (await sessions.createCall(space, { agentId, userId })).sessionId;
      await sayLong(left);
      // A write-up that stored its summary, then stopped before the card.
      const halfway = (await sessions.createCall(space, { agentId, userId })).sessionId;
      await sayLong(halfway);
      await updateSession(space, halfway, { summary: "Stored before the stop." });

      expect(await writeUpLeftCalls(m.composed.deps, space)).toBeGreaterThanOrEqual(2);
      expect(summaries.calls.map((c) => c.ref)).toEqual([`call:${left}:summary`]);
      expect((await getSession(space, left))!.summary).toBe("Left behind: the owner wants the hotel.");
      const main = await sessions.agentThread(space, agentId);
      const cardOf = async (callId: string) =>
        (await cardsIn(main.sessionId)).find((msg) => (msg.card as { callSessionId?: string }).callSessionId === callId)?.card;
      expect(await cardOf(left)).toMatchObject({ summary: "Left behind: the owner wants the hotel." });
      expect(await cardOf(halfway)).toMatchObject({ summary: "Stored before the stop." });

      // Again: nothing is written or asked twice.
      await writeUpLeftCalls(m.composed.deps, space);
      expect(summaries.calls).toHaveLength(1);
      expect((await cardsIn(main.sessionId)).filter((msg) => (msg.card as { callSessionId?: string }).callSessionId === left)).toHaveLength(1);
    } finally {
      undo();
    }
  });

  it("lists calls newest first, one agent's, a page at a time; reads one; deletes an ended one but not a live one", async () => {
    const a = callStartSchema.parse(await web.startCall({ agentId }));
    await say(a.conversationId, "First call", "Hello once.");
    await vi.waitFor(async () => expect((await m.composed.engine.sessions.getCall(space, a.callId))!.messages).toHaveLength(2));
    await web.endCall(a.callId);
    const b = callStartSchema.parse(await web.startCall({ agentId }));
    await say(b.conversationId, "Second call, still going", "Hello twice.");
    await vi.waitFor(async () => expect((await m.composed.engine.sessions.getCall(space, b.callId))!.messages).toHaveLength(2));

    const page1 = callListSchema.parse(await web.listCalls({ agentId, limit: 1 }));
    expect(page1.items.map((c) => c.id)).toEqual([b.callId]);
    expect(page1.items[0]).toMatchObject({ agentId, live: true, endedAt: null, durationMs: null, firstWords: "Second call, still going", taskCount: 0 });
    expect(page1.nextCursor).not.toBeNull();
    const page2 = callListSchema.parse(await web.listCalls({ agentId, limit: 1, before: page1.nextCursor! }));
    expect(page2.items.map((c) => c.id)).toEqual([a.callId]);
    expect(page2.items[0]).toMatchObject({ live: false, firstWords: "First call" });
    expect(page2.items[0]!.durationMs).toBeGreaterThanOrEqual(0);
    const all = callListSchema.parse(await web.listCalls({ agentId }));
    expect(all.items.map((c) => c.id).slice(0, 2)).toEqual([b.callId, a.callId]);
    const other = agentSchema.parse(await agents.createAgent({ name: "Other", job: "Nobody calls" }));
    expect(callListSchema.parse(await web.listCalls({ agentId: other.id })).items).toEqual([]);
    expect((await refusal(web.listCalls({ before: "not a date" }))).status).toBe(400);
    expect((await refusal(web.listCalls({ before: `${new Date().toISOString()}_not-an-id` }))).status).toBe(400);
    expect(page1.nextCursor).toBe(`${page1.items[0]!.startedAt}_${b.callId}`);

    const one = callDetailSchema.parse(await web.getCall(a.callId));
    expect(one.lines.map((l) => [l.speaker, l.text])).toEqual([
      ["owner", "First call"],
      ["agent", "Hello once."],
    ]);
    expect(one.tasks).toEqual([]);

    const live = await refusal(web.deleteCall(b.callId));
    expect(live.status).toBe(409);
    expect(live.details).toEqual({ reason: "live" });

    await web.deleteCall(a.callId);
    expect((await refusal(web.getCall(a.callId))).status).toBe(404);
    expect((await refusal(web.deleteCall(a.callId))).status).toBe(404);
    // Its card stays in the chat, marked as gone.
    const main = await m.composed.engine.sessions.agentThread(space, agentId);
    const item = (await transcriptOf(main.threadId)).find(
      (i) => i.kind === "call" && (i.card as { callSessionId?: string }).callSessionId === a.callId,
    );
    expect(item).toMatchObject({ gone: true });
    await web.endCall(b.callId);
  });

  it("the agent deleted mid-call: the transcript is still written into the call, and nothing goes to a chat", async () => {
    const gone = agentSchema.parse(await agents.createAgent({ name: "Leaver", job: "Leaves" }));
    const call = callStartSchema.parse(await web.startCall({ agentId: gone.id }));
    await say(call.conversationId, "Before you go", "Bye.");
    await vi.waitFor(async () => expect((await m.composed.engine.sessions.getCall(space, call.callId))!.messages).toHaveLength(2));
    expect((await m.c.call("DELETE", `/api/agents/${gone.id}`, undefined, { "x-space-id": m.spaceId })).status).toBeLessThan(300);
    await vi.waitFor(async () => {
      const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
      expect(d.session.endedAt).not.toBeNull();
      expect(d.messages.at(-1)!.idempotencyKey).toBe(`call:${call.callId}:transcript`);
    }, { timeout: 5000 });
    const audit = (await listAudit(space, { action: "call.ended", limit: 50 })).filter((a) => a.target === call.callId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ detail: expect.objectContaining({ by: "gone" }) as unknown });
  });

  it("the plugin switched off mid-call: the reaper writes it up once in the agent's main chat", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    await say(call.conversationId, "Switching off soon", "Fine.");
    await vi.waitFor(async () => expect((await m.composed.engine.sessions.getCall(space, call.callId))!.messages).toHaveLength(2));
    const main = await m.composed.engine.sessions.agentThread(space, agentId);
    const before = (await cardsIn(main.sessionId)).length;
    await plugins.updatePlugin("elevenlabs", { enabled: false });
    await vi.waitFor(async () => expect(await cardsIn(main.sessionId)).toHaveLength(before + 1), { timeout: 5000 });
    // The card is posted first; the transcript and the session's end follow it.
    await vi.waitFor(async () => {
      const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
      expect(d.session.endedAt).not.toBeNull();
      expect(d.messages.filter((msg) => msg.idempotencyKey === `call:${call.callId}:transcript`)).toHaveLength(1);
    }, { timeout: 5000 });
    expect(await cardsIn(main.sessionId)).toHaveLength(before + 1);
  });
});

describe.skipIf(!reachable)("calls contract: what is on the owner's screen (PUT /api/calls/:id/screen)", () => {
  let fake: FakeElevenLabs;
  const fastModel = createFakeFastModel();
  let m: Manage;
  let web: CallClient;
  let space: SpaceRef;
  let agentId = "";
  let voiceKey = "";
  const logLines: string[] = [];
  const control = () => m.composed.kernel.services.get(ElevenLabsControl);
  const SCREEN: CallScreen = {
    onCallScreen: false,
    page: { area: "chat", label: "Chat with Scout" },
    cards: [
      { id: "card-1", kind: "page", title: "Trip plan for Lisbon" },
      { id: "card-2", kind: "sources", title: "Espresso links" },
    ],
    focusedCardId: "card-2",
  };
  const put = (callId: string, body: unknown, c = m.c) =>
    c.call("PUT", `/api/calls/${callId}/screen`, body, { "x-space-id": m.spaceId });
  const screenNote = () =>
    fastModel.calls.at(-1)!.messages.findLast((msg) => msg.role === "system" && msg.content?.includes("What is on the owner's screen now"))
      ?.content ?? null;

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    const logs = new Writable({
      write(chunk: Buffer, _enc, done) {
        logLines.push(chunk.toString("utf8"));
        done();
      },
    });
    m = await startCallStack({ fake, fastModel, logDestination: logs });
    web = await m.web<CallClient>("api/calls.ts");
    const plugins = await m.web<PluginsClient>("api/plugins.ts");
    const agents = await m.web<AgentsClient>("api/agents.ts");
    space = spaceRefOf((await getSpace(m.spaceId))!);
    agentId = agentSchema.parse(await agents.createAgent({ name: "Caller", job: "Answers the phone" })).id;
    voiceKey = await callsReady({ fake, plugins, apiKey: fake.addKey() });
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  it("204: the next turn's prompt says where the owner is and what is on the call screen; nothing is logged or stored", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const talk = createFakeConversation({ send: overHttp({ url: m.voice!, key: voiceKey, conversationId: call.conversationId }) });
    fastModel.push({ text: "Hi." });
    await talk.say("Hi");
    expect(screenNote()).toBeNull();

    const res = await put(call.callId, SCREEN);
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    fastModel.push({ text: "That one is the links." });
    await talk.say("What is this one?");
    const note = screenNote()!;
    expect(note).toContain("The owner is elsewhere in the app (the chat area)");
    expect(note).toContain("Page: Chat with Scout");
    expect(note).toContain("Card 1 (a page): Trip plan for Lisbon");
    expect(note).toContain("Card 2 is in front.");

    // Back on the call screen with the screen cleared: the next report replaces it.
    expect((await put(call.callId, { ...SCREEN, onCallScreen: true, cards: [], focusedCardId: null })).status).toBe(204);
    fastModel.push({ text: "Sure." });
    await talk.say("And now?");
    expect(screenNote()).toContain("The owner is looking at the call screen.\nNothing is on the call screen.");

    await web.endCall(call.callId);
    // Gone at the hang-up: the call is not live, so a late report is a 404.
    expect((await put(call.callId, SCREEN)).status).toBe(404);
    expect(control().setScreen(space, call.conversationId, SCREEN)).toBe(false);
    const logged = logLines.join("");
    expect(logged).not.toContain("Trip plan for Lisbon");
    expect(logged).not.toContain("Chat with Scout");
    const d = (await m.composed.engine.sessions.getCall(space, call.callId))!;
    expect(JSON.stringify(d)).not.toContain("Trip plan for Lisbon");
  });

  it("401 without a session; 404 for a call that does not exist or that someone else placed", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    try {
      const signedOut = await fetch(new URL(`/api/calls/${call.callId}/screen`, m.api), {
        method: "PUT",
        headers: { "x-space-id": m.spaceId, "content-type": "application/json" },
        body: JSON.stringify(SCREEN),
      });
      expect(signedOut.status).toBe(401);

      const missing = await put("00000000-0000-4000-8000-000000000000", SCREEN);
      expect(missing.status).toBe(404);
      expect(errorBody.parse(missing.json).error.message).toBe("That call was not found.");

      const otherId = await createTestUser({ name: "Screen member", email: "screen-member@test.invalid" });
      const authCtx = await m.composed.auth.$context;
      await authCtx.internalAdapter.linkAccount({
        userId: otherId,
        providerId: "credential",
        accountId: otherId,
        password: await authCtx.password.hash("correct horse battery"),
      });
      await addMember({ spaceId: m.spaceId, userId: otherId, role: "member" });
      const other = new Client(m.api);
      expect((await other.post("/api/auth/sign-in", { email: "screen-member@test.invalid", password: "correct horse battery" })).status).toBe(200);
      const theirs = await put(call.callId, SCREEN, other);
      expect(theirs.status).toBe(404);
      expect(errorBody.parse(theirs.json).error.message).toBe("That call was not found.");
    } finally {
      await web.endCall(call.callId);
    }
  });

  it("400 for a report out of shape (an unknown area or kind, a field too many, too many cards, a title too long); 413 over the size cap", async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    try {
      const card = (n: number) => ({ id: `card-${n}`, kind: "page", title: `Card ${n}` });
      const bad: unknown[] = [
        { ...SCREEN, page: { area: "kitchen", label: "Kitchen" } },
        { ...SCREEN, cards: [{ id: "c", kind: "video", title: "Clip" }], focusedCardId: null },
        { ...SCREEN, contents: "the page's text" },
        { ...SCREEN, page: { ...SCREEN.page, html: "<p>hi</p>" } },
        { ...SCREEN, cards: Array.from({ length: MAX_CALL_SCREEN_CARDS + 1 }, (_, n) => card(n)) },
        { ...SCREEN, cards: [{ ...card(1), title: "x".repeat(121) }] },
        { ...SCREEN, page: { ...SCREEN.page, label: "x".repeat(81) } },
        { ...SCREEN, cards: [{ ...card(1), id: "x".repeat(65) }] },
        { ...SCREEN, focusedCardId: "" },
        { onCallScreen: true },
      ];
      for (const body of bad) {
        const res = await put(call.callId, body);
        expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
        expect(errorBody.parse(res.json).error.code).toBe("validation_error");
      }
      const tooBig = await put(call.callId, { ...SCREEN, padding: "x".repeat(MAX_CALL_SCREEN_BYTES) });
      expect(tooBig.status).toBe(413);
      // The largest report the schema takes is well inside the cap.
      const full: CallScreen = {
        onCallScreen: false,
        page: { area: "settings", label: "x".repeat(80) },
        cards: Array.from({ length: MAX_CALL_SCREEN_CARDS }, (_, n) => ({ id: `${n}`.padEnd(64, "i"), kind: "sources", title: "t".repeat(120) })),
        focusedCardId: "0".padEnd(64, "i"),
      };
      expect(JSON.stringify(full).length).toBeLessThan(MAX_CALL_SCREEN_BYTES);
      expect((await put(call.callId, full)).status).toBe(204);
    } finally {
      await web.endCall(call.callId);
    }
  });

  it(`429 after ${CALL_SCREEN_REPORTS_PER_MINUTE} reports in a minute from one call, with Retry-After; another call is not slowed`, async () => {
    const call = callStartSchema.parse(await web.startCall({ agentId }));
    const second = callStartSchema.parse(await web.startCall({ agentId }));
    try {
      for (let i = 0; i < CALL_SCREEN_REPORTS_PER_MINUTE; i++) expect((await put(call.callId, SCREEN)).status).toBe(204);
      const limited = await put(call.callId, SCREEN);
      expect(limited.status).toBe(429);
      expect(errorBody.parse(limited.json).error.code).toBe("rate_limited");
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await put(second.callId, SCREEN)).status).toBe(204);
    } finally {
      await web.endCall(call.callId);
      await web.endCall(second.callId);
    }
  });
});
