// The one invoke pipeline (architecture 7.2). `Tools.invoke` is the only way a tool runs: the
// MCP proxy calls it for agents, automations call it through the kernel's `Tools` key. In order:
//
//   1 find  2 grants  3 validate  4 budget  5 approval  6 execute  7 output  8 record
//
// Each step is a function in ./steps (H-16) that answers a final outcome or `CONTINUE`.
// A step that says no returns a typed outcome; nothing here throws for a tool failure.
//
// A voice call's talker comes in through `invokeForCall` (./steps/call.ts): the same steps, with
// the agent's own grants, `read` tools only, no approval, and an audit row for every call.
import {
  agentToolGrants,
  toolParameters,
  type FastModelTool,
  type Grants,
  type SpaceRef,
  type ToolCall,
  type ToolDef,
  type ToolInvoker,
  type ToolOutcome,
} from "@polvo/kernel";

import type { RunScope } from "./scope.js";
import { settleApproval } from "./steps/approval.js";
import { checkBudget } from "./steps/budget.js";
import { allowedToolsOf, callGrants, checkCallEffect } from "./steps/call.js";
import { openCall } from "./steps/context.js";
import { executeTool } from "./steps/execute.js";
import { failuresOf } from "./steps/failures.js";
import { findTool, onSurface } from "./steps/find.js";
import { checkGrants } from "./steps/grants.js";
import { recordCall } from "./steps/record.js";
import { createReplayMemo, idempotencyKey, replay } from "./steps/replay.js";
import type {
  CallState,
  CallVia,
  LiveCall,
  PipelineCall,
  RunToolCall,
  StepResult,
  ToolPipelineDeps,
} from "./steps/types.js";
import { CONTINUE, refused } from "./steps/types.js";
import { validateInput } from "./steps/validate.js";

export { AUTOMATION_APPROVAL_TTL_MS, MAX_TOOL_TEXT } from "./steps/types.js";
export type { RunToolCall, ToolPipelineDeps } from "./steps/types.js";

export interface EngineTools extends ToolInvoker {
  /** The same pipeline for an agent's call: grants, origin, cost and events come from the run's scope. */
  invokeForRun(scope: RunScope, call: RunToolCall): Promise<ToolOutcome>;
  /** The tools an agent with these grants is offered: granted, registered, and on the agent surface. */
  offered(spaceId: string, grants: Grants): ToolDef[];
}

/** Runs steps in order until one answers an outcome. `CONTINUE` from the last: all passed. */
async function fold<S>(
  state: S,
  steps: ((s: S) => StepResult | Promise<StepResult>)[],
): Promise<StepResult> {
  for (const step of steps) {
    const result = await step(state);
    if (result !== CONTINUE) return result;
  }
  return CONTINUE;
}

/** An execution's result goes to the plugin's failure ledger: an error counts, an ok clears. */
function reportExecution(s: LiveCall, outcome: ToolOutcome): void {
  const failures = failuresOf(s.deps);
  if (outcome.status === "error")
    failures.report(s.space.id, s.pluginId, "tool.execute", new Error(outcome.message));
  else if (outcome.status === "ok") failures.ok(s.space.id, s.pluginId, "tool.execute");
}

export function createToolPipeline(deps: ToolPipelineDeps): EngineTools {
  const memo = createReplayMemo();
  // Before the call has a context: a call's effect, 2 grants, the idempotency replay, 3 validate.
  const before = [checkCallEffect, checkGrants, replay(memo), validateInput];
  // With a context: 4 budget, 5 approval. 6–8 always run once these pass.
  const gates = [checkBudget, settleApproval];

  async function run(
    space: SpaceRef,
    call: PipelineCall,
    scope: RunScope | null,
    via: CallVia | null = null,
  ): Promise<ToolOutcome> {
    const found = findTool(deps, space, call, scope, via);
    if (!("value" in found)) return found;
    const state: CallState = {
      deps,
      space,
      call,
      scope,
      via,
      tool: found.value,
      pluginId: found.pluginId,
      key: null,
      input: undefined,
      estimate: 0,
      execInput: undefined,
    };
    state.key = idempotencyKey(state);
    const early = await fold(state, before);
    if (early !== CONTINUE) return early;

    const { live, close } = openCall(state);
    try {
      return await runLive(live);
    } catch (err) {
      return { status: "error", message: deps.redactor.redactError(err) };
    } finally {
      close();
    }
  }

  async function runLive(live: LiveCall): Promise<ToolOutcome> {
    const gated = await fold(live, gates);
    if (gated !== CONTINUE) return gated;
    const outcome = await executeTool(live);
    reportExecution(live, outcome);
    await recordCall(live, outcome);
    if (live.key && outcome.status === "ok") memo.remember(live.key, outcome);
    return outcome;
  }

  return {
    invoke: (space, call: ToolCall) => run(space, call, null),
    invokeForRun: (scope, call) =>
      run(scope.space, { ...call, origin: scope.origin, grants: scope.grants }, scope),
    async invokeForCall(space, c) {
      const via: CallVia = { kind: "call", agentId: c.agentId, callSessionId: c.callSessionId, userId: c.userId };
      try {
        const grants = await callGrants(deps, space, via);
        if (typeof grants === "string") return refused("unavailable", grants);
        const call: PipelineCall = {
          tool: c.tool,
          input: c.input,
          origin: { kind: "owner", userId: c.userId },
          grants,
          ...(c.idempotencyKey ? { idempotencyKey: c.idempotencyKey } : {}),
        };
        return await run(space, call, null, via);
      } catch (err) {
        return { status: "error", message: deps.redactor.redactError(err) };
      }
    },
    async readToolsFor(space, agentId) {
      const registry = deps.registry(space.id);
      const allowed = await allowedToolsOf(deps, space, agentId);
      if (!allowed) return [];
      const out: FastModelTool[] = [];
      for (const name of agentToolGrants(allowed, registry)) {
        const tool = registry.tool(name)?.value;
        if (tool && tool.effect === "read" && onSurface(tool, "agent"))
          out.push({ name, description: tool.description, parameters: toolParameters(tool) });
      }
      return out;
    },
    offered(spaceId, grants) {
      const registry = deps.registry(spaceId);
      const out: ToolDef[] = [];
      for (const name of grants.tools) {
        const tool = registry.tool(name)?.value;
        if (tool && onSurface(tool, "agent")) out.push(tool);
      }
      return out;
    },
  };
}
