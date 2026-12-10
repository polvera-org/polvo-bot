// @polvo/plugin-pi: the pi coding agent harness plugin (#264): `pi --mode rpc` driven as one child
// per run, polvo's tools through pi's MCP client, and polvo's gate extension answering pi's own
// tool calls through `RunPermissions`.
export {
  piPlugin,
  createPiPlugin,
  hostSettings,
  piBins,
  providerOf,
  PI_API_KEY_SLOT,
  PI_FACTS,
  PI_PLUGIN_ID,
  PI_PROVIDER_KEY,
} from "./plugin.js";
export {
  createPiHarness,
  piRefusal,
  PI_CAPABILITIES,
  PI_TOOL_CALL_HOLD_MS,
  type PiHarnessOptions,
} from "./harness.js";
export {
  GATE_ALLOWED_TOOLS_ENV,
  GATE_CWD_ENV,
  GATE_DROPPED_ENV,
  GATE_FILE,
  GATE_KEY_FILE_ENV,
  GATE_PROXIED_ENV,
  GATE_TITLE,
  gateExtensionSource,
  type GateCall,
} from "./gate-extension.js";
export {
  decidePiPermission,
  parseGateCall,
  piPermissionRequest,
  type PiDecision,
  type PiPermissionInput,
} from "./permissions.js";
export {
  createPiDriver,
  promptImages,
  PI_IMAGE_MAX_BYTES,
  STATS_TIMEOUT_MS,
  type PiDriver,
  type PiDriverOptions,
  type PiImage,
} from "./rpc.js";
export { PiError, type PiErrorCode } from "./errors.js";
export { PI_NODE_MIN, PI_PIN, PI_RECIPE_ID } from "./pin.js";
export {
  PI_API_PATHS,
  PI_KEY_PLACEHOLDER,
  PI_MODEL_HOSTS,
  PI_PROVIDER_IDS,
  PI_PROVIDERS,
  PI_PROXY_TOKEN_ENV,
  directEnvOf,
  isPiProvider,
  keyHeadersOf,
  upstreamAuthOf,
  type PiApi,
  type PiProvider,
  type PiProviderId,
} from "./providers.js";
export {
  PI_DEFAULT_MODELS,
  PI_MODELS,
  directModelsJsonFor,
  modelsJsonFor,
  piModelRef,
} from "./models.js";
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
