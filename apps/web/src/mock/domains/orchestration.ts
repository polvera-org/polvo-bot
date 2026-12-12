import { changeEntries } from "./changeProposals";
import {
  childStopInput,
  reviewDecisionInput,
  waitsOnOwner,
  type CapacityDto,
  type ChildDto,
  type ChildMergeResult,
  type ChildNoteCard,
  type ChildState,
  type QueueEntryDto,
  type ReviewDecisionResult,
  type ReviewItemDto,
  type ReviewList,
  type ReviewReason,
} from "@polvo/shared";

import { reasonWords, waitsForMerge } from "../../lib/children";
import { GITHUB_QUEUE_SPACE, githubQueueEntries } from "../fixtures/githubQueue";
import { answeredGithubQuestions, dismissedGithubRuns, reviewingGithubPulls } from "./github";
import { QUEUE_APPROVALS, UNREADABLE_CHILDREN } from "../fixtures/orchestration";
import { HttpError, notFound, parse, route, type MockContext } from "../http";
import { APPROVALS, type ApprovalRow } from "../player";
import { strip, T, type AgentRow, type AutomationRow, type Scoped } from "../types";
import type { SessionRow, ThreadRow } from "../types";
import { mustBeSignedIn } from "./auth";
import { activeRun, ensureApprovals, sendPrompt } from "./chat";
import { proposalEntries, withoutProposed } from "./proposals";
import { orchestrationLimits } from "./settings";
import { getInSpace, inSpace } from "./util";

/**
 * Orchestration: a lead chat's children, the owner's review queue, and the machine's run slots.
 *
 * A child row stores its numbers (files, lines, checks, cost) as the engine would after its last
 * run. Only its state is partly worked out on read: a child whose chat has no run going any more
 * has reported, so a child sent back with a note comes back by itself.
 */

/** Table names of this domain (seeded in `fixtures/orchestration.ts`). */
export const ORCH = {
  children: "children",
  reviews: "reviewItems",
  notes: "childNotes",
  /** One host-level row, `id: "capacity"`. */
  capacity: "capacity",
} as const;

export type ChildRow = Scoped<ChildDto>;
export type ReviewRow = Scoped<ReviewItemDto>;
/** A host message in a lead's chat about its children: drawn as a `child_note` item. */
export type NoteRow = {
  id: string;
  spaceId: string;
  threadId: string;
  at: string;
  segmentIndex: number;
  text: string;
  note: ChildNoteCard;
};
export type CapacityRow = CapacityDto & { id: "capacity" };

const refuse = (reason: string, message: string) =>
  new HttpError("conflict", message, { reason });

/** States in which the child's run may still be going. */
const BUSY: ReadonlySet<ChildState> = new Set(["queued", "running", "waiting"]);

/** The child as it is now: busy only while its chat has a run going. */
export function liveChild(ctx: Pick<MockContext, "db">, row: ChildRow): ChildRow {
  if (!BUSY.has(row.state)) return row;
  const thread = ctx.db.table<ThreadRow>(T.threads).get(row.threadId);
  const session = thread?.currentSessionId
    ? ctx.db.table<SessionRow>(T.sessions).get(thread.currentSessionId)
    : undefined;
  const run = session ? activeRun(ctx, session.id) : null;
  if (!run) return { ...row, state: row.kind === "scratch" ? "done" : "reported", queueAhead: null };
  if (run.status === "queued") return { ...row, state: "queued" };
  return { ...row, state: "running", queueAhead: null };
}

/** The child behind a child chat, for `ThreadDto.child`. */
export function childOfThread(
  ctx: Pick<MockContext, "db">,
  threadId: string,
): Pick<ChildDto, "id" | "kind" | "state"> | null {
  const row = ctx.db.table<ChildRow>(ORCH.children).find((c) => c.threadId === threadId);
  if (!row) return null;
  const live = liveChild(ctx, row);
  return { id: live.id, kind: live.kind, state: live.state };
}

/** Children that are not closed: a lead chat with any of them cannot be archived. */
export const openChildren = (ctx: Pick<MockContext, "db">, leadThreadId: string): ChildRow[] =>
  ctx.db.table<ChildRow>(ORCH.children).where((c) => c.leadThreadId === leadThreadId && !c.closed);

