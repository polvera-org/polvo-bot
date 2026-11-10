// Every paid call goes through here: `Budget.check` with the call's estimate before it, the actual
// cost after it. Money is whole micro-USD. Ported in spirit from cib's reserve/settle budget
// adapter (`@cib/budget`), which this replaces with the kernel's `Budget` service.
//
// Recording. A call made for an agent's run (`ctx.run` set) is not recorded here: the tool returns
// its total as `costMicrousd` and the engine adds it to the run's tool cost; when the stage fails
// after paid calls, the error carries the total instead (`withSpend`). A call with no run
// behind it (an automation step) has nowhere else to land, so each call is recorded with
// `Budget.record({ kind: "node" })` and the total is also returned for the automation run.
import { Budget, type ToolCallContext } from "@polvo/kernel";

import { ClientError } from "./clients/types.js";

/** A paid call was refused by the budget. Stages stop spending and keep what they have. */
export class BudgetRefused extends Error {
  readonly code = "budget_refused";
  constructor(message: string) {
    super(message);
    this.name = "BudgetRefused";
  }
}

export interface Meter {
  /**
   * Runs one paid call. Refused by the budget: throws BudgetRefused without calling, and every
   * later call is refused too. `fn` returns the provider's billed cost, or null when unknown (the
   * estimate is counted, marked estimated).
   */
  paid<T>(
    what: string,
    estimateMicrousd: number,
    fn: () => Promise<{ value: T; costMicrousd: number | null }>,
  ): Promise<T>;
  /** Whole micro-USD spent so far in this tool call. */
  readonly total: number;
  /** Paid calls made. */
  readonly calls: number;
  /** True once the budget refused a call. */
  readonly refused: boolean;
}

export function createMeter(
  ctx: Pick<ToolCallContext, "services" | "space" | "run" | "idempotencyKey">,
  stage: string,
): Meter {
  const budget = ctx.services.maybe(Budget);
  let total = 0;
  let calls = 0;
  let refused: string | null = null;

  const record = async (microusd: number, estimated: boolean) => {
    const amount = Math.max(0, Math.round(microusd));
    total += amount;
    if (!ctx.run && budget && amount > 0)
      await budget.record(ctx.space, {
        kind: "node",
        microusd: amount,
        estimated,
        ref: `research:${stage}:${ctx.idempotencyKey}:${calls}`,
      });
  };

  return {
    async paid(what, estimateMicrousd, fn) {
      if (refused) throw new BudgetRefused(refused);
      const estimate = Math.max(0, Math.round(estimateMicrousd));
      if (!budget) {
        refused = `${what}: no budget service, paid calls are off`;
        throw new BudgetRefused(refused);
      }
      const ok = await budget.check(ctx.space, {
        estimateMicrousd: estimate,
        ...(ctx.run ? { agentId: ctx.run.agentId } : {}),
      });
      if (!ok.ok) {
        refused = `${what}: the ${ok.cap.replace("_", " ")} budget is used up`;
        throw new BudgetRefused(refused);
      }
      calls++;
      try {
        const { value, costMicrousd } = await fn();
        await record(costMicrousd ?? estimate, costMicrousd === null);
        return value;
      } catch (err) {
        // A definite refusal is free; anything else may have been served, so it counts.
        if (err instanceof ClientError) {
          if (err.costMicrousd !== null) await record(err.costMicrousd, false);
          else if (err.billed === "unknown") await record(estimate, true);
        } else await record(estimate, true);
        throw err;
      }
    },
    get total() {
      return total;
    },
    get calls() {
      return calls;
    },
    get refused() {
      return refused !== null;
    },
  };
}
