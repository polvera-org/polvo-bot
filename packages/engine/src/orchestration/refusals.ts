// Why an orchestration tool call was refused (design 11.2). Every refusal has a stable code (tests
// assert on it) and one plain sentence that says what to do next, for the model and for the owner,
// who sees it on the tool's row in the transcript. The shape is delegation's.
import type { SpaceRef } from "@polvo/kernel";
import { getAgent, getChildByThread, getThread } from "@polvo/db";
import type { Session } from "@polvo/db";

import { EngineError } from "../core/errors.js";
import type { HostToolResult } from "../extension/index.js";

export const ORCHESTRATION_REFUSALS = [
  /** The calling run may not lead: a child chat, a helper, a routine, or an agent without `can_lead`. */
  "not_lead",
  /** No child of this chat fits the name, or more than one does. */
  "unknown_child",
  /** The host cannot do it now (the run is ending, a copy could not be made, a send failed). */
  "unavailable",
  /** No agent of the space fits the name. */
  "unknown_agent",
  /** The agent is neither the caller nor on its team. */
  "not_on_team",
  /** The agent was paused by the owner. */
  "agent_paused",
  /** As many live children as the space allows. */
  "limit",
  /** The folder does not exist, is archived, or is not one the lead may use. */
  "unknown_folder",
  /** The folder is still cloning or failed to clone. */
  "folder_not_ready",
  /** A stacked child needs the lead's copy, or `base` was passed for a child with no folder. */
  "needs_repository",
  /** `pr` names a pull request whose branch is not open to a child: closed, a fork's, not polvo/*, or unreadable. */
  "pr_not_open",
  /** `pr` on a stacked child: only an independent child, which ends as its own pull request, may fix one. */
  "pr_needs_independent",
  /** `merge_child`, `sync_child` or `run_checks` on a scratch child: it has no folder. */
  "no_folder",
  /** `merge_child` on a child that changed nothing in its copy (`done`): its report is the result. */
  "nothing_to_merge",
  /** `base: "lead"` with another folder than the lead's. */
  "stacked_unavailable",
  /** The child's agent or the space has no budget left this week. */
  "budget",
  /** The lead's copy holds a merge with conflict markers that is not finished. */
  "merge_in_progress",
  /** The lead's unsaved work could not be committed, so a stacked child would miss it. */
  "commit_failed",
  /** The child is closed: its copy is gone and it never runs again. */
  "closed",
  /** The owner is reviewing the child. */
  "in_review",
  /** The child is working. */
  "child_busy",
  /** The lead's chat moved to another folder than the one the child was cut in. */
  "lead_moved",
  /** For `merge-review`'s tools: an independent child is brought up to date through its pull request. */
  "independent",
  /** For `merge-review`'s tools: a restart interrupted a merge with conflicts. */
  "merge_interrupted",
  /** For `merge-review`'s tools: the child already holds the lead's work with markers. */
  "sync_pending",
  /** `merge_child` with `conflicts: "here"` on a merge that has to go to the owner. */
  "needs_review",
  /** `merge_child` with `conflicts: "here"` and more conflicted files than the space allows. */
  "too_many_conflicts",
  /** Conflict markers are still in the files of a merge that was taken with conflicts. */
  "markers_left",
  /** The lead's copy changed while the merge moved its files: twice. */
  "lead_changed",
  /** A stacked child with a pull request proposal of its own: it is not merged into the lead too. */
  "has_proposal",
] as const;
export type OrchestrationRefusalReason = (typeof ORCHESTRATION_REFUSALS)[number];

export type OrchestrationRefusal = Extract<HostToolResult, { ok: false }> & {
  status: "refused";
  reason: OrchestrationRefusalReason;
};

export const refuse = (
  reason: OrchestrationRefusalReason,
  message: string,
): OrchestrationRefusal => ({ ok: false, status: "refused", reason, message });

/** `<first 8 of id> <title>` per child, for a sentence. */
export function childList(children: { id: string; title: string }[]): string {
  if (children.length === 0) return "You have no children.";
  return `Your children: ${children.map((c) => `${c.id.slice(0, 8)} ${c.title}`).join(", ")}.`;
}

