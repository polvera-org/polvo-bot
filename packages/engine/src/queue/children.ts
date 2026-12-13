// The queue's entries from a lead's children (design 2.9): review items only (`merge`, `pr_tick`).
// Each links to the lead's chat, where the child's row is. Decided at `/api/review/:id/decision`.
// A child that ended with changes and has no item is its lead's to merge or propose (`merge_child`),
// never the owner's to ask for (#517): it adds nothing here.
import type { SpaceRef } from "@polvo/kernel";

import { REASON_WORDS } from "../orchestration/limits.js";
import type { MergeReason } from "../orchestration/limits.js";
import type { ReviewService, ReviewView } from "../orchestration/review.js";
import type { QueueEntry, QueueSource } from "./types.js";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const detail = (label: string, value: string | null | undefined) =>
  value ? [{ label, value }] : [];

const reasonWords = (reasons: readonly string[]) =>
  reasons.map((r) => REASON_WORDS[r as MergeReason] ?? r).join("; ");

export function reviewItemEntry(v: ReviewView): QueueEntry {
  const from = {
    kind: "child" as const,
    threadId: v.child.threadId,
    agentId: v.child.agentId || null,
    label: v.child.title,
  };
  const base = {
    sourceId: v.id,
    from,
    link: `/chat/${v.lead.threadId}`,
    blocking: false,
    problem: null,
    since: v.createdAt,
    expiresAt: null,
  };
  if (v.kind === "pull_request")
    return {
      ...base,
      id: `pr_tick:${v.id}`,
      kind: "pr_tick",
      title: `Pull request for ${v.child.title}`,
      asks: "Done closes the child once its pull request is merged or closed on GitHub.",
      details: [
        ...detail("Pull request", v.prUrl),
        ...detail("Folder", v.workspaceName),
        ...detail("Branch", v.child.branch),
      ],
      actions: v.state === "open" ? ["done", "open"] : [],
      state: v.state === "open" ? "waiting" : "in_progress",
    };
  const approved = v.state === "approved";
  return {
    ...base,
    id: `merge:${v.id}`,
    kind: "merge",
    title: `Merge ${v.child.title} into ${v.lead.title}`,
    asks: approved
      ? `Approved: it merges into ${v.lead.title} when that chat is free.`
      : `Approve merges its work into ${v.lead.title}.`,
    details: [
      ...detail("Why", reasonWords(v.reasons)),
      { label: "Changes", value: `${plural(v.files, "file")}, ${plural(v.lines, "line")}` },
      ...detail("Folder", v.workspaceName),
      ...detail("Branch", v.child.branch),
    ],
    actions: approved ? [] : ["approve", "reject", "send_back", "open"],
    state: approved ? "in_progress" : "waiting",
  };
}

/** Review items open or approved (`merge`, `pr_tick`). `load` defaults to `review.list`. */
export function reviewItemSource(
  review: Pick<ReviewService, "list">,
  load: (space: SpaceRef) => Promise<ReviewView[]> = (space) => review.list(space),
): QueueSource {
  return {
    name: "review items",
    async entries(space) {
      return (await load(space)).map(reviewItemEntry);
    },
  };
}
