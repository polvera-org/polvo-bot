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
import {
  automationSpendSince,
  addAutomationRunCost,
  cancelApprovals,
  createNodeRuns,
  finishAutomationRun,
  getAutomation,
  getAutomationRun,
  getNodeRun,
  getSpaceSettings,
  listActiveAutomationRuns,
  listNodeRuns,
  listRunningNodeRuns,
  listWaitingNodeRuns,
  lockAutomationRun,
  setAutomationRunCard,
  startAutomationRun,
  updateNodeRun,
  withSpaceDb,
  withSpaceTx,
  type AutomationNodeRun,
  type AutomationRun,
  type TenantDb,
} from "@polvo/db";
import {
  Approvals,
  DEFAULT_NODE_POLICY,
  DEFAULT_PORT,
  Redact,
  Runs,
  Sessions,
  type AutomationGraph,
  type EventBus,
  type GraphNode,
  type Logger,
  type NodePolicy,
  type NodeResult,
  type NodeRunContext,
  type NodeType,
  type Services,
  type SpaceRef,
  type WaitRef,
} from "@polvo/kernel";

import { AutomationError, errorText } from "../errors.js";
import {
  TemplateError,
  isWholeTemplate,
  resolveConfig,
  setAt,
  stringifyValue,
  valueAt,
  type TemplateScope,
} from "../graph/templates.js";
import { nodeName, readGraph } from "../graph/validate.js";
import { budgetMessage } from "../nodes/actions.js";
import { extrasOf, type SpaceLookup } from "../nodes/extras.js";
import { dayStart } from "../schedule/slots.js";
import { MAX_PARALLEL, planStep, type NodeSnapshot, type RunCloseState } from "./plan.js";

export const OUTPUT_LIMIT_BYTES = 64 * 1024;

/** Why a node failed. The kernel's reasons plus the two only the runner produces. */
export type NodeErrorReason =
  | "budget"
  | "denied"
  | "expired"
  | "timeout"
  | "error"
  /** The app stopped while the node was running (AUTO-12). */
  | "restart"
  /** The owner cancelled the run. */
  | "cancelled";

/** Failures worth another attempt. A denial or an empty budget is not retried. */
const RETRYABLE: readonly string[] = ["error", "timeout", "restart"];
const ACTIVE: readonly string[] = ["queued", "running"];
/** How many restarts in a row a repeatable step is run again after. */
const RESTART_REPEATS = 3;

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
  /** Cancels a run in progress (AUTO-10). */
  cancel(space: SpaceRef, runId: string, by: { userId: string }): Promise<AutomationRun>;
  /** Resolves when nothing is executing and nothing is queued. For tests and for shutdown. */
  idle(): Promise<void>;
  /** Stops at once: no further write, no further node. What was in flight is left as it is. */
  kill(): void;
  readonly alive: boolean;
}

interface Job {
  space: SpaceRef;
  run: AutomationRun;
  automationName: string;
  node: GraphNode;
  type: NodeType;
  config: unknown;
  attempt: number;
  policy: NodePolicy;
}

type AnyResult = NodeResult<unknown> & { costMicrousd?: number };

const tenantOf = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });

class ConfigProblem extends Error {}

