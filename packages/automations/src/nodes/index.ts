// The node types this package registers as the host (`core.*`, architecture 3.6).
import type { ScheduleHub } from "../triggers/schedule-hub.js";
import {
  branchNode,
  callToolNode,
  promptAgentNode,
  sendMessageNode,
  waitApprovalNode,
} from "./actions.js";
import type { NodeWithExtras } from "./extras.js";
import { agentRunsNode, agentsWorkingNode, dbWorkReads, waitingOnOwnerNode } from "./reads.js";
import type { WorkReads } from "./reads.js";
import { manualNode, scheduleNode } from "./triggers.js";

export const CORE_NODE_TYPES = [
  "core.schedule",
  "core.manual",
  "core.prompt_agent",
  "core.call_tool",
  "core.branch",
  "core.wait_approval",
  "core.send_message",
  "core.read_agent_runs",
  "core.read_agents_working",
  "core.read_waiting_on_owner",
] as const;

/**
 * The ten core node types. `hub` is the schedule hub `core.schedule` arms on; `now` is the clock
 * a step that waits on a time, or reads today's runs, reads (default: the system clock); `reads`
 * is where the read steps read (default: the space's database).
 */
export function createCoreNodes(deps: {
  hub: ScheduleHub;
  now?: () => Date;
  reads?: WorkReads;
}): NodeWithExtras[] {
  const reads = deps.reads ?? dbWorkReads;
  return [
    scheduleNode(deps.hub),
    manualNode(),
    promptAgentNode(deps.now ? { now: deps.now } : {}),
    callToolNode(),
    branchNode(),
    waitApprovalNode(),
    sendMessageNode(),
    agentRunsNode({ reads, now: deps.now ?? (() => new Date()) }),
    agentsWorkingNode({ reads }),
    waitingOnOwnerNode({ reads }),
  ];
}

export {
  BRANCH_OPS,
  NO_MAIN_AGENT,
  PICKED_CHAT_OF_FORMER_MAIN,
  budgetMessage,
  evaluateBranch,
  type BranchOp,
} from "./actions.js";
export {
  extrasOf,
  type FieldProblem,
  type NodeExtras,
  type NodeWithExtras,
  type SpaceLookup,
} from "./extras.js";
export { dbWorkReads, localClock, type WorkReads } from "./reads.js";
