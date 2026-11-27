// `ElevenLabsControl`: the process-wide service the API's calls routes use for what only the plugin
// knows, provided in `load` as GitHub's `GitHubControl` is. It is also the kernel's `VoiceControl`
// (the voice route's side: `reached` and `respond`), so one object holds the live calls both use.
// Every method that takes a space throws `ElevenLabsError("off")` when the plugin is not on there.
//
// Live calls are kept in memory per space, by ElevenLabs conversation id: the calls route
// registers one when the owner starts a call and ends it on hang-up. The talker is not part of
// this ticket, so `respond` answers a live call with one fixed spoken line, in the Responses
// stream shape the talker will use; a conversation that is not live gets null (the route's 404).
import { serviceKey, type SpaceRef, type VoiceControlService, type VoiceReply } from "@polvo/kernel";

import { ensureAgent, removeAgent, type EnsuredAgent } from "./agents.js";
import { callsLock, callsOn, reachedLine } from "./check.js";
import type { ElevenLabsVoice } from "./client.js";
import { hasApiKey, scopeOf, withApi, type LiveCall, type PluginState } from "./scope.js";
import { DATA, readCheck, readKey, readReachedAt, readSecret } from "./store.js";

/** At most this many pages of voices (100 each) for the picker. */
export const VOICE_PAGES = 5;
/** `reached` is kept in memory at once and stored at most this often per space. */
export const REACHED_STORE_MS = 60_000;
/** What a live call hears until the talker answers (ticket 5). */
export const PLACEHOLDER_LINE = "Voice calls in Polvo are not ready yet. Please try again after the next update.";

/** What the calls routes and the plugin's page need to know, without asking ElevenLabs. */
export interface VoiceStatus {
  apiKeySaved: boolean;
  /** Set up done: a voice key and the ElevenLabs secret holding it. */
  setUp: boolean;
  /** `POLVO_VOICE_URL`, or null. */
  voiceUrl: string | null;
  lastCheck: { ok: boolean; at: string; problems: string[] } | null;
  fastModel: "found" | "missing" | "not_checked";
  /** ISO time ElevenLabs last reached the voice route, or null. */
  lastReachedAt: string | null;
  /** "ElevenLabs last reached Polvo at <time>." or "ElevenLabs has not reached Polvo yet." */
  reached: string;
  /** "Calls on" is switched on and its lock is open: the Call button may show. */
  callsOn: boolean;
  /** Why calls cannot be on now, or null. */
  callsLockedBecause: string | null;
}

export interface ElevenLabsControlService extends VoiceControlService {
  /** Creates or updates the agent's ElevenLabs agent (its voice: `agents.voice_id`, else the default). */
  ensureAgent(space: SpaceRef, agentId: string): Promise<EnsuredAgent>;
  /** Deletes the agent's ElevenLabs agent. False when it had none. */
  removeAgent(space: SpaceRef, agentId: string): Promise<boolean>;
  /** Makes sure the agent is current, then asks ElevenLabs for a WebRTC token for one conversation. */
  conversationToken(
    space: SpaceRef,
    agentId: string,
  ): Promise<{ token: string; conversationId: string; elevenAgentId: string }>;
  /** The account's voices, for the agent editor's picker. `truncated`: more than {@link VOICE_PAGES} pages. */
  voices(space: SpaceRef): Promise<{ items: ElevenLabsVoice[]; truncated: boolean }>;
  /** The text of a recording (ElevenLabs speech-to-text). */
  transcribe(space: SpaceRef, audio: Uint8Array, mime: string): Promise<{ text: string }>;
  status(space: SpaceRef): Promise<VoiceStatus>;
  /** A call is live: the voice route answers for its conversation id. A second register replaces it. */
  registerCall(space: SpaceRef, call: { conversationId: string; agentId: string; startedAt?: Date }): LiveCall;
  /** Hang-up: the voice route stops answering for it. False when it was not live. */
  endCall(space: SpaceRef, conversationId: string): boolean;
  liveCall(space: SpaceRef, conversationId: string): LiveCall | null;
}

export const ElevenLabsControl = serviceKey<ElevenLabsControlService>("elevenlabs-control");

