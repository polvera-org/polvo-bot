// The DAG runner (architecture 9.3, 9.4). Everything it knows is in `automation_runs` and
// `automation_node_runs`; what it holds in memory (locks, abort handles, timers) can be lost at
// any moment and is rebuilt by `tick()`.
//
// One run moves in short steps, each a transaction that locks the run row:
//
//   plan     decide what to skip and what to start, mark those nodes `running`, or close the run
//   settle   store one node's result (succeeded, waiting, or a failure through the retry policy)
//
// A node's own work (`run`, `resume`) happens between steps, outside any transaction. A crash
// there leaves the node `running`; `tick()` finds it and records a failed attempt with reason
// `restart`, which then goes through the retry policy like any other failure (AUTO-12).
//
// The step itself is in ./step.ts (node policy, timeouts, storing a result, retries),
// ./plan-run.ts (the plan transaction) and ./resume.ts (waiting nodes, recovery) (H-19). This
// file holds the process state and the order things happen in.
import {
  cancelApprovals,
  finishAutomationRun,
  getNodeRun,
  listActiveAutomationRuns,
  listNodeRuns,
  listRunningNodeRuns,
  listWaitingNodeRuns,
  lockAutomationRun,
  setAutomationRunCard,
  updateNodeRun,
  withSpaceDb,
  withSpaceTx,
  type AutomationRun,
} from "@polvo/db";
import {
  Approvals,
  Runs,
  Sessions,
  type EventBus,
  type Logger,
  type Services,
  type SpaceRef,
  type WaitRef,
} from "@polvo/kernel";

import { AutomationError, errorText } from "../errors.js";
import { readGraph } from "../graph/validate.js";
import type { SpaceLookup } from "../nodes/extras.js";
import { MAX_PARALLEL } from "./plan.js";
import { planRun } from "./plan-run.js";
import { dueLater, failOrphan, loadWaiting, resumeNode, stillWaiting } from "./resume.js";
import {
  ACTIVE,
  applyResult,
  runNode,
  tenantOf,
  type AnyResult,
  type Job,
  type StepCore,
} from "./step.js";

export { OUTPUT_LIMIT_BYTES, type NodeErrorReason } from "./step.js";

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** A committed change of state, in the order it happened. Tests kill the runner between these. */
export type Transition =
  | { kind: "run.started"; runId: string }
  | { kind: "node.skipped"; runId: string; nodeId: string }
  | { kind: "node.started"; runId: string; nodeId: string; attempt: number }
  /** The node's own work returned; its result is not stored yet. Not a database change. */
  | {
      kind: "node.executed";
      runId: string;
      nodeId: string;
      attempt: number;
      phase: "run" | "resume";
    }
  | { kind: "node.settled"; runId: string; nodeId: string; attempt: number; status: string }
  | { kind: "run.closed"; runId: string; status: string };

export interface RunnerDeps {
  services: Services;
  events: EventBus;
  /** What is registered in a space right now. */
  lookup(spaceId: string): SpaceLookup;
  log: Logger;
  now?: () => Date;
  timers?: Timers;
  maxParallel?: number;
  /** Called after each transition. For tests and metrics; must not throw. */
  onTransition?(t: Transition): void;
}

export interface Runner {
  /** Moves a run as far as it can go now. Safe to call at any time, any number of times. */
  advance(space: SpaceRef, runId: string): Promise<void>;
  /** Re-checks one waiting node against what it waits for. */
  wake(space: SpaceRef, runId: string, nodeId: string): Promise<void>;
  /** Re-checks every node waiting on one thing (an approval or an agent run). */
  wakeBy(space: SpaceRef, kind: WaitRef["kind"], ref: string): Promise<void>;
  /**
   * Recovery and upkeep for one space, the same at boot and every 30 s (9.4): nodes left
   * `running` by a dead worker become failed attempts, waiting nodes are re-checked, and every
   * open run is advanced.
   */
  tick(space: SpaceRef): Promise<void>;
  /**
   * `tick()` for boot: the same recovery, but waiting nodes are re-checked in the background.
   * Resuming one can run a step's long tail (a fix's repository checks take minutes), and the
   * process must not wait on that before it serves requests. `idle()` still covers them.
   */
  recover(space: SpaceRef): Promise<void>;
  /** Cancels a run in progress (AUTO-10). */
  cancel(space: SpaceRef, runId: string, by: { userId: string }): Promise<AutomationRun>;
  /** Resolves when nothing is executing and nothing is queued. For tests and for shutdown. */
  idle(): Promise<void>;
  /** Stops at once: no further write, no further node. What was in flight is left as it is. */
  kill(): void;
  readonly alive: boolean;
}

