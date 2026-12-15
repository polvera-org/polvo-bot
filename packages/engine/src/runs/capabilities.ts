// What a run can do that the words it is given depend on (#650). Every sentence of a guide or of
// the run's instructions about branches, pushing, pull requests, git or gh is gated on the one it
// needs: a run without it is told nothing about it, not forbidden something it could never do.
import type { RunScope } from "../tools/scope.js";

export interface RunCapabilities {
  /** A computer run (agent's computer design 7.1): real git and gh, and it pushes its own work. */
  computer: boolean;
  /** The run works in a git checkout on its own branch. False: a scratch folder. */
  repository: boolean;
}

/** The run's capabilities, as its scope knows them once its computer is decided. */
export function capabilitiesOf(scope: Pick<RunScope, "computer" | "checkoutPath">): RunCapabilities {
  return { computer: scope.computer?.box === true, repository: Boolean(scope.checkoutPath) };
}
