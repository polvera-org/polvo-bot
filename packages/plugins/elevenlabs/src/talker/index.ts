// The talker (voice calls plan §6, ticket 5): the fast voice of a call. It answers ElevenLabs'
// Responses requests through the host's `FastModel`, hands screen tools back to ElevenLabs for the
// page, hands real work to the agent through a seam (`HandOff`), and tells the call screen what it
// is doing (`CallEvent`s). Ported from the spike's `apps/brain`.
export { answerTurn, type TurnInput } from "./turn.js";
export {
  createCallState,
  endCallState,
  listen,
  reportApproval,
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
  capMessages,
  inputOf,
  toMessages,
} from "./convert.js";
export { SLOW_MODEL_LINE, SLOW_MODEL_MS, startSlowGuard } from "./guard.js";
export {
  BUDGET_LINE,
  HAND_OFF_NOT_AVAILABLE,
  LOST_LINE,
  NO_KEY_LINE,
  NO_MODEL_LINE,
} from "./lines.js";
export { DEFAULT_MODEL, modelSettings, type ModelSettings } from "./model.js";
export { VOICE_RULES, systemPrompt, type PromptParts } from "./prompt.js";
export { MAX_ROUNDS } from "./rounds.js";
export { createResponsesWriter, type ResponsesWriter } from "./stream.js";
export { MAX_LINE_CHARS, lineKey } from "./transcript.js";
export {
  ASK_AGENT,
  ASK_AGENT_TOOL,
  SCREEN_TOOLS,
  TALKER_TOOLS,
  routeOf,
  screenClientTools,
} from "./tools.js";
