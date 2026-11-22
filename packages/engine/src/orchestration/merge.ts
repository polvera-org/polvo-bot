// Merging children (design 12): what is shared by the lead's `merge_child`, the owner's merge button
// and the review queue. The review queue is the only way past the merge limits: `mergeReasons`
// decides, never the caller's wish, and `mergeApproved` merges only items the owner approved through
// the routes (design 12.5, consent rules).
//
// Every function here that changes a child runs inside `leadLocks` of its lead, except the event
// listeners at the end (`listenMerge`), which take `eventLocks` of the child chat.
import type { Disposable, SpaceRef } from "@polvo/kernel";
import {
  createReviewItem,
  getActiveRun,
  getAgent,
  getChild,
  getChildByThread,
  getLiveProposal,
  getLiveReviewItem,
  getSession,
  getSpaceSettings,
  getThread,
  getWorkspace,
  listChildren,
  listReviewItems,
  setChildState,
  setReviewState,
  updateSession,
} from "@polvo/db";
import type { Child, ChildState, ReviewItem, Session, SpaceSettings } from "@polvo/db";
import { isWorkspaceError } from "@polvo/workspaces";
import type { CheckoutRef, MergeStat, TrialMerge } from "@polvo/workspaces";

import { inSpace } from "../core/context.js";
import type { SpaceRuntime } from "../core/context.js";
import { EngineError, isEngineError } from "../core/errors.js";
import { clip } from "../core/util.js";
import type { RunLog } from "../events/index.js";
import type { ProposalActor, ProposalView } from "../proposals/service.js";
import { defuse } from "../sessions/writeup.js";
import { mergeReasons } from "./limits.js";
import type { MergeLimits, MergeReason } from "./limits.js";
import { refuse, sentences } from "./refusals.js";
import type { OrchestrationRefusal } from "./refusals.js";
import { copiesOf, isBusy, isClosed, isScratch, noFolder, stateOf } from "./service.js";
import type { Copies, Ctx } from "./service.js";

/** What a merge did (the values of the shared `MERGE_OUTCOMES`). */
export type MergeOutcome = "merged" | "queued" | "conflicts" | "changed" | "waiting" | "in_review";

/** States a merge, a review item or a sync may start from (design 11.3, rows 10, 12, 13). */
export const MERGEABLE: readonly ChildState[] = ["reported", "failed", "stopped", "conflicts"];
/** Row 12: an approved merge also closes a child in review. */
export const MERGED_FROM: readonly ChildState[] = [...MERGEABLE, "in_review"];
/** Row 18: an independent child asks for its pull request. */
export const PR_FROM: readonly ChildState[] = ["reported", "failed", "stopped", "pr_open"];

/** The task text a pull request body carries. */
export const PR_TASK_CHARS = 2000;

export const WITHDRAWN_NOTE = "The child changed after the request.";

type ChildPatch = NonNullable<NonNullable<Parameters<typeof setChildState>[3]>["patch"]>;

export const limitsOf = (s: SpaceSettings): MergeLimits => ({
  maxLines: s.mergeMaxLines,
  maxFiles: s.mergeMaxFiles,
});

export const ownerAuthor = (rt: SpaceRuntime) => ({ name: rt.owner.name, email: rt.owner.email });

export const redactOf = (ctx: Ctx) => (err: unknown) =>
  ctx.deps.redactor.redact(err instanceof Error ? err.message : String(err));

export const isBusyError = (err: unknown): boolean =>
  isEngineError(err, "busy") || isWorkspaceError(err, "busy");

/** The paths a `conflict` error of `finishMerge` names ("conflict markers left in: a, b"). */
export const pathsOf = (err: unknown): string => {
  const m = err instanceof Error ? err.message : String(err);
  const i = m.indexOf(":");
  return i >= 0 ? m.slice(i + 1).trim() : m;
};