/** One fixed line as a Responses stream (the shape the spike's talker sends ElevenLabs). */
export function placeholderReply(text: string, now: Date): VoiceReply {
  const id = `resp_${now.getTime().toString(36)}`;
  const item = { id: `msg_${now.getTime().toString(36)}`, type: "message", role: "assistant" };
  const part = { type: "output_text", text, annotations: [] };
  const response = (status: string, output: unknown[]) => ({ id, object: "response", status, model: "polvo-voice", output });
  const events: [string, Record<string, unknown>][] = [
    ["response.created", { response: response("in_progress", []) }],
    ["response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } }],
    ["response.content_part.added", { item_id: item.id, output_index: 0, content_index: 0, part: { ...part, text: "" } }],
    ["response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: text }],
    ["response.output_text.done", { item_id: item.id, output_index: 0, content_index: 0, text }],
    ["response.content_part.done", { item_id: item.id, output_index: 0, content_index: 0, part }],
    ["response.output_item.done", { output_index: 0, item: { ...item, status: "completed", content: [part] } }],
    ["response.completed", { response: response("completed", [{ ...item, status: "completed", content: [part] }]) }],
  ];
  const frames = events.map(
    ([type, data], i) => `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: i, ...data })}\n\n`,
  );
  return { contentType: "text/event-stream", body: [...frames, "data: [DONE]\n\n"].join("") };
}

export function createControl(state: PluginState, now: () => Date): ElevenLabsControlService {
  const callsIn = (spaceId: string) => {
    let m = state.calls.get(spaceId);
    if (!m) state.calls.set(spaceId, (m = new Map()));
    return m;
  };

  return {
    async reached(space, at) {
      const s = state.scopes.get(space.id);
      if (!s) return;
      const last = state.reached.get(space.id);
      const recent = last && at.getTime() - last.storedAt < REACHED_STORE_MS ? last.storedAt : null;
      state.reached.set(space.id, { at, storedAt: recent ?? at.getTime() });
      if (recent !== null) return;
      try {
        await s.ctx.data.set(DATA.reachedAt, at.toISOString());
      } catch (err) {
        s.ctx.log.warn({ err }, "elevenlabs: could not store when ElevenLabs last reached Polvo; kept in memory");
      }
    },
    respond(req) {
      if (!state.scopes.has(req.space.id)) return Promise.resolve(null);
      const live = state.calls.get(req.space.id)?.get(req.conversationId);
      return Promise.resolve(live ? placeholderReply(PLACEHOLDER_LINE, now()) : null);
    },
    // Async throughout, so a space where the plugin is off is a rejection, not a throw.
    async ensureAgent(space, agentId) {
      return await ensureAgent(state, scopeOf(state, space), agentId);
    },
    async removeAgent(space, agentId) {
      return await removeAgent(scopeOf(state, space), agentId);
    },
    async conversationToken(space, agentId) {
      const s = scopeOf(state, space);
      const agent = await ensureAgent(state, s, agentId);
      const t = await withApi(s, (api) => api.conversationToken(agent.elevenAgentId));
      return { ...t, elevenAgentId: agent.elevenAgentId };
    },
    async voices(space) {
      const s = scopeOf(state, space);
      return await withApi(s, async (api) => {
        const items: ElevenLabsVoice[] = [];
        let token: string | null = null;
        for (let page = 0; page < VOICE_PAGES; page++) {
          const r = await api.voices(token ? { pageToken: token } : {});
          items.push(...r.voices);
          token = r.nextPageToken;
          if (!token) break;
        }
        return { items, truncated: token !== null };
      });
    },
    async transcribe(space, audio, mime) {
      return await withApi(scopeOf(state, space), (api) => api.transcribe(audio, mime));
    },
    async status(space) {
      const s = scopeOf(state, space);
      const check = readCheck(s.ctx.data);
      const at = state.reached.get(space.id)?.at.toISOString() ?? null;
      return {
        apiKeySaved: await hasApiKey(s),
        setUp: Boolean(readKey(s.ctx.data) && readSecret(s.ctx.data)),
        voiceUrl: s.deps.env().voiceUrl,
        lastCheck: check ? { ok: check.ok, at: check.at, problems: [...check.problems] } : null,
        fastModel: await s.deps.fastModel(space),
        lastReachedAt: at ?? readReachedAt(s.ctx.data),
        reached: reachedLine(state, s),
        callsOn: callsOn(s),
        callsLockedBecause: callsLock(s)?.reason ?? null,
      };
    },
    registerCall(space, call) {
      scopeOf(state, space);
      const live: LiveCall = {
        conversationId: call.conversationId,
        agentId: call.agentId,
        startedAt: call.startedAt ?? now(),
      };
      callsIn(space.id).set(call.conversationId, live);
      return { ...live };
    },
    endCall(space, conversationId) {
      const m = state.calls.get(space.id);
      const had = m?.delete(conversationId) ?? false;
      if (m && m.size === 0) state.calls.delete(space.id);
      return had;
    },
    liveCall(space, conversationId) {
      const live = state.calls.get(space.id)?.get(conversationId);
      return live ? { ...live } : null;
    },
  };
}
