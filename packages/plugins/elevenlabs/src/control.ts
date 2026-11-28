// `ElevenLabsControl`: the process-wide service the API's calls routes use for what only the plugin
// knows, provided in `load` as GitHub's `GitHubControl` is. It is also the kernel's `VoiceControl`
// (the voice route's side: `reached` and `respond`), so one object holds the live calls both use.
// Every method that takes a space throws `ElevenLabsError("off")` when the plugin is not on there.
//
// Live calls are kept in memory per space, by ElevenLabs conversation id: the calls route
// registers one when the owner starts a call and ends it on hang-up. `respond` hands a live call's
// request to the talker (`src/talker/`), found by the request's conversation id (the header, never
// the body); a conversation that is not live gets null (the route's 404). The call screen follows
// the call through `events`, hand-offs report back through `reportTask`, and the web app says
// what is on the owner's screen through `setScreen` (kept in memory, gone when the call ends). At
// the hang-up the routes `hangUp`: the call's transcript is then all stored, for them to post
// (plan §7). However a call ends, the work it handed off that is still running is stopped
// (`stopCallWork`), and `hangUp` says which, for the write-up.
import { serviceKey, type SpaceRef, type VoiceControlService } from "@polvo/kernel";
import type { CallEvent, CallScreen, CallTaskState } from "@polvo/shared";

import { ensureAgent, removeAgent, type EnsuredAgent } from "./agents.js";
import { callsLock, callsOn, reachedLine } from "./check.js";
import type { ElevenLabsVoice } from "./client.js";
import { ElevenLabsError } from "./errors.js";
import {
  agentKeyReady,
  fastModelStatus,
  hasApiKey,
  scopeOf,
  withApi,
  type CallContext,
  type LiveCall,
  type PluginState,
} from "./scope.js";
import { stopCallWork } from "./hand-off.js";
import { DATA, readCheck, readKey, readReachedAt, readSecret } from "./store.js";
import { settleTranscript } from "./talker/call.js";
import {
  answerTurn,
  createCallState,
  endCallState,
  listen,
  readToolsOf,
  reportScreen,
  reportTask,
  type CallState,
} from "./talker/index.js";

/** At most this many pages of voices (100 each) for the picker. */
export const VOICE_PAGES = 5;
/** `reached` is kept in memory at once and stored at most this often per space. */
export const REACHED_STORE_MS = 60_000;

/** What the calls routes and the plugin's page need to know, without asking ElevenLabs. */
export interface VoiceStatus {
  apiKeySaved: boolean;
  /** Set up done: a voice key and the ElevenLabs secret holding it. */
  setUp: boolean;
  /** `POLVO_VOICE_URL`, or null. */
  voiceUrl: string | null;
  lastCheck: { ok: boolean; at: string; problems: string[] } | null;
  fastModel: "found" | "some_agents" | "missing" | "not_checked";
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
  /**
   * Makes sure the agent is current, then asks ElevenLabs for a WebRTC token for one conversation.
   * Refuses first (`no_fast_model_key`, the fast model's own words) when no key this agent may use
   * is found, so a call that could not answer is not started.
   */
  conversationToken(
    space: SpaceRef,
    agentId: string,
  ): Promise<{ token: string; conversationId: string; elevenAgentId: string }>;
  /** The account's voices, for the agent editor's picker. `truncated`: more than {@link VOICE_PAGES} pages. */
  voices(space: SpaceRef): Promise<{ items: ElevenLabsVoice[]; truncated: boolean }>;
  /** The text of a recording (ElevenLabs speech-to-text). */
  transcribe(space: SpaceRef, audio: Uint8Array, mime: string): Promise<{ text: string }>;
  status(space: SpaceRef): Promise<VoiceStatus>;
  /**
   * A call is live: the voice route answers for its conversation id. A second register replaces it
   * (the first ends). `chatSummary`: a summary of the chat the call starts from, for the prompt;
   * `memory`, `team` and `recentChat` (`CallContext`) are for the prompt too.
   * With `sessionId` and `userId` the talker writes each finished line into that call session
   * (`src/talker/transcript.ts`): the owner's as ElevenLabs hands them over, the agent's as spoken.
   */
  registerCall(
    space: SpaceRef,
    call: CallContext & {
      conversationId: string;
      agentId: string;
      startedAt?: Date;
      chatSummary?: string;
      /** With `userId`: the transcript is written into this call session as the call runs. */
      sessionId?: string;
      userId?: string;
    },
  ): LiveCall;
  /** Hang-up: the voice route stops answering for it, and its event streams end. False when it was not live. */
  endCall(space: SpaceRef, conversationId: string): boolean;
  /**
   * The hang-up's side (voice calls plan §7): ends the call if it is still live, then waits until
   * its transcript is all written to the call session (the turn in flight has stopped and its
   * queued lines are stored) and closes it to later lines, and until the work it handed off that
   * was still running has stopped (at most `STOP_AT_END_MS`; a stop that fails is logged). Also
   * settles a call the plugin ended by itself (switched off in the space, the agent deleted). Once
   * per call it answers the child sessions of the work the call's end stopped (`stopped`); null
   * when the call is unknown or was settled already. Works where the plugin is off.
   */
  hangUp(space: SpaceRef, conversationId: string): Promise<HungUp | null>;
  liveCall(space: SpaceRef, conversationId: string): LiveCall | null;
  /**
   * What the talker does on a live call, for the call screen, from now until the call ends (its
   * last event is `ended`). Null when the call is not live. Stop reading to unsubscribe.
   */
  events(space: SpaceRef, conversationId: string): AsyncIterable<CallEvent> | null;
  /**
   * Work handed off from the call (`ask_agent`) started, finished or failed. A finished result is
   * told to the owner in the next reply that completes. False when the call is not live.
   */
  reportTask(
    space: SpaceRef,
    conversationId: string,
    task: { id: string; title: string; state: CallTaskState; result?: string },
  ): boolean;
  /**
   * What the owner's screen shows now, as the web app reports it (`PUT /api/calls/:id/screen`):
   * the next turn's prompt says it. It replaces the last report, lives in the call's memory only
   * and is gone when the call ends. False when the call is not live.
   */
  setScreen(space: SpaceRef, conversationId: string, screen: CallScreen): boolean;
}