/** Notes of a lead's chat, for its transcript. */
export const notesOf = (ctx: Pick<MockContext, "db">, threadId: string): NoteRow[] =>
  ctx.db.table<NoteRow>(ORCH.notes).where((n) => n.threadId === threadId);

const shortSha = (ctx: MockContext) => ctx.uuid().replace(/-/g, "").slice(0, 7);

/** Close a child: its copy is gone and its chat archived. */
function close(ctx: MockContext, child: ChildRow, patch: Partial<ChildRow>): ChildRow {
  ctx.db.table<ThreadRow>(T.threads).update(child.threadId, { archived: true });
  return (
    ctx.db
      .table<ChildRow>(ORCH.children)
      .update(child.id, { ...patch, closed: true, queueAhead: null, updatedAt: ctx.now() }) ?? child
  );
}

/** Tell the lead: a `child_note` in its chat, as the host writes one. */
function noteToLead(ctx: MockContext, child: ChildRow, state: ChildState, summary: string) {
  const lead = ctx.db.table<ThreadRow>(T.threads).get(child.leadThreadId);
  ctx.db.table<NoteRow>(ORCH.notes).insert({
    id: ctx.uuid(),
    spaceId: child.spaceId,
    threadId: child.leadThreadId,
    at: ctx.now(),
    segmentIndex: lead?.segmentIndex ?? 0,
    text: `${child.title}: ${state}. ${summary}`,
    note: {
      kind: "child_note",
      entries: [
        {
          childId: child.id,
          childThreadId: child.threadId,
          agentId: child.agentId,
          title: child.title,
          state,
          summary,
        },
      ],
    },
  });
}

/** Why a merge needs the owner, in the fixed order (`REVIEW_REASONS`). */
function mergeReasons(ctx: MockContext, child: ChildRow): ReviewReason[] {
  const limits = orchestrationLimits(ctx);
  const out: ReviewReason[] = [];
  if (child.additions + child.deletions > limits.mergeMaxLines) out.push("lines");
  if (child.files > limits.mergeMaxFiles) out.push("files");
  return out;
}

function leadSummary(ctx: MockContext, child: ChildRow): ReviewItemDto["lead"] {
  const lead = ctx.db.table<ThreadRow>(T.threads).get(child.leadThreadId);
  const agent = lead?.agentId
    ? ctx.db.table<{ id: string; spaceId: string; name: string }>(T.agents).get(lead.agentId)
    : undefined;
  return {
    threadId: child.leadThreadId,
    agentId: lead?.agentId ?? "",
    agentName: agent?.name ?? "Lead",
    title: lead?.isDefault === false ? (lead.title ?? "New chat") : (agent?.name ?? "Lead"),
  };
}

function openReview(ctx: MockContext, child: ChildRow, reasons: ReviewReason[]): ReviewRow {
  return ctx.db.table<ReviewRow>(ORCH.reviews).insert({
    id: ctx.uuid(),
    spaceId: child.spaceId,
    kind: "child_merge",
    state: "open",
    reasons,
    files: child.files,
    lines: child.additions + child.deletions,
    note: null,
    child: {
      id: child.id,
      threadId: child.threadId,
      title: child.title,
      agentId: child.agentId,
      agentName: child.agentName,
      kind: child.kind,
      state: "in_review",
      branch: child.branch,
    },
    lead: leadSummary(ctx, child),
    workspaceName: child.workspaceName,
    prUrl: null,
    createdAt: ctx.now(),
    decidedAt: null,
  });
}

/** A review item with its child's state as it is now. */
function reviewDto(ctx: MockContext, row: ReviewRow): ReviewItemDto {
  const child = ctx.db.table<ChildRow>(ORCH.children).get(row.child.id);
  const dto = strip(row);
  return child ? { ...dto, child: { ...dto.child, state: liveChild(ctx, child).state } } : dto;
}

function mergeNow(ctx: MockContext, child: ChildRow): ChildRow {
  const merged = close(ctx, child, { state: "merged", mergedSha: shortSha(ctx), reviewItemId: null });
  noteToLead(
    ctx,
    merged,
    "merged",
    `Merged into this chat's branch: ${child.files} files, +${child.additions} −${child.deletions}.`,
  );
  return merged;
}

/* ---- the one queue (the engine's `packages/engine/src/queue/`) ---- */

