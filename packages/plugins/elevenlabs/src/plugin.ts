// The Voice calls plugin (`elevenlabs`, voice calls plan §10): the ElevenLabs API key and settings,
// the voice key (Set up, Regenerate key), Check, and one ElevenLabs agent per Polvo agent. It
// provides three process-wide services in `load`: the kernel's `VoiceKeys` and `VoiceControl` for
// the voice route, and `ElevenLabsControl` for the API's calls routes. It registers nothing: the
// routes live in `apps/api/src/modules/calls/`. The talker (`src/talker/`) answers the voice route
// through the host's `FastModel`, and hands real work to the agent as runs under the call session
// (`src/hand-off.ts`).
import { getAgent } from "@polvo/db";
import {
  VoiceControl,
  VoiceKeys,
  definePlugin,
  type FastModelService,
  type Plugin,
  type PluginFacts,
  type PluginHealth,
  type SpaceRef,
} from "@polvo/kernel";

import { removeAgent } from "./agents.js";
import { CALLS_FIELD, callsLock, healthOf, runCheck } from "./check.js";
import { DEFAULT_API_BASE, elevenLabsEnv, type ElevenLabsEnv } from "./env.js";
import { createControl, ElevenLabsControl, retireCall } from "./control.js";
import {
  createHandOff,
  createStopWork,
  endCallsOf,
  onApprovalRequested,
  onApprovalResolved,
  onRunFinished,
} from "./hand-off.js";
import { createKeyStore, indexKey, regenerate, setUp } from "./keys.js";
import {
  API_KEY_SLOT,
  createState,
  type AgentLookup,
  type HandOff,
  type PluginDeps,
  type Scope,
} from "./scope.js";
import { DEFAULT_MODEL } from "./talker/index.js";

export const PLUGIN_ID = "elevenlabs";
export { DEFAULT_MODEL };

/** Services this plugin reads: hand-offs use `runs` and `approvals`, the transcript `sessions`. */
const SERVICES = ["audit", "runs", "approvals", "sessions", "tools", "budget", "redact", "fast-model", "agent-files"];

export const ELEVENLABS_FACTS: PluginFacts = {
  abilities: [
    "Call any agent you chat with directly, and hear it answer in its own voice.",
    "Give each agent its own ElevenLabs voice, with one default for the rest.",
  ],
  needs: [
    "An ElevenLabs account and an API key that may read and write Agents.",
    "A public HTTPS address for Polvo's voice route (POLVO_VOICE_URL), such as a Tailscale Funnel.",
  ],
  contributes: () => ({ harnesses: [], channels: [], tools: [], automationNodes: [], bundles: [] }),
};

/** The agent as the plugin needs it, from the space's database; null when missing or deleted. */
const agentFromDb: AgentLookup = async (space, agentId) => {
  const a = await getAgent(space, agentId);
  return a && !a.deletedAt
    ? { id: a.id, name: a.name, voiceId: a.voiceId, instructions: a.instructions, harness: a.harness, model: a.model }
    : null;
};

export interface ElevenLabsPluginOptions {
  /** API root. Default: `POLVO_ELEVENLABS_API_BASE` from the host env, else ElevenLabs. */
  apiBase?: string;
  /** The voice listener's public address. Default: `POLVO_VOICE_URL` from the host env. */
  voiceUrl?: string | null;
  now?: () => Date;
  fetch?: typeof fetch;
  /** How a Polvo agent is read (tests). Default: the space's database. */
  agentOf?: AgentLookup;
  /** The fast model calls talk with (tests: `createFakeFastModel`). Default: the host's `FastModel`. */
  fastModel?: FastModelService;
  /** How `ask_agent` hands work to the agent (tests). Default: a run under the call session. */
  handOff?: HandOff;
}

