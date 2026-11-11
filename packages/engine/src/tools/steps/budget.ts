// 4. Budget: the tool's own estimate against the space's and agent's caps, then the run's meter.
import { describeRefusal, formatMicrousd } from "../../budget/index.js";
import type { LiveCall, StepResult } from "./types.js";
import { CONTINUE, refused } from "./types.js";

/** The tool's estimate in whole micro-USD, never negative. Throws what the tool throws. */
export function estimateOf(s: LiveCall): number {
  return Math.max(0, Math.ceil(s.tool.estimateCost?.(s.input, s.ctx) ?? 0));
}

export async function checkBudget(s: LiveCall): Promise<StepResult> {
  const { deps, space, scope } = s;
  try {
    s.estimate = estimateOf(s);
  } catch (err) {
    return { status: "error", message: deps.redactor.redactError(err) };
  }
  const estimate = s.estimate;
  const allowed = await deps.budget.check(space, {
    ...(scope ? { agentId: scope.agentId } : {}),
    estimateMicrousd: estimate,
  });
  if (!allowed.ok)
    return refused("budget", describeRefusal(allowed, space.timezone, { estimated: true }));
  if (scope && estimate > 0 && !scope.meter.fits(estimate))
    return refused(
      "budget",
      `This call is estimated at ${formatMicrousd(estimate)}, more than is left of this run's budget.`,
    );
  return CONTINUE;
}
