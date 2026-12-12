// Orchestration (design 11): a lead chat starts children with `spawn`. Each child is a chat of its
// own with its own copy of the folder, cut from the lead's tip (stacked) or the base branch
// (independent); it runs in the background class and reports back, and the lead hears the
// reports only when its chat is idle. Registered through the engine's extension point by
// `apps/api/src/compose.ts`; the API finds it with `kernel.services.maybe(OrchestrationService)`.
import { serviceKey } from "@polvo/kernel";
import type { SpaceRef } from "@polvo/kernel";
import { getChild, getChildByThread, listAgentCredentialIds, listChildren } from "@polvo/db";
import type { ChildKind, WorkPrState } from "@polvo/db";
import { KeyedMutex } from "@polvo/workspaces";

import type { Engine } from "../compose/index.js";
import { EngineError } from "../core/errors.js";
import { Tasks } from "../core/util.js";
import { helperKeeps, intersectGrants, ownGrants } from "../delegation/grants.js";
import type { EngineExtension } from "../extension/index.js";
import { createProposalExtension } from "../proposals/extension.js";
import type { Proposals } from "../proposals/service.js";
import { createProposalWatcher } from "../proposals/watch.js";
import { childGuide, leadGuide } from "./guide.js";
import { linkChildPull, listenMerge, mergeApproved, ownerMerge } from "./merge.js";
import type { MergeOutcome } from "./merge.js";
import { mergeTools } from "./merge-tools.js";
import { recoverSpace, spaceOpened } from "./recovery.js";
import { createReports } from "./reports.js";
import { createReviewService } from "./review.js";
import type { ReviewService } from "./review.js";
import {
  DEFAULT_ORCHESTRATION_CONFIG,
  isClosed,
  leadOf,
  listen,
  orThrow,
  stopChild,
} from "./service.js";
import type { Ctx, OrchestrationConfig, Reports } from "./service.js";
import { spawnTools } from "./tools.js";
import { listViews, viewOf } from "./views.js";
import { workStatusTool } from "./work-status.js";
import type { ChildView } from "./views.js";

export interface Orchestration {
  extension: EngineExtension;
  /**
   * Pull request proposals (pr-proposals design 2.3): made with the `proposals` extension this
   * registers. The API's proposal and review routes call it.
   */
  proposals: Proposals;
  /** The lead chat's open children and its ten most recently closed ones, oldest first. */
  children(space: SpaceRef, leadThreadId: string): Promise<ChildView[]>;
  child(space: SpaceRef, childId: string): Promise<ChildView | null>;
  /** The owner's stop. Throws `not_found`, `closed`, `child_busy` (discard of a working child). */
  stop(
    space: SpaceRef,
    childId: string,
    o: { discard?: boolean; by: { userId: string } },
  ): Promise<ChildView>;
  /**
   * The owner's merge button (design 12.5). Applies the same limits as `merge_child`: over a
   * limit it opens a review item and answers `in_review`. Throws `not_found`, `closed`,
   * `child_busy`, `not_open`, and `conflict` with `detail.reason` `lead_moved`,
   * `needs_repository` or `no_folder` (a scratch child: its report is the result). Call only from the owner's route.
   */
  merge(
    space: SpaceRef,
    childId: string,
    o: { by: { userId: string } },
  ): Promise<{ child: ChildView; outcome: MergeOutcome }>;
  /** The owner's review queue. `decide` is called only from the owner's route. */
  review: ReviewService;
  /**
   * Records on an independent child the pull request the work watcher found for its chat's
   * default folder (issue 193): its link, `pr_open`, closed once merged. `was`: the pull request's
   * state the watcher had before this read. Idempotent; does nothing for other chats.
   */
  linkPull(space: SpaceRef, sessionId: string, o?: { was?: WorkPrState | null }): Promise<void>;
  /** For tests: resolves when no batch timer is pending and no delivery is in flight. */
  idle(): Promise<void>;
  dispose(): void;
}

