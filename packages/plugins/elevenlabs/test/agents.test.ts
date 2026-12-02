// One ElevenLabs agent per Polvo agent (voice calls plan §10): created once, sent again only when
// what it would be sent changed, deleted with the agent. And the exact config ElevenLabs gets.
import { afterEach, describe, expect, it, vi } from "vitest";

import { TURN_TIMEOUT_SECONDS, agentBody, fingerprintOf, isElevenLabsError, screenClientTools } from "../src/index.js";
import { FAKE_VOICE_URL } from "../src/testing/index.js";
import { setup, type Env } from "./support.js";

let env: Env;
afterEach(() => env.close());

const ready = async (o: Parameters<typeof setup>[0] = {}) => {
  env = await setup(o);
  expect(await env.action("setUp")).toMatchObject({ ok: true });
  return env.data().secret as { id: string };
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return isElevenLabsError(err) ? err.code : `not ours: ${String(err)}`;
  }
  return "no error";
};

describe("ensureAgent", () => {
  it("creates the agent once, with exactly this config", async () => {
    const secret = await ready();
    const made = await env.control.ensureAgent(env.host.space, "agent-1");
    expect(made).toMatchObject({ result: "created", voiceId: "voice_rachel" });

    const creates = env.fake.calls("POST", "/v1/convai/agents/create");
    expect(creates).toHaveLength(1);
    expect(creates[0]!.body).toEqual({
      name: "Polvo: Ori",
      conversation_config: {
        agent: {
          prompt: {
            prompt: "You are a voice for an agent in Polvo. Polvo writes every reply.",
            llm: "custom-llm",
            custom_llm: {
              url: `${FAKE_VOICE_URL}/v1`,
              model_id: "polvo-voice",
              api_type: "responses",
              api_key: { secret_id: secret.id },
              request_headers: { "X-Conversation-Id": { variable_name: "system__conversation_id" } },
            },
            backup_llm_config: { preference: "disabled" },
            cascade_timeout_seconds: 15,
            tools: screenClientTools(),
            built_in_tools: {
              skip_turn: { type: "system", name: "skip_turn", description: "", params: { system_tool_type: "skip_turn" } },
            },
          },
        },
        tts: { voice_id: "voice_rachel" },
        turn: { turn_timeout: 30, soft_timeout_config: { timeout_seconds: -1 } },
      },
      platform_settings: {
        auth: { enable_auth: true },
        overrides: {
          conversation_config_override: {
            agent: { first_message: false, language: false, prompt: { prompt: false, llm: false } },
            tts: { voice_id: false },
            conversation: { text_only: false },
          },
          custom_llm_extra_body: false,
          enable_conversation_initiation_client_data_from_webhook: false,
        },
      },
    });
    // The screen tools, as client tools the page runs: the talker hands them back to ElevenLabs.
    expect(screenClientTools().map((t) => [t.name, t.type, t.expects_response])).toEqual([
      ["show_page", "client", true],
      ["show_sources", "client", true],
      ["close_card", "client", true],
    ]);
    expect(env.fake.agents.has(made.elevenAgentId)).toBe(true);
    expect(env.data().agents).toMatchObject({ "agent-1": { elevenAgentId: made.elevenAgentId, voiceId: "voice_rachel" } });

    // Nothing changed: nothing is sent.
    expect(await env.control.ensureAgent(env.host.space, "agent-1")).toEqual({ ...made, result: "unchanged" });
    expect(env.fake.calls("PATCH", "/v1/convai/agents")).toHaveLength(0);
    expect(env.fake.calls("POST", "/v1/convai/agents/create")).toHaveLength(1);
  });

  it("an agent made before the silence settings has another fingerprint, so its next call updates it", () => {
    const body = agentBody({ name: "Polvo: Ori", voiceUrl: FAKE_VOICE_URL, secretId: "secret-1", voiceId: "voice_rachel" });
    const before = structuredClone(body) as {
      conversation_config: { agent: { prompt: Record<string, unknown> }; turn: Record<string, unknown> };
    };
    delete before.conversation_config.agent.prompt.built_in_tools;
    delete before.conversation_config.turn.turn_timeout;
    expect(fingerprintOf(before)).not.toBe(fingerprintOf(body));
    // ElevenLabs asks for a turn after 30 s of silence at most (its range is 1 to 30).
    expect(TURN_TIMEOUT_SECONDS).toBe(30);
  });

  it("every agent is the same except its voice and name", async () => {
    await ready();
    const one = await env.control.ensureAgent(env.host.space, "agent-1");
    const two = await env.control.ensureAgent(env.host.space, "agent-2");
    expect(two).toMatchObject({ result: "created", voiceId: "voice_adam" });
    const strip = (id: string) => {
      const a = structuredClone(env.fake.agents.get(id)!) as { name?: string; conversation_config: { tts: unknown } };
      delete a.name;
      a.conversation_config.tts = null;
      return a;
    };
    expect(strip(two.elevenAgentId)).toEqual(strip(one.elevenAgentId));
  });

  it("updates the agent when its voice or the default voice changes", async () => {
    await ready();
    const made = await env.control.ensureAgent(env.host.space, "agent-1");

    env.agents.set("agent-1", { id: "agent-1", name: "Ori", voiceId: "voice_adam" });
    expect(await env.control.ensureAgent(env.host.space, "agent-1")).toEqual({
      elevenAgentId: made.elevenAgentId,
      voiceId: "voice_adam",
      result: "updated",
    });
    const patches = env.fake.calls("PATCH", `/v1/convai/agents/${made.elevenAgentId}`);
    expect(patches).toHaveLength(1);
    expect(patches[0]!.body).toMatchObject({ conversation_config: { tts: { voice_id: "voice_adam" } } });

    // Back to the default, and then a new default.
    env.agents.set("agent-1", { id: "agent-1", name: "Ori", voiceId: null });
    await env.host.kernel.reconfigure(env.host.space.id, "elevenlabs", { defaultVoice: "voice_new" });
    expect(await env.control.ensureAgent(env.host.space, "agent-1")).toMatchObject({ result: "updated", voiceId: "voice_new" });
    expect(env.fake.calls("POST", "/v1/convai/agents/create")).toHaveLength(1);
  });

  it("makes the agent again when ElevenLabs lost it", async () => {
    await ready();
    const made = await env.control.ensureAgent(env.host.space, "agent-1");
    env.fake.agents.delete(made.elevenAgentId);
    env.agents.set("agent-1", { id: "agent-1", name: "Ori", voiceId: "voice_adam" });
    const again = await env.control.ensureAgent(env.host.space, "agent-1");
    expect(again.result).toBe("created");
    expect(again.elevenAgentId).not.toBe(made.elevenAgentId);
    expect(env.data().agents).toMatchObject({ "agent-1": { elevenAgentId: again.elevenAgentId } });
  });

  it("two calls at once make one agent", async () => {
    await ready();
    const [a, b] = await Promise.all([
      env.control.ensureAgent(env.host.space, "agent-1"),
      env.control.ensureAgent(env.host.space, "agent-1"),
    ]);
    expect(a).toEqual(b);
    expect(env.fake.calls("POST", "/v1/convai/agents/create")).toHaveLength(1);
  });

  it("refuses, with a code to branch on, what it cannot do", async () => {
    await ready({ config: { defaultVoice: "" } });
    expect(await codeOf(env.control.ensureAgent(env.host.space, "agent-1"))).toBe("no_voice");
    expect(await codeOf(env.control.ensureAgent(env.host.space, "nobody"))).toBe("unknown_agent");
    expect(env.fake.calls("POST", "/v1/convai/agents/create")).toHaveLength(0);
    const other = await env.host.openSpace();
    expect(await codeOf(env.control.ensureAgent(other, "agent-2"))).toBe("not_set_up");
    await env.host.kernel.disable(other.id, "elevenlabs");
    expect(await codeOf(env.control.ensureAgent(other, "agent-2"))).toBe("off");
  });

  it("needs the voice address", async () => {
    await ready({ over: { voiceUrl: null } });
    expect(await codeOf(env.control.ensureAgent(env.host.space, "agent-2"))).toBe("no_voice_url");
  });
});

