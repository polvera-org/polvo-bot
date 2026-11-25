export { untrustedBlock } from "./untrusted.js";
export { ScopeRegistry } from "./scope.js";
export type { IssuedToken, RunScope } from "./scope.js";
export {
  assertRulePattern,
  createDbRuleStore,
  createFileRuleStore,
  createMemoryRuleStore,
  patternMatches,
  permissionSubject,
  ruleMatches,
  rulesAllow,
} from "./rules.js";
export type {
  NewPermissionRule,
  PermissionQuery,
  PermissionRule,
  PermissionRuleStore,
} from "./rules.js";
export { AUTOMATION_APPROVAL_TTL_MS, MAX_TOOL_TEXT, createToolPipeline } from "./pipeline.js";
export type { EngineTools, RunToolCall, ToolPipelineDeps } from "./pipeline.js";
export { Holds, PENDING_NOTE } from "./hold.js";
export type { ToolReply } from "./hold.js";
export {
  AUTONOMOUS_NO_PROMPTS,
  MAX_APPROVAL_CHARS,
  PERMISSION_TOOL,
  createPermissionTool,
  createRunPermissions,
  describePermission,
  parseClaudeRequest,
  ruleChain,
  tooLongForCard,
} from "./permission.js";
export type {
  PermissionAnswer,
  PermissionBinding,
  PermissionCard,
  PermissionDeps,
  PermissionRequestView,
  PermissionTool,
} from "./permission.js";
export { WAIT_TOOL, createToolProxy } from "./proxy.js";
export type { ToolProxy, ToolProxyDeps } from "./proxy.js";
