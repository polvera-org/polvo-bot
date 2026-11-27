// @polvo/plugin-elevenlabs: voice calls with ElevenLabs. Settings, the voice key, Check, and one
// ElevenLabs agent per Polvo agent; `ElevenLabsControl` for the API's calls routes.
export {
  createElevenLabsPlugin,
  elevenLabsPlugin,
  DEFAULT_MODEL,
  ELEVENLABS_FACTS,
  PLUGIN_ID,
  type ElevenLabsPluginOptions,
} from "./plugin.js";
export {
  ElevenLabsControl,
  PLACEHOLDER_LINE,
  VOICE_PAGES,
  createControl,
  placeholderReply,
  type ElevenLabsControlService,
  type VoiceStatus,
} from "./control.js";
export {
  AGENT_PROMPT,
  CASCADE_TIMEOUT_SECONDS,
  CUSTOM_LLM_MODEL,
  agentBody,
  agentNameOf,
  fingerprintOf,
  type EnsuredAgent,
} from "./agents.js";
export { CALLS_FIELD } from "./check.js";
export {
  STT_MODEL,
  VOICES_PAGE_SIZE,
  createElevenLabsApi,
  type AgentBody,
  type ElevenLabsApi,
  type ElevenLabsVoice,
} from "./client.js";
export { DEFAULT_API_BASE, elevenLabsEnv, type ElevenLabsEnv } from "./env.js";
export { ElevenLabsError, isElevenLabsError, type ElevenLabsErrorCode } from "./errors.js";
export { secretNameOf } from "./keys.js";
export { API_KEY_SLOT, type AgentLookup, type FastModelCheck, type LiveCall, type VoiceAgent } from "./scope.js";
export { DATA } from "./store.js";
