// The calls contract (`modules/calls/calls.routes.ts`, issue #64), live: the composed server with
// the real Voice calls plugin pointed at the fake ElevenLabs (`@polvo/plugin-elevenlabs/testing`,
// through POLVO_ELEVENLABS_API_BASE), driven by the web app's own client (`apps/web/src/api/calls.ts`,
// and `plugins.ts` and `agents.ts` to switch the plugin, save its key and change an agent's voice).
// Every answer is parsed with the shared schemas. No test reaches ElevenLabs.
//
// An agent's voice reaches its ElevenLabs agent lazily: the agents route knows nothing of the
// plugin, and the plugin's `ensureAgent` runs before every conversation token, sending the agent
// again when its voice (or the default voice) changed. The last tests prove that path.
import { Writable } from "node:stream";

import { getSpace } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { createFakeElevenLabs, type FakeElevenLabs } from "@polvo/plugin-elevenlabs/testing";
import { agentSchema, callVoicesSchema, dictationRefusalSchema } from "@polvo/shared";
import type { AgentCreateInput, AgentPatch, PluginActionResult, PluginPatchInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { ElevenLabsControl } from "../../src/plugins/registry.js";
import { spaceRefOf } from "../../src/spaces.js";
import { SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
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
