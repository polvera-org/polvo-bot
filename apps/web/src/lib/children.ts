import type {
  ChildDto,
  ChildState,
  MergeOutcome,
  ProposalDto,
  ProposalOutcome,
  ReviewReason,
} from "@polvo/shared";
import type { StatusTone } from "@polvo/ui";

import { ApiError, errorMessage } from "../api/client";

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
      return { label: "Done", tone: "done" };
    case "conflicts":
      return { label: "Has conflicts", tone: "failed" };
    case "in_review":
      return o.reviewItemId === null
        ? { label: "Waiting for your approval", tone: "needs" }
        : { label: "In your review queue", tone: "needs" };
    case "pr_open":
      // Its pull request waits for a merge on GitHub, not for the owner (#499).
      return { label: "Waiting for a merge", tone: "quiet" };
    case "merged":
      return { label: "Merged", tone: "done" };
    case "rejected":
      return { label: "Rejected", tone: "quiet" };
    case "stopped":
      return { label: "Stopped", tone: "quiet" };
    case "failed":
      return { label: "Failed", tone: "failed" };
    case "done":
      return { label: "Done", tone: "quiet" };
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
    case "done":
      return `${title} is done`;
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
      return { title: "Asked for its pull request. Approve it in its chat.", variant: "info" };
    case "in_review":
      return { title: "Over a limit: it is in your review queue.", variant: "info" };
  }
}

/** The `details.reason` of a refusal (409), or null. */
export function refusalReason(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const d = err.details;
  return typeof d === "object" && d !== null && typeof (d as { reason?: unknown }).reason === "string"
    ? (d as { reason: string }).reason
    : null;
}

/**
 * A refused child or review action, as a plain sentence for the owner. The server's own sentences
 * are written for the lead's model (they name tools like `stop_child`), so the known reasons get
 * the owner's words here; anything else falls back to `errorMessage`.
 */
export function refusalWords(err: unknown, fallback: string, title?: string): string {
  const it = title ?? "This child";
  switch (refusalReason(err)) {
    case "not_open":
      return "Someone already decided this one. The list now shows where it stands.";
    case "wrong_kind":
      return "That answer doesn't fit this item. The list now shows what it needs.";
    case "closed":
      return `${it} is already closed: its copy is gone.`;
    case "child_busy":
      return `${it} is still working. Wait for its report, or stop it first.`;
    case "in_review":
      return `${it} is in your review queue. Decide it there.`;
    case "lead_moved":
      return "The lead's chat moved to another folder, so this can't merge here.";
    case "needs_repository":
      return "This needs a folder that is a git repository.";
    case "no_folder":
      return `${it} has no folder: its report is the result, there is nothing to merge.`;
    case "nothing_to_merge":
      return `${it} changed nothing: its report is the result, there is nothing to merge.`;
  }
  if (err instanceof ApiError && err.code === "validation_error")
    return "Something in that answer isn't valid. Check it and try again.";
  return errorMessage(err, fallback);
}

/** "+1,104 −326". */
export const diffWords = (additions: number, deletions: number) =>
  `+${n(additions)} −${n(deletions)}`;

/** "3 files", "1 file". */
export const filesWords = (files: number) => `${n(files)} ${files === 1 ? "file" : "files"}`;

/* ---- what the owner can do with a child next ---- */

/** The fields of a child that decide what the owner can do with it next. */
export type ChildFacts = Pick<
  ChildDto,
  | "kind"
  | "state"
  | "closed"
  | "files"
  | "commits"
  | "canOpenPr"
  | "branch"
  | "workspaceName"
  | "reviewItemId"
> &
  Partial<Pick<ChildDto, "prUrl">>;

/** What the owner can do with a child now, and one plain sentence that says so. */
export interface ChildNext {
  /** What happens next, for the row. Null while it works or once it is closed. */
  words: string | null;
  /** Offer a link to its chat that says "Read its report". */
  report: boolean;
  /** Merge into this chat's work (stacked, with changes). */
  merge: boolean;
  /**
   * Close it: its copy goes, its branch stays. Offered on every row that is not working and has no
   * decision of the owner's open on it, so a stale row never gets stuck (#499).
   */
  close: boolean;
}

const NOTHING: ChildNext = { words: null, report: false, merge: false, close: false };

/** The fields of a proposal that say where a child's pull request stands. */
export type ProposalFacts = Pick<ProposalDto, "state" | "unpushed">;

