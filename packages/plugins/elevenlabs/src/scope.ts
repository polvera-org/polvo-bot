// What every action, health check and control call needs: the space's scope (its context, while
// the plugin is on there), the process-wide state the services share, and `withApi`, the one way
// to reach ElevenLabs. The API key is only ever touched inside `withApi`.
import type { SpaceContext, SpaceRef } from "@polvo/kernel";

import { createElevenLabsApi, type ElevenLabsApi } from "./client.js";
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
}

/** The agent, or null when it does not exist or was deleted. */
export type AgentLookup = (space: SpaceRef, agentId: string) => Promise<VoiceAgent | null>;

/**
 * Whether the host can find a fast-model key for this space (voice calls plan §5). The `FastModel`
 * service arrives with another ticket; until then the answer is `not_checked`.
 */
export type FastModelCheck = (space: SpaceRef) => Promise<"found" | "missing" | "not_checked">;

export interface PluginDeps {
  env: () => ElevenLabsEnv;
  now: () => Date;
  fetch?: typeof fetch;
  agentOf: AgentLookup;
  fastModel: FastModelCheck;
}

export interface Scope {
  space: SpaceRef;
  ctx: SpaceContext;
  deps: PluginDeps;
}

/** A call the owner started and has not ended: the voice route answers only for these. */
export interface LiveCall {
  conversationId: string;
  agentId: string;
  startedAt: Date;
}

/** Process-wide: shared by the services provided in `load` and every space's scope. */
export interface PluginState {
  /** The live scope of each space the plugin is on in, by space id. */
  scopes: Map<string, Scope>;
  /** Voice key id -> space id. Filled from `ctx.data` when a scope starts, and on every new key. */
  keyIndex: Map<string, string>;
  /** When ElevenLabs last reached the voice route, by space id; and when that was last stored. */
  reached: Map<string, { at: Date; storedAt: number }>;
  /** Live calls by space id, then ElevenLabs conversation id. */
  calls: Map<string, Map<string, LiveCall>>;
  /** `ensureAgent` work in flight, by space id and agent id, so two calls make one agent. */
  inflight: Map<string, Promise<unknown>>;
}

export const createState = (): PluginState => ({
  scopes: new Map(),
  keyIndex: new Map(),
  reached: new Map(),
  calls: new Map(),
  inflight: new Map(),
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
