// The lead's tools of `merge-review` (design 11.4 `sync_child`, 12.2 to 12.4): `merge_child`,
// `sync_child` and `run_checks`. Each is offered and callable only in a lead's own chat, and every
// call that changes something runs inside `leadLocks` of the lead chat.
//
// `merge_child` cannot get past the limits: `route: "local"` is only a wish, `mergeReasons`
// decides, `conflicts: "here"` is refused when there are reasons, and `expect` pins both tips, so
// what is merged is what was measured.
import type { SpaceRef } from "@polvo/kernel";
import { ensureCurrentSegment, getChild, listChildren, updateSession } from "@polvo/db";
import type { Child, ChildState } from "@polvo/db";
import { isWorkspaceError } from "@polvo/workspaces";
import type { CheckoutRef, TrialMerge } from "@polvo/workspaces";
import { z } from "zod";

import { CHILD_CHECKS_NOTE, childCheckEnv, createChecks } from "../checks/index.js";
import type { CheckOutcome } from "../checks/index.js";
import type { HostTool, HostToolContext, HostToolResult } from "../extension/index.js";
import { mergeReasons, reasonsInWords } from "./limits.js";
import type { MergeReason } from "./limits.js";
import {
  MERGEABLE,
  closeMerged,
  commitChild,
  isBusyError,
  leadFacts,
  leadGuard,
  limitsOf,
  moveChild,
  ownerAuthor,
  patchChild,
  pathsOf,
  proposalGuard,
  redactOf,
  requestChildPr,
  requestReview,
} from "./merge.js";
import { defuse } from "../sessions/writeup.js";
import { refuse, sentences } from "./refusals.js";
import type { OrchestrationRefusal } from "./refusals.js";
import {
  childOf,
  copiesOf,
  isBusy,
  isClosed,
  isScratch,
  leadOf,
  noFolder,
  stateOf,
} from "./service.js";
import type { Copies, Ctx } from "./service.js";

const childField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe("Which child: its id, the first 8 characters of its id, or its title.");

export const mergeChildInput = z.object({
  child: childField,
  route: z
    .enum(["local", "review"])
    .optional()
    .describe(
      '"local" (default): merge into your branch when the change is within the limits; past them it goes to the owner anyway. "review": send it to the owner\'s review queue in any case.',
    ),
  conflicts: z
    .enum(["child", "here"])
    .optional()
    .describe(
      '"child" (default): on conflicts, nothing is merged; call sync_child and let the child fix them. "here": take the conflict markers into your own folder to fix them yourself (only for a few files, and never for a merge that must go to the owner).',
    ),
});
export type MergeChildInput = z.infer<typeof mergeChildInput>;

export const syncChildInput = z.object({ child: childField });
export type SyncChildInput = z.infer<typeof syncChildInput>;

export const runChecksInput = z.object({
  child: childField.optional().describe("A child to check. Leave it out to check your own folder."),
});
export type RunChecksInput = z.infer<typeof runChecksInput>;

/** What `merge_child` answers. */
export interface MergeChildOutput {
  state: ChildState;
  message: string;
  files: number;
  lines: number;
  checks: "passed" | "failed" | "not_run";
  reasons?: MergeReason[];
  conflicts?: string[];
  here?: boolean;
  sha?: string;
}

