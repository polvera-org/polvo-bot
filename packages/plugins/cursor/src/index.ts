// @polvo/plugin-cursor: the Cursor CLI harness plugin.
export {
  cursorPlugin,
  createCursorPlugin,
  hostSettings,
  splitCommands,
  CURSOR_PLUGIN_ID,
} from "./plugin.js";
export {
  buildCursorArgs,
  createCursorHarness,
  cursorCapabilities,
  deepCheck,
  listLiveModels,
  CURSOR_LIST_MODELS_TIMEOUT_MS,
  parseVersion,
  resolveBin,
  runPath,
  CURSOR_HARNESS_ID,
  CURSOR_LIMITS,
  CURSOR_DEV_LIMITS,
  cursorLimits,
  CURSOR_MODEL_HOSTS,
  CURSOR_TOOL_CALL_HOLD_MS,
  CURSOR_VERIFIED_FEATURES,
  type CursorFeatures,
  type CursorHarnessOptions,
  type DeepCheckResult,
} from "./harness.js";
export {
  authEnv,
  fixedAuth,
  parseSignedIn,
  API_KEY_ENV,
  NOT_SIGNED_IN,
  type AuthLender,
  type CursorAuth,
} from "./auth.js";
export {
  cursorCliConfig,
  cursorPermissions,
  outsideDenies,
  DEFAULT_SHELL_ALLOW,
  DEV_SHELL_DROPPED,
  SENSITIVE_HOME,
  type CursorConfigInput,
} from "./permissions.js";
export { CursorError, type CursorErrorCode } from "./errors.js";
export { configDirFor, skillDirName, skillMarkdown, SIGN_IN_PATHS } from "./files.js";
export {
  checkMcpServer,
  checkToolNames,
  mcpAllow,
  mcpJson,
  RUN_HOME_PREFIX,
  toolsRunEnv,
  withMcpNoProxy,
  withSpaceCaches,
} from "./mcp.js";
export { composePrompt } from "./prompt.js";
export {
  CURSOR_DEFAULT_MODEL,
  CURSOR_MODELS,
  guessTier,
  mergeModels,
  modelFamily,
  parseModelList,
} from "./models.js";
export {
  createModelCache,
  MODEL_LIST_RETRY_MS,
  MODEL_LIST_TTL_MS,
  MODEL_LIST_WAIT_MS,
  type ModelCache,
} from "./model-cache.js";
export {
  closeOpenTools,
  createStreamState,
  flushStream,
  mapCursorMessage,
  toolOf,
  toolOk,
  toolSummary,
  type CursorStreamState,
} from "./stream.js";
export { CURSOR_CLI_PIN } from "./pin.js";
