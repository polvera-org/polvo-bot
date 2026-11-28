// One ElevenLabs agent per Polvo agent (voice calls plan §10). Every one is the same except its
// voice (and its name, for the ElevenLabs dashboard): Polvo's voice route as its custom LLM, the
// conversation id in a header, sign-in required, no backup model, no spoken filler, no overrides
// (§4, §6). The real prompt is built by the talker for each call; ElevenLabs holds one fixed line.
// The screen tools are set on it as client tools: the talker hands them back to ElevenLabs, which
// runs them in the page (`src/talker/tools.ts`). ElevenLabs' `skip_turn` system tool is on too, so
// the talker can answer a turn of silence with silence (`src/talker/silence.ts`).
//
// `ensureAgent` creates the agent the first time and sends it again only when what it would send
// changed (its fingerprint): a new voice, a new voice address, a new secret. The map from Polvo
// agent id to ElevenLabs agent id is the `agents` entry of `ctx.data`.
import { sha256Hex } from "@polvo/base/node";

import type { AgentBody } from "./client.js";
import { ElevenLabsError, upstreamStatus } from "./errors.js";
import { voiceOf, withApi, type PluginState, type Scope } from "./scope.js";
import { readAgents, readSecret, writeAgent } from "./store.js";
import { SKIP_TURN, screenClientTools } from "./talker/tools.js";

/** The prompt ElevenLabs holds. Never used: Polvo's route answers every turn with its own. */
export const AGENT_PROMPT = "You are a voice for an agent in Polvo. Polvo writes every reply.";
/** The model id ElevenLabs sends to the custom LLM. The route does not read it. */
export const CUSTOM_LLM_MODEL = "polvo-voice";
/** ElevenLabs drops and retries a turn whose first words take longer (its maximum). */
export const CASCADE_TIMEOUT_SECONDS = 15;
/**
 * Seconds of silence before ElevenLabs asks for a turn anyway, with `...` as the owner's words
 * (`turn.turn_timeout`: 1 to 30, default 7, cannot be switched off). Its maximum: an owner who asked
 * for quiet is asked as rarely as ElevenLabs allows, and the talker answers such a turn with silence
 * unless there is news.
 */
export const TURN_TIMEOUT_SECONDS = 30;

/** ElevenLabs' `skip_turn` system tool, in the shape its docs give for the agent's prompt config. */
export const SKIP_TURN_TOOL = {
  type: "system",
  name: SKIP_TURN,
  description: "",
  params: { system_tool_type: SKIP_TURN },
};

/** The whole agent as ElevenLabs is sent it, on create and on every update. */
export function agentBody(o: { name: string; voiceUrl: string; secretId: string; voiceId: string }): AgentBody {
  return {
    name: o.name,
    conversation_config: {
      agent: {
        prompt: {
          prompt: AGENT_PROMPT,
          llm: "custom-llm",
          custom_llm: {
            // The base: ElevenLabs adds `/responses` itself (api_type "responses").
            url: `${o.voiceUrl}/v1`,
            model_id: CUSTOM_LLM_MODEL,
            api_type: "responses",
            api_key: { secret_id: o.secretId },
            request_headers: { "X-Conversation-Id": { variable_name: "system__conversation_id" } },
          },
          backup_llm_config: { preference: "disabled" },
          cascade_timeout_seconds: CASCADE_TIMEOUT_SECONDS,
          tools: screenClientTools(),
          built_in_tools: { [SKIP_TURN]: SKIP_TURN_TOOL },
        },
      },
      tts: { voice_id: o.voiceId },
      turn: { turn_timeout: TURN_TIMEOUT_SECONDS, soft_timeout_config: { timeout_seconds: -1 } },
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
  };
}

/** The ElevenLabs agent's name: Polvo's, so the owner can tell them apart on ElevenLabs. */
export const agentNameOf = (name: string) => `Polvo: ${name}`.slice(0, 100);

export const fingerprintOf = (body: AgentBody) => sha256Hex(JSON.stringify(body));

export interface EnsuredAgent {
  /** The ElevenLabs agent id. */
  elevenAgentId: string;
  /** The voice it was sent with. */
  voiceId: string;
  result: "created" | "updated" | "unchanged";
}

async function ensure(s: Scope, agentId: string): Promise<EnsuredAgent> {
  const voiceUrl = s.deps.env().voiceUrl;
  if (!voiceUrl)
    throw new ElevenLabsError("no_voice_url", "The voice address is not set. Set POLVO_VOICE_URL and restart Polvo.");
  const secret = readSecret(s.ctx.data);
  if (!secret) throw new ElevenLabsError("not_set_up", "Voice calls are not set up yet. Press Set up in the plugin's settings.");
  const agent = await s.deps.agentOf(s.space, agentId);
  if (!agent) throw new ElevenLabsError("unknown_agent", "That agent does not exist.");
  const voiceId = voiceOf(s, agent);
  if (!voiceId)
    throw new ElevenLabsError("no_voice", "No voice is chosen. Pick one for the agent, or set a default voice in the plugin's settings.");

  const body = agentBody({ name: agentNameOf(agent.name), voiceUrl, secretId: secret.id, voiceId });
  const fingerprint = fingerprintOf(body);
  const known = readAgents(s.ctx.data)[agentId];
  if (known?.fingerprint === fingerprint) return { elevenAgentId: known.elevenAgentId, voiceId, result: "unchanged" };

  const sent = await withApi(s, async (api): Promise<Omit<EnsuredAgent, "voiceId">> => {
    if (known) {
      try {
        await api.updateAgent(known.elevenAgentId, body);
        return { elevenAgentId: known.elevenAgentId, result: "updated" };
      } catch (err) {
        // Deleted on ElevenLabs' side: make it again.
        if (upstreamStatus(err) !== 404) throw err;
        s.ctx.log.warn({ err, agentId }, "elevenlabs: the agent is gone on ElevenLabs; making it again");
      }
    }
    const made = await api.createAgent(body);
    return { elevenAgentId: made.agentId, result: "created" };
  });
  await writeAgent(s.ctx.data, agentId, {
    elevenAgentId: sent.elevenAgentId,
    fingerprint,
    voiceId,
    at: s.deps.now().toISOString(),
  });
  return { ...sent, voiceId };
}

/** Makes sure the agent's ElevenLabs agent exists and is current. Two calls at once share one. */
export function ensureAgent(state: PluginState, s: Scope, agentId: string): Promise<EnsuredAgent> {
  const k = `${s.space.id}\n${agentId}`;
  const running = state.inflight.get(k) as Promise<EnsuredAgent> | undefined;
  if (running) return running;
  const p = ensure(s, agentId).finally(() => {
    if (state.inflight.get(k) === p) state.inflight.delete(k);
  });
  state.inflight.set(k, p);
  return p;
}

/**
 * Deletes the agent's ElevenLabs agent and forgets it. False when it never had one. One that
 * ElevenLabs no longer has counts as deleted. The plugin calls it on the kernel's `agent.deleted`
 * event; `ElevenLabsControl.removeAgent` reaches it too.
 */
export async function removeAgent(s: Scope, agentId: string): Promise<boolean> {
  const known = readAgents(s.ctx.data)[agentId];
  if (!known) return false;
  await withApi(s, async (api) => {
    try {
      await api.deleteAgent(known.elevenAgentId);
    } catch (err) {
      if (upstreamStatus(err) !== 404) throw err;
      // ignore: already gone on ElevenLabs' side, which is what was asked
    }
  });
  await writeAgent(s.ctx.data, agentId, null);
  return true;
}