export function mergeTools(ctx: Ctx): HostTool[] {
  const available = async (scope: HostToolContext["scope"]) => (await leadOf(scope)) !== null;
  const notLead = refuse("not_lead", sentences.notLead);
  const checks = createChecks({
    spaces: ctx.spaces,
    workspaces: ctx.workspaces,
    redactor: ctx.deps.redactor,
    log: ctx.log,
    isActive: (sessionId) => ctx.engine.runs.isActive(sessionId),
    isComputerRun: (sessionId) => ctx.actions.isComputerRun(sessionId),
    audit: ctx.engine.audit,
    launcher: ctx.engine.internals.launcher,
  });

  const mergeChild: HostTool = {
    name: "merge_child",
    description:
      "Merges a child's work into your branch, and closes the child. A change past the space's limits (size, CI, migrations, sensitive files...) goes to the owner's review queue instead; you are told when it is decided. An independent child gets a pull request, which the owner approves. A child with no folder has nothing to merge: its report is the result.",
    input: mergeChildInput,
    available,
    summarize: (input) => `Merging ${(input as MergeChildInput).child}`,
    async call(raw, hctx): Promise<HostToolResult> {
      const lead = await leadOf(hctx.scope);
      if (!lead) return notLead;
      return ctx.leadLocks.run(lead.thread.id, () =>
        mergeLocked(ctx, lead.thread.id, raw as MergeChildInput, hctx),
      );
    },
  };

  const syncChild: HostTool = {
    name: "sync_child",
    description:
      "Brings your branch's latest work into a stacked child's copy. Conflicts are written into the child's files with markers; then tell the child with message_child to fix them.",
    input: syncChildInput,
    available,
    summarize: (input) => `Syncing ${(input as SyncChildInput).child}`,
    async call(raw, hctx): Promise<HostToolResult> {
      const lead = await leadOf(hctx.scope);
      if (!lead) return notLead;
      return ctx.leadLocks.run(lead.thread.id, () =>
        syncLocked(ctx, lead.thread.id, raw as SyncChildInput, hctx),
      );
    },
  };

  const runChecks: HostTool = {
    name: "run_checks",
    description: `Runs the folder's check command (set by the owner) in your copy, or in a child's copy, and says whether it passed. Run it once in your copy after the last merge and your own edits; on a child only when it is independent, once, before its pull request. ${CHILD_CHECKS_NOTE}`,
    input: runChecksInput,
    available,
    summarize: (input) => {
      const c = (input as RunChecksInput).child;
      return c ? `Checking ${c}` : "Running checks";
    },
    async call(raw, hctx): Promise<HostToolResult> {
      const input = raw as RunChecksInput;
      const lead = await leadOf(hctx.scope);
      if (!lead) return notLead;
      const { scope } = hctx;
      const env = ctx.engine.runs.envOf(scope.runId);
      if (!env) return refuse("unavailable", sentences.noLease);
      if (!input.child) {
        const lease = ctx.engine.runs.leaseOf(scope.runId);
        if (!lease) return refuse("unavailable", sentences.noLease);
        const out = await checks.run(scope.space, scope.sessionId, {
          env,
          lease,
          signal: hctx.signal,
        });
        return checksResult(out, "Your checks");
      }
      // A child: commit its work so `sha` means something, then run without the lead's lock.
      const ready = await ctx.leadLocks.run(lead.thread.id, async () => {
        const child = await childOf(scope.space, lead.thread.id, input.child!);
        if ("ok" in child) return child;
        if (isClosed(child)) return refuse("closed", sentences.closed(child.title));
        if (isScratch(child)) return noFolder(ctx, scope.space, child);
        if (isBusy(child)) return refuse("child_busy", sentences.mergeBusy(child.title));
        const copies = await copiesOf(ctx, scope.space, child);
        try {
          await commitChild(ctx, scope.space, copies, child);
        } catch (err) {
          if (isBusyError(err)) return refuse("child_busy", sentences.mergeBusy(child.title));
          return refuse("unavailable", redactOf(ctx)(err));
        }
        return { child, sessionId: copies.childSession.id, ref: copies.childRef };
      });
      if ("ok" in ready) return ready;
      let out = await checks.run(scope.space, ready.sessionId, {
        env: childCheckEnv(env),
        signal: hctx.signal,
      });
      if (out.result !== "not_run")
        out = await ctx.leadLocks.run(lead.thread.id, async () => {
          const fresh = await getChild(scope.space, ready.child.id);
          if (!fresh || isClosed(fresh)) return out;
          // The check holds no lock on the child's copy (review m6): when the owner woke the child
          // or its copy moved meanwhile, the result says nothing about one commit.
          if (await childMoved(ctx, ready, fresh, out.sha))
            return {
              ...out,
              result: "not_run" as const,
              sha: null,
              detail: sentences.childMovedDuringChecks,
            };
          await patchChild(ctx, scope.space, fresh, { checks: out.result, checksSha: out.sha });
          return out;
        });
      return checksResult(out, `Checks of ${ready.child.title}`);
    },
  };

  return [mergeChild, syncChild, runChecks];
}

