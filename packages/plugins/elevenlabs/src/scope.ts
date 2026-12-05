// What every action, health check and control call needs: the space's scope (its context, while
// the plugin is on there), the process-wide state the services share, and `withApi`, the one way
// to reach ElevenLabs. The API key is only ever touched inside `withApi`.
import {
  FastModel,
  type FastModelService,
  type Logger,
  type RunService,
  type SpaceContext,
  type SpaceRef,
} from "@polvo/kernel";

import { createElevenLabsApi, type ElevenLabsApi } from "./client.js";
import type { CallState } from "./talker/call.js";
import type { ElevenLabsEnv } from "./env.js";
import { ElevenLabsError, offError } from "./errors.js";

/** The secret settings field that holds the ElevenLabs API key. */
export const API_KEY_SLOT = "apiKey";

/** What the plugin needs to know of a Polvo agent. */
export interface VoiceAgent {
  id: string;
  name: string;
  /** `agents.voice_id`. Null: the plugin's default voice. */
  voiceId: string | null;
  /** The agent's own instructions, for the talker's prompt. Absent: none. */
  instructions?: string;
  /** The agent's own harness and model, for work handed off from a call. Absent or null: the router's. */
  harness?: string | null;
  model?: string | null;
}

/** The agent, or null when it does not exist or was deleted. */
export type AgentLookup = (space: SpaceRef, agentId: string) => Promise<VoiceAgent | null>;

/** A call the talker hands work from: the space, the conversation and the agent called. */
export interface CallRef {
  space: SpaceRef;
  conversationId: string;
  agentId: string;
}

/** What the model asked for with `ask_agent`, and the turn it asked in. */
export interface HandOffRequest {
  title: string;
  brief: string;
  /** The owner's own last words on the call, capped (`ownerWordsOf`). Empty: none heard. */
  ownerWords: string;
  /** The turn's key (see `turnKeyOf`): a retried turn has the same one. */
  turnKey: string;
  /** Which `ask_agent` of the turn this is, from 0. */
  nth: number;
}

/**
 * Hands work from a call to the agent (`ask_agent`, voice calls plan §7). Answers what the model
 * hears back, in a sentence. Called at most once per turn key. Never throws: a failure is a
 * sentence too.
 */
export type HandOff = (call: CallRef, req: HandOffRequest) => Promise<string>;

/**
 * Stops work handed off from a call (`stop_work`): `work` is the short id (`w1`) or the title the
 * model gave, empty for "the one running". Answers what the model hears back, in a few words.
 * Never throws: a failure is a sentence too.
 */
export type StopWork = (call: CallRef, req: { work: string }) => Promise<string>;

export interface PluginDeps {
  env: () => ElevenLabsEnv;
  now: () => Date;
  fetch?: typeof fetch;
  agentOf: AgentLookup;
  /** Replaces the host's `FastModel` (tests). Default: the service the host provides. */
  fastModel?: FastModelService;
  handOff: HandOff;
  stopWork: StopWork;
}

export interface Scope {
  space: SpaceRef;
  ctx: SpaceContext;
  deps: PluginDeps;
}

/**
 * What the host gathers for the talker's prompt when a call starts: the head of the agent's
 * `MEMORY.md` (`cut`: the file goes on past `text`), the agents it may delegate to, and the chat the
 * call was placed from (the current segment's stored summary, if any, and its newest lines, oldest
 * first, neither cut nor masked). Read once, never refreshed during the call. Kept in the live
 * call's memory only, never stored. The prompt masks, caps and fences each (`talker/prompt.ts`).
 */
export interface CallContext {
  memory?: { text: string; cut: boolean } | null;
  team?: { name: string; description: string }[];
  /**
   * The chat the call was placed from. Absent: no chat, an empty chat, or it could not be read.
   * `more`: the chat has older items than the host read.
   */
  chat?: {
    summary: string | null;
    lines: { who: "owner" | "agent" | "other"; text: string }[];
    more?: boolean;
  } | null;
}

/** A call the owner started and has not ended: the voice route answers only for these. */
export interface LiveCall {
  conversationId: string;
  agentId: string;
  startedAt: Date;
  /** The head of the agent's `MEMORY.md`, for the talker's prompt. Null: none. */
  memory: NonNullable<CallContext["memory"]> | null;
  /** The agents the called agent may delegate to, for the talker's prompt. Empty: none. */
  team: NonNullable<CallContext["team"]>;
  /** The chat the call was placed from, as read at its start, for the talker's prompt. Null: none. */
  chat: NonNullable<CallContext["chat"]> | null;
  /**
   * The Polvo call session (`Sessions.createCall`) the transcript is written into, and the owner
   * who placed the call, the author of their lines. Null: no transcript is written.
   */
  sessionId: string | null;
  userId: string | null;
  /** When ElevenLabs last asked for a turn of this call (the voice route); null: not yet. */
  lastTurnAt: Date | null;
}