/** Blocking first, then the soonest `expiresAt` (none last), then the oldest `since`. */
function compareEntries(a: QueueEntryDto, b: QueueEntryDto): number {
  if (a.blocking !== b.blocking) return a.blocking ? -1 : 1;
  const ae = a.expiresAt ? Date.parse(a.expiresAt) : Infinity;
  const be = b.expiresAt ? Date.parse(b.expiresAt) : Infinity;
  if (ae !== be) return ae < be ? -1 : 1;
  return a.since.localeCompare(b.since);
}

/** The badge and the pill: the entries that wait on the owner (`waitsOnOwner`). */
const waitingCount = (entries: readonly QueueEntryDto[]) => entries.filter(waitsOnOwner).length;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const detail = (label: string, value?: string | null) => (value ? [{ label, value }] : []);

/** A chat's title as the list shows it: the default chat carries its agent's name. */
function chatTitleOf(ctx: MockContext, thread: ThreadRow): string {
  if (thread.isDefault === false) return thread.title ?? "New chat";
  const agent = thread.agentId ? ctx.db.table<AgentRow>(T.agents).get(thread.agentId) : undefined;
  return agent?.name ?? "Chat";
}

/** Pending approvals, wherever they show: a chat's, a routine's, a child's, an automation's. */
function approvalEntries(ctx: MockContext): QueueEntryDto[] {
  ensureApprovals(ctx);
  // Automation steps that wait on the owner have no run in the mock: their approvals are seeded
  // the first time the queue is read (`QUEUE_APPROVALS`), then decided like any other.
  const table = ctx.db.table<ApprovalRow>(APPROVALS);
  for (const { approval } of QUEUE_APPROVALS) if (!table.get(approval.id)) table.insert(approval);
  const threads = ctx.db.table<ThreadRow>(T.threads);
  return inSpace<ApprovalRow>(ctx, APPROVALS)
    .filter((a) => a.status === "pending")
    .map((a) => {
      const auto = QUEUE_APPROVALS.find((q) => q.approval.id === a.id);
      const thread = a.threadId ? threads.get(a.threadId) : undefined;
      let from: QueueEntryDto["from"];
      let link = thread ? `/chat/${thread.id}` : "/review";
      const automation = (id: string | null) =>
        id ? ctx.db.table<AutomationRow>(T.automations).get(id)?.name : undefined;
      if (auto) {
        const label = automation(auto.automationId) ?? "An automation";
        from = { kind: "automation", threadId: null, agentId: null, label };
        link = `/automations/${auto.automationId}`;
      } else if (thread?.kind === "routine") {
        const label = automation(thread.automationId) ?? "A routine";
        from = { kind: "routine", threadId: thread.id, agentId: thread.agentId, label };
      } else {
        const child = thread
          ? ctx.db.table<ChildRow>(ORCH.children).find((c) => c.threadId === thread.id)
          : undefined;
        from = {
          kind: child ? "child" : "chat",
          threadId: thread?.id ?? null,
          agentId: thread?.agentId ?? null,
          label: thread ? chatTitleOf(ctx, thread) : "A chat",
        };
      }
      return {
        id: `approval:${a.id}`,
        kind: "approval",
        sourceId: a.id,
        title: a.action,
        from,
        asks: a.summary,
        details: a.details,
        actions: ["approve", "deny", "open"],
        link,
        // A run waits on its tool call; an automation step waits on its own.
        blocking: a.runId !== null || auto !== undefined,
        problem: null,
        since: a.requestedAt,
        expiresAt: a.expiresAt,
        state: "waiting",
      };
    });
}