function checksResult(out: CheckOutcome, what: string): HostToolResult {
  return {
    ok: true,
    output: {
      result: out.result,
      sha: out.sha,
      dirty: out.dirty,
      detail: out.detail,
      tail: out.tail,
    },
    summary: `${what}: ${out.result.replace("_", " ")}`,
  };
}

/**
 * True when the child's copy may have changed while its check ran: a run started (or is running)
 * in its chat, or the copy's tip is no longer the commit the check ran on, or the copy is gone.
 */
async function childMoved(
  ctx: Ctx,
  before: { child: Child; sessionId: string; ref: CheckoutRef | null },
  fresh: Child,
  sha: string | null,
): Promise<boolean> {
  if (ctx.engine.runs.isActive(before.sessionId) || isBusy(fresh)) return true;
  if ((fresh.lastRunId ?? null) !== (before.child.lastRunId ?? null)) return true;
  if (!before.ref || !sha) return true;
  try {
    return (await ctx.workspaces.status(before.ref)).tipSha !== sha;
  } catch (err) {
    ctx.log.debug(
      { err, childId: before.child.id },
      "could not read a checked child's copy: treated as moved",
    );
    return true;
  }
}

/** The checks recorded for exactly this commit of the child, else `not_run`. */
const checksAt = (child: Child, sha: string): MergeChildOutput["checks"] =>
  child.checksSha === sha ? (child.checks as MergeChildOutput["checks"]) : "not_run";

// --- merge_child -------------------------------------------------------------------------------

