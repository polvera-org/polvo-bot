// 8. Record: the cost against the run (also of a call that failed after spending, once), and an
// audit row for an outward tool (SAFE-11).
import type { ToolOutcome } from "@polvo/kernel";
import { addRunToolCost } from "@polvo/db";

import type { AuditRow } from "../../audit/index.js";
import { inSpace } from "../../core/context.js";
import type { LiveCall } from "./types.js";

type Actor = AuditRow["actor"];

/** Who the audit row names: the run's agent, else the automation or owner that called. */
export function auditActor(s: Pick<LiveCall, "scope" | "call">): Actor {
  const { scope, call } = s;
  if (scope) return { kind: "agent", ref: scope.agentId };
  if (call.origin.kind === "automation")
    return { kind: "automation", ref: call.origin.automationId };
  if (call.origin.kind === "owner") return { kind: "owner", ref: call.origin.userId };
  return { kind: "system" };
}

const spentBy = (outcome: ToolOutcome): number =>
  outcome.status === "ok" || outcome.status === "error" ? (outcome.costMicrousd ?? 0) : 0;

export async function recordCall(s: LiveCall, outcome: ToolOutcome): Promise<void> {
  const { deps, space, scope, call, tool, ctx } = s;
  const spentNow = spentBy(outcome);
  if (spentNow > 0 && scope) {
    scope.meter.addTool(spentNow);
    await inSpace(space, (db) => addRunToolCost(db, scope.runId, spentNow)).catch((err: unknown) =>
      deps.log.error({ err: deps.redactor.redactError(err) }, "could not record a tool's cost"),
    );
  }
  if (tool.effect !== "outward") return;
  await deps.audit.record(space, {
    actor: auditActor(s),
    action: `tool.${tool.name}`,
    target: ctx.approved?.approvalId ?? null,
    detail: {
      ok: outcome.status === "ok",
      ...(outcome.status === "error" ? { error: outcome.message } : {}),
      ...(scope ? { runId: scope.runId, sessionId: scope.sessionId } : {}),
      ...(call.origin.kind === "automation"
        ? { automationRunId: call.origin.automationRunId, nodeId: call.origin.nodeId }
        : {}),
      approvalId: ctx.approved?.approvalId ?? null,
    },
  });
}
