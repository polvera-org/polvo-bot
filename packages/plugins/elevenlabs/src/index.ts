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
  SKIP_TURN_TOOL,
  TURN_TIMEOUT_SECONDS,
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
export {
  CALL_OVER_LINE,
  MAX_HAND_OFFS_PER_CALL,
  MAX_RESULT_CHARS,
  MAX_RUNNING_HAND_OFFS,
  TOO_MANY_LINE,
  TOO_MANY_RUNNING_LINE,
  createHandOff,
  handOffPrompt,
  startedLine,
} from "./hand-off.js";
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
  CUT_NOTE,
  HAND_OFF_NOT_AVAILABLE,
  LAST_TOOL_ROUND_NOTE,
  LOOKUP_LINE,
  LOST_LINE,
  MAX_INPUT_CHARS,
  MAX_LINE_CHARS,
  MAX_NOTE_AGENT_NAME,
  MAX_NOTE_TITLE,
  MAX_OWNER_WORDS_CHARS,
  MAX_READ_CALLS_PER_CALL,
  MAX_READ_TOOLS,
  MAX_ROUNDS,
  MAX_SCREEN_BLOCK_CHARS,
  MAX_TOOL_RESULT_CHARS,
  MAX_TOOL_ROUNDS,
  READ_TOOL_TIMEOUT_MS,
  SLOW_TOOL_LINE,
  TOO_MANY_READS_LINE,
  TOOL_ROUNDS_LINE,
  NO_KEY_LINE,
  NO_MODEL_LINE,
  POLVO_DONE,
  POLVO_DONE_SAID,
  SCREEN_TOOLS,
  SKIP_TURN,
  SKIP_TURN_REASON,
  SLOW_MODEL_LINE,
  SLOW_MODEL_MS,
  TALKER_TOOLS,
  VOICE_RULES,
  answerSilence,
  capMessages,
  lineKey,
  isSilenceText,
  offersSkipTurn,
  modelSettings,
  ownerWordsOf,
  screenBlock,
  screenClientTools,
  silenceOf,
  systemPrompt,
  turnKeyOf,
  type ModelSettings,
} from "./talker/index.js";