/**
 * A child whose work is proposed as a pull request on its lead: the proposal decides what is next
 * (pr-proposals design 2.8). It neither merges nor gets another pull request: one branch never
 * goes out twice. The row's pill says the state; these words only say what to do about it. Close
 * only once nothing waits on the owner (`proposalWaits`): open with nothing to send, or ended.
 */
function proposedNext(p: ProposalFacts): ChildNext | null {
  switch (p.state) {
    case "proposed":
      return { ...NOTHING, words: "Decide on its pull request in Changes, under Pull requests." };
    case "approved":
    case "publishing":
      return { ...NOTHING, words: null };
    case "open":
      return {
        ...NOTHING,
        words: p.unpushed
          ? "New commits wait for your OK in Changes, under Pull requests."
          : null,
        // New commits to send are a decision of the owner's: it is answered, not closed.
        close: !p.unpushed,
      };
    case "merged":
      return { ...NOTHING, words: "Its pull request is merged. It closes by itself.", close: true };
    case "closed":
      return {
        ...NOTHING,
        words: "Its pull request was closed without being merged.",
        close: true,
      };
    case "failed":
      return { ...NOTHING, words: "Retry its pull request in Changes, under Pull requests." };
    case "blocked":
      return {
        ...NOTHING,
        words: "The pull request under it will not land. Decide it in Changes, under Pull requests.",
      };
    default:
      return null;
  }
}

/**
 * Whether the row shows how far behind its branch is and its checks: not once its pull request
 * is merged or closed (#499), when neither says anything any more.
 */
export const showsBranchFacts = (proposal?: ProposalFacts | null): boolean =>
  proposal?.state !== "merged" && proposal?.state !== "closed";

/** At work, or waiting on the owner's OK in its chat: not something to close. */
const BUSY = new Set<ChildState>(["queued", "running", "waiting"]);

/** Ran and ended: its work stays as it is until someone writes to it again. */
const FINISHED = new Set<ChildState>(["reported", "stopped", "failed", "done"]);

/**
 * The child changed nothing in its copy: no unsaved files, no commits. Such a child is `done`
 * when it reports now; one that reported before that rule still reads `reported`, so the web
 * checks the numbers too.
 */
export const changedNothing = (c: Pick<ChildDto, "kind" | "files" | "commits">) =>
  c.kind === "scratch" || (c.files === 0 && c.commits === 0);

/** "3 files", or "its work" when every change is already committed (the count is unsaved files). */
const workWords = (c: Pick<ChildDto, "files">) => (c.files > 0 ? filesWords(c.files) : "its work");

/**
 * The next step of a child, by kind and state. The word "merge" shows only for a stacked child
 * with changes: it merges into this chat's work. An independent one with changes waits on its
 * lead, which has it pushed and its pull request opened: nothing for the owner to ask (#517).
 * A child that changed nothing (research, a scratch child) is finished: its report is
 * the result and closing it is all that is left. A child whose work is proposed as a pull request
 * (`proposal`, live) waits on that proposal instead.
 */
export function childNext(c: ChildFacts, proposal?: ProposalFacts | null): ChildNext {
  if (c.closed) return NOTHING;
  const proposed = proposal ? proposedNext(proposal) : null;
  // A child at work, or waiting on the owner's OK, is never closed from its row, whatever its
  // proposal says.
  if (proposed) return BUSY.has(c.state) ? { ...proposed, close: false } : proposed;
  switch (c.state) {
    case "conflicts":
      return {
        ...NOTHING,
        words: "Its work clashes with this chat's. The lead brings it up to date, then it fixes the clash.",
        close: true,
      };
    case "in_review":
      return {
        ...NOTHING,
        words:
          c.reviewItemId === null
            ? "Its pull request waits for your OK, in its chat."
            : "Waits for you in the review queue.",
      };
    case "pr_open":
      // Merged on GitHub, the server closes it (#499); Close is there for one the owner drops.
      return {
        ...NOTHING,
        words: "Its pull request waits for a merge on GitHub. It closes by itself once merged.",
        close: true,
      };
    default:
      break;
  }
  if (!FINISHED.has(c.state)) return NOTHING;
  if (c.state === "failed")
    return { ...NOTHING, words: "Didn't finish · open its chat to see why", close: true };
  const ended = c.state === "stopped" ? "Stopped" : "Finished";
  if (changedNothing(c)) return { ...NOTHING, words: ended, report: true, close: true };
  const work = workWords(c);
  if (c.kind === "stacked")
    return {
      ...NOTHING,
      words: `${ended} · ${work} ready to merge into this chat`,
      merge: true,
      close: true,
    };
  // Its pull request was closed without being merged (or it went back to work after one): pushed.
  if (c.prUrl) return { ...NOTHING, words: `${ended} · ${work} changed, see its pull request`, close: true };
  if (!c.canOpenPr) {
    const folder = c.workspaceName ?? "Its folder";
    const stays = c.branch ? `: its work stays on ${c.branch}` : "";
    return {
      ...NOTHING,
      words: `${ended} · ${work} changed. ${folder} has no remote to push to, so no pull request${stays}.`,
      close: true,
    };
  }
  return {
    ...NOTHING,
    words: `${ended} · ${work} changed, not pushed yet`,
    close: true,
  };
}