/** Facts of a lead chat a merge needs: its title, its agent's name, the space's settings. */
export async function leadFacts(_ctx: Ctx, space: SpaceRef, child: Child) {
  return inSpace(space, async (d) => {
    const lead = await getThread(d, child.parentThreadId);
    const leadAgent = lead?.agentId ? await getAgent(d, lead.agentId) : null;
    const thread = await getThread(d, child.childThreadId);
    const childAgent = thread?.agentId ? await getAgent(d, thread.agentId) : null;
    const name = leadAgent?.name ?? "the lead";
    const leadTitle = lead
      ? lead.title.trim() || (lead.isDefault ? name : "New chat")
      : "the lead's chat";
    return {
      leadTitle,
      childAgentName: childAgent?.name ?? "an agent",
      settings: await getSpaceSettings(d),
    };
  });
}

/**
 * The checks of design 11.2 for a stacked child: the lead has a copy, and it is still in the folder
 * the child was cut in. Null when both hold.
 */
export async function leadGuard(
  _ctx: Ctx,
  space: SpaceRef,
  child: Child,
  copies: Copies,
  verb: "merge" | "sync" = "merge",
): Promise<OrchestrationRefusal | null> {
  if (copies.leadSession.workspaceId !== copies.childSession.workspaceId) {
    const folderId = copies.childSession.workspaceId;
    const folder = folderId ? await inSpace(space, (d) => getWorkspace(d, folderId)) : null;
    const name = folder?.name ?? "the child's folder";
    return refuse(
      "lead_moved",
      verb === "merge"
        ? sentences.leadMoved(name, child.title)
        : sentences.leadMovedSync(name, child.title),
    );
  }
  if (!copies.leadRef) return refuse("needs_repository", sentences.noCopy);
  if (!copies.childRef) return refuse("closed", sentences.closed(child.title));
  return null;
}

/** Sets columns of a child without changing its state, in step with its events. */
export async function patchChild(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  patch: ChildPatch,
): Promise<Child> {
  return ctx.eventLocks.run(child.childThreadId, async () => {
    for (let i = 0; i < 3; i++) {
      const fresh = await inSpace(space, (d) => getChild(d, child.id));
      if (!fresh) return child;
      const moved = await inSpace(space, (d) =>
        setChildState(d, child.id, stateOf(fresh), { from: [stateOf(fresh)], patch }),
      );
      if (moved) return moved;
    }
    return child;
  });
}

/** Moves the child's state when it is one of `from`. The row as it is now either way. */
export async function moveChild(
  space: SpaceRef,
  child: Child,
  to: ChildState,
  from: readonly ChildState[],
  patch?: ChildPatch,
): Promise<Child> {
  const moved = await inSpace(space, (d) =>
    setChildState(d, child.id, to, { from, ...(patch ? { patch } : {}) }),
  );
  if (moved) return moved;
  return (await inSpace(space, (d) => getChild(d, child.id))) ?? child;
}

/** Commits the child's unsaved work on its branch, as the owner. No lease: the child is idle. */
export async function commitChild(
  ctx: Ctx,
  space: SpaceRef,
  copies: Copies,
  child: Child,
): Promise<void> {
  const ref = copies.childRef;
  if (!ref) return;
  await ctx.actions.commitRef(space, copies.rt, copies.childSession, ref, {
    message: `chore: save the work of ${defuse(child.title, { plain: true })}`,
    by: { userId: copies.rt.owner.userId },
  });
}

/** The lead's chat runs (or waits for a slot) or is being compacted. */
export async function leadBusy(ctx: Ctx, space: SpaceRef, leadSession: Session): Promise<boolean> {
  if (ctx.engine.runs.isActive(leadSession.id)) return true;
  if (ctx.engine.threads.isCompacting(leadSession.threadId ?? "")) return true;
  return (await inSpace(space, (d) => getActiveRun(d, leadSession.id))) !== null;
}

