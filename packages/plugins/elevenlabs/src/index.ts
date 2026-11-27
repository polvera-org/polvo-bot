// @polvo/plugin-elevenlabs: voice calls with ElevenLabs. Settings, the voice key, Check, one
// ElevenLabs agent per Polvo agent, the talker; `ElevenLabsControl` for the API's calls routes.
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
  VOICE_PAGES,
  createControl,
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
export {
  API_KEY_SLOT,
  type AgentLookup,
  type CallRef,
  type HandOff,
  type HandOffRequest,
  type LiveCall,
  type VoiceAgent,
} from "./scope.js";
export { DATA } from "./store.js";
export {
  ASK_AGENT,
  BUDGET_LINE,
  HAND_OFF_NOT_AVAILABLE,
  LOST_LINE,
  MAX_LINE_CHARS,
  MAX_ROUNDS,
  NO_KEY_LINE,
  NO_MODEL_LINE,
  POLVO_DONE,
  SCREEN_TOOLS,
  SLOW_MODEL_LINE,
  SLOW_MODEL_MS,
  TALKER_TOOLS,
  VOICE_RULES,
  lineKey,
  screenClientTools,
  systemPrompt,
  turnKeyOf,
} from "./talker/index.js";
