// Runs: one harness execution each (architecture 5). Start, queue, execute, watch, end.
//
// A run ends exactly once, through `end()`: whoever calls first decides the state and reason
// (the owner's stop, a watchdog, the budget meter, the harness's own result). Everything after
// that is `finalize`, which always runs and always in the same order: stop the child, cancel
// what was waiting, fold the agent's commits under the checkout lease, write the report and the
// terminal status, store the cost, release everything. A computer run (agent's computer design,
// `computer.ts`) has its commits adopted into the mirror instead of folded.
//
// A run that resumes the session's conversation and fails before it said or did anything starts
// over once, as a fresh conversation that carries the record of the turns (`freshRetryAllowed`).
//
// The work is split by stage over one context (health design 6.2): `ctx.ts` holds the state and
// the late-bound `ops`; start.ts, start-session.ts, scheduling.ts, request.ts, remote-setup.ts,
// execute.ts, stream.ts, finalize.ts and summaries.ts each add their stage. This file builds the
// context and returns the public object.
import { isTerminalRunState } from "@polvo/kernel";
import { addRunUserHold } from "@polvo/kernel/harness";
import type { EndReason, RunOutcome, RunState, SpaceRef } from "@polvo/kernel";
import { addRunEgress, getRun, getSession } from "@polvo/db";

import { EngineError } from "../core/errors.js";
import { raceTimeout } from "../core/util.js";
import { createEgressLog } from "../computer/index.js";
import { restartNotice } from "../events/index.js";
import { stopUidProcesses } from "../sandbox/index.js";
import { createRunEnvGuard, hostAutonomy } from "./autonomy.js";
import { createCompactOps } from "./compact.js";
import { ComputerRuns } from "./computer.js";
import { STATE_OF_REASON, outcomeOf } from "./ctx.js";
import type { RunCtx, RunOps, RunnerState } from "./ctx.js";
import { createExecuteOps } from "./execute.js";
import { createFinalizeOps } from "./finalize.js";
import { createDiskWatermark } from "./limits.js";
import { createRemoteSetupOps } from "./remote-setup.js";
import { createRequestOps } from "./request.js";
import { createSchedulingOps } from "./scheduling.js";
import { createSlots } from "./slots.js";
import { createStartSessionOps } from "./start-session.js";
import { createStartOps } from "./start.js";
import { createStreamOps } from "./stream.js";
import { createSummaryOps } from "./summaries.js";
import type { EngineRuns, RunnerDeps, ThreadStarter } from "./types.js";

export { CHAT_RUNS_BOUND, COMPUTER_NOTICE } from "./types.js";
export type {
  EngineRuns,
  EnvProvider,
  EnvProviderContext,
  FinishedRun,
  InternalStart,
  MessageAttachment,
  RunEnd,
  RunHooks,
  Runner,
  RunnerDeps,
  SlotInfo,
} from "./types.js";
export { outcomeOf };