export function createRunner(deps: RunnerDeps): Runner {
  const now = deps.now ?? (() => new Date());
  const timers = deps.timers ?? realTimers;
  const log = deps.log;
  const core: StepCore = {
    // Read through: the host's `services` is a getter over a kernel built after the runner.
    get services() {
      return deps.services;
    },
    lookup: (spaceId) => deps.lookup(spaceId),
    log,
    now,
    maxParallel: deps.maxParallel ?? MAX_PARALLEL,
  };

  let alive = true;
  const locks = new Map<string, Promise<unknown>>();
  /** Nodes whose work or whose result is still in this process's hands. */
  const inFlight = new Map<string, AbortController>();
  const resuming = new Set<string>();
  const wakeTimers = new Map<string, unknown>();
  const cardAttempted = new Set<string>();
  const pending = new Set<Promise<unknown>>();

  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    void p.then(
      () => pending.delete(p),
      () => pending.delete(p),
    );
    return p;
  };
  const background = (what: string, p: Promise<unknown>): void => {
    void track(p).catch((err) => {
      if (alive) log.error({ error: errorText(err) }, `automations: ${what} failed`);
    });
  };

  /** One step of one run at a time in this process; the row lock covers other processes. */
  function withLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const before = locks.get(runId) ?? Promise.resolve();
    const mine = before.then(fn, fn);
    locks.set(runId, mine);
    void mine.then(
      () => locks.get(runId) === mine && locks.delete(runId),
      () => locks.get(runId) === mine && locks.delete(runId),
    );
    return mine;
  }

  const notify = (t: Transition): void => {
    try {
      deps.onTransition?.(t);
    } catch (err) {
      log.warn({ error: errorText(err) }, "automations: onTransition threw");
    }
  };
  const changed = (space: SpaceRef, run: Pick<AutomationRun, "id" | "automationId">): void =>
    deps.events.emit("automation.run.changed", {
      spaceId: space.id,
      automationId: run.automationId,
      automationRunId: run.id,
    });

  /** The session and agent run a node reported, for the run detail view. Never fatal. */
  async function link(space: SpaceRef, runId: string, nodeId: string, r: AnyResult): Promise<void> {
    if (r.status === "failed" || (!r.sessionId && !r.runId)) return;
    try {
      await withSpaceDb(tenantOf(space), (db) =>
        updateNodeRun(db, runId, nodeId, {
          ...(r.sessionId ? { sessionId: r.sessionId } : {}),
          ...(r.runId ? { agentRunId: r.runId } : {}),
        }),
      );
    } catch (err) {
      log.warn(
        { automationRunId: runId, nodeId, error: errorText(err) },
        "automations: could not link the node to its session",
      );
    }
  }

  // ---------- the run card ----------

  async function ensureCard(space: SpaceRef, run: AutomationRun, name: string): Promise<void> {
    if (run.cardMessageId || cardAttempted.has(run.id)) return;
    cardAttempted.add(run.id);
    let messageId: string;
    try {
      const sessions = deps.services.get(Sessions);
      const thread = await sessions.routineThread(space, run.automationId);
      ({ messageId } = await sessions.post(space, thread.sessionId, {
        author: { kind: "automation", automationId: run.automationId },
        text: `${name}: run started`,
        card: { kind: "automation_run", automationId: run.automationId, automationRunId: run.id },
        // The same key on every try: one card per run, whatever happens in between.
        idempotencyKey: `${run.id}:card`,
      }));
    } catch (err) {
      cardAttempted.delete(run.id); // posting is idempotent, so the next step tries again
      log.warn(
        { automationRunId: run.id, error: errorText(err) },
        "automations: could not post the run card",
      );
      return;
    }
    try {
      await withSpaceDb(tenantOf(space), (db) => setAutomationRunCard(db, run.id, messageId));
    } catch (err) {
      log.warn(
        { automationRunId: run.id, error: errorText(err) },
        "automations: could not remember the run card",
      );
    }
  }

  // ---------- plan ----------

  async function advance(space: SpaceRef, runId: string): Promise<void> {
    if (!alive) return;
    const step = await withLock(runId, () =>
      alive
        ? withSpaceTx(tenantOf(space), (db) => planRun(core, db, space, runId))
        : Promise.resolve(null),
    );
    if (!step) return;
    // The jobs' nodes are `running` in the database from here on; holding them in `inFlight`
    // before anything else can happen keeps `tick()` from taking them for orphans.
    for (const job of step.jobs) inFlight.set(`${runId}:${job.node.id}`, new AbortController());
    for (const t of step.transitions) {
      notify(t);
      if (!alive) return;
    }
    if (step.transitions.length > 0) changed(space, step.run);
    for (const approvalId of step.cancelledApprovals)
      deps.events.emit("approval.resolved", { spaceId: space.id, approvalId, status: "cancelled" });
    if (ACTIVE.includes(step.run.status)) await ensureCard(space, step.run, step.automationName);
    if (!alive) return;
    for (const job of step.jobs) background("a node", execute(job));
    if (step.nextWakeAt) wakeLater(space, runId, step.nextWakeAt);
  }

  function wakeLater(space: SpaceRef, runId: string, at: Date, nodeId?: string): void {
    const key = nodeId ? `${runId}:${nodeId}` : runId;
    const existing = wakeTimers.get(key);
    if (existing !== undefined) timers.clear(existing);
    const delay = Math.max(0, at.getTime() - now().getTime()) + 5;
    wakeTimers.set(
      key,
      timers.set(() => {
        wakeTimers.delete(key);
        if (!alive) return;
        background("a wake-up", nodeId ? wake(space, runId, nodeId) : advance(space, runId));
      }, delay),
    );
  }

  // ---------- execute ----------

  async function execute(job: Job): Promise<void> {
    const key = `${job.run.id}:${job.node.id}`;
    const controller = inFlight.get(key) ?? new AbortController();
    inFlight.set(key, controller);
    try {
      const result = await runNode(core, job, controller);
      if (!alive) return;
      notify({
        kind: "node.executed",
        runId: job.run.id,
        nodeId: job.node.id,
        attempt: job.attempt,
        phase: "run",
      });
      if (!alive) return;
      await settle(job.space, job.run.id, job.node.id, job.attempt, result, "running");
    } finally {
      // A retry of this node may already hold the key with its own handle.
      if (inFlight.get(key) === controller) inFlight.delete(key);
    }
  }

  async function settle(
    space: SpaceRef,
    runId: string,
    nodeId: string,
    attempt: number,
    result: AnyResult,
    from: "running" | "waiting",
  ): Promise<void> {
    const stored = await withLock(runId, () =>
      !alive
        ? Promise.resolve(null)
        : withSpaceTx(tenantOf(space), async (db) => {
            const run = await lockAutomationRun(db, runId);
            // A closed run (cancelled) has already decided its nodes; a late result is dropped.
            if (!run || !ACTIVE.includes(run.status)) return null;
            const row = await getNodeRun(db, runId, nodeId);
            if (!row || row.status !== from || row.attempt !== attempt) return null;
            const node = readGraph(run.graph).nodes.find((n) => n.id === nodeId);
            const applied = await applyResult(core, db, { space, run, row, node }, result, from);
            return applied ? { run, ...applied } : null;
          }),
    );
    if (!stored || !alive) return;
    await link(space, runId, nodeId, result);
    notify({ kind: "node.settled", runId, nodeId, attempt, status: stored.status });
    if (!alive) return;
    changed(space, stored.run);
    if (stored.status === "waiting") {
      // What it waits for may already have happened (the event can come before the row).
      if (result.status === "waiting" && result.wait.kind === "until")
        wakeLater(space, runId, new Date(result.wait.ref), nodeId);
      background("a wake-up", wake(space, runId, nodeId));
      return;
    }
    await advance(space, runId);
  }

  // ---------- waiting nodes ----------

  async function wake(space: SpaceRef, runId: string, nodeId: string): Promise<void> {
    const key = `${runId}:${nodeId}`;
    if (!alive || resuming.has(key)) return;
    resuming.add(key);
    let outcome: { attempt: number; result: AnyResult } | null = null;
    try {
      const waiting = await loadWaiting(space, runId, nodeId);
      if (!waiting) return;
      const due = dueLater(waiting.wait, now());
      if (due) {
        wakeLater(space, runId, due, nodeId);
        return;
      }
      const result = await resumeNode(core, space, waiting);
      if (!alive) return;
      if (!stillWaiting(result, waiting.wait)) outcome = { attempt: waiting.row.attempt, result };
    } finally {
      resuming.delete(key);
    }
    if (!outcome) return;
    notify({ kind: "node.executed", runId, nodeId, attempt: outcome.attempt, phase: "resume" });
    if (!alive) return;
    await settle(space, runId, nodeId, outcome.attempt, outcome.result, "waiting");
  }

  async function wakeBy(space: SpaceRef, kind: WaitRef["kind"], ref: string): Promise<void> {
    if (!alive) return;
    const rows = await withSpaceDb(tenantOf(space), (db) =>
      listWaitingNodeRuns(db, { waitKind: kind, waitRef: ref }),
    );
    await Promise.all(rows.map((r) => wake(space, r.automationRunId, r.nodeId)));
  }

  // ---------- recovery and upkeep ----------

  /** Nodes `running` in the database that no worker of this process holds: their worker died. */
  async function failOrphans(space: SpaceRef): Promise<string[]> {
    const rows = await withSpaceDb(tenantOf(space), (db) => listRunningNodeRuns(db));
    const touched = new Set<string>();
    for (const orphan of rows) {
      const key = `${orphan.automationRunId}:${orphan.nodeId}`;
      if (inFlight.has(key)) continue;
      const done = await withLock(orphan.automationRunId, () =>
        !alive || inFlight.has(key)
          ? Promise.resolve(null)
          : withSpaceTx(tenantOf(space), (db) => failOrphan(core, db, space, orphan)),
      );
      if (!done) continue;
      touched.add(orphan.automationRunId);
      notify({
        kind: "node.settled",
        runId: orphan.automationRunId,
        nodeId: orphan.nodeId,
        attempt: orphan.attempt,
        status: done.status,
      });
      if (!alive) return [...touched];
      changed(space, done.run);
    }
    return [...touched];
  }

  async function tick(space: SpaceRef, opts: { wakeInBackground?: boolean } = {}): Promise<void> {
    if (!alive) return;
    await failOrphans(space);
    if (!alive) return;
    const { waiting, active } = await withSpaceDb(tenantOf(space), async (db) => ({
      waiting: await listWaitingNodeRuns(db),
      active: await listActiveAutomationRuns(db),
    }));
    // A decision taken while the app was down is picked up here; events are only a shortcut.
    if (opts.wakeInBackground)
      for (const r of waiting) background("a wake-up", wake(space, r.automationRunId, r.nodeId));
    else await Promise.all(waiting.map((r) => wake(space, r.automationRunId, r.nodeId)));
    for (const run of active) await advance(space, run.id);
  }

  // ---------- cancel ----------

  async function cancel(
    space: SpaceRef,
    runId: string,
    by: { userId: string },
  ): Promise<AutomationRun> {
    const done = await withLock(runId, () =>
      withSpaceTx(tenantOf(space), async (db) => {
        const run = await lockAutomationRun(db, runId);
        if (!run) throw new AutomationError("not_found", "That run does not exist.");
        if (!ACTIVE.includes(run.status))
          throw new AutomationError(
            "wrong_state",
            `That run already ended (${run.status}), so there is nothing to cancel.`,
          );
        const rows = await listNodeRuns(db, runId);
        const at = now();
        for (const row of rows) {
          if (row.status === "pending")
            await updateNodeRun(db, runId, row.nodeId, { status: "skipped", finishedAt: at });
          else if (row.status === "running" || row.status === "waiting")
            await updateNodeRun(db, runId, row.nodeId, {
              status: "failed",
              error: "The run was cancelled before this step finished.",
              errorReason: "cancelled",
              nextAttemptAt: null,
              finishedAt: at,
            });
        }
        const closed = await finishAutomationRun(db, runId, "cancelled");
        const approvals = await cancelApprovals(db, { automationRunId: runId });
        return { run: closed ?? run, rows, approvals: approvals.map((a) => a.id) };
      }),
    );
    notify({ kind: "run.closed", runId, status: "cancelled" });
    for (const row of done.rows) {
      const key = `${runId}:${row.nodeId}`;
      inFlight.get(key)?.abort();
      const timer = wakeTimers.get(key);
      if (timer !== undefined) timers.clear(timer);
      if (row.status !== "waiting" || !row.waitRef) continue;
      try {
        if (row.waitKind === "run")
          await deps.services.get(Runs).cancel(space, row.waitRef, "user");
        // The row is already cancelled where approvals live in the database; this also settles
        // an approval service that keeps its own state. The owner cancelled, so the answer is no.
        if (row.waitKind === "approval")
          await deps.services
            .get(Approvals)
            .decide(space, row.waitRef, "deny", { userId: by.userId, via: "app" });
      } catch (err) {
        log.warn(
          { automationRunId: runId, nodeId: row.nodeId, error: errorText(err) },
          "automations: could not stop what a cancelled step was waiting for",
        );
      }
    }
    for (const approvalId of done.approvals)
      deps.events.emit("approval.resolved", { spaceId: space.id, approvalId, status: "cancelled" });
    changed(space, done.run);
    return done.run;
  }

  return {
    advance: (space, runId) => track(advance(space, runId)),
    wake: (space, runId, nodeId) => track(wake(space, runId, nodeId)),
    wakeBy: (space, kind, ref) => track(wakeBy(space, kind, ref)),
    tick: (space) => track(tick(space)),
    recover: (space) => track(tick(space, { wakeInBackground: true })),
    cancel: (space, runId, by) => track(cancel(space, runId, by)),
    async idle() {
      for (;;) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (pending.size === 0) return;
        await Promise.allSettled([...pending]);
      }
    },
    kill() {
      alive = false;
      for (const controller of inFlight.values()) controller.abort();
      for (const handle of wakeTimers.values()) timers.clear(handle);
      wakeTimers.clear();
    },
    get alive() {
      return alive;
    },
  };
}