export function createElevenLabsPlugin(o: ElevenLabsPluginOptions = {}): Plugin {
  const state = createState();
  const over = {
    ...(o.apiBase ? { apiBase: o.apiBase } : {}),
    ...(o.voiceUrl !== undefined ? { voiceUrl: o.voiceUrl } : {}),
  };
  let env: ElevenLabsEnv = elevenLabsEnv({}, over);
  const now = o.now ?? (() => new Date());
  const deps: PluginDeps = {
    env: () => env,
    now,
    agentOf: o.agentOf ?? agentFromDb,
    handOff: o.handOff ?? createHandOff(state),
    stopWork: createStopWork(state),
    ...(o.fastModel ? { fastModel: o.fastModel } : {}),
    ...(o.fetch ? { fetch: o.fetch } : {}),
  };
  const keys = createKeyStore(state);
  const scopeIn = (space: SpaceRef): Scope | null => state.scopes.get(space.id) ?? null;
  const hosts = [...new Set([new URL(DEFAULT_API_BASE).host, new URL(env.apiBase).host])];

  return definePlugin({
    manifest: {
      id: PLUGIN_ID,
      name: "Voice calls",
      version: "0.1.0",
      apiVersion: 1,
      icon: "phone-call",
      summary: "Call your agents and hear them answer, with ElevenLabs voices.",
      description:
        "Lets you call any agent you chat with directly. ElevenLabs carries the voice; every word the agent says comes from Polvo. Each agent gets its own ElevenLabs agent with its voice set on it, created the first time you call it. Add your ElevenLabs API key, press Set up (Polvo makes a voice key and stores it on ElevenLabs for you), then press Check. Calls need a public HTTPS address for Polvo's voice route (POLVO_VOICE_URL).",
      provides: ["ui"],
      defaultEnabled: false,
      uses: {
        services: SERVICES,
        secrets: [API_KEY_SLOT],
        hosts,
        emits: ["call.changed"],
      },
      settings: {
        fields: [
          {
            key: API_KEY_SLOT,
            kind: "secret",
            label: "ElevenLabs API key",
            help: "From ElevenLabs › Developers › API keys. It needs read and write access to Agents, and access to Voices and Speech to text.",
            required: true,
            credentialType: "api_key",
          },
          {
            key: CALLS_FIELD,
            kind: "toggle",
            label: "Calls on",
            help: "Shows the Call button. It can be on only while the last check passed.",
            default: false,
          },
          {
            key: "defaultVoice",
            kind: "text",
            label: "Default voice",
            help: "The ElevenLabs voice id an agent speaks with when it has no voice of its own.",
          },
          {
            key: "model",
            kind: "text",
            label: "Fast model",
            help: "The OpenRouter model id the agent talks with during a call.",
            default: DEFAULT_MODEL,
            advanced: true,
          },
          {
            key: "reasoning",
            kind: "toggle",
            label: "Let the fast model reason",
            help: "Slower to answer. Off keeps replies within about a second.",
            default: false,
            advanced: true,
          },
          {
            key: "fallbackModel",
            kind: "text",
            label: "Fallback model",
            help: "Another OpenRouter model id, tried when the fast model fails. Leave empty for none.",
            advanced: true,
          },
        ],
        actions: [
          { id: "setUp", label: "Set up" },
          { id: "regenerate", label: "Regenerate key" },
          { id: "check", label: "Check" },
        ],
      },
    },
    facts: ELEVENLABS_FACTS,
    load(host) {
      env = elevenLabsEnv(host.env, over);
      const control = createControl(state, now);
      host.services.provide(VoiceKeys, keys);
      host.services.provide(VoiceControl, control);
      host.services.provide(ElevenLabsControl, control);
      // Work handed off from a call: its end, and the approvals it asks for (`hand-off.ts`).
      host.events.on("run.finished", (e) => onRunFinished(state, e));
      host.events.on("approval.requested", (e) => onApprovalRequested(state, e));
      host.events.on("approval.resolved", (e) => onApprovalResolved(state, e));
      // Switched off in a space: its live calls end with it, and their running work stops.
      host.events.on("plugin.disabled", (e) => {
        if (e.pluginId !== PLUGIN_ID) return;
        // Kept for the hang-up: the calls routes' reaper settles each and posts its transcript.
        for (const call of state.calls.get(e.spaceId)?.values() ?? []) retireCall(state, e.spaceId, call);
        state.calls.delete(e.spaceId);
      });
      // A Polvo agent deleted: its live calls end, and its ElevenLabs agent goes too, where the
      // plugin is on. Where it is off nothing is asked, and the ElevenLabs agent stays until it is
      // deleted there.
      host.events.on("agent.deleted", (e) => {
        endCallsOf(state, { id: e.spaceId }, e.agentId, (call) => retireCall(state, e.spaceId, call));
        const s = state.scopes.get(e.spaceId);
        if (!s) return;
        removeAgent(s, e.agentId).catch((err: unknown) => {
          s.ctx.log.warn({ err, agentId: e.agentId }, "elevenlabs: the deleted agent's ElevenLabs agent could not be deleted");
        });
      });
    },
    enable(ctx) {
      const s: Scope = { space: ctx.space, ctx, deps };
      state.scopes.set(ctx.space.id, s);
      indexKey(state, s);
      ctx.onDispose(() => {
        if (state.scopes.get(ctx.space.id) === s) state.scopes.delete(ctx.space.id);
      });
    },
    health(ctx) {
      const s = scopeIn(ctx.space);
      if (!s) return Promise.resolve<PluginHealth>({ status: "unavailable", message: "Not enabled." });
      return healthOf(state, s);
    },
    action(ctx, id) {
      const s = scopeIn(ctx.space);
      if (!s) return Promise.resolve({ ok: false, message: "Switch the plugin on first." });
      if (id === "setUp") return setUp(s, keys);
      if (id === "regenerate") return regenerate(s, keys);
      if (id === "check") return runCheck(s);
      return Promise.resolve({ ok: false, message: `Unknown action ${id}.` });
    },
    settingLocks(ctx) {
      const s = scopeIn(ctx.space);
      return { [CALLS_FIELD]: s ? callsLock(s) : { reason: "Switch the plugin on first.", final: false } };
    },
  });
}

export const elevenLabsPlugin = createElevenLabsPlugin();
