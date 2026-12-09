// Errors this package throws at its callers (the API). Each has a stable `code`, and a
// `message` written for the owner: the API can show it as it is.
import { CodedError } from "@polvo/base";
import type { CodedErrorOptions } from "@polvo/base";

import type { GraphIssue } from "./graph/validate.js";

export type AutomationErrorCode =
  /** No automation, run or bundle entry with that id in this space. */
  | "not_found"
  /** The graph has problems. `issues` lists them, each pointing at a node where it can. */
  | "invalid_graph"
  /** A run of this automation is still in progress (AUTO-7). */
  | "already_running"
  /** The space's week or the automation's day is used up (AUTO-13). */
  | "over_budget"
  /** The run is in a state the action does not apply to (cancel a finished run, retry a running one). */
  | "wrong_state"
  /** A plugin the automation needs is switched off. */
  | "plugin_disabled"
  /** The copy was edited; replacing it needs `force` after the owner saw the difference (PLG-7). */
  | "edited"
  /**
   * A step needs an agent the owner deleted. Only the owner adds it back (from the Market): no
   * install, update, reset or setting change does (#100).
   */
  | "agent_deleted"
  /** The space is not open in this process. */
  | "space_closed"
  | "invalid_input";

/**
 * What the owner reads when something needs agents they deleted (`agent_deleted`, and the API's
 * `BundledAgents` for a plugin's tool): who, and that only adding them again from the Market brings
 * them back.
 */
export function deletedAgentsMessage(names: readonly string[]): string {
  const who =
    names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  const one = names.length === 1;
  return `${who} ${one ? "was" : "were"} deleted from this space. Add ${one ? "it" : "them"} again from the Market first: polvo does not bring back an agent you deleted.`;
}

export class AutomationError extends CodedError<AutomationErrorCode> {
  readonly issues: GraphIssue[];
  constructor(
    code: AutomationErrorCode,
    message: string,
    issues: GraphIssue[] = [],
    options?: CodedErrorOptions<Record<string, unknown>>,
  ) {
    super(code, message, options);
    this.name = "AutomationError";
    this.issues = issues;
  }
}

export { errorMessage as errorText } from "@polvo/base";
