// Adopt before a host read (agent-computer design 8.2): during a computer run the agent commits
// in its own checkout, so a host action that reads the chat's branch (spawn, merge_child,
// sync_child, run_checks, the host commit) first takes those commits into the mirror with the
// run's lease. Standard runs never adopt here: their work is folded at run end, as before.
import { isWorkspaceError } from "@polvo/workspaces";
import type { AdoptResult, CheckoutRef, Release, Workspaces } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";

/** `EngineError.detail.reason` when adopt refused the agent's commits. */
export const ADOPT_REFUSAL = "adopt_refused";

/** Whether the session's active run is a computer run. Until the runner says so: never. */
export type IsComputerRun = (sessionId: string) => boolean;

export const neverComputerRun: IsComputerRun = () => false;

/** The sentence for an adopt refusal, or null for any other error. */
export function adoptRefusalOf(err: unknown): string | null {
  if (!isWorkspaceError(err)) return null;
  switch (err.code) {
    case "refused":
      return "polvo could not take your commits: your branch no longer starts from this chat's base. Rebase it onto the base, then try again.";
    case "toolarge":
      return "polvo could not take your commits: they are too large to copy. Make them smaller, then try again.";
    case "confinement":
      return "polvo could not take your commits: your checkout's .git points outside it (objects/info/alternates). Remove that file, then try again.";
    default:
      return null;
  }
}

/**
 * Adopts the agent's commits when `sessionId`'s run is a computer run and the caller holds its
 * lease. Null when nothing was asked. An adopt refusal throws `EngineError("refused")` with
 * `reason: ADOPT_REFUSAL`; the host action stops there, nothing is folded.
 */
export async function adoptBeforeRead(
  workspaces: Pick<Workspaces, "adoptAgentCommits">,
  isComputerRun: IsComputerRun,
  sessionId: string,
  ref: CheckoutRef,
  lease: Release | undefined,
): Promise<AdoptResult | null> {
  if (!lease || !isComputerRun(sessionId)) return null;
  try {
    return await workspaces.adoptAgentCommits(ref, { lease });
  } catch (err) {
    const why = adoptRefusalOf(err);
    if (why === null) throw err;
    throw new EngineError("refused", why, {
      reason: ADOPT_REFUSAL,
      code: isWorkspaceError(err) ? err.code : null,
    });
  }
}
