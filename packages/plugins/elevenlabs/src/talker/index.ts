// The talker (voice calls plan §6, ticket 5): the fast voice of a call. It answers ElevenLabs'
// Responses requests through the host's `FastModel`, hands screen tools back to ElevenLabs for the
// page, hands real work to the agent through a seam (`HandOff`), and tells the call screen what it
// is doing (`CallEvent`s). Ported from the spike's `apps/brain`.
export { answerTurn, readToolsOf, type TurnInput } from "./turn.js";
export {
  LOOKUP_LINE,
  MAX_READ_CALLS_PER_CALL,
  MAX_READ_TOOLS,
  MAX_TOOL_RESULT_CHARS,
  PREFERRED_READ_TOOL,
  READ_TOOL_TIMEOUT_MS,
  SLOW_TOOL_LINE,
  TOO_MANY_READS_LINE,
} from "./read-tools.js";
export {
  createCallState,
  endCallState,
  listen,
  reportApproval,
  reportScreen,
  reportTask,
  turnKeyOf,
  type CallApproval,
  type CallState,
  type CallTask,
} from "./call.js";
export {
  CUT_NOTE,
  MAX_INPUT_CHARS,
  POLVO_DONE,
  POLVO_DONE_SAID,
  SILENCE_TEXTS,
  capMessages,
  inputOf,
  isSilenceText,
  toMessages,
} from "./convert.js";
export { SKIP_TURN_REASON, answerSilence, offersSkipTurn, silenceOf } from "./silence.js";
export { dataFence } from "./fence.js";
export { SLOW_MODEL_LINE, SLOW_MODEL_MS, startSlowGuard } from "./guard.js";
export {
  BUDGET_LINE,
  HAND_OFF_NOT_AVAILABLE,
  LOST_LINE,
  NO_KEY_LINE,
  NO_MODEL_LINE,
} from "./lines.js";
export { DEFAULT_MODEL, modelSettings, type ModelSettings } from "./model.js";
export {
  MAX_NOTE_AGENT_NAME,
  MAX_NOTE_TITLE,
  MAX_PROMPT_CHAT_LAST_CHARS,
  MAX_PROMPT_CHAT_LINES,
  MAX_PROMPT_CHAT_LINES_CHARS,
  MAX_PROMPT_CHAT_LINE_CHARS,
  MAX_PROMPT_CHAT_SUMMARY_CHARS,
  MAX_PROMPT_MEMORY_CHARS,
  MAX_PROMPT_TEAM,
  MAX_PROMPT_TEAMMATE_DESCRIPTION,
  MAX_SCREEN_BLOCK_CHARS,
  MEMORY_CUT_LINE,
  VOICE_RULES,
  delegateWaitingLine,
  screenBlock,
  systemPrompt,
  type PromptParts,
  type RunningWork,
  type WaitingApproval,
} from "./prompt.js";
export {
  LAST_TOOL_ROUND_NOTE,
  MAX_OWNER_WORDS_CHARS,
  MAX_ROUNDS,
  ENDING_LINE,
  ENDING_STOPS_WORK_LINE,
  MAX_TOOL_ROUNDS,
  TOOL_ROUNDS_LINE,
  endRefusedLine,
  ownerWordsOf,
} from "./rounds.js";
export {
  FILE_READ_LINES,
  FILE_READ_MAX_LINES,
  FILE_TOOLS,
  FILE_TOOL_NAMES,
  LIST_FILES,
  MAX_FILE_HITS,
  MAX_FILE_TEXT_CHARS,
  MAX_LISTED_FILES,
  READ_FILE,
  SEARCH_FILES,
} from "./file-tools.js";
export { createResponsesWriter, type ResponsesWriter } from "./stream.js";
export { MAX_LINE_CHARS, lineKey } from "./transcript.js";
export {
  ASK_AGENT,
  ASK_AGENT_TOOL,
  SCREEN_TOOLS,
  SKIP_TURN,
  STOP_WORK,
  STOP_WORK_TOOL,
  END_CALL,
  END_CALL_TOOL,
  TALKER_NAMES,
  TALKER_TOOLS,
  routeOf,
  screenClientTools,
} from "./tools.js";