export const sentences = {
  notLead:
    "Only a lead's own chat can start and manage children. Do this work yourself, or ask the owner.",
  unknownChild: (asked: string, list: string) =>
    `No single child of this chat is called "${asked}". ${list} Name one by its id, the first 8 characters of its id, or its title.`,
  runEnding: "The run is ending.",
  noLease: "Your copy is not held by this run right now. Try again in a moment.",
  unknownAgent: (asked: string, names: string[]) =>
    `There is no agent called "${asked}". ${names.length > 0 ? `You can spawn: ${names.join(", ")}.` : "You can spawn only yourself."}`,
  notOnTeam: (name: string, names: string[]) =>
    `${name} is not on your team, so you cannot spawn it. You can spawn: ${names.join(", ")}.`,
  paused: (name: string) => `${name} is paused by the owner. Pick another agent, or ask the owner.`,
  limit: (n: number) =>
    `You have ${n} open ${n === 1 ? "child" : "children"}, the most allowed. Merge one with merge_child, or drop one with stop_child and discard: true.`,
  spawningOff:
    "Starting children is turned off in this space (the limit is 0). Do the work yourself, or ask the owner.",
  unknownFolder: (asked: string, names: string[]) =>
    `There is no folder called "${asked}" that you can use. ${names.length > 0 ? `You can use: ${names.join(", ")}.` : "Leave out folder to use your own."}`,
  folderNotReady: (name: string) =>
    `The folder "${name}" is not ready yet (it is still being cloned, or cloning failed). Try again later, or pick another folder.`,
  scratchBase:
    "A child with no folder has no branch to start from. Leave out base, or pass folder with a repository folder.",
  prNeedsFolder:
    "A child with no folder has no pull request to fix. Leave out pr, or pass folder with a repository folder.",
  prNeedsIndependent:
    "A stacked child is merged into your branch, so it cannot push to a pull request. Pass base: \"branch\" (or another folder) to start an independent child for pull request pr.",
  prNotOpen: (why: string) => `Cannot start a child for that pull request: ${why}`,
  noFolder: (name: string) => `${name}'s work has no folder: its report is the result.`,
  nothingToMerge: (title: string) =>
    `${title} changed nothing in its folder: there is nothing to merge, its report is the result. Close it with stop_child and discard: true.`,
  noCopy: "Your chat has no copy of its folder yet. Try again from a run in a repository folder.",
  stackedUnavailable:
    "A stacked child works in your own folder. Leave out base, or leave out folder.",
  budget: (name: string, why: string) => `You can't start ${name} now: ${why}`,
  mergeInProgress: (what: string) =>
    `Finish the conflicts you took from ${what} and call merge_child for it first.`,
  commitFailed: (why: string) =>
    `Your unsaved work could not be committed, so a child cut now would miss it: ${why} Fix it and try again, or pass base: "branch".`,
  unavailable: (why: string) => `The child could not be started: ${why}`,
  closed: (title: string) => `${title} is closed: its copy is gone and it does not run again.`,
  inReview: "The owner is reviewing this child. Wait for the decision.",
  childBusy: (title: string) =>
    `${title} is still working. Wait for its report, or stop it with stop_child first.`,
  mergeBusy: (title: string) => `${title} is still working. You are woken when it reports.`,
  leadMoved: (folder: string, title: string) =>
    `Your chat is in another folder now. Switch back to ${folder} to merge ${title}, or drop it with stop_child.`,
  leadMovedSync: (folder: string, title: string) =>
    `Your chat is in another folder now. Switch back to ${folder} to sync ${title}, or drop it with stop_child.`,
  independent: "An independent child is brought up to date through its pull request.",
  takeInterrupted: (title: string) =>
    `A restart interrupted taking the conflicts of ${title} into your folder. Some files may hold its changes or conflict markers. Check them, fix or undo them, then call merge_child again.`,
  syncInterrupted: (title: string) =>
    `A restart interrupted the last sync of ${title}. Its copy may hold some of your work and some conflict markers. Tell it to check its files, then call sync_child again.`,
  childMovedDuringChecks:
    "The child's copy changed while its checks ran (the owner woke it, or it was stopped), so this result is not kept. Run the checks again when it reports.",
  syncPending: "This child already has the lead's work with conflict markers. Tell it to fix them.",
  markersLeftHere: (paths: string) =>
    `Conflict markers are still in your folder, in: ${paths}. Fix them, then call merge_child again.`,
  markersLeftChild: (paths: string) =>
    `The child has not fixed the conflict markers in: ${paths}. Tell it with message_child.`,
  needsReview: (reasons: string) =>
    `This merge has to go to the owner (${reasons}). The child must fix the conflicts first.`,
  tooManyConflicts: (n: number, max: number) =>
    `${n} files conflict, more than the ${max} you may fix here. Call sync_child, then tell the child to fix the markers.`,
  leadChanged:
    "Your folder changed during the merge. Let your other tool calls finish and call merge_child again.",
  hasProposal: (title: string) =>
    `${title} has a pull request proposal of its own, so it is not merged into your branch too. Withdraw the proposal first, or let it go out as its own pull request.`,
  mergedIntoLead: (leadTitle: string) =>
    `Merged into ${leadTitle}. It goes out with that chat's pull request.`,
};

/**
 * `detail.reason` of the owner's "Open a pull request" on a stacked child its lead merged: its copy
 * and branch are gone, and its work goes out with the lead's pull request.
 */
export const MERGED_INTO_LEAD_REFUSAL = "merged_into_lead";

/**
 * A stacked child its lead merged has no copy or branch left: its work is in the lead's branch
 * and goes out with the lead's pull request. Said as that, not as "no workspace folder".
 */
export async function refuseOnMergedChild(space: SpaceRef, session: Session): Promise<void> {
  if (!session.threadId) return;
  const threadId = session.threadId;
  const merged = await (async () => {
    const child = await getChildByThread(space, threadId);
    if (child?.state !== "merged") return null;
    const lead = await getThread(space, child.parentThreadId);
    const leadAgent = lead?.agentId ? await getAgent(space, lead.agentId) : null;
    const title = lead
      ? lead.title.trim() || (lead.isDefault ? (leadAgent?.name ?? "the lead") : "New chat")
      : "the lead's chat";
    return { leadThreadId: child.parentThreadId, title };
  })();
  if (!merged) return;
  throw new EngineError("refused", sentences.mergedIntoLead(merged.title), {
    reason: MERGED_INTO_LEAD_REFUSAL,
    leadThreadId: merged.leadThreadId,
  });
}