/** Makes a review item of a stacked child's merge, moves the child to `in_review`, tells the owner. */
export async function requestReview(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  o: {
    t: TrialMerge;
    reasons: MergeReason[];
    log?: RunLog;
    state?: "open" | "approved";
    decidedBy?: string;
  },
): Promise<{ item: ReviewItem; child: Child }> {
  const { t, reasons } = o;
  const lines = t.stat.additions + t.stat.deletions;
  const item = await inSpace(space, (d) =>
    createReviewItem(d, {
      kind: "child_merge",
      childId: child.id,
      reasons,
      files: t.stat.files,
      lines,
      childSha: t.fromTip,
      leadSha: t.intoTip,
      ...(o.state ? { state: o.state } : {}),
      ...(o.decidedBy ? { decidedBy: o.decidedBy } : {}),
    }),
  );
  const moved = await moveChild(space, child, "in_review", MERGEABLE);
  if (item.state === "open") {
    o.log?.append({
      type: "review.requested",
      reviewItemId: item.id,
      childId: child.id,
      childThreadId: child.childThreadId,
      title: child.title,
      kind: "child_merge",
      reasons,
      files: t.stat.files,
      lines,
    });
    ctx.deps.events.emit("review.requested", {
      spaceId: space.id,
      reviewItemId: item.id,
      childId: child.id,
      leadThreadId: child.parentThreadId,
    });
  }
  return { item, child: moved };
}

/**
 * Removes a merged child's copy and branch. False when a run holds the copy (`busy`): the owner
 * wrote to the child, and its copy must stay.
 */
async function removeMergedCopy(
  ctx: Ctx,
  child: Child,
  childRef: CheckoutRef,
  leadRef: CheckoutRef,
): Promise<boolean> {
  try {
    await ctx.workspaces.removeChild(childRef, { mergedInto: leadRef.branch });
    return true;
  } catch (err) {
    if (isBusyError(err)) return false;
    // The branch could not go (it should be in the lead's branch now): keep it, drop the copy.
    ctx.log.warn(
      { childId: child.id, err: ctx.deps.redactor.redactError(err) },
      "a merged child's branch was kept",
    );
  }
  try {
    await ctx.workspaces.removeChild(childRef, { keepBranch: true });
    return true;
  } catch (err) {
    if (isBusyError(err)) return false;
    throw err;
  }
}

/**
 * After a merge (design 12.2 step 9): the lead's segment has the merge, the child's copy and branch
 * go, its chat is archived and the child is `merged` and closed. When the owner wrote to the child
 * during the merge (a run of it is active, also while queued, or `removeChild` says `busy`), the
 * child stays open with its copy and `mergedSha` set, and the lead is told (review M4).
 */
export async function closeMerged(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  copies: Copies,
  o: { sha: string; log?: RunLog; stat?: MergeStat },
): Promise<{ child: Child; closed: boolean }> {
  const { leadSession, childSession, leadRef, childRef } = copies;
  const { sha } = o;
  await inSpace(space, (d) =>
    updateSession(d, leadSession.id, { tipSha: sha, changes: "committed" }),
  );
  const merged = () =>
    o.log?.append({
      type: "child.merged",
      childId: child.id,
      childThreadId: child.childThreadId,
      title: child.title,
      sha,
      files: o.stat?.files ?? 0,
      additions: o.stat?.additions ?? 0,
      deletions: o.stat?.deletions ?? 0,
    });

  let kept = ctx.engine.runs.isActive(childSession.id);
  if (!kept && childRef && leadRef) kept = !(await removeMergedCopy(ctx, child, childRef, leadRef));
  if (kept) {
    const row = await patchChild(ctx, space, child, { mergedSha: sha });
    merged();
    await ctx.reports.note(
      space,
      row,
      `${child.title} is merged into your branch, but the owner wrote to it during the merge and it is working again. Merge it again when it reports.`,
    );
    return { child: row, closed: false };
  }
  // Its kept work is in the lead's branch now and goes out with the lead's pull request: the chat
  // has nothing of its own to keep or send any more.
  await inSpace(space, (d) =>
    updateSession(d, childSession.id, { checkoutPath: null, changes: "none" }),
  );
  try {
    await ctx.engine.threads.archive(space, child.childThreadId, { host: true });
  } catch (err) {
    ctx.log.warn(
      { childId: child.id, err: ctx.deps.redactor.redactError(err) },
      "could not archive a merged child's chat",
    );
  }
  const row = await moveChild(space, child, "merged", MERGED_FROM, {
    mergedSha: sha,
    closedAt: new Date(),
  });
  merged();
  return { child: row, closed: true };
}

