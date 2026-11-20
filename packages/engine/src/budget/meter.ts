// The live cap of one run. The engine feeds it the run's own cost (from the estimator), app tool
// costs and delegated children's costs; when the sum reaches the cap it fires once, and the engine
// stops the harness and ends the run `capped` / `budget` (BUDGET_END). A parent's cap therefore
// bounds its whole subtree (DEL-5).
import { BUDGET_END, remaining } from "./caps.js";

export interface MeterState {
  ownMicrousd: number;
  toolMicrousd: number;
  delegatedMicrousd: number;
  spentMicrousd: number;
  capMicrousd: number;
  remainingMicrousd: number;
  estimated: boolean;
  capped: boolean;
}

export interface RunMeter {
  /** The run's own cost so far (absolute, as the estimator's snapshot gives it). */
  setOwn(microusd: number, estimated: boolean): MeterState;
  addTool(microusd: number): MeterState;
  addDelegated(microusd: number): MeterState;
  /** Would a call costing `estimate` still fit? (A delegate check, a tool's estimate.) */
  fits(estimate: number): boolean;
  state(): MeterState;
}

export interface RunMeterOptions {
  capMicrousd: number;
  /** Fired once when the cap is reached. */
  onCap?: (s: MeterState, end: typeof BUDGET_END) => void;
  /** Fired once when spending crosses this share of the cap (a `budget_warning` notice). Default 0.8. */
  warnAt?: number;
  onWarn?: (s: MeterState) => void;
}

export function createRunMeter(o: RunMeterOptions): RunMeter {
  const cap = Math.max(0, Math.floor(o.capMicrousd));
  const warnAt = o.warnAt ?? 0.8;
  let own = 0;
  let tool = 0;
  let delegated = 0;
  let estimated = false;
  let capped = false;
  let warned = false;

  const state = (): MeterState => {
    const spent = own + tool + delegated;
    return {
      ownMicrousd: own,
      toolMicrousd: tool,
      delegatedMicrousd: delegated,
      spentMicrousd: spent,
      capMicrousd: cap,
      remainingMicrousd: remaining(cap, spent),
      estimated,
      capped,
    };
  };

  const settle = (): MeterState => {
    const s = state();
    if (!warned && !capped && s.spentMicrousd >= cap * warnAt && s.spentMicrousd < cap) {
      warned = true;
      o.onWarn?.(s);
    }
    // Only money spent can reach the cap: a subscription run's cap may be 0 while it has spent
    // nothing (planRun). A metered run never gets a cap of 0, so nothing changes for it.
    if (!capped && s.spentMicrousd > 0 && s.spentMicrousd >= cap) {
      capped = true;
      const final = state();
      o.onCap?.(final, BUDGET_END);
      return final;
    }
    return s;
  };

  const whole = (n: number) => Math.max(0, Math.round(n));

  return {
    setOwn(microusd, est) {
      own = Math.max(own, whole(microusd)); // cost never goes down within a run
      estimated ||= est;
      return settle();
    },
    addTool(microusd) {
      tool += whole(microusd);
      return settle();
    },
    addDelegated(microusd) {
      delegated += whole(microusd);
      return settle();
    },
    fits: (estimate) => !capped && own + tool + delegated + Math.max(0, estimate) <= cap,
    state,
  };
}