async function mergeLocked(
  ctx: Ctx,
  leadThreadId: string,
  input: MergeChildInput,
  hctx: HostToolContext,
): Promise<HostToolResult> {
  const { scope } = hctx;
  const space = scope.space;
  const found = await childOf(space, leadThreadId, input.child);
  if ("ok" in found) return found;
  let child: Child = found;

  // Refusals before anything changes.
  if (isClosed(child)) return refuse("closed", sentences.closed(child.title));
  if (isScratch(child)) return noFolder(ctx, space, child);
  if (child.state === "done")
    return refuse("nothing_to_merge", sentences.nothingToMerge(child.title));
  if (isBusy(child)) return refuse("child_busy", sentences.mergeBusy(child.title));
  if (child.state === "in_review") return refuse("in_review", sentences.inReview);
  const copies = await copiesOf(ctx, space, child);

  if (child.kind === "independent") {
    const r = await requestChildPr(ctx, space, child, copies, {
      by: { kind: "agent", runId: scope.runId, threadId: leadThreadId, agentId: scope.agentId },
    });
    if (!r.ok) return r;
    const nothingNew = r.proposal.state === "open" && !r.proposal.unpushed;
    const out: MergeChildOutput = {
      state: stateOf(r.child),
      message: nothingNew
        ? "Its pull request is open and has nothing new to send."
        : "The owner was asked to approve the pull request.",
      files: 0,
      lines: 0,
      checks: (r.child.checks as MergeChildOutput["checks"]) ?? "not_run",
    };
    return { ok: true, output: out, summary: `${child.title}: pull request asked` };
  }

  const own = await proposalGuard(space, child, copies);
  if (own) return own;
  const guard = await leadGuard(ctx, space, child, copies);
  if (guard) return guard;
  const leadRef = copies.leadRef!;
  const childRef = copies.childRef!;
  const lease = ctx.engine.runs.leaseOf(scope.runId);
  if (!lease) return refuse("unavailable", sentences.noLease);
  const ending = () => (hctx.signal.aborted ? refuse("unavailable", sentences.runEnding) : null);
  const { leadTitle, childAgentName, settings } = await leadFacts(ctx, space, child);
  const author = ownerAuthor(copies.rt);
  const redact = redactOf(ctx);

  // 1. Conflicts this lead took into its own folder earlier.
  const pending = await ctx.workspaces.pendingMerge(leadRef);
  if (pending) {
    if (!pending.written) {
      await ctx.workspaces.dropPendingMerge(leadRef);
      return refuse("merge_interrupted", sentences.takeInterrupted(child.title));
    }
    if (pending.from !== childRef.branch)
      return refuse(
        "merge_in_progress",
        sentences.mergeInProgress(await titleOfBranch(ctx, space, leadThreadId, pending.from)),
      );
    const stop = ending();
    if (stop) return stop;
    try {
      const done = await ctx.workspaces.finishMerge(
        leadRef,
        { message: `Merge ${child.title}`, author },
        { lease },
      );
      await updateSession(space, copies.leadSession.id, { tipSha: done.sha, changes: "committed" });
    } catch (err) {
      if (isWorkspaceError(err, "conflict"))
        return refuse("markers_left", sentences.markersLeftHere(pathsOf(err)));
      if (isWorkspaceError(err, "stale")) {
        await ctx.workspaces.dropPendingMerge(leadRef);
        return refuse("merge_interrupted", sentences.takeInterrupted(child.title));
      }
      return refuse("unavailable", redact(err));
    }
  }

  // 2. The child's work. A sync that wrote markers into its copy is finished first.
  const childPending = await ctx.workspaces.pendingMerge(childRef);
  try {
    if (childPending) {
      const done = await ctx.workspaces.finishMerge(childRef, {
        message: `Sync with ${leadTitle}`,
        author,
      });
      await updateSession(space, copies.childSession.id, {
        tipSha: done.sha,
        changes: "committed",
      });
    } else await commitChild(ctx, space, copies, child);
  } catch (err) {
    if (isBusyError(err)) return refuse("child_busy", sentences.mergeBusy(child.title));
    if (isWorkspaceError(err, "conflict"))
      return refuse("markers_left", sentences.markersLeftChild(pathsOf(err)));
    if (isWorkspaceError(err, "stale")) {
      await ctx.workspaces.dropPendingMerge(childRef);
      return refuse("merge_interrupted", sentences.syncInterrupted(child.title));
    }
    return refuse("unavailable", redact(err));
  }

  // 3 to 8, once more when the lead's copy changed under the merge.
  for (let attempt = 0; attempt < 2; attempt++) {
    const stop = ending();
    if (stop) return stop;
    // 3. The lead's work, under the lease.
    try {
      await ctx.actions.commitRef(space, copies.rt, copies.leadSession, leadRef, {
        message: `chore: save work before merging ${defuse(child.title, { plain: true })}`,
        by: { userId: copies.rt.owner.userId },
        lease,
      });
    } catch (err) {
      return refuse("commit_failed", sentences.commitFailed(redact(err)));
    }
    // 4. The trial merge.
    const t = await ctx.workspaces.tryMerge({
      mirrorPath: leadRef.mirrorPath,
      from: childRef.branch,
      into: leadRef.branch,
    });
    const lines = t.stat.additions + t.stat.deletions;
    const base = { files: t.stat.files, lines, checks: checksAt(child, t.fromTip) };

    // 5. Nothing to bring in.
    if (t.upToDate) return merged(ctx, { child, copies, t, sha: t.intoTip, hctx, base });

    // 6. What keeps it from being merged without the owner.
    const reasons = mergeReasons(t.stat, limitsOf(settings));
    if (input.route === "review") reasons.push("lead_choice");

    // 7. Conflicts.
    if (!t.clean) {
      if (input.conflicts !== "here") {
        child = await moveChild(space, child, "conflicts", MERGEABLE);
        const out: MergeChildOutput = {
          state: stateOf(child),
          message: "Call sync_child, then tell the child to fix the markers.",
          ...base,
          conflicts: t.conflicts,
          ...(reasons.length ? { reasons } : {}),
        };
        return {
          ok: true,
          output: out,
          summary: `${child.title}: ${t.conflicts.length} conflicts`,
        };
      }
      if (reasons.length > 0)
        return refuse("needs_review", sentences.needsReview(reasonsInWords(reasons)));
      if (t.conflicts.length > settings.mergeMaxConflictFiles)
        return refuse(
          "too_many_conflicts",
          sentences.tooManyConflicts(t.conflicts.length, settings.mergeMaxConflictFiles),
        );
      const again = ending();
      if (again) return again;
      try {
        await ctx.workspaces.takeConflicts({ from: childRef.branch, into: leadRef }, { lease });
      } catch (err) {
        if (isWorkspaceError(err, "stale") || isWorkspaceError(err, "refused")) continue;
        return refuse("unavailable", redact(err));
      }
      child = await moveChild(space, child, "conflicts", MERGEABLE);
      const out: MergeChildOutput = {
        state: stateOf(child),
        message:
          "The markers are in your folder. Fix them, then call merge_child for this child again.",
        ...base,
        conflicts: t.conflicts,
        here: true,
      };
      return { ok: true, output: out, summary: `${child.title}: conflicts taken here` };
    }

    // 8. Clean: to the owner, or merged now.
    if (reasons.length > 0) {
      const r = await requestReview(ctx, space, child, { t, reasons, log: scope.log });
      const out: MergeChildOutput = {
        state: stateOf(r.child),
        message: `This merge waits for the owner's review (${reasonsInWords(reasons)}). You are woken when it is decided.`,
        ...base,
        reasons,
      };
      return { ok: true, output: out, summary: `${child.title}: to the owner's review` };
    }
    const stop2 = ending();
    if (stop2) return stop2;
    let sha: string;
    try {
      sha = (
        await ctx.workspaces.mergeInto(
          {
            from: childRef.branch,
            into: leadRef,
            message: `Merge ${child.title} (${childAgentName})`,
            author,
            expect: { fromTip: t.fromTip, intoTip: t.intoTip },
          },
          { lease },
        )
      ).sha;
    } catch (err) {
      if (isWorkspaceError(err, "stale") || isWorkspaceError(err, "refused")) continue;
      return refuse("unavailable", redact(err));
    }
    return merged(ctx, { child, copies, t, sha, hctx, base });
  }
  return refuse("lead_changed", sentences.leadChanged);
}

