// @polvo/workspaces: host-owned mirrors, session checkouts, session actions, agent memory and
// attachments (architecture section 6). Pure git and filesystem: no database, no kernel, no secrets
// store. Credentials arrive as arguments for one call.
//
// The rule this module is built around: a checkout's `.git` belongs to the agent. The host never runs
// git there as itself. To read a checkout it points git at the host-owned mirror
// (`--git-dir=<mirror> --work-tree=<checkout>`) with an index the host keeps; to change the
// checkout's `.git` it runs plumbing as the harness user. Every git call also carries command-scope
// config that switches off hooks, fsmonitor, pagers, editors and helpers (proc.ts).
//
// The factory builds the shared core (core.ts) and the snapshot and agent-git operations the others
// lean on, then spreads each area's operations into one object: mirrors.ts, checkouts.ts,
// pinned-checkouts.ts, actions.ts, sync.ts, remotes.ts, ranges.ts, memory.ts, merge.ts and
// attachments.ts.
import { createActionOps } from "./actions.js";
import { createAgentGitOps } from "./agent-git.js";
import { saveAttachment } from "./attachments.js";
import { createCheckoutOps } from "./checkouts.js";
import { createCore } from "./core.js";
import type { Release } from "./locks.js";
import { createMemoryOps } from "./memory.js";
import { assertGit, createMergeOps } from "./merge.js";
import { createMirrorOps } from "./mirrors.js";
import { createPinnedOps } from "./pinned-checkouts.js";
import { createRangeOps } from "./ranges.js";
import { createRemoteOps } from "./remotes.js";
import { createSnapshotOps } from "./snapshot.js";
import { createSyncOps } from "./sync.js";
import type { WorkspacesOptions } from "./types.js";

export type {
  AdoptResult,
  CheckoutRef,
  CheckoutStatus,
  CommitInput,
  CommitResult,
  DiffStat,
  FilePatch,
  FileStat,
  SkippedFile,
  WorkspacesOptions,
} from "./types.js";

export function createWorkspaces(opts: WorkspacesOptions = {}) {
  const core = createCore(opts);
  const { checkoutLocks, lockKey } = core;
  const snap = createSnapshotOps(core);
  const agent = createAgentGitOps(core, snap);

  // ---- merges between chats (orchestration design 7, merge.ts) -----------------------------------

  const mergeOps = createMergeOps({
    log: core.log,
    setprivBin: core.setprivBin,
    maxFileBytes: core.maxFileBytes,
    checkoutLocks,
    mirrorLocks: core.mirrorLocks,
    lockKey,
    mirrorOf: core.mirrorOf,
    hostGit: core.hostGit,
    checkRef: core.checkRef,
    checkoutGitDir: agent.checkoutGitDir,
    agentGit: agent.agentGit,
    syncCheckout: agent.syncCheckout,
    removeTree: core.removeTree,
    indexFile: core.indexFile,
    strippedFile: core.strippedFile,
    scriptsChanged: snap.scriptsChanged,
    commitIdents: agent.commitIdents,
    commitIn: agent.commitIn,
  });
  const checkoutOps = createCheckoutOps(core, agent);
  const actionOps = createActionOps(core, snap, agent);
  const remoteOps = createRemoteOps(core, snap, agent);

  // ---- the API -------------------------------------------------------------------------------------
  // The keys keep their order from before the split, so a few are listed one by one.

  return {
    // -- merges between chats (orchestration design 7) --

    ...mergeOps,

    /** Throws `unsupported` when git is older than `min` (default 2.38.0, for `merge-tree --write-tree`). */
    assertGit,

    // -- mirrors (6.1) --

    ...createMirrorOps(core),

    // -- checkouts (6.2) --

    createCheckout: checkoutOps.createCheckout,
    ...createPinnedOps(core, snap, agent),
    createScratch: checkoutOps.createScratch,
    linkMemory: checkoutOps.linkMemory,
    removeDirectory: checkoutOps.removeDirectory,
    listStale: checkoutOps.listStale,

    // -- session actions (6.3) --

    status: snap.status,
    isClean: actionOps.isClean,
    hasUnsavedWork: actionOps.hasUnsavedWork,
    diff: actionOps.diff,
    diffFile: actionOps.diffFile,
    commit: actionOps.commit,

    /**
     * At the end of every run: if the agent committed, put HEAD back on the app's tip and keep its
     * changes uncommitted (CHAT-25). Call it while holding the run lease. Waits first for leased
     * actions on the checkout (a merge moving its files).
     */
    foldAgentCommits: agent.foldAgentCommits,

    /**
     * Computer runs, in place of the fold (design 8.2): take the agent's commits into the mirror and
     * move `agent/<slug>` to its HEAD. With `lease`, a leased action during the run; without, call
     * it while holding the run lease at the run's end. `refused` when HEAD does not descend from the
     * base, `toolarge` over `maxAdoptBytes`, `confinement` for a planted alternates file.
     */
    adoptAgentCommits: agent.adoptAgentCommits,

    /** Computer runs: the checkout's `origin` becomes the folder's remote URL (design 3.4). */
    configureRemote: agent.configureRemote,

    discard: actionOps.discard,
    ...createSyncOps(core, snap, agent),
    push: remoteOps.push,
    remoteBranchOf: remoteOps.remoteBranchOf,
    openPr: remoteOps.openPr,
    getPr: remoteOps.getPr,
    updatePr: remoteOps.updatePr,
    ...createRangeOps(core, snap),
    remoteHead: remoteOps.remoteHead,

    // -- the work watcher (agent-computer design 8.4) --

    upstreamOf: remoteOps.upstreamOf,
    aheadOf: remoteOps.aheadOf,
    inHistory: remoteOps.inHistory,

    // -- concurrency (6.6) --

    /** Hold a checkout for one harness process. Session actions refuse with `busy` meanwhile. */
    acquireRun(checkoutPath: string): Promise<Release> {
      return checkoutLocks.acquireRun(lockKey(checkoutPath));
    },

    /** The run holding `lease` is ending: no leased action starts on this checkout any more. */
    revokeLease(checkoutPath: string, lease: Release): void {
      checkoutLocks.revoke(lockKey(checkoutPath), lease);
    },

    isRunning(checkoutPath: string): boolean {
      return checkoutLocks.isRunning(lockKey(checkoutPath));
    },

    // -- agent memory (6.4) --

    ...createMemoryOps(core, snap),

    // -- attachments (6.7) --

    /**
     * Store one image under `.polvo/attachments/<messageId>/` of a checkout or scratch folder. PNG,
     * JPEG, WebP or GIF by magic bytes, at most 10 MB, at most four per message.
     */
    saveAttachment: (o: Parameters<typeof saveAttachment>[1]) => saveAttachment(core, o),
  };
}

export type Workspaces = ReturnType<typeof createWorkspaces>;
