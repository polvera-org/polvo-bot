import { usePlugins, type Plugin } from "../../api";
import { joinNames } from "../../routes/plugins/model";

/**
 * The programs agents think with, as this space has them: one per plugin that provides a
 * `harness`. Read from `GET /api/plugins` each time, never stored: whether a program is ready is
 * the server's answer, so a reload, a second device or an install that never finished all see
 * the same thing. Setup's Connect step and the Harnesses list on Settings, Plugins both read it.
 */

/** A program in one word: what the owner has to do about it, if anything. */
export type ProgramStatus = "ready" | "sign-in" | "not-installed" | "off" | "problem";

export interface ProgramState {
  plugin: Plugin;
  status: ProgramStatus;
  /** The status in the owner's words: "Ready", "Needs you to sign in". */
  words: string;
  /** Its approvals are on "Approve automatically": named on its row (plan invariant 5). */
  worksWithoutAsking: boolean;
}

export const isProgramPlugin = (p: Plugin): boolean => p.provides.includes("harness");

/** The real API names the check `signed-in`; an older mock said `signedin`. */
const SIGNED_IN = /^signed-?in$/;

/** Where a program stands, from its plugin as `GET /api/plugins` answers it. */
export function programStatus(p: Plugin): ProgramStatus {
  if (!p.state.enabled) return "off";
  const health = p.status.health;
  const checks = health?.checks ?? [];
  if (checks.some((c) => c.id === "installed" && c.state === "problem")) return "not-installed";
  if (checks.some((c) => SIGNED_IN.test(c.id) && c.state === "problem")) return "sign-in";
  if (!p.status.error && health?.status === "ok") return "ready";
  return "problem";
}

const WORDS: Record<ProgramStatus, string> = {
  ready: "Ready",
  "sign-in": "Needs you to sign in",
  "not-installed": "Not installed",
  off: "Switched off",
  problem: "Needs attention",
};

export function programState(p: Plugin): ProgramState {
  const status = programStatus(p);
  return {
    plugin: p,
    status,
    words: WORDS[status],
    worksWithoutAsking: p.state.enabled && p.state.config.approvals === "auto",
  };
}

/** Switched on first, then in the server's order. */
export function programsOf(plugins: Plugin[]): ProgramState[] {
  const programs = plugins.filter(isProgramPlugin).map(programState);
  return [
    ...programs.filter((p) => p.plugin.state.enabled),
    ...programs.filter((p) => !p.plugin.state.enabled),
  ];
}

/**
 * Settings' value for the Plugins row: "Claude Code, ready", or that nothing is. Not ready is the
 * one thing Settings warns about (a lime dot in its sidebar, "Not connected" on its home).
 */
export function connectionValue(programs: ProgramState[]): { ready: boolean; words: string } {
  const ready = programs.filter((p) => p.status === "ready");
  if (ready.length > 0)
    return { ready: true, words: `${joinNames(ready.map((p) => p.plugin.name))}, ready` };
  return { ready: false, words: "Not connected" };
}

/** The space's program plugins and whether any is ready, from `GET /api/plugins`. */
export function useProgramPlugins(): {
  programs: ProgramState[];
  anyReady: boolean;
  isPending: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const q = usePlugins();
  const programs = programsOf(q.data ?? []);
  return {
    programs,
    anyReady: programs.some((p) => p.status === "ready"),
    isPending: q.isPending,
    isError: q.isError,
    refetch: () => void q.refetch(),
  };
}
