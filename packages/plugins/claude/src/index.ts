// @polvo/plugin-claude: the Claude Code harness plugin.
export { claudePlugin, createClaudePlugin, CLAUDE_PLUGIN_ID } from "./plugin.js";
export {
  createClaudeHarness,
  deepCheck,
  parseLoggedIn,
  promptWithAttachments,
  resolveBin,
  runPath,
  CLAUDE_ADAPTER_ENV,
  CLAUDE_CAPABILITIES,
  CLAUDE_HARNESS_ID,
  CLAUDE_MODEL_HOSTS,
  CLAUDE_TOOL_CALL_HOLD_MS,
  type ClaudeHarnessOptions,
  type DeepCheckResult,
} from "./harness.js";
export {
  buildClaudeArgs,
  DEFAULT_BASH_ALLOW,
  outsideDenies,
  SENSITIVE_HOME,
  PERMISSION_TOOL,
  type ClaudeArgsInput,
} from "./args.js";
export {
  authEnv,
  API_KEY_ENV,
  fixedAuth,
  TOKEN_ENV,
  type AuthLender,
  type ClaudeAuth,
} from "./auth.js";
export { mcpConfigJson, skillDirName, skillMarkdown, SKILLS_PLUGIN_NAME } from "./files.js";
export {
  CLAUDE_DEFAULT_MODEL,
  CLAUDE_MODEL_ALIASES,
  CLAUDE_MODELS,
  contextWindowOf,
} from "./models.js";
export {
  closeOpenTools,
  createStreamState,
  mapClaudeMessage,
  toolSummary,
  type ClaudeStreamState,
} from "./stream.js";
export {
  claudeSettings,
  DEFAULT_SANDBOX_DOMAINS,
  sandboxCacheDirs,
  sandboxCacheEnv,
  sandboxCacheRoot,
  type DevSandbox,
} from "./settings.js";
export { CLAUDE_CLI_PIN } from "./pin.js";
