// @polvo/plugin-pi: the pi coding agent harness plugin (#264). This package holds its foundations:
// the npm pin, providers and models, sign-in helpers, the isolated per-run files and the RPC
// stream mapper. The harness, the gate extension and the plugin manifest build on them (#299).
export { PiError, type PiErrorCode } from "./errors.js";
export { PI_NODE_MIN, PI_PIN, PI_RECIPE_ID } from "./pin.js";
export {
  PI_API_PATHS,
  PI_MODEL_HOSTS,
  PI_PROVIDER_IDS,
  PI_PROVIDERS,
  PI_PROXY_TOKEN_ENV,
  directEnvOf,
  isPiProvider,
  upstreamAuthOf,
  type PiApi,
  type PiProvider,
  type PiProviderId,
} from "./providers.js";
export { PI_DEFAULT_MODELS, PI_MODELS, modelsJsonFor, piModelRef } from "./models.js";
export {
  authCheckArgv,
  fixedAuth,
  parseAuthCheckOutput,
  upstreamOf,
  type PiAuth,
  type PiAuthCheck,
  type PiAuthLender,
  type PiAuthStatus,
} from "./auth.js";
export {
  PI_CONTROL_FILES,
  PI_HARNESS_ID,
  conversationIdOf,
  mcpJsonFor,
  piSkillsDirOf,
  resolveSessionPath,
  writePiRunFiles,
  type PiFilesOptions,
  type PiRunFiles,
} from "./files.js";
export { piStepKind } from "./step-kind.js";
export {
  closeOpenTools,
  createPiStreamState,
  mapPiEvent,
  piToolSummary,
  type PiStreamState,
} from "./stream.js";
