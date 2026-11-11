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
export { configDirFor, skillDirName, skillMarkdown } from "./files.js";
export { composePrompt } from "./prompt.js";
export { CURSOR_DEFAULT_MODEL, CURSOR_MODELS } from "./models.js";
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