/** A review item: `merge` (a child's merge past a limit) or `pr_tick` (a pull request to tick off). */
function reviewEntry(ctx: MockContext, v: ReviewItemDto): QueueEntryDto {
  const base = {
    sourceId: v.id,
    from: {
      kind: "child" as const,
      threadId: v.child.threadId,
      agentId: v.child.agentId || null,
      label: v.child.title,
    },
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
  const limits = orchestrationLimits(ctx);
  return {
    ...base,
    id: `merge:${v.id}`,
    kind: "merge",
    title: `Merge ${v.child.title} into ${v.lead.title}`,
    asks: approved
      ? `Approved: it merges into ${v.lead.title} when that chat is free.`
      : `Approve merges its work into ${v.lead.title}.`,
    details: [
      ...detail("Why", v.reasons.map((r) => reasonWords(r, v, limits)).join("; ")),
      { label: "Changes", value: `${plural(v.files, "file")}, ${plural(v.lines, "line")}` },
      ...detail("Folder", v.workspaceName),
      ...detail("Branch", v.child.branch),
    ],
    actions: approved ? [] : ["approve", "reject", "send_back", "open"],
    state: approved ? "in_progress" : "waiting",
  };
}

/** The engine's `childWait`: why an open child with no item waits on the owner, if it does. */
function childWait(c: ChildRow): "merge" | "failed" | "pr" | "unreadable" | null {
  if (c.closed || c.kind === "scratch") return null;
  if (!["reported", "stopped", "failed"].includes(c.state)) return null;
  if (UNREADABLE_CHILDREN.has(c.id)) return "unreadable";
  if (c.files === 0 && c.commits === 0) return null;
  if (c.kind === "stacked") return c.state === "failed" ? "failed" : "merge";
  return c.canOpenPr && !c.prUrl ? "pr" : null;
}

/** A child that waits without an item: `ready_child` (merge or close) or `child_pr`. */
function childEntry(ctx: MockContext, c: ChildRow): QueueEntryDto[] {
  const why = childWait(c);
  if (!why) return [];
  const lead = leadSummary(ctx, c).title;
  const stays = "Close drops its copy; its branch stays.";
  const merge = `Merge ${c.title} into ${lead}`;
  // [title, what yes does, what went wrong], as the engine's `waitingChildEntry` words them.
  const [title, asks, problem] = {
    merge: [merge, `Merge brings its work into ${lead}. ${stays}`, null],
    failed: [
      merge,
      `Its run failed, but it changed files. Merge brings them into ${lead}. ${stays}`,
      "Its run failed.",
    ],
    pr: [
      `Pull request for ${c.title}`,
      `Yes asks to open its own pull request; you approve the push next. ${stays}`,
      null,
    ],
    unreadable: [
      `${c.title} in ${lead}`,
      "Its copy could not be read, so what it changed is unknown. Open its chat, or close it; its branch stays.",
      "Couldn't read its copy.",
    ],
  }[why] as [string, string, string | null];
  const nothing = why === "unreadable" || c.files + c.additions + c.deletions === 0;
  const changes = nothing ? null : `${plural(c.files, "file")}, +${c.additions} −${c.deletions}`;
  const pr = why === "pr";
  return [
    {
      id: `${pr ? "child_pr" : "ready_child"}:${c.id}`,
      kind: pr ? "child_pr" : "ready_child",
      sourceId: c.id,
      title,
      from: { kind: "child", threadId: c.threadId, agentId: c.agentId || null, label: c.title },
      asks,
      details: [
        ...detail("Changes", changes),
        ...(c.commits > 0 ? [{ label: "Commits", value: String(c.commits) }] : []),
        ...detail("Folder", c.workspaceName),
        ...detail("Branch", c.branch),
      ],
      actions: why === "unreadable" ? ["close", "open"] : ["merge", "close", "open"],
      link: `/chat/${c.leadThreadId}`,
      blocking: false,
      problem,
      since: c.reportedAt ?? c.updatedAt,
      expiresAt: null,
      state: "waiting",
    },
  ];
}

export const routes = [
  route("GET", "/threads/:id/children", (ctx) => {
    const lead = getInSpace<ThreadRow>(ctx, T.threads, ctx.params.id ?? "", "Thread");
    return {
      items: ctx.db
        .table<ChildRow>(ORCH.children)
        .where((c) => c.leadThreadId === lead.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((c) => strip(liveChild(ctx, c))),
    };
  }),

  /** Stop a child's run. `discard`: also throw its copy away and close it. */
  route("POST", "/children/:id/stop", (ctx) => {
    const row = getInSpace<ChildRow>(ctx, ORCH.children, ctx.params.id ?? "", "Child");
    const { discard } = parse(childStopInput, ctx.body ?? {});
    if (row.closed) throw refuse("closed", `${row.title} is closed: its copy is gone and it does not run again.`);
    const thread = ctx.db.table<ThreadRow>(T.threads).get(row.threadId);
    const run = thread?.currentSessionId ? activeRun(ctx, thread.currentSessionId) : null;
    if (run) ctx.player.cancel(run.id);
    // As the engine: a child that was not working stays as it is, unless it is thrown away.
    const wasBusy = BUSY.has(liveChild(ctx, row).state) || run !== null;
    const stopped = wasBusy
      ? (ctx.db
          .table<ChildRow>(ORCH.children)
          .update(row.id, { state: "stopped", queueAhead: null, updatedAt: ctx.now() }) ?? row)
      : row;
    if (!discard) {
      if (wasBusy) noteToLead(ctx, stopped, "stopped", "Stopped by you.");
      return strip(liveChild(ctx, stopped));
    }
    const live = liveChild(ctx, stopped);
    const next = close(ctx, live, { state: "stopped", reviewItemId: null });
    // A live review item of a dropped child is withdrawn.
    if (row.reviewItemId)
      ctx.db
        .table<ReviewRow>(ORCH.reviews)
        .update(row.reviewItemId, { state: "done", decidedAt: ctx.now(), note: "The child was dropped." });
    noteToLead(ctx, next, "stopped", "Stopped by you. Its copy was thrown away.");
    return strip(next);
  }),

  /**
   * The owner's merge button. Over a limit, it opens a review item instead (`in_review`); an
   * independent child's pull request waits for its approval (`waiting`).
   */
  route("POST", "/children/:id/merge", (ctx): ChildMergeResult => {
    const stored = getInSpace<ChildRow>(ctx, ORCH.children, ctx.params.id ?? "", "Child");
    if (stored.closed)
      throw refuse("closed", `${stored.title} is closed: its copy is gone and it does not run again.`);
    if (stored.kind === "scratch")
      throw refuse("no_folder", `${stored.title}'s work has no folder: its report is the result.`);
    const row = liveChild(ctx, stored);
    if (BUSY.has(row.state))
      throw refuse(
        "child_busy",
        `${row.title} is still working. Wait for its report, or stop it with stop_child first.`,
      );
    if (row.state === "done")
      throw refuse(
        "nothing_to_merge",
        `${row.title} changed nothing in its folder: there is nothing to merge, its report is the result.`,
      );
    if (row.kind === "independent") {
      // The engine asks for the pull request: an approval in the child's chat, no review item.
      if (row.state === "in_review") return { child: strip(row), outcome: "waiting" };
      const next =
        ctx.db
          .table<ChildRow>(ORCH.children)
          .update(row.id, { state: "in_review", reviewItemId: null, updatedAt: ctx.now() }) ?? row;
      return { child: strip(next), outcome: "waiting" };
    }
    // An open item of this child: pressing merge is the same answer as approving it (engine).
    const item = row.reviewItemId
      ? ctx.db.table<ReviewRow>(ORCH.reviews).get(row.reviewItemId)
      : undefined;
    if (item && (item.state === "open" || item.state === "approved")) {
      ctx.db
        .table<ReviewRow>(ORCH.reviews)
        .update(item.id, { state: "approved", decidedAt: ctx.now() });
      return { child: strip(mergeNow(ctx, row)), outcome: "merged" };
    }
    if (row.state === "conflicts") return { child: strip(row), outcome: "conflicts" };
    const reasons = mergeReasons(ctx, row);
    if (reasons.length > 0) {
      const item = openReview(ctx, row, [...reasons, "owner"]);
      const next =
        ctx.db
          .table<ChildRow>(ORCH.children)
          .update(row.id, { state: "in_review", reviewItemId: item.id, updatedAt: ctx.now() }) ??
        row;
      return { child: strip(next), outcome: "in_review" };
    }
    return { child: strip(mergeNow(ctx, row)), outcome: "merged" };
  }),

  /**
   * The one queue (`entries`, design 2.9) built as the engine's `queue/` does, and its `count`.
   * `items`, `ready` and `open` stay as the API keeps them for now.
   */
  route("GET", "/review", (ctx): ReviewList => {
    const children = ctx.db.table<ChildRow>(ORCH.children);
    const rows = inSpace<ReviewRow>(ctx, ORCH.reviews)
      .filter(
        (r) =>
          r.state === "open" || (r.state === "approved" && children.get(r.child.id)?.closed !== true),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // A child with a live pull request proposal waits on that: the proposal is its entry.
    const live = withoutProposed(ctx, inSpace<ChildRow>(ctx, ORCH.children)).map((c) => liveChild(ctx, c));
    // Finished stacked children with changes and no item: they wait for the merge button.
    const ready = live
      .filter(waitsForMerge)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) => strip(c));
    const entries = [
      ...approvalEntries(ctx),
      ...rows.map((r) => reviewEntry(ctx, reviewDto(ctx, r))),
      ...live.flatMap((c) => childEntry(ctx, c)),
      ...proposalEntries(ctx),
      ...changeEntries(ctx),
      // What the GitHub plugin's review loop leaves on GitHub: it links out; a question is answered
      // here, the rest dismissed or run again.
      ...(ctx.space() === GITHUB_QUEUE_SPACE
        ? githubQueueEntries(new Date(ctx.now()), answeredGithubQuestions(ctx), reviewingGithubPulls(ctx), dismissedGithubRuns(ctx))
        : []),
    ].sort(compareEntries);
    const count = waitingCount(entries);
    return { entries, count, items: rows.map((r) => reviewDto(ctx, r)), ready, open: count };
  }),

  route("POST", "/review/:id/decision", (ctx): ReviewDecisionResult => {
    // The API's order: the body (400, a send back without a note too), the item (404), its kind,
    // then whether it is still open (409).
    const v = parse(reviewDecisionInput, ctx.body);
    const item = getInSpace<ReviewRow>(ctx, ORCH.reviews, ctx.params.id ?? "", "Review item");
    const prItem = item.kind === "pull_request";
    if (prItem !== (v.decision === "done"))
      throw refuse(
        "wrong_kind",
        prItem
          ? "A pull request item is only ticked off with done."
          : "Only a pull request item is ticked off with done.",
      );
    if (item.state !== "open") throw refuse("not_open", "This review item was already decided.");
    const children = ctx.db.table<ChildRow>(ORCH.children);
    const child = children.get(item.child.id);
    if (!child) throw notFound("Child");
    const now = ctx.now();
    const decided = (state: ReviewItemDto["state"]) =>
      ctx.db
        .table<ReviewRow>(ORCH.reviews)
        .update(item.id, { state, decidedAt: now, note: v.note ?? null }) ?? item;

    switch (v.decision) {
      case "approve": {
        const row = decided("approved");
        mergeNow(ctx, child);
        return { item: reviewDto(ctx, row), outcome: "merged" };
      }
      case "reject": {
        const row = decided("rejected");
        close(ctx, child, { state: "rejected", reviewItemId: null });
        noteToLead(ctx, child, "rejected", "Rejected by you. Its branch is kept; the copy is gone.");
        return { item: reviewDto(ctx, row), outcome: null };
      }
      case "send_back": {
        const row = decided("sent_back");
        // The note goes to the child as a message, which starts its next run.
        const thread = ctx.db.table<ThreadRow>(T.threads).get(child.threadId);
        const session = thread?.currentSessionId
          ? ctx.db.table<SessionRow>(T.sessions).get(thread.currentSessionId)
          : undefined;
        if (session) sendPrompt(ctx, session, { text: v.note ?? "" });
        // As the engine: the child is `reported` again and the note starts its next run, so it
        // reads as working while that run goes.
        children.update(child.id, { state: session ? "running" : "reported", reviewItemId: null, updatedAt: now });
        noteToLead(ctx, child, "running", `Sent back by you: ${v.note ?? ""}`);
        return { item: reviewDto(ctx, row), outcome: null };
      }
      case "done": {
        const row = decided("done");
        // The pull request was merged on GitHub; the child keeps `pr_open` and closes (engine).
        close(ctx, child, { state: "pr_open", reviewItemId: null });
        return { item: reviewDto(ctx, row), outcome: null };
      }
    }
  }),

  /** Host-level: the machine's run slots. Any signed-in user, no space (design 8.7). */
  route("GET", "/instance/capacity", (ctx): CapacityDto => {
    mustBeSignedIn(ctx);
    const row = ctx.db.table<CapacityRow>(ORCH.capacity).get("capacity");
    return { max: row?.max ?? 4, running: row?.running ?? 0, queued: row?.queued ?? 0 };
  }),
];