/** Process-wide: shared by the services provided in `load` and every space's scope. */
export interface PluginState {
  /** The live scope of each space the plugin is on in, by space id. */
  scopes: Map<string, Scope>;
  /** Voice key id -> space id. Filled from `ctx.data` when a scope starts, and on every new key. */
  keyIndex: Map<string, string>;
  /** When ElevenLabs last reached the voice route, by space id; and when that was last stored. */
  reached: Map<string, { at: Date; storedAt: number }>;
  /** Live calls by space id, then ElevenLabs conversation id, with what the talker keeps on each. */
  calls: Map<string, Map<string, CallState>>;
  /**
   * Calls that ended and the hang-up has not settled yet (`hangUp` in `control.ts`), by space id
   * then conversation id, with when they ended: the plugin ends some itself (switched off in the
   * space, the agent deleted) before the calls routes hear of it. `stopping`: the call's work
   * still running when it ended, being stopped (`stopCallWork`): the child sessions asked to stop.
   */
  ended: Map<string, Map<string, { call: CallState; at: number; stopping: Promise<string[]> }>>;
  /** `ensureAgent` work in flight, by space id and agent id, so two calls make one agent. */
  inflight: Map<string, Promise<unknown>>;
  /** Runs handed off from a call and not finished yet, by run id (`hand-off.ts`). */
  runs: Map<string, HandOffRun>;
}

/**
 * A run started from a call: the call's state (kept after the hang-up), the work's title, the
 * `Runs` service and the log of the scope that started it (a stop still reaches it once the plugin
 * is off in the space), and whether it was asked to stop.
 */
export interface HandOffRun {
  call: CallState;
  title: string;
  runs: RunService;
  log: Logger;
  /** `stop_work` or the call's end asked for it to stop (its outcome still decides how it ended). */
  stopping: boolean;
}

export const createState = (): PluginState => ({
  scopes: new Map(),
  keyIndex: new Map(),
  reached: new Map(),
  calls: new Map(),
  ended: new Map(),
  inflight: new Map(),
  runs: new Map(),
});

/** The space's live scope; `off` when the plugin is not on there. */
export function scopeOf(state: PluginState, space: SpaceRef): Scope {
  const s = state.scopes.get(space.id);
  if (!s) throw offError();
  return s;
}

/** Whether an API key is saved. A secret store that cannot answer counts as none (logged). */
export const hasApiKey = (s: Scope): Promise<boolean> =>
  s.ctx.secrets.has(API_KEY_SLOT).catch((err: unknown) => {
    s.ctx.log.warn({ err }, "elevenlabs: could not read whether an API key is saved; treated as none");
    return false;
  });

/** Runs `fn` with a client holding the API key. The client must not outlive `fn`. */
export async function withApi<T>(s: Scope, fn: (api: ElevenLabsApi) => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!(await hasApiKey(s)))
    throw new ElevenLabsError("no_api_key", "No ElevenLabs API key is saved. Add it in the plugin's settings.");
  return s.ctx.secrets.use(API_KEY_SLOT, (secret) => {
    const apiKey = secret.type === "basic" ? secret.password : secret.type === "ssh_key" ? "" : secret.value;
    const api = createElevenLabsApi({
      apiBase: s.deps.env().apiBase,
      apiKey,
      ...(s.deps.fetch ? { fetch: s.deps.fetch } : {}),
      ...(signal ? { signal } : {}),
    });
    return fn(api);
  });
}

/** The voice a Polvo agent speaks with: its own, else the plugin's default. Null: neither is set. */
export function voiceOf(s: Scope, agent: VoiceAgent): string | null {
  const own = agent.voiceId?.trim();
  if (own) return own;
  const fallback = typeof s.ctx.config.defaultVoice === "string" ? s.ctx.config.defaultVoice.trim() : "";
  return fallback || null;
}

/** The fast model a call talks with: the test's, else the host's. Null: none is provided. */
export const fastModelOf = (s: Scope): FastModelService | null => s.deps.fastModel ?? s.ctx.services.maybe(FastModel) ?? null;

/** Whether a key this agent's turns may use is found. No service, or it fails: not refused here. */
export async function agentKeyReady(s: Scope, agentId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const fm = fastModelOf(s);
  if (!fm) return { ok: true };
  try {
    const r = await fm.ready(s.space, { agentId });
    return r.ok ? { ok: true } : { ok: false, message: r.message };
  } catch (err) {
    s.ctx.log.warn({ err, agentId }, "elevenlabs: the fast model could not say whether the agent has a key");
    return { ok: true };
  }
}

/**
 * Whether a fast-model key is found for this space (health, Check): `some_agents` when only keys
 * granted to some agents were found. No service: not checked.
 */
export async function fastModelStatus(s: Scope): Promise<"found" | "some_agents" | "missing" | "not_checked"> {
  const fm = fastModelOf(s);
  if (!fm) return "not_checked";
  try {
    const r = await fm.ready(s.space, {});
    return !r.ok ? "missing" : r.someAgentsOnly ? "some_agents" : "found";
  } catch (err) {
    s.ctx.log.warn({ err }, "elevenlabs: the fast model could not say whether a key is found");
    return "not_checked";
  }
}