/**
 * A stacked child that finished with changes and waits for the owner's merge or close: the
 * "ready to merge into this chat" row. The review page lists these next to the queue's items
 * (the engine's `waitsForMerge` is the same rule).
 */
export const waitsForMerge = (c: ChildFacts): boolean => childNext(c).merge;

/** Where a child stands, for the one line of the closed strip. Order is the order they show in. */
type Bucket = "working" | "queued" | "you" | "finished" | "conflicts" | "failed" | "pr" | "closed";

const BUCKET_WORDS: Record<Bucket, string> = {
  working: "working",
  queued: "waiting for a slot",
  you: "waiting for you",
  finished: "finished",
  conflicts: "with conflicts",
  failed: "didn't finish",
  pr: "waiting for a merge",
  closed: "closed",
};

/** The fields of a child its bucket is read from. */
type BucketFacts = Pick<ChildDto, "state" | "closed">;

/**
 * Where a child whose pull request is out stands, by its proposal: one the owner approved or that
 * is open waits for a merge; one merged or closed is finished. Null: the child's state says.
 */
function proposalBucket(p: ProposalFacts | null | undefined): Bucket | null {
  switch (p?.state) {
    case "approved":
    case "publishing":
    case "open":
      return "pr";
    case "merged":
    case "closed":
      return "finished";
    default:
      return null;
  }
}

/**
 * Only a real decision waits for the owner (#499): an OK, a review item, a proposal to answer or
 * new commits to send. An open pull request waits for a merge on GitHub; conflicts and a failure
 * have counts of their own.
 */
function bucketOf(c: BucketFacts, proposal?: ProposalFacts | null): Bucket {
  if (c.closed) return "closed";
  if (proposal && proposalWaits(proposal)) return "you";
  switch (c.state) {
    case "running":
      return "working";
    case "queued":
      return "queued";
    case "waiting":
      return "you";
    case "in_review":
      return proposalBucket(proposal) ?? "you";
    case "pr_open":
      return proposalBucket(proposal) ?? "pr";
    case "reported":
    case "stopped":
    case "done":
      return "finished";
    case "conflicts":
      return "conflicts";
    case "failed":
      return "failed";
    case "merged":
    case "rejected":
      return "closed";
  }
}

/** The child waits on a decision of the owner's: its face and count say "needs you". */
export const needsYou = (c: BucketFacts, proposal?: ProposalFacts | null): boolean =>
  bucketOf(c, proposal) === "you";

/** A child's live proposal, or null; the strip reads it from the lead's proposals. */
export type ProposalOf<C> = (c: C) => ProposalFacts | null;

const helpers = (n: number) => `${n} ${n === 1 ? "helper" : "helpers"}`;

/**
 * The children the strip shows: every one not closed yet. Closed ones (merged, rejected, closed
 * by the owner) are done with and would otherwise pile up in the count for good.
 */
export const openChildren = <C extends Pick<ChildDto, "closed">>(children: readonly C[]): C[] =>
  children.filter((c) => !c.closed);

/** One count of the summary: its words ("waiting for a slot"), how many, and who (each once). */
export interface ChildGroup {
  words: string;
  count: number;
  agents: { id: string; name: string }[];
}

type GroupFacts = Pick<ChildDto, "state" | "closed" | "agentId" | "agentName">;

/**
 * The open children in counts, in the strip's order. Closed ones are left out (`openChildren`).
 * `proposalOf` gives each child's pull request proposal, which can say more than its state.
 */