async function merged(
  ctx: Ctx,
  o: {
    child: Child;
    copies: Copies;
    t: TrialMerge;
    sha: string;
    hctx: HostToolContext;
    base: Pick<MergeChildOutput, "files" | "lines" | "checks">;
  },
): Promise<HostToolResult> {
  const { child, copies, t, sha, hctx, base } = o;
  const r = await closeMerged(ctx, hctx.scope.space, child, copies, {
    sha,
    log: hctx.scope.log,
    stat: t.stat,
  });
  const out: MergeChildOutput = {
    state: stateOf(r.child),
    message: r.closed
      ? t.upToDate
        ? "Its work was already in your branch. The child is closed."
        : "Merged into your branch, and your folder has it. The child is closed."
      : "Merged into your branch, but the owner wrote to the child during the merge and it is working again. Merge it again when it reports.",
    ...base,
    sha,
  };
  return { ok: true, output: out, summary: `${child.title}: merged` };
}

/** The title of the lead's child on `branch`, or the branch itself. */
async function titleOfBranch(
  ctx: Ctx,
  space: SpaceRef,
  leadThreadId: string,
  branch: string,
): Promise<string> {
  const found = await (async () => {
    for (const c of await listChildren(space, leadThreadId)) {
      const s = await ensureCurrentSegment(space, c.childThreadId);
      if (s.branch === branch) return c.title;
    }
    return null;
  })().catch((err: unknown) => {
    ctx.log.warn(
      { err, leadThreadId },
      "could not name the child on a branch: the branch is named",
    );
    return null;
  });
  return found ?? branch;
}

// --- sync_child --------------------------------------------------------------------------------

