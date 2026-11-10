// Why a `delegate` call was refused. Every refusal has a typed reason and one sentence that works
// for two readers: the model, which has to decide what to do next, and the owner, who sees the
// same sentence on the tool's row in the transcript.
import type { HostToolResult } from "../extension/index.js";

export const DELEGATION_REFUSALS = [
  /** No row in `delegation_edges` from the caller to the agent it asked for (DEL-3). */
  "no_line",
  /** The name fits more than one agent the caller may ask. */
  "ambiguous",
  /** The agent is already in the current chain of handoffs (DEL-6). */
  "loop",
  /** The task has been handed on as often as it may be (DEL-6). */
  "depth",
  /** The agent is set up for another workspace than the one the caller works in. */
  "cross_workspace",
  /** This run already has a helper at work: one child at a time. */
  "busy",
  /** The caller's run, the helper's week or the space's week has no room left (DEL-5). */
  "budget",
  /** The helper could not be started (its harness is off, the app is shutting down). */
  "unavailable",
] as const;
export type DelegationRefusalReason = (typeof DELEGATION_REFUSALS)[number];

export type DelegationRefusal = Extract<HostToolResult, { ok: false }> & {
  status: "refused";
  reason: DelegationRefusalReason;
};

export const refuse = (reason: DelegationRefusalReason, message: string): DelegationRefusal => ({
  ok: false,
  status: "refused",
  reason,
  message,
});

/** "Scout, Quill." or the sentence for an agent with no one to ask. */
export function whoCanBeAsked(names: string[]): string {
  return names.length > 0
    ? `You can ask: ${names.join(", ")}.`
    : "There is no one you can ask, so do this yourself.";
}

export const sentences = {
  noLine: (asked: string, allowed: string[]) =>
    `You can't ask ${asked}: no line from you to ${asked}. ${whoCanBeAsked(allowed)}`,
  ambiguous: (asked: string, slugs: string[]) =>
    `More than one agent you can ask is called ${asked}. Say which one by its slug: ${slugs.join(", ")}.`,
  loop: (name: string, others: string[]) =>
    `You can't ask ${name}: ${name} is already part of this chain of handoffs, and work may not go round in a circle. ${
      others.length > 0
        ? `Do it yourself, or ask: ${others.join(", ")}.`
        : "Do it yourself and report back."
    }`,
  depth: (max: number) =>
    `You can't hand this on: it has already been handed on ${max} ${max === 1 ? "time" : "times"}, which is the limit. Do it yourself and report back.`,
  crossWorkspace: (name: string, theirs: string, yours: string) =>
    `You can't ask ${name} from here: ${name} works in ${theirs} and you are working in ${yours}. Handing work across workspaces is not available. Do it yourself, or tell the owner this needs ${name}.`,
  busy: (name: string) =>
    `${name} is still working on what you handed over, and you can have one helper at a time. Call wait with the handle you were given, then ask again.`,
  parentBudget: (left: string, needed: string) =>
    `You have ${left} left of this run's budget, and handing work to a helper needs at least ${needed}. Finish what you can yourself and tell the owner the budget is nearly used up.`,
  helperBudget: (name: string, why: string) => `You can't ask ${name} now: ${why}`,
  unavailable: (name: string, why: string) => `${name} can't start right now: ${why}`,
};