// --- approved merges (design 12.5) -------------------------------------------------------------

/**
 * Merges the lead's children whose review item the owner approved, oldest first. Called by `flush`
 * step 1 (inside `flushLocks`); takes `leadLocks` of the lead.
 */
export async function mergeApproved(
  ctx: Ctx,
  space: SpaceRef,
  leadThreadId: string,
): Promise<void> {
  await ctx.leadLocks.run(leadThreadId, () => mergeApprovedLocked(ctx, space, leadThreadId));
}

/**
 * The same, inside `leadLocks`. With `only`, that item alone. Returns the outcome of the last item
 * looked at (`queued` when none could be merged now).
 */
export async function mergeApprovedLocked(
  ctx: Ctx,
  space: SpaceRef,
  leadThreadId: string,
  only?: ReviewItem,
): Promise<MergeOutcome> {
  let items: ReviewItem[];
  if (only) items = [only];
  else {
    const mine = new Set(
      (await inSpace(space, (d) => listChildren(d, leadThreadId))).map((c) => c.id),
    );
    if (mine.size === 0) return "queued";
    items = (await inSpace(space, (d) => listReviewItems(d, { states: ["approved"] }))).filter(
      (i) => mine.has(i.childId) && i.kind === "child_merge",
    );
  }
  let outcome: MergeOutcome = "queued";
  for (const item of items) {
    outcome = await mergeOne(ctx, space, item);
    if (outcome === "queued") break;
  }
  return outcome;
}

async function mergeOne(ctx: Ctx, space: SpaceRef, item: ReviewItem): Promise<MergeOutcome> {
  const child = await inSpace(space, (d) => getChild(d, item.childId));
  if (!child) return "changed";
  const finish = (note: string | null) =>
    inSpace(space, (d) => setReviewState(d, item.id, "done", { from: ["approved"], note }));
  if (isClosed(child)) {
    await finish("The child was dropped.");
    return "changed";
  }
  const copies = await copiesOf(ctx, space, child);
  // 1. The lead is working: its idle (or the next start-up) comes back here.
  if (await leadBusy(ctx, space, copies.leadSession)) return "queued";

  const guard = await leadGuard(ctx, space, child, copies);
  if (guard) {
    await finish(guard.message);
    const row = await moveChild(space, child, "reported", ["in_review"]);
    await ctx.reports.note(space, row, `The owner approved ${child.title}, but: ${guard.message}`);
    return "changed";
  }
  const leadRef = copies.leadRef!;
  const childRef = copies.childRef!;
  const changed = async () => {
    await finish(WITHDRAWN_NOTE);
    const row = await moveChild(space, child, "reported", ["in_review"]);
    await ctx.reports.note(
      space,
      row,
      `The owner approved ${child.title}, but the child changed since. Call merge_child again.`,
    );
    return "changed" as const;
  };

  // 2. The child's work, and the commit the approval was for.
  try {
    await commitChild(ctx, space, copies, child);
  } catch (err) {
    if (isBusyError(err)) return changed();
    throw err;
  }
  // 3. The lead's work (no lease: the lead is idle), then the trial merge.
  try {
    await ctx.actions.commitRef(space, copies.rt, copies.leadSession, leadRef, {
      message: `chore: save work before merging ${defuse(child.title, { plain: true })}`,
      by: { userId: copies.rt.owner.userId },
    });
  } catch (err) {
    if (isBusyError(err)) return "queued";
    throw err;
  }
  const t = await ctx.workspaces.tryMerge({
    mirrorPath: leadRef.mirrorPath,
    from: childRef.branch,
    into: leadRef.branch,
  });
  if (t.fromTip !== item.childSha) return changed();
  if (!t.clean) {
    await finish("Conflicts with the lead's branch.");
    const row = await moveChild(space, child, "conflicts", ["in_review"]);
    await ctx.reports.note(
      space,
      row,
      `The owner approved ${child.title}, but it now conflicts with your branch in: ${t.conflicts.join(", ")}. Call sync_child, then tell the child to fix the markers.`,
    );
    return "conflicts";
  }

  // 4. The merge, pinned to what was measured.
  let sha = t.intoTip;
  if (!t.upToDate) {
    const facts = await leadFacts(ctx, space, child);
    try {
      sha = (
        await ctx.workspaces.mergeInto({
          from: childRef.branch,
          into: leadRef,
          message: `Merge ${child.title} (${facts.childAgentName})`,
          author: ownerAuthor(copies.rt),
          expect: { fromTip: t.fromTip, intoTip: t.intoTip },
        })
      ).sha;
    } catch (err) {
      // A run of the lead started just now, or a tip moved: the item stays approved.
      if (
        isWorkspaceError(err, "busy") ||
        isWorkspaceError(err, "stale") ||
        isWorkspaceError(err, "refused")
      )
        return "queued";
      throw err;
    }
  }

  // 5. Close the child, tell the lead.
  const closed = await closeMerged(ctx, space, child, copies, { sha, stat: t.stat });
  await finish(null);
  await ctx.reports.note(
    space,
    closed.child,
    `The owner approved ${child.title}. It is merged into your branch, and your folder has it.`,
  );
  return "merged";
}

