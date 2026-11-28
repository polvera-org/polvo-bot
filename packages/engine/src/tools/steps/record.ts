// 8. Record: the cost against the run (also of a call that failed after spending, once), and an
// audit row for an outward tool (SAFE-11). A voice call's tool call has no run: its cost is spend
// `voice` toward the agent's week, and every one gets an audit row naming the call.
import type { ToolOutcome } from "@polvo/kernel";
import { addRunToolCost } from "@polvo/db";

import type { AuditRow } from "../../audit/index.js";
import type { CallVia, LiveCall } from "./types.js";

type Actor = AuditRow["actor"];

/** Who the audit row names: the run's or the call's agent, else the automation or owner that called. */
export function auditActor(s: Pick<LiveCall, "scope" | "call" | "via">): Actor {
  const { scope, call } = s;
  if (scope) return { kind: "agent", ref: scope.agentId };
  if (s.via) return { kind: "agent", ref: s.via.agentId };
  if (call.origin.kind === "automation")
    return { kind: "automation", ref: call.origin.automationId };
  if (call.origin.kind === "owner") return { kind: "owner", ref: call.origin.userId };
  return { kind: "system" };
}

const spentBy = (outcome: ToolOutcome): number =>
  outcome.status === "ok" || outcome.status === "error" ? (outcome.costMicrousd ?? 0) : 0;

/** A voice call's tool call: its spend toward the agent's week, and its audit row. */
async function recordForCall(s: LiveCall, outcome: ToolOutcome, via: CallVia): Promise<void> {
  const { deps, space, call, tool, ctx } = s;
  const spentNow = spentBy(outcome);
  if (spentNow > 0)
    await deps.budget
      .record(space, {
        kind: "voice",
        microusd: spentNow,
        estimated: false,
        ref: `call:${via.callSessionId}:tool:${ctx.callId}`,
        agentId: via.agentId,
      })
      .catch((err: unknown) => deps.log.error({ err }, "could not record a call's tool cost"));
  await deps.audit.record(space, {
    actor: auditActor(s),
    action: `tool.${tool.name}`,
    target: via.callSessionId,
    detail: {
      ok: outcome.status === "ok",
      ...(outcome.status === "error" ? { error: outcome.message } : {}),
      via: "call",
      callSessionId: via.callSessionId,
      ...(call.origin.kind === "owner" ? { userId: call.origin.userId } : {}),
    },
  });
}

export async function recordCall(s: LiveCall, outcome: ToolOutcome): Promise<void> {
  const { deps, space, scope, call, tool, ctx } = s;
  if (s.via) return recordForCall(s, outcome, s.via);
  const spentNow = spentBy(outcome);
  if (spentNow > 0 && scope) {
    scope.meter.addTool(spentNow);
    await addRunToolCost(space, scope.runId, spentNow).catch((err: unknown) =>
      deps.log.error({ err }, "could not record a tool's cost"),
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