/** How the API finds it: `kernel.services.maybe(OrchestrationService)`. */
export const OrchestrationService = serviceKey<Orchestration>("orchestration");

export function createOrchestration(
  engine: Engine,
  config: Partial<OrchestrationConfig> = {},
): Orchestration {
  const { deps, spaces, workdirs, actions } = engine.internals;
  const leadLocks = new KeyedMutex();
  // The agents' pull request tools (pr-proposals design 2.6), under the same lead-chat lock, and
  // the owner's cards: the `proposals` extension and the service it makes.
  const proposals = createProposalExtension(engine, { leadLocks });
  const ctx: Ctx = {
    engine,
    deps,
    spaces,
    workdirs,
    actions,
    proposals: proposals.proposals,
    workspaces: deps.workspaces,
    config: { ...DEFAULT_ORCHESTRATION_CONFIG, ...config },
    log: deps.log.child({ area: "orchestration" }),
    leadLocks,
    eventLocks: new KeyedMutex(),
    flushLocks: new KeyedMutex(),
    tasks: new Tasks(),
    stopping: new Set(),
    reports: null as unknown as Reports,
    mergeApproved: (space, leadThreadId) => mergeApproved(ctx, space, leadThreadId),
  };
  ctx.reports = createReports(ctx);
  const handles = [...listen(ctx), ...listenMerge(ctx)];
  engine.extend(proposals.extension);
  // Their pull requests on GitHub, read about once a minute (merged, closed, retargeted).
  const watcher = createProposalWatcher({
    proposals: ctx.proposals,
    workspaces: deps.workspaces,
    credentials: deps.credentials,
    redactor: deps.redactor,
    log: deps.log.child({ area: "proposals" }),
    spaces: () => spaces.all().map((rt) => rt.space),
  });
  watcher.start();

  const extension: EngineExtension = {
    name: "orchestration",
    hostTools: [
      ...spawnTools(ctx),
      ...mergeTools(ctx),
      // The lead's door reads the goals through the engine's own shared-note reader, as the
      // kernel tool does (compose.ts), so both doors answer the same.
      workStatusTool({ readNote: (space, name) => engine.memory.sharedNote(space, name) }),
    ],
    recoverSpace: (space) => recoverSpace(ctx, space),
    spaceOpened: (space) => spaceOpened(ctx, space),
    // Design 11.7: a child's runs are background work, with the lead's limits on tools, also
    // when the owner writes to the child directly. The lead's own runs are first class.
    async planRun(space, { session, agent, origin }) {
      const threadId = session.threadId;
      if (!threadId) return null;
      const child = await getChildByThread(space, threadId);
      if (!child || isClosed(child)) return null;
      const registry = deps.registry(space.id);
      const credentialIds = await listAgentCredentialIds(space, agent.id);
      return {
        queueClass: origin.kind === "owner" || origin.kind === "channel" ? "first" : "background",
        grants: intersectGrants(
          child.grants,
          ownGrants(agent, credentialIds, registry),
          helperKeeps(registry),
        ),
      };
    },
    async guide(scope) {
      const computer = scope.computer?.box === true;
      // An open child's run (#308): asked again once the run's computer is decided, so the line
      // follows the child's own run, never its lead's run when it was spawned.
      if (scope.threadId) {
        const child = await getChildByThread(scope.space, scope.threadId);
        if (child) return isClosed(child) ? null : childGuide({ kind: child.kind as ChildKind, computer, pr: child.prNumber });
      }
      return (await leadOf(scope)) ? leadGuide({ computer }) : null;
    },
    // Its lead's agent was deleted, so nobody can stop or merge these children any more: the
    // owner's delete drops them, as `stop_child` with `discard` does (the work stays on each
    // child's branch). No note for the lead: its chat is going. A child that cannot be closed
    // throws (`child_busy`, `unavailable`) and refuses the delete.
    async orphanChatDeleting(space, threadId, o) {
      await ctx.leadLocks.run(threadId, async () => {
        for (const child of await listChildren(space, threadId, { open: true }))
          orThrow(await stopChild(ctx, space, child, { discard: true, by: o.by }));
      });
    },
  };

  async function mustChild(space: SpaceRef, childId: string) {
    const child = await getChild(space, childId);
    if (!child) throw new EngineError("not_found", "That child does not exist.");
    return child;
  }

  return {
    extension,
    proposals: ctx.proposals,
    children: (space, leadThreadId) => listViews(ctx, space, leadThreadId),
    async child(space, childId) {
      const child = await getChild(space, childId);
      return child ? viewOf(ctx, space, child) : null;
    },
    async stop(space, childId, o) {
      const found = await mustChild(space, childId);
      const child = await ctx.leadLocks.run(found.parentThreadId, async () => {
        const fresh = await mustChild(space, childId);
        const stopped = orThrow(
          await stopChild(ctx, space, fresh, { ...(o.discard ? { discard: true } : {}), by: o.by }),
        );
        // The lead did not do this itself: it hears about it.
        await ctx.reports.note(
          space,
          stopped,
          o.discard
            ? `The owner stopped ${stopped.title} and dropped it. Its work is on its branch.`
            : `The owner stopped ${stopped.title}.`,
        );
        return stopped;
      });
      return viewOf(ctx, space, child);
    },
    async merge(space, childId, o) {
      const r = await ownerMerge(ctx, space, childId, o);
      return {
        child: await viewOf(ctx, space, await mustChild(space, r.childId)),
        outcome: r.outcome,
      };
    },
    review: createReviewService(ctx),
    linkPull: (space, sessionId, o) => linkChildPull(ctx, space, sessionId, o),
    async idle() {
      await ctx.reports.idle();
    },
    dispose() {
      void watcher.stop();
      for (const h of handles) void h.dispose();
      ctx.reports.dispose();
      proposals.dispose();
    },
  };
}

