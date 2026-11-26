// The process's launcher. One host has one, set where the app is composed (apps/api compose.ts);
// everything that starts a process and was not handed a launcher asks here. Module state, like
// the run-user holds: a process has one launcher by nature, and one resolution point cannot be
// forgotten at a call site.
import type { Launcher } from "./launcher.js";
import { createLocalLauncher } from "./local/index.js";

let bound: Launcher | null = null;
let fallback: Launcher | null = null;

/** Binds `launcher` as the process's launcher. Returns the function that puts the earlier one back. */
export function bindLauncher(launcher: Launcher): () => void {
  const earlier = bound;
  bound = launcher;
  return () => {
    if (bound === launcher) bound = earlier;
  };
}

/** The bound launcher. Before any `bindLauncher`: a local launcher that has proven nothing. */
export function currentLauncher(): Launcher {
  return bound ?? (fallback ??= createLocalLauncher());
}