export function createRunner(deps: RunnerDeps): Runner {
  const now = deps.now ?? (() => new Date());
  const timers = deps.timers ?? realTimers;
  const maxParallel = deps.maxParallel ?? MAX_PARALLEL;
  const log = deps.log;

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

  const redactJson = <T>(value: T): T => deps.services.maybe(Redact)?.redactJson(value) ?? value;
  const redactText = (text: string): string => deps.services.maybe(Redact)?.redact(text) ?? text;

  // ---------- reading a run ----------

  const typeOf = (space: SpaceRef, node: GraphNode): NodeType | undefined =>
    deps.lookup(space.id).nodeType(node.type)?.value;

  function policyOf(space: SpaceRef, node: GraphNode): NodePolicy {
    const lookup = deps.lookup(space.id);
    const type = lookup.nodeType(node.type)?.value;
    return {
      ...DEFAULT_NODE_POLICY,
      ...(type?.policy ?? {}),
      ...(type ? (extrasOf(type).policyFor?.(node.config, lookup) ?? {}) : {}),
      ...(node.policy ?? {}),
    };
  }

  /** The trigger: the node of kind trigger, else the one nothing leads into. */
  function triggerOf(space: SpaceRef, graph: AutomationGraph): GraphNode | null {
    const targets = new Set(graph.edges.map((e) => e.target));
    return (
      graph.nodes.find((n) => typeOf(space, n)?.kind === "trigger") ??
      graph.nodes.find((n) => !targets.has(n.id)) ??
      null
    );
  }

  function scopeOf(
    run: AutomationRun,
    automationName: string,
    rows: AutomationNodeRun[],
    at: Date,
  ): TemplateScope {
    const byId = new Map(rows.map((r) => [r.nodeId, r]));
    const nodes = new Map<string, { output: unknown }>();
    for (const r of rows) if (r.status === "succeeded") nodes.set(r.nodeId, { output: r.output });
    return {
      trigger: run.triggerPayload,
      nodes,
      absent(nodeId) {
        const status = byId.get(nodeId)?.status;
        if (status === "skipped") return "was skipped in this run";
        if (status === "failed") return "failed in this run";
        return "has not produced a result";
      },
      automation: { name: automationName },
      run: { id: run.id },
      now: at,
    };
  }

  /**
   * Fills in the references and checks the result against the node's schema. A reference that
   * is the whole value keeps its JSON type; where the schema wants text instead, it becomes text.
   */
  function resolveNodeConfig(node: GraphNode, type: NodeType, scope: TemplateScope): unknown {
    const resolved: unknown = resolveConfig(structuredClone(node.config), scope);
    let parsed = type.config.safeParse(resolved);
    if (!parsed.success) {
      let adjusted = false;
      for (const issue of parsed.error.issues) {
        const written = valueAt(node.config, issue.path);
        const value = valueAt(resolved, issue.path);
        if (typeof written === "string" && isWholeTemplate(written) && typeof value !== "string") {
          setAt(resolved, issue.path, stringifyValue(value));
          adjusted = true;
        }
      }
      if (adjusted) parsed = type.config.safeParse(resolved);
    }
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const field = first?.path.map(String).join(".") ?? "";
      throw new ConfigProblem(
        `After filling in the references, the settings of this step are not valid${field ? ` ("${field}")` : ""}: ${first?.message ?? "unknown problem"}.`,
      );
    }
    return parsed.data;
  }

  // ---------- writing a node's fate ----------

  /** A failure through the retry policy: another attempt later, or failed for good. */
  async function fail(
    db: TenantDb,
    row: AutomationNodeRun,
    policy: NodePolicy,
    error: string,
    reason: NodeErrorReason,
    from: ("pending" | "running" | "waiting")[],
    retry = true,
    repeatable = false,
  ): Promise<{ status: "pending" | "failed"; nextAttemptAt: Date | null } | null> {
    const text = redactText(error).slice(0, 4000);
    // After a restart a step that is harmless to repeat always gets another go (up to a bound,
    // so a step that takes the app down every time does not loop for ever).
    const allowed =
      reason === "restart" && repeatable
        ? Math.max(policy.retries, RESTART_REPEATS)
        : policy.retries;
    const again = retry && RETRYABLE.includes(reason) && row.attempt <= allowed;
    // The backoff is for a step that failed by itself; a restart was not its fault.
    const wait = reason === "restart" ? 0 : policy.backoffMs;
    const nextAttemptAt = again ? new Date(now().getTime() + wait) : null;
    const updated = await updateNodeRun(
      db,
      row.automationRunId,
      row.nodeId,
      again
        ? {
            status: "pending",
            error: text,
            errorReason: reason,
            nextAttemptAt,
            waitKind: null,
            waitRef: null,
          }
        : {
            status: "failed",
            error: text,
            errorReason: reason,
            nextAttemptAt: null,
            waitKind: null,
            waitRef: null,
            finishedAt: now(),
          },
      from,
    );
    return updated ? { status: again ? "pending" : "failed", nextAttemptAt } : null;
  }

  /** Stores a node's result. Returns the status the row now has, or null when it was stale. */
  async function applyResult(
    db: TenantDb,
    space: SpaceRef,
    run: AutomationRun,
    row: AutomationNodeRun,
    node: GraphNode | undefined,
    result: AnyResult,
    from: "running" | "waiting",
  ): Promise<{ status: string; nextAttemptAt: Date | null } | null> {
    const policy = node ? policyOf(space, node) : DEFAULT_NODE_POLICY;
    const type = node ? typeOf(space, node) : undefined;
    const cost = Math.max(0, Math.round(result.costMicrousd ?? 0));
    if (cost > 0) {
      await addAutomationRunCost(db, run.id, cost);
      await updateNodeRun(db, run.id, row.nodeId, { costMicrousd: row.costMicrousd + cost });
    }

    if (result.status === "waiting") {
      const updated = await updateNodeRun(
        db,
        run.id,
        row.nodeId,
        { status: "waiting", waitKind: result.wait.kind, waitRef: result.wait.ref },
        [from],
      );
      return updated ? { status: "waiting", nextAttemptAt: null } : null;
    }

    if (result.status === "failed")
      return fail(db, row, policy, result.error || "The step failed.", result.reason ?? "error", [
        from,
      ]);

    // Succeeded: the output has to be small, plain JSON, and the port one the node declares.
    let output: unknown;
    let size: number;
    try {
      const text = JSON.stringify(result.output ?? null);
      size = Buffer.byteLength(text, "utf8");
      output = redactJson(JSON.parse(text) as unknown);
    } catch (err) {
      return fail(
        db,
        row,
        policy,
        `The step returned something that cannot be stored as JSON: ${errorText(err)}.`,
        "error",
        [from],
        false,
      );
    }
    if (size > OUTPUT_LIMIT_BYTES)
      return fail(
        db,
        row,
        policy,
        `The step returned ${Math.ceil(size / 1024)} KB; a result holds at most 64 KB. Large data belongs in the tool's own storage, with a reference passed on.`,
        "error",
        [from],
        false,
      );
    const port = result.port ?? DEFAULT_PORT;
    const ports = type?.ports ?? [DEFAULT_PORT];
    if (!ports.includes(port))
      return fail(
        db,
        row,
        policy,
        `The step chose the path "${port}", which it does not have.`,
        "error",
        [from],
        false,
      );
    const updated = await updateNodeRun(
      db,
      run.id,
      row.nodeId,
      {
        status: "succeeded",
        output,
        port: port === DEFAULT_PORT ? null : port,
        error: null,
        errorReason: null,
        nextAttemptAt: null,
        waitKind: null,
        waitRef: null,
        finishedAt: now(),
      },
      [from],
    );
    return updated ? { status: "succeeded", nextAttemptAt: null } : null;
  }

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

  interface Step {
    run: AutomationRun;
    automationName: string;
    transitions: Transition[];
    jobs: Job[];
    nextWakeAt: Date | null;
    cancelledApprovals: string[];
  }

  async function plan(space: SpaceRef, runId: string): Promise<Step | null> {
    return withSpaceTx(tenantOf(space), async (db) => {
      let run = await lockAutomationRun(db, runId);
      if (!run || !ACTIVE.includes(run.status)) return null;
      const automation = await getAutomation(db, run.automationId);
      const automationName = automation?.name ?? "Automation";
      const graph = readGraph(run.graph);
      const trigger = triggerOf(space, graph);
      const transitions: Transition[] = [];
      const at = now();

      if (run.status === "queued") {
        run = (await startAutomationRun(db, runId)) ?? run;
        await createNodeRuns(
          db,
          runId,
          graph.nodes.map((n) => n.id),
        );
        if (trigger)
          await updateNodeRun(
            db,
            runId,
            trigger.id,
            {
              status: "succeeded",
              attempt: 1,
              output: run.triggerPayload,
              startedAt: at,
              finishedAt: at,
            },
            ["pending"],
          );
        transitions.push({ kind: "run.started", runId });
      }

      const jobs: Job[] = [];
      let nextWakeAt: Date | null = null;
      let close: RunCloseState | null = null;
      // A node that cannot even start (a reference with no value, a type that is gone) fails
      // inside the step, which can skip others or end the run: plan again until it settles.
      for (let round = 0; round <= graph.nodes.length + 1; round++) {
        const rows = await listNodeRuns(db, runId);
        const byId = new Map(rows.map((r) => [r.nodeId, r]));
        const snapshot = new Map<string, NodeSnapshot>(
          rows.map((r) => [
            r.nodeId,
            {
              status: r.status as NodeSnapshot["status"],
              port: r.port,
              nextAttemptAt: r.nextAttemptAt,
            },
          ]),
        );
        const decided = planStep(graph, snapshot, {
          now: at,
          maxParallel,
          onFailure: (id) => {
            const node = graph.nodes.find((n) => n.id === id);
            return node ? policyOf(space, node).onFailure : "stop";
          },
          triggerId: trigger?.id ?? null,
        });
        for (const id of decided.skip) {
          const done = await updateNodeRun(db, runId, id, { status: "skipped", finishedAt: at }, [
            "pending",
          ]);
          if (!done) continue;
          transitions.push({ kind: "node.skipped", runId, nodeId: id });
          // A step starting in this same pass may refer to it: "was skipped", not "no result yet".
          const row = byId.get(id);
          if (row) row.status = "skipped";
        }
        let failedHere = false;
        for (const id of decided.start) {
          const node = graph.nodes.find((n) => n.id === id)!;
          const row = byId.get(id)!;
          const type = typeOf(space, node);
          const policy = policyOf(space, node);
          let problem: string | null = null;
          let config: unknown;
          if (!type)
            problem = `The step type "${node.type}" is no longer available. Its plugin may have been switched off.`;
          else if (type.kind !== "action" || !type.run)
            problem = `"${node.type}" is a trigger and cannot run as a step.`;
          else {
            try {
              config = resolveNodeConfig(node, type, scopeOf(run, automationName, rows, at));
            } catch (err) {
              if (err instanceof TemplateError || err instanceof ConfigProblem)
                problem = err.message;
              else throw err;
            }
          }
          if (problem !== null || !type) {
            const failed = await fail(
              db,
              { ...row, attempt: row.attempt + 1 },
              policy,
              `${nodeName(node, type)} could not start. ${problem}`,
              "error",
              ["pending"],
              false,
            );
            if (failed) {
              await updateNodeRun(db, runId, id, { attempt: row.attempt + 1, startedAt: at });
              transitions.push({
                kind: "node.settled",
                runId,
                nodeId: id,
                attempt: row.attempt + 1,
                status: "failed",
              });
              failedHere = true;
            }
            continue;
          }
          const attempt = row.attempt + 1;
          const started = await updateNodeRun(
            db,
            runId,
            id,
            {
              status: "running",
              attempt,
              input: redactJson(config),
              startedAt: at,
              finishedAt: null,
              error: null,
              errorReason: null,
              nextAttemptAt: null,
              waitKind: null,
              waitRef: null,
            },
            ["pending"],
          );
          if (!started) continue;
          transitions.push({ kind: "node.started", runId, nodeId: id, attempt });
          jobs.push({ space, run, automationName, node, type, config, attempt, policy });
        }
        nextWakeAt = decided.nextWakeAt;
        close = decided.close;
        if (!failedHere) break;
      }

      let cancelledApprovals: string[] = [];
      if (close && jobs.length === 0) {
        const closed = await finishAutomationRun(db, runId, close);
        if (closed) {
          run = closed;
          // Nothing of a finished run may stay answerable.
          cancelledApprovals = (await cancelApprovals(db, { automationRunId: runId })).map(
            (a) => a.id,
          );
          transitions.push({ kind: "run.closed", runId, status: close });
        }
      }
      return { run, automationName, transitions, jobs, nextWakeAt, cancelledApprovals };
    });
  }

  async function advance(space: SpaceRef, runId: string): Promise<void> {
    if (!alive) return;
    const step = await withLock(runId, () => (alive ? plan(space, runId) : Promise.resolve(null)));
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

  /** The automation's own daily cap (AUTO-13), checked before a node that can cost money. */
  async function overDailyCap(job: Job): Promise<boolean> {
    const lookup = deps.lookup(job.space.id);
    const fromPlugin = lookup.nodeType(job.node.type)?.pluginId !== "core";
    const paid = extrasOf(job.type).paid?.(job.node.config, lookup) ?? fromPlugin;
    if (!paid) return false;
    return withSpaceDb(tenantOf(job.space), async (db) => {
      const automation = await getAutomation(db, job.run.automationId);
      const cap =
        automation?.dailyCapMicrousd ?? (await getSpaceSettings(db)).automationDailyCapMicrousd;
      const spent = await automationSpendSince(
        db,
        job.run.automationId,
        dayStart(now(), job.space.timezone),
      );
      return spent >= cap;
    });
  }

  /** Runs `fn`, or answers a timeout failure and aborts the signal when it takes too long. */
  function timed(
    fn: () => Promise<AnyResult>,
    ms: number,
    controller: AbortController,
  ): Promise<AnyResult> {
    return new Promise<AnyResult>((resolve) => {
      const timer = setTimeout(() => {
        controller.abort();
        resolve({
          status: "failed",
          error: `The step did not finish within ${ms >= 1000 ? `${Math.round(ms / 1000)} seconds` : `${ms} ms`}.`,
          reason: "timeout",
        });
      }, ms);
      timer.unref();
      fn().then(
        (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        (err: unknown) => {
          clearTimeout(timer);
          resolve({ status: "failed", error: errorText(err), reason: "error" });
        },
      );
    });
  }

  function contextOf(job: Job, controller: AbortController): NodeRunContext<unknown> {
    return {
      space: job.space,
      automation: { id: job.run.automationId, name: job.automationName },
      automationRunId: job.run.id,
      nodeId: job.node.id,
      attempt: job.attempt,
      idempotencyKey: `${job.run.id}:${job.node.id}:${job.attempt}`,
      config: job.config,
      trigger: job.run.triggerPayload,
      services: deps.services,
      signal: controller.signal,
      log: log.child({ automationRunId: job.run.id, nodeId: job.node.id }),
    };
  }

  async function execute(job: Job): Promise<void> {
    const key = `${job.run.id}:${job.node.id}`;
    const controller = inFlight.get(key) ?? new AbortController();
    inFlight.set(key, controller);
    try {
      let result: AnyResult;
      try {
        result = (await overDailyCap(job))
          ? { status: "failed", error: budgetMessage("automation_day"), reason: "budget" }
          : await timed(
              () => job.type.run!(contextOf(job, controller)),
              job.policy.timeoutMs,
              controller,
            );
      } catch (err) {
        result = { status: "failed", error: errorText(err), reason: "error" };
      }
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
            const applied = await applyResult(db, space, run, row, node, result, from);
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
      const loaded = await withSpaceDb(tenantOf(space), async (db) => {
        const run = await getAutomationRun(db, runId);
        if (!run || !ACTIVE.includes(run.status)) return null;
        const rows = await listNodeRuns(db, runId);
        const automation = await getAutomation(db, run.automationId);
        return { run, rows, automationName: automation?.name ?? "Automation" };
      });
      const row = loaded?.rows.find((r) => r.nodeId === nodeId);
      if (!loaded || !row || row.status !== "waiting" || !row.waitKind || !row.waitRef) return;
      const wait = { kind: row.waitKind, ref: row.waitRef } as WaitRef;
      if (wait.kind === "until") {
        const due = new Date(wait.ref);
        if (!Number.isNaN(due.getTime()) && due.getTime() > now().getTime()) {
          wakeLater(space, runId, due, nodeId);
          return;
        }
      }
      const node = readGraph(loaded.run.graph).nodes.find((n) => n.id === nodeId);
      const type = node ? typeOf(space, node) : undefined;
      let result: AnyResult;
      if (!node || !type?.resume) {
        result = {
          status: "failed",
          error: `The step type "${node?.type ?? nodeId}" is no longer available, so this step cannot continue.`,
          reason: "error",
        };
      } else {
        const controller = new AbortController();
        try {
          // `{{now}}` reads the same on every wake-up: the time the attempt started.
          const config = resolveNodeConfig(
            node,
            type,
            scopeOf(loaded.run, loaded.automationName, loaded.rows, row.startedAt ?? now()),
          );
          const job: Job = {
            space,
            run: loaded.run,
            automationName: loaded.automationName,
            node,
            type,
            config,
            attempt: row.attempt,
            policy: policyOf(space, node),
          };
          result = await timed(
            () => type.resume!(contextOf(job, controller), wait),
            job.policy.timeoutMs,
            controller,
          );
        } catch (err) {
          result = { status: "failed", error: errorText(err), reason: "error" };
        }
      }
      if (!alive) return;
      const still =
        result.status === "waiting" &&
        result.wait.kind === wait.kind &&
        result.wait.ref === wait.ref;
      if (!still) outcome = { attempt: row.attempt, result };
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
          : withSpaceTx(tenantOf(space), async (db) => {
              const run = await lockAutomationRun(db, orphan.automationRunId);
              if (!run || !ACTIVE.includes(run.status)) return null;
              const row = await getNodeRun(db, orphan.automationRunId, orphan.nodeId);
              if (!row || row.status !== "running" || row.attempt !== orphan.attempt) return null;
              const node = readGraph(run.graph).nodes.find((n) => n.id === orphan.nodeId);
              const lookup = deps.lookup(space.id);
              const type = node ? lookup.nodeType(node.type)?.value : undefined;
              const repeatable =
                node && type ? (extrasOf(type).repeatable?.(node.config, lookup) ?? false) : false;
              const failed = await fail(
                db,
                row,
                node ? policyOf(space, node) : DEFAULT_NODE_POLICY,
                repeatable
                  ? "The app stopped while this step was running. It is safe to repeat, so it runs again."
                  : "The app stopped while this step was running, so it is not known whether it finished.",
                "restart",
                ["running"],
                true,
                repeatable,
              );
              return failed ? { run, ...failed } : null;
            }),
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

  async function tick(space: SpaceRef): Promise<void> {
    if (!alive) return;
    await failOrphans(space);
    if (!alive) return;
    const { waiting, active } = await withSpaceDb(tenantOf(space), async (db) => ({
      waiting: await listWaitingNodeRuns(db),
      active: await listActiveAutomationRuns(db),
    }));
    // A decision taken while the app was down is picked up here; events are only a shortcut.
    await Promise.all(waiting.map((r) => wake(space, r.automationRunId, r.nodeId)));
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
