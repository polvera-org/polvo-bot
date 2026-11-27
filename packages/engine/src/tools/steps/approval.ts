// 5. Approval: always for an outward tool, and for any call estimated above the per-call cap.
// Without an approval id the call asks for one; with one, the approval must be for this action,
// decided yes, and unused. It is consumed here: an approval authorises one execution. A voice
// call's tool call cannot ask: what would need an approval is refused, never queued.
import type { Approval, Origin } from "@polvo/kernel";
import { PluginTimeout, guard } from "@polvo/kernel";
import { getSpaceSettings } from "@polvo/db";

import { formatMicrousd } from "../../budget/index.js";
import { CALL_CANNOT_ASK } from "./call.js";
import { failuresOf } from "./failures.js";
import type { LiveCall, StepResult } from "./types.js";
import { AUTOMATION_APPROVAL_TTL_MS, CONTINUE, refused } from "./types.js";

export async function settleApproval(s: LiveCall): Promise<StepResult> {
  const { deps, space, estimate } = s;
  const overCap = estimate > 0 && (await deps.budget.needsCallApproval(space, estimate));
  if (s.tool.effect !== "outward" && !overCap) return CONTINUE;
  if (s.via) return refused("budget", CALL_CANNOT_ASK);
  return s.call.approvalId ? useApproval(s, s.call.approvalId) : askApproval(s);
}

/** The tool's `confirm` took longer than its deadline: the call is refused as blocked (H-02). */
export const CONFIRM_TIMED_OUT = "The tool's check took too long.";

/**
 * What the owner is asked: the tool's own `confirm`, or the per-call cap's sentence. `confirm` is
 * plugin code: it runs under `guard`, and a throw or a timeout is reported to the plugin's ledger.
 * A throw passes through (the pipeline answers it as an error); a timeout becomes `blocked`.
 */
async function confirmRequest(s: LiveCall) {
  const { deps, tool, input, ctx, estimate } = s;
  if (!tool.confirm)
    return {
      action: tool.title,
      summary: `This call is estimated at ${formatMicrousd(estimate)}, above the per-call limit.`,
      binding: input,
    };
  try {
    return await guard(s.pluginId, "tool.confirm", () => tool.confirm!(input, ctx));
  } catch (err) {
    failuresOf(deps).report(s.space.id, s.pluginId, "tool.confirm", err);
    if (err instanceof PluginTimeout) return { blocked: CONFIRM_TIMED_OUT };
    throw err;
  }
}

export async function askApproval(s: LiveCall): Promise<StepResult> {
  const { deps, space, call, scope, tool } = s;
  const asked = await confirmRequest(s);
  if ("blocked" in asked) return refused("blocked", deps.redactor.redact(asked.blocked));
  const settings = await getSpaceSettings(space);
  const draft = {
    origin: call.origin,
    tool: tool.name,
    ...(call.toolCallId ? { toolCallId: call.toolCallId } : {}),
    ...(scope ? { sessionId: scope.sessionId, agentId: scope.agentId } : {}),
    action: asked.action,
    summary: asked.summary,
    ...(asked.details ? { details: asked.details } : {}),
    binding: asked.binding,
    expiresInMs:
      call.origin.kind === "automation"
        ? AUTOMATION_APPROVAL_TTL_MS
        : settings.chatApprovalMinutes * 60_000,
  };
  const approvalId = scope
    ? (
        await deps.approvals.requestForRun(space, draft, {
          runId: scope.runId,
          threadId: scope.threadId,
        })
      ).id
    : (await deps.approvals.request(space, draft)).approvalId;
  return { status: "needs_approval", approvalId };
}

/** The approval as it stands now, expired on the spot if it is past its time but not swept yet. */
async function currentApproval(s: LiveCall, approvalId: string): Promise<Approval | null> {
  const { approvals } = s.deps;
  let approval: Approval;
  try {
    approval = await approvals.get(s.space, approvalId);
  } catch {
    // ignore: no such approval: null, as for one never made
    return null;
  }
  if (approval.tool !== s.tool.name || !sameOrigin(approval.origin, s.call.origin)) return approval;
  if (approval.status === "pending" && new Date(approval.expiresAt).getTime() <= Date.now()) {
    // Past its time but not swept yet: expire it now rather than keep the caller waiting.
    await approvals.sweep(s.space);
    approval = await approvals.get(s.space, approvalId);
  }
  return approval;
}

/** Why an approval does not let this call run yet, or null when it is approved. */
function notApproved(s: LiveCall, approval: Approval | null): StepResult | null {
  if (!approval) return refused("denied", "That approval does not exist.");
  if (approval.tool !== s.tool.name || !sameOrigin(approval.origin, s.call.origin))
    return refused("denied", "That approval is for another action.");
  if (approval.status === "pending") return { status: "needs_approval", approvalId: approval.id };
  if (approval.status === "expired") return refused("expired", "The approval expired unanswered.");
  if (approval.status !== "approved") return refused("denied", "The owner did not approve this.");
  return null;
}

export async function useApproval(s: LiveCall, approvalId: string): Promise<StepResult> {
  const { deps, space, call, scope, tool } = s;
  const approval = await currentApproval(s, approvalId);
  const no = notApproved(s, approval);
  if (no) return no;
  const ok = approval!;
  // Checked and marked used in one statement: an approval authorises one execution.
  const used = await deps.approvals.consume(space, ok.id, {
    tool: tool.name,
    ...(scope ? { runId: scope.runId } : {}),
    ...(call.origin.kind === "automation"
      ? { automationRunId: call.origin.automationRunId, nodeId: call.origin.nodeId }
      : {}),
  });
  if (!used) return refused("denied", "That approval was already used.");
  s.ctx.approved = { approvalId: ok.id, binding: ok.binding };
  // A tool without its own `confirm` was approved on its input as it was then (the
  // binding): execute exactly that, never an input changed after the approval.
  if (!tool.confirm) {
    const bound = tool.input.safeParse(ok.binding);
    if (!bound.success) return refused("denied", "That approval does not match this tool's input.");
    s.execInput = bound.data;
  }
  return CONTINUE;
}

/** An approval is for one origin: the same automation node, or the same kind of caller. */
export function sameOrigin(a: Approval["origin"], b: Origin): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "automation" && b.kind === "automation")
    return a.automationRunId === b.automationRunId && a.nodeId === b.nodeId;
  return true;
}
