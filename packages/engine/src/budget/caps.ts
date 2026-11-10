// Caps, resolved from the space's `space_settings` row and the agent's or automation's own
// overrides (null on the agent means "the space default"). Integer micro-USD throughout.
import type { RunState, EndReason } from "@polvo/kernel";

export interface ResolvedCaps {
  /** One run's own + tool + delegated cost (SAFE-9). */
  runMicrousd: number;
  /** One agent's runs since Monday 00:00 in the space's time zone. */
  agentWeekMicrousd: number;
  /** Every run and every `spend` row since Monday 00:00. */
  spaceWeekMicrousd: number;
  /** A tool call estimated above this needs approval (architecture 7.2, step 5). */
  perCallMicrousd: number;
  /** One automation's runs since 00:00 today (AUTO-13). */
  automationDayMicrousd: number;
}

export interface CapSettings {
  weekCapMicrousd: number;
  runCapMicrousd: number;
  agentWeekCapMicrousd: number;
  perCallCapMicrousd: number;
  automationDailyCapMicrousd: number;
}

export function resolveCaps(
  settings: CapSettings,
  agent?: { runCapMicrousd: number | null; weekCapMicrousd: number | null } | null,
  automation?: { dailyCapMicrousd: number | null } | null,
): ResolvedCaps {
  return {
    runMicrousd: agent?.runCapMicrousd ?? settings.runCapMicrousd,
    agentWeekMicrousd: agent?.weekCapMicrousd ?? settings.agentWeekCapMicrousd,
    spaceWeekMicrousd: settings.weekCapMicrousd,
    perCallMicrousd: settings.perCallCapMicrousd,
    automationDayMicrousd: automation?.dailyCapMicrousd ?? settings.automationDailyCapMicrousd,
  };
}

/**
 * How a run ends when cost stops it: `capped` with reason `budget` (SAFE-9). This holds whichever
 * cap bound it (its own, the agent's or space's week, or a parent's remainder). Turn limits end
 * `capped` / `turns`; that is the engine's watchdog, not this module.
 */
export const BUDGET_END: { readonly state: RunState; readonly endReason: EndReason } =
  Object.freeze({
    state: "capped",
    endReason: "budget",
  });

/** Remaining under a cap, never negative. */
export const remaining = (cap: number, spent: number): number => Math.max(0, cap - spent);

/** True when spending `estimate` more would cross `cap`, or the cap is already used up. */
export const wouldExceed = (cap: number, spent: number, estimate: number): boolean =>
  spent >= cap || spent + Math.max(0, estimate) > cap;
