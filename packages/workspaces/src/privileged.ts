// The setpriv command line for the engine's checks and sandbox, which still start their own
// processes. Workspaces itself starts everything through the launcher (proc.ts). Deleted by
// sub-step 2c of docs/plans/project-structure/01-launcher.spec.md, when those callers move to the
// launcher; until then this file is on the `polvo/no-spawn` legacy list in eslint.config.js.
import { dropPrivileges } from "@polvo/kernel/harness";

import { assertRunAs, type RunAs } from "./proc.js";

/**
 * The command line that runs `bin args` as `runAs`: the kernel's `dropPrivileges`, the one setpriv
 * line every run-user child gets (its comment gives the flags and why), after refusing an id that
 * is not a non-negative integer. Linux only: `setpriv` does not exist on macOS, where runAs is
 * always null.
 */
export function privilegedCommand(
  bin: string,
  args: string[],
  runAs: RunAs | null,
  setprivBin?: string,
  o: { allowUserNamespace?: boolean } = {},
): { bin: string; args: string[] } {
  if (!runAs) return { bin, args };
  assertRunAs(runAs);
  return dropPrivileges(bin, args, runAs, setprivBin, o);
}