// --- independent children (design 12.3) --------------------------------------------------------

/**
 * Proposes the child's pull request on its lead chat (pr-proposals design 2.3): nothing leaves until
 * the owner approves the proposal there. The child is `in_review` meanwhile. A child whose pull
 * request is open gets its new commits proposed as an update of it; with nothing new it stays as
 * it is.
 */
export async function requestChildPr(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  copies: Copies,
  o: { by: ProposalActor },
): Promise<{ ok: true; child: Child; proposal: ProposalView } | OrchestrationRefusal> {
  if (!copies.childRef) return refuse("closed", sentences.closed(child.title));
  try {
    await commitChild(ctx, space, copies, child);
  } catch (err) {
    if (isBusyError(err)) return refuse("child_busy", sentences.mergeBusy(child.title));
    return refuse("unavailable", redactOf(ctx)(err));
  }
  const report = child.report?.trim();
  // The task is the lead's words and the report the child's: model text, defused for GitHub (M1),
  // and again with the redactor when the proposal stores it.
  const body = defuse(
    [clip(child.task, PR_TASK_CHARS), report ? `Report:\n\n${report}` : null]
      .filter(Boolean)
      .join("\n\n"),
  );
  let proposal: ProposalView;
  try {
    proposal = await ctx.actions.proposals.propose(space, {
      sourceThreadId: child.childThreadId,
      title: defuse(child.title, { plain: true }).replace(/\s+/g, " ") || "Work of a child",
      body,
      // The child's title, its task and its report: an agent's words, whoever pressed merge.
      writtenBy: "agent",
      by: o.by,
    });
  } catch (err) {
    return refuse("unavailable", redactOf(ctx)(err));
  }
  if (proposal.state === "open" && !proposal.unpushed) return { ok: true, child, proposal };
  return { ok: true, child: await moveChild(space, child, "in_review", PR_FROM), proposal };
}

/**
 * A stacked child with a live proposal of its own goes out as its own pull request: merging it
 * into the lead too would send one branch twice (design 2.5). Null when it has none.
 */
export async function proposalGuard(
  space: SpaceRef,
  child: Child,
  copies: Copies,
): Promise<OrchestrationRefusal | null> {
  const workspaceId = copies.childSession.workspaceId;
  if (!workspaceId) return null;
  const live = await inSpace(space, (d) => getLiveProposal(d, child.childThreadId, workspaceId));
  return live ? refuse("has_proposal", sentences.hasProposal(child.title)) : null;
}

// --- the owner's merge button (design 12.5, B4) ------------------------------------------------

/**
 * The owner's merge. The same limits as `merge_child`: a child over a limit gets an open review
 * item (its reasons plus `owner`) and nothing is merged.
 */
