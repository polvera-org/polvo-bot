// The queue's entries from a lead's children (design 2.9): review items (`merge`, `pr_tick`) and
// children that wait without one (`ready_child`, `child_pr`). Each links to the lead's chat, where
// the child's row is. Decided at `/api/review/:id/decision` and `/api/children/:id/merge|stop`.
import type { SpaceRef } from "@polvo/kernel";
import { getAgent, getThread } from "@polvo/db";

import { inSpace } from "../core/context.js";
import { REASON_WORDS } from "../orchestration/limits.js";
import type { MergeReason } from "../orchestration/limits.js";
import type { ReviewService, ReviewView, WaitingChild } from "../orchestration/review.js";
import { chatTitle } from "../orchestration/service.js";
import type { ChildView } from "../orchestration/views.js";
import type { Proposals } from "../proposals/service.js";
import type { QueueEntry, QueueSource } from "./types.js";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "3 files, +10 −2", or null when nothing is known to have changed. */
function changeWords(files: number, additions: number, deletions: number): string | null {
  if (files === 0 && additions === 0 && deletions === 0) return null;
  return `${plural(files, "file")}, +${additions} −${deletions}`;
}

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

export function waitingChildEntry(w: WaitingChild, leadTitle: string): QueueEntry {
  const v: ChildView = w.view;
  const pr = w.why === "pr";
  const details = [
    ...detail("Changes", changeWords(v.files, v.additions, v.deletions)),
    ...(v.commits > 0 ? [{ label: "Commits", value: String(v.commits) }] : []),
    ...detail("Folder", v.workspaceName),
    ...detail("Branch", v.branch),
  ];
  const words = {
    merge: {
      title: `Merge ${v.title} into ${leadTitle}`,
      asks: `Merge brings its work into ${leadTitle}. Close drops its copy; its branch stays.`,
      problem: null,
    },
    failed: {
      title: `Merge ${v.title} into ${leadTitle}`,
      asks: `Its run failed, but it changed files. Merge brings them into ${leadTitle}. Close drops its copy; its branch stays.`,
      problem: "Its run failed.",
    },
    pr: {
      title: `Pull request for ${v.title}`,
      asks: "Yes asks to open its own pull request; you approve the push next. Close drops its copy; its branch stays.",
      problem: null,
    },
    unreadable: {
      title: `${v.title} in ${leadTitle}`,
      asks: "Its copy could not be read, so what it changed is unknown. Open its chat, or close it; its branch stays.",
      problem: "Couldn't read its copy.",
    },
  }[w.why];
  return {
    id: `${pr ? "child_pr" : "ready_child"}:${v.id}`,
    kind: pr ? "child_pr" : "ready_child",
    sourceId: v.id,
    title: words.title,
    from: { kind: "child", threadId: v.threadId, agentId: v.agentId || null, label: v.title },
    asks: words.asks,
    details,
    actions: w.why === "unreadable" ? ["close", "open"] : ["merge", "close", "open"],
    link: `/chat/${v.leadThreadId}`,
    blocking: false,
    problem: words.problem,
    since: v.reportedAt ?? v.updatedAt,
    expiresAt: null,
    state: "waiting",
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

/**
 * Children that wait without an item (`ready_child`, `child_pr`). `load` defaults to
 * `review.waiting`. With `proposals`, a child whose chat has a live pull request proposal is left
 * out: the proposal is its entry.
 */
export function childSource(
  review: Pick<ReviewService, "waiting">,
  load: (space: SpaceRef) => Promise<WaitingChild[]> = (space) => review.waiting(space),
  proposals?: Pick<Proposals, "list">,
): QueueSource {
  return {
    name: "children",
    async entries(space) {
      let waiting = await load(space);
      if (waiting.length === 0) return [];
      if (proposals) {
        const proposed = new Set((await proposals.list(space)).map((p) => p.source.threadId));
        waiting = waiting.filter((w) => !proposed.has(w.view.threadId));
        if (waiting.length === 0) return [];
      }
      const leads = new Map<string, string>();
      await inSpace(space, async (db) => {
        for (const id of new Set(waiting.map((w) => w.view.leadThreadId))) {
          const thread = await getThread(db, id);
          const agent = thread?.agentId ? await getAgent(db, thread.agentId) : null;
          leads.set(id, thread ? chatTitle(thread, agent?.name ?? "") : "");
        }
      });
      return waiting.map((w) => waitingChildEntry(w, leads.get(w.view.leadThreadId) ?? ""));
    },
  };
}