/** What a hang-up settled: the child sessions of the work the call's end asked to stop. */
export interface HungUp {
  stopped: string[];
}

export const ElevenLabsControl = serviceKey<ElevenLabsControlService>("elevenlabs-control");

/** How long an ended call waits for the hang-up to settle it before it is forgotten. */
export const ENDED_KEPT_MS = 10 * 60_000;

/**
 * The call is over: its turn stops, its streams hear `ended`, the work it handed off that is still
 * running is asked to stop, and it is kept for the hang-up (`hangUp`) to settle its transcript.
 * The caller takes it out of the live calls.
 */
export function retireCall(state: PluginState, spaceId: string, call: CallState, at = Date.now()): void {
  endCallState(call);
  const stopping = stopCallWork(state, call);
  let ended = state.ended.get(spaceId);
  if (!ended) state.ended.set(spaceId, (ended = new Map()));
  for (const [id, e] of ended) if (at - e.at > ENDED_KEPT_MS) ended.delete(id);
  ended.set(call.live.conversationId, { call, at, stopping });
}

export function createControl(state: PluginState, now: () => Date): ElevenLabsControlService {
  const callsIn = (spaceId: string) => {
    let m = state.calls.get(spaceId);
    if (!m) state.calls.set(spaceId, (m = new Map()));
    return m;
  };
  const callOf = (space: SpaceRef, conversationId: string): CallState | null =>
    state.calls.get(space.id)?.get(conversationId) ?? null;
  /** Ends a live call (kept for `hangUp`); false when it was not live. */
  const endLive = (space: SpaceRef, conversationId: string): boolean => {
    const m = state.calls.get(space.id);
    const call = m?.get(conversationId);
    if (!m || !call) return false;
    m.delete(conversationId);
    if (m.size === 0) state.calls.delete(space.id);
    retireCall(state, space.id, call, now().getTime());
    return true;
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
      const s = state.scopes.get(req.space.id);
      const call = callOf(req.space, req.conversationId);
      if (!s || !call) return Promise.resolve(null);
      call.live.lastTurnAt = now();
      return Promise.resolve(
        answerTurn({ s, call, handOff: s.deps.handOff, stopWork: s.deps.stopWork, body: req.body, signal: req.signal }),
      );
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
      const key = await agentKeyReady(s, agentId);
      if (!key.ok) throw new ElevenLabsError("no_fast_model_key", key.message);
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
        fastModel: await fastModelStatus(s),
        lastReachedAt: at ?? readReachedAt(s.ctx.data),
        reached: reachedLine(state, s),
        callsOn: callsOn(s),
        callsLockedBecause: callsLock(s)?.reason ?? null,
      };
    },
    registerCall(space, call) {
      const s = scopeOf(state, space);
      const live: LiveCall = {
        conversationId: call.conversationId,
        agentId: call.agentId,
        startedAt: call.startedAt ?? now(),
        chatSummary: call.chatSummary ?? "",
        memory: call.memory ?? null,
        team: call.team ?? [],
        recentChat: call.recentChat ?? [],
        sessionId: call.sessionId && call.userId ? call.sessionId : null,
        userId: call.sessionId && call.userId ? call.userId : null,
        lastTurnAt: null,
      };
      const calls = callsIn(space.id);
      const before = calls.get(call.conversationId);
      if (before) endCallState(before);
      const created = createCallState(space, live);
      calls.set(call.conversationId, created);
      // The agent's read tools are fixed for the call: resolved now, before the first turn needs them.
      void readToolsOf(s, created);
      return { ...live };
    },
    endCall: (space, conversationId) => endLive(space, conversationId),
    async hangUp(space, conversationId) {
      endLive(space, conversationId);
      const ended = state.ended.get(space.id);
      const e = ended?.get(conversationId);
      if (!ended || !e) return null;
      ended.delete(conversationId);
      if (ended.size === 0) state.ended.delete(space.id);
      const [, stopped] = await Promise.all([settleTranscript(e.call), e.stopping]);
      return { stopped };
    },
    liveCall(space, conversationId) {
      const call = callOf(space, conversationId);
      return call ? { ...call.live } : null;
    },
    events(space, conversationId) {
      scopeOf(state, space);
      const call = callOf(space, conversationId);
      return call ? listen(call) : null;
    },
    reportTask(space, conversationId, task) {
      scopeOf(state, space);
      const call = callOf(space, conversationId);
      if (!call) return false;
      reportTask(call, task);
      return true;
    },
    setScreen(space, conversationId, screen) {
      scopeOf(state, space);
      const call = callOf(space, conversationId);
      if (!call) return false;
      reportScreen(call, screen);
      return true;
    },
  };
}