export type { ChildLine, ChildView } from "./views.js";
export type { MergeOutcome } from "./merge.js";
export type { ReviewDecision, ReviewService, ReviewView } from "./review.js";
export { MERGE_REASONS, mergeReasons } from "./limits.js";
export type { MergeLimits, MergeReason } from "./limits.js";
export { mergeChildInput, runChecksInput, syncChildInput } from "./merge-tools.js";
export type { MergeChildInput, MergeChildOutput, RunChecksInput, SyncChildInput } from "./merge-tools.js";
export type { Ctx, OrchestrationConfig, Reports } from "./service.js";
export { DEFAULT_ORCHESTRATION_CONFIG, closeChild, stopChild } from "./service.js";
export { ORCHESTRATION_REFUSALS } from "./refusals.js";
export type { OrchestrationRefusalReason } from "./refusals.js";
export { childrenInput, messageChildInput, spawnInput, stopChildInput } from "./tools.js";
export type { MessageChildInput, SpawnInput, StopChildInput } from "./tools.js";
export { batchKey } from "./reports.js";
export { childGuide, leadGuide } from "./guide.js";
export {
  WORK_STATUS_TOOL,
  decideWorkStatus,
  inHours,
  localClock,
  WORK_LEAD_STATES,
  readWorkLead,
  readWorkStatus,
  workStatusHost,
  workStatusInput,
  workStatusKernelTool,
  workStatusOutput,
} from "./work-status.js";
export type {
  WorkAsker,
  WorkLead,
  WorkLeadState,
  WorkStatus,
  WorkStatusDeps,
  WorkStatusInput,
} from "./work-status.js";
export {
  WORK_GOAL_STATES,
  WORK_GOALS_MAX,
  WORK_GOAL_MAX_CHARS,
  WORK_LOOP_NOTE,
  readNoteGoals,
  readWorkGoals,
} from "./work-goals.js";
export type { ReadSharedNote, WorkGoalState, WorkGoals } from "./work-goals.js";
