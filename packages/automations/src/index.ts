// @polvo/automations: graph validation, templates, the DAG runner, the trigger manager and
// scheduler, and the core node types (architecture section 9). See README.md.
//
// Imports `@polvo/kernel`, `@polvo/db`, `zod` and node builtins. Everything it needs from the
// engine goes through kernel service keys.

export {
  createAutomations,
  type AutomationInput,
  type AutomationPatch,
  type AutomationView,
  type Automations,
  type AutomationsDeps,
  type BundleDepsRequest,
  type BundleDepsResult,
  type BundledView,
  type InstanceInput,
  type InstanceView,
  type KernelLike,
  type RunDetail,
  type SkillRefreshRequest,
  type SkillRefreshResult,
  type UpdatePreview,
} from "./automations.js";
export { AutomationError, deletedAgentsMessage, type AutomationErrorCode } from "./errors.js";
export { checkInput, refuseIfOn, refuseUnreadable } from "./service/save.js";
export {
  RETIRED_TOOLS,
  RETIRED_TOOL_REASON,
  callsRetiredTool,
  editedSkillReason,
} from "./service/migrate.js";

// Graph: validation and what a graph says about its automation.
export {
  graphFacts,
  isRunnable,
  issuesText,
  nodeName,
  readGraph,
  validateGraph,
  type GraphFacts,
  type GraphIssue,
  type GraphIssueCode,
  type ValidationEnv,
} from "./graph/validate.js";
export { ancestorsOf, descendantsOf, findCycle, topoOrder, topology } from "./graph/topology.js";
export {
  TemplateError,
  collectTemplates,
  findTemplates,
  isWholeTemplate,
  parseRef,
  resolveConfig,
  resolveString,
  stringifyValue,
  type ConfigTemplate,
  type TemplatePart,
  type TemplateRef,
  type TemplateScope,
} from "./graph/templates.js";

// Node types.
export {
  BRANCH_OPS,
  CORE_NODE_TYPES,
  budgetMessage,
  NO_MAIN_AGENT,
  PICKED_CHAT_OF_FORMER_MAIN,
  createCoreNodes,
  dbWorkReads,
  evaluateBranch,
  extrasOf,
  localClock,
  type BranchOp,
  type FieldProblem,
  type NodeExtras,
  type NodeWithExtras,
  type SpaceLookup,
  type WorkReads,
} from "./nodes/index.js";

// The editor's catalog.
export {
  TEMPLATE_REFERENCES,
  editorCatalog,
  nodeTypeInfo,
  outputFields,
  toolInfo,
  type EditorCatalog,
  type JsonSchema,
  type NodePreset,
  type NodeTypeInfo,
  type OutputField,
  type ToolInfo,
} from "./catalog.js";

// Runner.
export {
  MAX_PARALLEL,
  edgeState,
  earnsCard,
  isGate,
  planStep,
  type EdgeState,
  type NodeSnapshot,
  type NodeStatus,
  type Plan,
  type PlanOptions,
  type RunCloseState,
} from "./runner/plan.js";
export {
  OUTPUT_LIMIT_BYTES,
  createRunner,
  realTimers,
  type NodeErrorReason,
  type Runner,
  type RunnerDeps,
  type Timers,
  type Transition,
} from "./runner/runner.js";
export { stepKey, stepOfKey } from "./runner/step-key.js";

// Triggers and schedules.
export {
  createTriggerManager,
  skipNote,
  type FireInput,
  type FireResult,
  type SkipReason,
  type TriggerManager,
  type TriggerManagerDeps,
} from "./triggers/manager.js";
export {
  DEFAULT_GRACE_MS,
  DEFAULT_MAX_MISSED,
  createScheduleHub,
  type FireEvent,
  type FireFn,
  type ScheduleArm,
  type ScheduleHub,
  type ScheduleHubOptions,
} from "./triggers/schedule-hub.js";
export {
  SCHEDULE_HELP,
  dayStart,
  describeSchedule,
  isSchedule,
  isTimeZone,
  nextSlot,
  parseAt,
  slotsBetween,
  type ParsedAt,
} from "./schedule/slots.js";

// Bundled automations.
export {
  asksMainAgent,
  automationHash,
  bundledAutomations,
  graphDiff,
  hashProjection,
  instanceName,
  isParamSlot,
  renderParams,
  sourceStatus,
  agentKeysIn,
  withAgentIds,
  type BundledEntry,
  type SourceStatus,
} from "./bundles.js";