describe("removeAgent", () => {
  it("deletes the ElevenLabs agent and forgets it", async () => {
    await ready();
    const made = await env.control.ensureAgent(env.host.space, "agent-1");
    const kept = await env.control.ensureAgent(env.host.space, "agent-2");
    expect(await env.control.removeAgent(env.host.space, "agent-1")).toBe(true);
    expect(env.fake.calls("DELETE", `/v1/convai/agents/${made.elevenAgentId}`)).toHaveLength(1);
    expect(env.fake.agents.has(made.elevenAgentId)).toBe(false);
    expect(Object.keys(env.data().agents as object)).toEqual(["agent-2"]);
    expect(env.fake.agents.has(kept.elevenAgentId)).toBe(true);
    expect(await env.control.removeAgent(env.host.space, "agent-1")).toBe(false);
  });

  it("counts an agent ElevenLabs no longer has as deleted, and keeps one it failed to delete", async () => {
    await ready();
    const one = await env.control.ensureAgent(env.host.space, "agent-1");
    await env.control.ensureAgent(env.host.space, "agent-2");
    env.fake.agents.delete(one.elevenAgentId);
    expect(await env.control.removeAgent(env.host.space, "agent-1")).toBe(true);

    env.fake.failNext("DELETE", "/v1/convai/agents", 500);
    expect(await codeOf(env.control.removeAgent(env.host.space, "agent-2"))).toBe("upstream");
    expect(Object.keys(env.data().agents as object)).toEqual(["agent-2"]);
  });

  it("runs when the host says a Polvo agent was deleted, and only where the plugin is on", async () => {
    await ready();
    const made = await env.control.ensureAgent(env.host.space, "agent-1");
    env.host.kernel.events.emit("agent.deleted", { spaceId: env.host.space.id, agentId: "agent-1" });
    // The record is forgotten after ElevenLabs answers the delete: wait for both.
    await vi.waitFor(() => {
      expect(env.fake.agents.has(made.elevenAgentId)).toBe(false);
      expect(Object.keys(env.data().agents ?? {})).toEqual([]);
    });

    const other = await env.host.openSpace();
    await env.host.kernel.disable(other.id, "elevenlabs");
    const before = env.fake.calls("DELETE", "/v1/convai/agents").length;
    env.host.kernel.events.emit("agent.deleted", { spaceId: other.id, agentId: "agent-2" });
    await new Promise((r) => setTimeout(r, 10));
    expect(env.fake.calls("DELETE", "/v1/convai/agents")).toHaveLength(before);
  });
});