export async function ownerMerge(
  ctx: Ctx,
  space: SpaceRef,
  childId: string,
  o: { by: { userId: string } },
): Promise<{ childId: string; outcome: MergeOutcome }> {
  const found = await inSpace(space, (d) => getChild(d, childId));
  if (!found) throw new EngineError("not_found", "That child does not exist.");
  return ctx.leadLocks.run(found.parentThreadId, async () => {
    const child = (await inSpace(space, (d) => getChild(d, childId))) ?? found;
    const outcome = await ownerMergeLocked(ctx, space, child, o);
    return { childId, outcome };
  });
}

async function ownerMergeLocked(
  ctx: Ctx,
  space: SpaceRef,
  child: Child,
  o: { by: { userId: string } },
): Promise<MergeOutcome> {
  if (isClosed(child)) throw new EngineError("closed", sentences.closed(child.title));
  if (isScratch(child)) throw refusalError(await noFolder(space, child));
  if (child.state === "done")
    throw refusalError(refuse("nothing_to_merge", sentences.nothingToMerge(child.title)));
  if (isBusy(child)) throw new EngineError("child_busy", sentences.childBusy(child.title));
  const copies = await copiesOf(ctx, space, child);

  if (child.kind === "independent") {
    if (child.state === "in_review") return "waiting";
    const r = await requestChildPr(ctx, space, child, copies, {
      by: { kind: "owner", userId: o.by.userId },
    });
    if (!r.ok) throw refusalError(r);
    return "waiting";
  }
  const own = await proposalGuard(space, child, copies);
  if (own) throw refusalError(own);

  const item = await inSpace(space, (d) => getLiveReviewItem(d, child.id, "child_merge"));
  if (item?.state === "open") {
    // The owner sees the reasons on the review screen and in the child row: pressing merge is
    // the same answer as approving there.
    const approved = await inSpace(space, (d) =>
      setReviewState(d, item.id, "approved", { from: ["open"], by: o.by.userId }),
    );
    if (!approved) throw new EngineError("not_open", "Someone else decided this review item.");
    return mergeApprovedLocked(ctx, space, child.parentThreadId, approved);
  }
  if (item?.state === "approved")
    return mergeApprovedLocked(ctx, space, child.parentThreadId, item);

  const guard = await leadGuard(ctx, space, child, copies);
  if (guard) throw refusalError(guard);
  try {
    await commitChild(ctx, space, copies, child);
  } catch (err) {
    if (isBusyError(err)) throw new EngineError("child_busy", sentences.childBusy(child.title));
    throw err;
  }
  const t = await ctx.workspaces.tryMerge({
    mirrorPath: copies.leadRef!.mirrorPath,
    from: copies.childRef!.branch,
    into: copies.leadRef!.branch,
  });
  if (!t.clean) {
    await moveChild(space, child, "conflicts", MERGEABLE);
    return "conflicts";
  }
  const { settings } = await leadFacts(ctx, space, child);
  const reasons = mergeReasons(t.stat, limitsOf(settings));
  if (reasons.length > 0) {
    await requestReview(ctx, space, child, { t, reasons: [...reasons, "owner"] });
    return "in_review";
  }
  const made = await requestReview(ctx, space, child, {
    t,
    reasons: ["owner"],
    state: "approved",
    decidedBy: o.by.userId,
  });
  return mergeApprovedLocked(ctx, space, child.parentThreadId, made.item);
}

/** A refusal as the error a route answers with. */
export function refusalError(r: OrchestrationRefusal): EngineError {
  switch (r.reason) {
    case "closed":
      return new EngineError("closed", r.message);
    case "child_busy":
      return new EngineError("child_busy", r.message);
    case "in_review":
      return new EngineError("conflict", r.message, { reason: "in_review" });
    case "lead_moved":
    case "has_proposal":
    case "needs_repository":
    case "no_folder":
    case "nothing_to_merge":
      return new EngineError("conflict", r.message, { reason: r.reason });
    default:
      return new EngineError("unavailable", r.message, { reason: r.reason });
  }
}

// --- events of independent children (design 12.3) ----------------------------------------------

