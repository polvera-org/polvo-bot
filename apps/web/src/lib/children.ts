import type { ChildState, MergeOutcome, ReviewReason } from "@polvo/shared";
import type { StatusTone } from "@polvo/ui";

/**
 * Orchestration in the owner's words: a child's state, why something is in the review queue,
 * how far back in the queue a run waits. One place, so the chat, the children strip and the
 * review screen never say it two ways.
 */

/** A child's state as a status: the words and the colour's one job. */
export function childStatus(
  state: ChildState,
  o: { queueAhead?: number | null; reviewItemId?: string | null } = {},
): { label: string; tone: StatusTone } {
  switch (state) {
    case "queued":
      return { label: queueWords(o.queueAhead ?? null), tone: "quiet" };
    case "running":
      return { label: "Working", tone: "working" };
    case "waiting":
      return { label: "Needs your OK", tone: "needs" };
    case "reported":
      return { label: "Reported", tone: "done" };
    case "conflicts":
      return { label: "Has conflicts", tone: "failed" };
    case "in_review":
      return o.reviewItemId === null
        ? { label: "Waiting for your approval", tone: "needs" }
        : { label: "In your review queue", tone: "needs" };
    case "pr_open":
      return { label: "Pull request open", tone: "done" };
    case "merged":
      return { label: "Merged", tone: "done" };
    case "rejected":
      return { label: "Rejected", tone: "quiet" };
    case "stopped":
      return { label: "Stopped", tone: "quiet" };
    case "failed":
      return { label: "Failed", tone: "failed" };
  }
}

/** "Queued, 2 ahead"; 0 reads "Queued, next"; unknown reads "Queued". */
export function queueWords(ahead: number | null): string {
  if (ahead === null) return "Queued";
  return ahead === 0 ? "Queued, next" : `Queued, ${ahead} ahead`;
}

/** One line of a `child_note` card, from the state the child was in when the note was written. */
export function noteLine(title: string, state: ChildState): string {
  switch (state) {
    case "reported":
      return `${title} reported back`;
    case "conflicts":
      return `${title} has conflicts to fix`;
    case "in_review":
      return `${title} waits for your review`;
    case "merged":
      return `${title} was merged`;
    case "pr_open":
      return `${title} opened a pull request`;
    case "rejected":
      return `You rejected ${title}`;
    case "stopped":
      return `${title} was stopped`;
    case "failed":
      return `${title} couldn't finish`;
    case "running":
      return `${title} is working again`;
    case "waiting":
      return `${title} needs your OK`;
    case "queued":
      return `${title} is waiting for a slot`;
  }
}

export interface Limits {
  mergeMaxLines: number;
  mergeMaxFiles: number;
}

const n = (x: number) => x.toLocaleString("en-US");

/** Why an item waits for the owner, in words. Numbers come from the item and the space's limits. */
export function reasonWords(
  reason: ReviewReason,
  item: { files: number; lines: number },
  limits: Limits,
): string {
  switch (reason) {
    case "lines":
      return `Changes ${n(item.lines)} lines, past the limit of ${n(limits.mergeMaxLines)}`;
    case "files":
      return `Touches ${n(item.files)} files, past the limit of ${n(limits.mergeMaxFiles)}`;
    case "ci":
      return "Changes how the project is built or checked (CI)";
    case "publish_guard":
      return "Touches a path that pushes are never allowed to change";
    case "package_scripts":
      return "Changes the scripts in package.json";
    case "sensitive_file":
      return "Touches a sensitive file";
    case "migration":
      return "Adds or changes a database migration";
    case "agent_config":
      return "Changes how an agent is set up";
    case "lead_choice":
      return "The lead asked you to look at it";
    case "owner":
      return "You pressed merge";
    case "pull_request":
      return "Its pull request is open";
  }
}

/** What happened when the owner pressed merge on a child row. */
export function mergeOutcomeWords(outcome: MergeOutcome): { title: string; variant: "success" | "info" | "warning" } {
  switch (outcome) {
    case "merged":
      return { title: "Merged into this chat's branch.", variant: "success" };
    case "queued":
      return { title: "Approved. It merges when the lead finishes its turn.", variant: "info" };
    case "conflicts":
      return { title: "It has conflicts. The child fixes them first.", variant: "warning" };
    case "changed":
      return { title: "It changed since you looked. Look again.", variant: "warning" };
    case "waiting":
      return { title: "Its pull request waits for your OK.", variant: "info" };
    case "in_review":
      return { title: "Over a limit: it is in your review queue.", variant: "info" };
  }
}

/** "+1,104 −326". */
export const diffWords = (additions: number, deletions: number) =>
  `+${n(additions)} −${n(deletions)}`;

/** "3 files", "1 file". */
export const filesWords = (files: number) => `${n(files)} ${files === 1 ? "file" : "files"}`;