export function childrenGroups<C extends GroupFacts>(
  all: readonly C[],
  proposalOf: ProposalOf<C> = () => null,
): ChildGroup[] {
  const groups = new Map<Bucket, ChildGroup>();
  for (const c of openChildren(all)) {
    const b = bucketOf(c, proposalOf(c));
    const g = groups.get(b) ?? { words: BUCKET_WORDS[b], count: 0, agents: [] };
    g.count += 1;
    if (!g.agents.some((a) => a.id === c.agentId))
      g.agents.push({ id: c.agentId, name: c.agentName });
    groups.set(b, g);
  }
  return (Object.keys(BUCKET_WORDS) as Bucket[]).flatMap((b) => groups.get(b) ?? []);
}

/**
 * "1 helper finished", "2 helpers: 1 working, 1 finished". The web calls children helpers. Closed
 * children are left out (`openChildren`); with none open it is the empty string.
 */
export function childrenSummary<C extends GroupFacts>(
  all: readonly C[],
  proposalOf: ProposalOf<C> = () => null,
): string {
  const groups = childrenGroups(all, proposalOf);
  const total = groups.reduce((n, g) => n + g.count, 0);
  if (groups.length === 0) return "";
  if (groups.length === 1) return `${helpers(total)} ${groups[0]!.words}`;
  return `${helpers(total)}: ${groups.map((g) => `${g.count} ${g.words}`).join(", ")}`;
}

/** The summary as a label, then who is in each count: "…. Working: Bram. Waiting for a slot: Ada." */
export function childrenLabel<C extends GroupFacts>(
  all: readonly C[],
  proposalOf: ProposalOf<C> = () => null,
): string {
  const who = childrenGroups(all, proposalOf).map((g) => {
    const names = g.agents.map((a) => a.name).join(", ");
    return ` ${g.words[0]!.toUpperCase()}${g.words.slice(1)}: ${names}.`;
  });
  return `${childrenSummary(all, proposalOf)}.${who.join("")}`;
}

/* ---- pull request proposals ---- */

/** A proposal's state as a status: lime waits on the owner, sky is on its way, flame failed. */
export function proposalStatus(p: ProposalFacts): { label: string; tone: StatusTone } {
  switch (p.state) {
    case "proposed":
      return { label: "Waits for your OK", tone: "needs" };
    case "approved":
      return { label: "Approved", tone: "working" };
    case "publishing":
      return { label: "Going out", tone: "working" };
    case "open":
      return p.unpushed
        ? { label: "New commits to send", tone: "needs" }
        : { label: "Pull request open", tone: "done" };
    case "merged":
      return { label: "Merged", tone: "done" };
    case "closed":
      return { label: "Closed", tone: "quiet" };
    case "failed":
      return { label: "Didn't go out", tone: "failed" };
    case "rejected":
      return { label: "Rejected", tone: "quiet" };
    case "withdrawn":
      return { label: "Withdrawn", tone: "quiet" };
    case "blocked":
      return { label: "Blocked", tone: "failed" };
  }
}

/** It waits on the owner: what the review queue counts (`WAITING_PROPOSAL_STATES`, and unpushed). */
export const proposalWaits = (p: ProposalFacts) =>
  p.state === "proposed" ||
  p.state === "failed" ||
  p.state === "blocked" ||
  (p.state === "open" && p.unpushed);

/** What a decision did, as a toast. */
export function proposalOutcomeWords(outcome: ProposalOutcome): {
  title: string;
  variant: "success" | "info" | "warning";
} {
  switch (outcome) {
    case "publishing":
      return { title: "Approved. It is being pushed now.", variant: "success" };
    case "waiting_parent":
      return {
        title: "Approved. It goes out once the pull request under it is open.",
        variant: "info",
      };
    case "changed":
      return {
        title: "It changed since you looked, so nothing went out. Look at it again.",
        variant: "warning",
      };
    case "rejected":
      return { title: "Rejected. Nothing was pushed.", variant: "info" };
  }
}

/** A proposal's warning (the review queue's reasons), with its own numbers. */
export function proposalReasonWords(
  reason: ReviewReason,
  p: Pick<ProposalDto, "files" | "lines">,
): string {
  switch (reason) {
    case "lines":
      return `Changes ${n(p.lines)} lines, past the merge limit`;
    case "files":
      return `Touches ${n(p.files)} files, past the merge limit`;
    default:
      return reasonWords(reason, p, { mergeMaxLines: 0, mergeMaxFiles: 0 });
  }
}
