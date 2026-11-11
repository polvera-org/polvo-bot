// @polvo/shared/automation-graph: the graph rules the automations package and the web mock
// share (H-17). Browser-safe.
export {
  GRAPH_RULES,
  NODE_RULES,
  isRunnable,
  missingInSchema,
  nodeName,
  runGraphRules,
  type ConfigProblem,
  type FieldFacts,
  type FieldPath,
  type FieldProblem,
  type RuleContext,
  type RuleEdge,
  type RuleNode,
  type StepAt,
} from "./rules.js";
