// How a harness is paid for (`Harness.billing`, the owner's plugin setting), and what that changes
// for a run. A subscription run's own cost is not a bill: it is stored as 0 (so every spend sum
// stays right without being touched) and kept as an API-equivalent figure. Turns and wall-clock
// stop it instead of the dollar meter; real money (paid tools, metered helpers) still counts.
import type { BillingMode, Harness, HarnessBilling, RunLimits } from "@polvo/kernel";

export type EngineLimits = Omit<RunLimits, "maxCostMicrousd">;

/** The harness's declaration, `metered` when it makes none. */
export function billingOf(h: Pick<Harness, "billing"> | null | undefined): HarnessBilling {
  const b = h?.billing;
  if (!b) return { mode: "metered" };
  return b.mode === "subscription" ? b : { ...b, mode: "metered" };
}

/** `{ billing }` for `planRun`, from a harness that may be unknown (an agent with no harness). */
export const billingQuery = (
  h: Pick<Harness, "billing"> | null | undefined,
): { billing?: BillingMode } => (h?.billing ? { billing: billingOf(h).mode } : {});

export const isSubscription = (b: { mode: BillingMode }): boolean => b.mode === "subscription";

const positive = (v: number | undefined): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * The limits a run actually gets: the engine's, lowered by a subscription's own turn and
 * wall-clock limits. The engine's configuration stays the ceiling. Metered runs get the engine's.
 */
export function runLimitsFor(limits: EngineLimits, billing: HarnessBilling): EngineLimits {
  if (!isSubscription(billing)) return { ...limits };
  return {
    ...limits,
    maxTurns: positive(billing.maxTurns)
      ? Math.min(limits.maxTurns, Math.floor(billing.maxTurns))
      : limits.maxTurns,
    timeoutMs: positive(billing.timeoutMs)
      ? Math.min(limits.timeoutMs, billing.timeoutMs)
      : limits.timeoutMs,
  };
}

/**
 * `RunRequest.limits.maxCostMicrousd`: the run's cap, or Infinity for a subscription run, so the
 * harness puts no dollar cap of its own on tokens that are not billed (Claude's
 * `--max-budget-usd` is skipped for a cap that is not finite). The request is never serialized.
 */
export const harnessCostCap = (billing: HarnessBilling, capMicrousd: number): number =>
  isSubscription(billing) ? Number.POSITIVE_INFINITY : capMicrousd;