export function createRunner(r: RunnerDeps): EngineRuns {
  const { deps, spaces, tasks } = r;
  const { config } = deps;
  const log = deps.log.child({ area: "runs" });
  const now = () => deps.now?.() ?? new Date();

  const state: RunnerState = {
    active: new Map(),
    bySession: new Map(),
    // Design 8.2: two FIFO lists. `first` goes ahead; `background` starts only when `first` is empty.
    queues: { first: [], background: [] },
    slots: createSlots(config.maxRuns),
    envProviders: [],
    slotListeners: new Set(),
    finished: new Set(),
    hooks: {},
    threadStarter: null,
    shuttingDown: false,
    warnedDevUntrusted: false,
  };
  const { active, bySession, queues, slots, envProviders, slotListeners, finished } = state;
  // Design 9.2 (W12): read before each run starts; under POLVO_MIN_FREE_GB the run is refused.
  const disk = createDiskWatermark({
    dataDir: config.dataDir,
    ...(config.minFreeGb !== undefined ? { minFreeGb: config.minFreeGb } : {}),
    log,
    ...(deps.freeDisk ? { read: deps.freeDisk } : {}),
  });
  // Review N1: a run with a credential in its env never runs next to one working without asking
  // in the same space. Claimed at the end of `buildRequest`, which every start path goes through.
  // Review N2: every run is counted from `enter` to `release`; when a space's last run ends, its
  // run user is swept. Only with a run user (users mode), and only a uid of the agent pool.
  const envGuard =
    deps.runEnvGuard ??
    createRunEnvGuard({
      sweep:
        config.isolation === "users"
          ? {
              stop: (uid) => stopUidProcesses(uid, { graceMs: config.limits.killGraceMs }, r.launcher),
              engineUid: process.getuid?.() ?? null,
              pool: config.agentPool ?? null,
            }
          : null,
      onUnswept: (spaceId, uid, err) =>
        log.error(
          { spaceId, uid, err },
          "could not confirm that the space's run user has no process left: its runs ask as usual, and a run with a credential after one working without asking is refused",
        ),
    });
  // Review N2: every `exec` as a run user (workspaces' git and file calls, checks, a sandbox slot's
  // commands, the isolation probes) holds that user here, so a sweep never stops polvo's own
  // tasks. Only with run users; removed at shutdown.
  const dropRunUserHold =
    config.isolation === "users" ? addRunUserHold((runAs) => envGuard.hold(runAs)) : () => {};
  // The agent's computer (design 2): which runs are computer runs, so their children inherit.
  const computerRuns = new ComputerRuns();
  // Design 10: the egress proxy's decisions, counted per run and written to `run_egress`.
  const egressLog = createEgressLog({
    spaceOf: (runId) => active.get(runId)?.space ?? null,
    write: (space, counts) => addRunEgress(space, counts),
    log,
    ...(deps.now ? { now: deps.now } : {}),
  });
  egressLog.start();

  // The stages, wired synchronously before the first `start` can reach them (design 8, risk 4).
  const c: RunCtx = {
    r,
    deps,
    log,
    now,
    state,
    disk,
    envGuard,
    computerRuns,
    egressLog,
    ops: {} as RunOps,
  };
  const ops: RunOps = {
    ...createStartOps(c),
    ...createStartSessionOps(c),
    ...createSchedulingOps(c),
    ...createRequestOps(c),
    ...createRemoteSetupOps(c),
    ...createExecuteOps(c),
    ...createStreamOps(c),
    ...createFinalizeOps(c),
    ...createSummaryOps(c),
    ...createCompactOps(c),
  };
  Object.assign(c.ops, ops);

  // --- the service --------------------------------------------------------------------------

  async function outcome(space: SpaceRef, runId: string): Promise<RunOutcome | null> {
    const row = await (async () => {
      const run = await getRun(space, runId);
      if (!run) return null;
      return { run, session: await getSession(space, run.sessionId) };
    })();
    if (!row) throw new EngineError("not_found", "That run does not exist.");
    if (!isTerminalRunState(row.run.status as RunState)) return null;
    return outcomeOf(row.run, row.session ?? { threadId: null, segmentIndex: null });
  }

  async function cancel(space: SpaceRef, runId: string, reason: EndReason): Promise<void> {
    const a = active.get(runId);
    if (!a || a.space.id !== space.id) return;
    ops.end(a, { state: STATE_OF_REASON[reason], endReason: reason });
    await raceTimeout(a.done.promise, config.limits.killGraceMs + config.shutdownWaitMs, null);
  }

  const self: EngineRuns & {
    setThreadStarter(fn: ThreadStarter): void;
  } = {
    start: ops.start,
    startInSession: ops.startInSession,
    async wait(space, runId, opts) {
      const a = active.get(runId);
      if (a && a.space.id === space.id)
        return raceTimeout(a.done.promise, opts.timeoutMs, null, opts.signal);
      return outcome(space, runId);
    },
    cancel,
    async stop(space, runId, by) {
      await cancel(space, runId, "user");
      await r.audit.record(space, {
        actor: { kind: "owner", ref: by.userId },
        action: "run.stop",
        target: runId,
      });
    },
    outcome,
    runNetwork: {
      network(space, runId) {
        const a = active.get(runId);
        return a && a.space.id === space.id ? (a.network ?? "off") : null;
      },
      profile(space, runId) {
        const a = active.get(runId);
        return a && a.space.id === space.id ? a.profile : null;
      },
    },
    isActive: (sessionId) => bySession.has(sessionId),
    activeRunIds: (spaceId) =>
      [...active.values()].filter((a) => !spaceId || a.space.id === spaceId).map((a) => a.run.id),
    async sweepSpaceUser(space) {
      const rt = await spaces.resolve(space);
      return envGuard.sweepIdle(space.id, rt.runAs);
    },
    summarize: ops.summarize,
    handOver: ops.handOver,
    ask: ops.askSession,
    compactNative: ops.compactNative,
    onFinished(fn) {
      finished.add(fn);
      return { dispose: () => void finished.delete(fn) };
    },
    setHooks(h) {
      state.hooks = h;
    },
    setThreadStarter(fn) {
      state.threadStarter = fn;
    },
    async shutdown() {
      state.shuttingDown = true;
      dropRunUserHold();
      const all = [...active.values()];
      // The notice goes first, so it is stored even when the wait below runs out; recovery does
      // not write it twice. The end then cancels what the run waited on and closes its open
      // tool calls, as `finalize` does for every run. A run already ending (the owner's Stop)
      // keeps its own end and gets no notice.
      for (const a of all) if (!a.ending) a.log.append(restartNotice(a.session.branch));
      for (const a of all) ops.end(a, { state: "cancelled", endReason: "shutdown" });
      await raceTimeout(Promise.all(all.map((a) => a.done.promise)), config.shutdownWaitMs, null);
      await egressLog.stop();
    },
    async idle() {
      while (active.size > 0 || tasks.size > 0) {
        await Promise.all([...active.values()].map((a) => a.done.promise));
        await tasks.idle();
      }
    },
    addEnvProvider(fn) {
      envProviders.push(fn);
      return {
        dispose: () => {
          const i = envProviders.indexOf(fn);
          if (i >= 0) envProviders.splice(i, 1);
        },
      };
    },
    envOf: (runId) => active.get(runId)?.env ?? null,
    leaseOf: (runId) => active.get(runId)?.mainLease ?? null,
    onSlot(fn) {
      slotListeners.add(fn);
      return { dispose: () => void slotListeners.delete(fn) };
    },
    capacity: () => ({
      max: slots.max,
      running: slots.running(),
      queued: queues.first.length + queues.background.length,
    }),
    autonomyHost: () => hostAutonomy(config, r.launcher.capabilities()),
    isComputerRun(sessionId) {
      const runId = bySession.get(sessionId);
      return !!(runId && active.get(runId)?.computer?.box);
    },
    recordEgress: (d) => egressLog.record(d),
    queueAhead(runId) {
      const a = active.get(runId);
      if (!a || a.started) return null;
      const i = queues.first.indexOf(a);
      if (i >= 0) return i;
      const j = queues.background.indexOf(a);
      return j >= 0 ? queues.first.length + j : null;
    },
  };
  return self;
}