/** Rows 19 and 20: what became of an independent child's pull request. */
export function listenMerge(ctx: Ctx): Disposable[] {
  const { engine, deps, log } = ctx;
  const failed = (what: string) => (err: unknown) =>
    log.error({ err: deps.redactor.redactError(err) }, what);

  const independentIn = (space: SpaceRef, threadId: string, fn: (c: Child) => Promise<void>) =>
    ctx.eventLocks.run(threadId, async () => {
      const child = await inSpace(space, (d) => getChildByThread(d, threadId));
      if (!child || isClosed(child) || child.kind !== "independent") return;
      await fn(child);
    });

  const published = ctx.actions.onPublished(async (space, info) => {
    if (!info.threadId) return;
    await independentIn(space, info.threadId, async (child) => {
      if (info.ok) {
        const patch = info.prUrl ? { prUrl: info.prUrl } : {};
        let row = await inSpace(space, (d) =>
          setChildState(d, child.id, "pr_open", { from: ["in_review"], patch }),
        );
        if (!row && info.prUrl)
          row = await inSpace(space, (d) =>
            setChildState(d, child.id, stateOf(child), { from: [stateOf(child)], patch }),
          );
        const now = row ?? child;
        const live = await inSpace(space, (d) => getLiveReviewItem(d, child.id, "pull_request"));
        if (!live) {
          const item = await inSpace(space, (d) =>
            createReviewItem(d, {
              kind: "pull_request",
              childId: child.id,
              reasons: ["pull_request"],
              files: 0,
              lines: 0,
              childSha: null,
              leadSha: null,
            }),
          );
          deps.events.emit("review.requested", {
            spaceId: space.id,
            reviewItemId: item.id,
            childId: child.id,
            leadThreadId: child.parentThreadId,
          });
        }
        const url = info.prUrl ?? now.prUrl;
        await ctx.reports.note(
          space,
          now,
          url
            ? `The pull request for ${child.title} is open: ${url}`
            : `The branch of ${child.title} is pushed. The owner opens the pull request from the link in its chat.`,
        );
        return;
      }
      if (child.state !== "in_review") return;
      const row = await moveChild(space, child, "reported", ["in_review"]);
      await ctx.reports.note(
        space,
        row,
        `The pull request for ${child.title} was not opened: ${info.error ?? "the push failed"}.`,
      );
    });
  });

  const resolved = engine.approvals.onResolved((space, approval) => {
    if (approval.origin.kind !== "session_action") return;
    if (!["denied", "expired", "cancelled"].includes(approval.status)) return;
    const sessionId = approval.origin.sessionId;
    return (async () => {
      const threadId =
        approval.threadId ??
        (await inSpace(space, (d) => getSession(d, sessionId)))?.threadId ??
        null;
      if (!threadId) return;
      await independentIn(space, threadId, async (child) => {
        if (child.state !== "in_review") return;
        const row = await moveChild(space, child, "reported", ["in_review"]);
        const why =
          approval.status === "denied"
            ? "the owner denied it"
            : approval.status === "expired"
              ? "the approval expired"
              : "the approval was cancelled";
        await ctx.reports.note(
          space,
          row,
          `The pull request for ${child.title} was not opened: ${why}.`,
        );
      });
    })().catch(failed("orchestration: pull request approval"));
  });

  // A proposal of an independent child that will not go out: the child is the lead's again.
  const proposals = ctx.actions.proposals.onChanged((space, change) => {
    const p = change.proposal;
    if (!p.childId || (change.to !== "rejected" && change.to !== "withdrawn")) return;
    return independentIn(space, p.sourceThreadId, async (child) => {
      if (child.state !== "in_review") return;
      const row = await moveChild(space, child, "reported", ["in_review"]);
      const why = change.to === "rejected" ? "the owner rejected it" : "its proposal was withdrawn";
      const note = change.to === "rejected" && p.note ? ` The owner's note: ${p.note}` : "";
      await ctx.reports.note(
        space,
        row,
        `The pull request for ${child.title} was not opened: ${why}.${note}`,
      );
    }).catch(failed("orchestration: pull request proposal"));
  });

  return [published, resolved, proposals];
}