async function syncLocked(
  ctx: Ctx,
  leadThreadId: string,
  input: SyncChildInput,
  hctx: HostToolContext,
): Promise<HostToolResult> {
  const { scope } = hctx;
  const space = scope.space;
  const found = await childOf(space, leadThreadId, input.child);
  if ("ok" in found) return found;
  let child: Child = found;
  if (isClosed(child)) return refuse("closed", sentences.closed(child.title));
  if (isScratch(child)) return noFolder(ctx, space, child);
  if (isBusy(child)) return refuse("child_busy", sentences.mergeBusy(child.title));
  if (child.state === "in_review") return refuse("in_review", sentences.inReview);
  if (child.kind === "independent") return refuse("independent", sentences.independent);
  const copies = await copiesOf(ctx, space, child);
  const guard: OrchestrationRefusal | null = await leadGuard(ctx, space, child, copies, "sync");
  if (guard) return guard;
  const leadRef = copies.leadRef!;
  const childRef = copies.childRef!;
  const redact = redactOf(ctx);

  // Conflicts the lead took "here" and has not finished: committing its copy now would put the
  // markers on its branch and sync them into this child (as spawn and merge_child step 1 refuse).
  const leadPending = await ctx.workspaces.pendingMerge(leadRef);
  if (leadPending) {
    const what = await titleOfBranch(ctx, space, leadThreadId, leadPending.from);
    if (!leadPending.written) {
      await ctx.workspaces.dropPendingMerge(leadRef);
      return refuse("merge_interrupted", sentences.takeInterrupted(what));
    }
    return refuse("merge_in_progress", sentences.mergeInProgress(what));
  }

  const pending = await ctx.workspaces.pendingMerge(childRef);
  if (pending) {
    if (!pending.written) {
      await ctx.workspaces.dropPendingMerge(childRef);
      return refuse("merge_interrupted", sentences.syncInterrupted(child.title));
    }
    return refuse("sync_pending", sentences.syncPending);
  }
  const lease = ctx.engine.runs.leaseOf(scope.runId);
  if (!lease) return refuse("unavailable", sentences.noLease);
  if (hctx.signal.aborted) return refuse("unavailable", sentences.runEnding);
  const { leadTitle } = await leadFacts(ctx, space, child);

  // The lead's work under the lease, the child's without one (it is idle).
  try {
    await ctx.actions.commitRef(space, copies.rt, copies.leadSession, leadRef, {
      message: `Before syncing ${child.title}`,
      by: { userId: copies.rt.owner.userId },
      lease,
    });
  } catch (err) {
    return refuse("commit_failed", sentences.commitFailed(redact(err)));
  }
  try {
    await commitChild(ctx, space, copies, child);
  } catch (err) {
    if (isBusyError(err)) return refuse("child_busy", sentences.mergeBusy(child.title));
    return refuse("unavailable", redact(err));
  }

  const t = await ctx.workspaces.tryMerge({
    mirrorPath: leadRef.mirrorPath,
    from: leadRef.branch,
    into: childRef.branch,
  });
  const behind = async () =>
    (
      await ctx.workspaces
        .divergence({
          mirrorPath: childRef.mirrorPath,
          from: childRef.branch,
          into: leadRef.branch,
        })
        .catch((err: unknown) => {
          ctx.log.debug(
            { err, childId: child.id },
            "could not count how far a child is behind its lead",
          );
          return { behind: 0 };
        })
    ).behind;

  try {
    if (t.upToDate) {
      const out = { state: stateOf(child), conflicts: [] as string[], behind: 0 };
      return { ok: true, output: out, summary: `${child.title}: already up to date` };
    }
    if (t.clean) {
      const done = await ctx.workspaces.mergeInto({
        from: leadRef.branch,
        into: childRef,
        message: `Sync with ${leadTitle}`,
        author: ownerAuthor(copies.rt),
        expect: { fromTip: t.fromTip, intoTip: t.intoTip },
      });
      await updateSession(space, copies.childSession.id, {
        tipSha: done.sha,
        changes: "committed",
      });
      child = await moveChild(space, child, "reported", ["conflicts"]);
      const out = { state: stateOf(child), conflicts: [] as string[], behind: await behind() };
      return { ok: true, output: out, summary: `${child.title}: synced` };
    }
    const took = await ctx.workspaces.takeConflicts({ from: leadRef.branch, into: childRef });
    child = await moveChild(space, child, "conflicts", MERGEABLE);
    const out = {
      state: stateOf(child),
      conflicts: took.conflicts,
      behind: await behind(),
      message: "Now tell the child with message_child to fix the conflict markers in these files.",
    };
    return { ok: true, output: out, summary: `${child.title}: ${took.conflicts.length} conflicts` };
  } catch (err) {
    if (isBusyError(err)) return refuse("child_busy", sentences.mergeBusy(child.title));
    return refuse("unavailable", redact(err));
  }
}
