// One node's step through a run (H-19): the plan transaction that starts nodes, the node policy,
// the timeout around a node's own work, storing its result, the retry policy, and resuming a
// waiting node. Everything here works on what it is given: the runner (./runner.ts) keeps the
// process state (locks, in-flight handles, timers) and calls in.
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
  listNodeRuns,
  lockAutomationRun,
  startAutomationRun,
  updateNodeRun,
  withSpaceDb,
  type AutomationNodeRun,
  type AutomationRun,
  type TenantDb,
} from "@polvo/db";
import {
  DEFAULT_NODE_POLICY,
  DEFAULT_PORT,
  PluginFailures,
  Redact,
  type AutomationGraph,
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

import { errorText } from "../errors.js";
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
import { planStep, type NodeSnapshot, type RunCloseState } from "./plan.js";
import type { Transition } from "./runner.js";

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
export const ACTIVE: readonly string[] = ["queued", "running"];
/** How many restarts in a row a repeatable step is run again after. */
const RESTART_REPEATS = 3;

/** What the step functions need from the runner: its dependencies, clock and limits. */
export interface StepCore {
  services: Services;
  lookup(spaceId: string): SpaceLookup;
  log: Logger;
  now(): Date;
  maxParallel: number;
}

export interface Job {
  space: SpaceRef;
  run: AutomationRun;
  automationName: string;
  node: GraphNode;
  type: NodeType;
  config: unknown;
  attempt: number;
  policy: NodePolicy;
  /** The plugin that registered the node type (`core` for the built-in steps). */
  pluginId: string;
}

export type AnyResult = NodeResult<unknown> & { costMicrousd?: number };

/** What one plan transaction decided. */
export interface Step {
  run: AutomationRun;
  automationName: string;
  transitions: Transition[];
  jobs: Job[];
  nextWakeAt: Date | null;
  cancelledApprovals: string[];
}

export const tenantOf = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });

export class ConfigProblem extends Error {}

const redactJson = <T>(core: StepCore, value: T): T =>
  core.services.maybe(Redact)?.redactJson(value) ?? value;
const redactText = (core: StepCore, text: string): string =>
  core.services.maybe(Redact)?.redact(text) ?? text;

// ---------- the node policy ----------

export const typeOf = (core: StepCore, space: SpaceRef, node: GraphNode): NodeType | undefined =>
  core.lookup(space.id).nodeType(node.type)?.value;

export function policyOf(core: StepCore, space: SpaceRef, node: GraphNode): NodePolicy {
  const lookup = core.lookup(space.id);
  const type = lookup.nodeType(node.type)?.value;
  return {
    ...DEFAULT_NODE_POLICY,
    ...(type?.policy ?? {}),
    ...(type ? (extrasOf(type).policyFor?.(node.config, lookup) ?? {}) : {}),
    ...(node.policy ?? {}),
  };
}

/** The trigger: the node of kind trigger, else the one nothing leads into. */
export function triggerOf(
  core: StepCore,
  space: SpaceRef,
  graph: AutomationGraph,
): GraphNode | null {
  const targets = new Set(graph.edges.map((e) => e.target));
  return (
    graph.nodes.find((n) => typeOf(core, space, n)?.kind === "trigger") ??
    graph.nodes.find((n) => !targets.has(n.id)) ??
    null
  );
}

/** The automation's own daily cap (AUTO-13), checked before a node that can cost money. */
export async function overDailyCap(core: StepCore, job: Job): Promise<boolean> {
  const lookup = core.lookup(job.space.id);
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
      dayStart(core.now(), job.space.timezone),
    );
    return spent >= cap;
  });
}

// ---------- a node's config ----------

export function scopeOf(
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
export function resolveNodeConfig(node: GraphNode, type: NodeType, scope: TemplateScope): unknown {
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

// ---------- the retry policy ----------

export interface Failure {
  policy: NodePolicy;
  error: string;
  reason: NodeErrorReason;
  /** The statuses the row may be in for the write to apply. */
  from: ("pending" | "running" | "waiting")[];
  /** False: failed for good, whatever the policy says. Default true. */
  retry?: boolean;
  /** The step is harmless to repeat (see `extrasOf(type).repeatable`). */
  repeatable?: boolean;
}

/**
 * A failure through the retry policy: another attempt later, or failed for good. Returns null
 * when the row was no longer in a `from` status.
 */
export async function retryOrFail(
  core: StepCore,
  db: TenantDb,
  row: AutomationNodeRun,
  f: Failure,
): Promise<{ status: "pending" | "failed"; nextAttemptAt: Date | null } | null> {
  const { policy, reason, retry = true, repeatable = false } = f;
  const text = redactText(core, f.error).slice(0, 4000);
  // After a restart a step that is harmless to repeat always gets another go (up to a bound,
  // so a step that takes the app down every time does not loop for ever).
  const allowed =
    reason === "restart" && repeatable ? Math.max(policy.retries, RESTART_REPEATS) : policy.retries;
  const again = retry && RETRYABLE.includes(reason) && row.attempt <= allowed;
  // The backoff is for a step that failed by itself; a restart was not its fault.
  const wait = reason === "restart" ? 0 : policy.backoffMs;
  const nextAttemptAt = again ? new Date(core.now().getTime() + wait) : null;
  const cleared = { error: text, errorReason: reason, waitKind: null, waitRef: null };
  const updated = await updateNodeRun(
    db,
    row.automationRunId,
    row.nodeId,
    again
      ? { status: "pending", ...cleared, nextAttemptAt }
      : { status: "failed", ...cleared, nextAttemptAt: null, finishedAt: core.now() },
    f.from,
  );
  return updated ? { status: again ? "pending" : "failed", nextAttemptAt } : null;
}

// ---------- storing a result ----------

/** A succeeded result's output and port, checked: small plain JSON, on a port the node has. */
function checkOutput(
  core: StepCore,
  result: Extract<AnyResult, { status: "succeeded" }>,
  type: NodeType | undefined,
): { output: unknown; port: string } | { problem: string } {
  let output: unknown;
  let size: number;
  try {
    const text = JSON.stringify(result.output ?? null);
    size = Buffer.byteLength(text, "utf8");
    output = redactJson(core, JSON.parse(text) as unknown);
  } catch (err) {
    return {
      problem: `The step returned something that cannot be stored as JSON: ${errorText(err)}.`,
    };
  }
  if (size > OUTPUT_LIMIT_BYTES)
    return {
      problem: `The step returned ${Math.ceil(size / 1024)} KB; a result holds at most 64 KB. Large data belongs in the tool's own storage, with a reference passed on.`,
    };
  const port = result.port ?? DEFAULT_PORT;
  const ports = type?.ports ?? [DEFAULT_PORT];
  if (!ports.includes(port))
    return { problem: `The step chose the path "${port}", which it does not have.` };
  return { output, port };
}

/** Stores a node's result. Returns the status the row now has, or null when it was stale. */
export async function applyResult(
  core: StepCore,
  db: TenantDb,
  at: { space: SpaceRef; run: AutomationRun; row: AutomationNodeRun; node: GraphNode | undefined },
  result: AnyResult,
  from: "running" | "waiting",
): Promise<{ status: string; nextAttemptAt: Date | null } | null> {
  const { space, run, row, node } = at;
  const policy = node ? policyOf(core, space, node) : DEFAULT_NODE_POLICY;
  const type = node ? typeOf(core, space, node) : undefined;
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
    return retryOrFail(core, db, row, {
      policy,
      error: result.error || "The step failed.",
      reason: result.reason ?? "error",
      from: [from],
    });

  const checked = checkOutput(core, result, type);
  if ("problem" in checked)
    return retryOrFail(core, db, row, {
      policy,
      error: checked.problem,
      reason: "error",
      from: [from],
      retry: false,
    });
  const updated = await updateNodeRun(
    db,
    run.id,
    row.nodeId,
    {
      status: "succeeded",
      output: checked.output,
      port: checked.port === DEFAULT_PORT ? null : checked.port,
      error: null,
      errorReason: null,
      nextAttemptAt: null,
      waitKind: null,
      waitRef: null,
      finishedAt: core.now(),
    },
    [from],
  );
  return updated ? { status: "succeeded", nextAttemptAt: null } : null;
}

// ---------- a node's own work, with its timeout ----------

/** A node's result, and the error when its code threw or ran out of time (not a failed result). */
export interface Timed {
  result: AnyResult;
  fault: { error: unknown } | null;
}

/** Runs `fn`, or answers a timeout failure and aborts the signal when it takes too long. */
export function timed(
  fn: () => Promise<AnyResult>,
  ms: number,
  controller: AbortController,
): Promise<Timed> {
  return new Promise<Timed>((resolve) => {
    const thrown = (err: unknown): Timed => ({
      result: { status: "failed", error: errorText(err), reason: "error" },
      fault: { error: err },
    });
    const timer = setTimeout(() => {
      controller.abort();
      const error = `The step did not finish within ${ms >= 1000 ? `${Math.round(ms / 1000)} seconds` : `${ms} ms`}.`;
      resolve({
        result: { status: "failed", error, reason: "timeout" },
        fault: { error: new Error(error) },
      });
    }, ms);
    timer.unref();
    let work: Promise<AnyResult>;
    try {
      work = fn();
    } catch (err) {
      // Thrown before it returned a promise: the same failure as a rejection.
      clearTimeout(timer);
      resolve(thrown(err));
      return;
    }
    work.then(
      (r) => {
        clearTimeout(timer);
        resolve({ result: r, fault: null });
      },
      (err: unknown) => {
        clearTimeout(timer);
        resolve(thrown(err));
      },
    );
  });
}

export function contextOf(
  core: StepCore,
  job: Job,
  controller: AbortController,
): NodeRunContext<unknown> {
  return {
    space: job.space,
    automation: { id: job.run.automationId, name: job.automationName },
    automationRunId: job.run.id,
    nodeId: job.node.id,
    attempt: job.attempt,
    idempotencyKey: `${job.run.id}:${job.node.id}:${job.attempt}`,
    config: job.config,
    trigger: job.run.triggerPayload,
    services: core.services,
    signal: controller.signal,
    log: core.log.child({ automationRunId: job.run.id, nodeId: job.node.id }),
  };
}

/** The plugin that registered a node's type, from the registry (`core` when it is gone). */
export const pluginOf = (core: StepCore, space: SpaceRef, node: GraphNode): string =>
  core.lookup(space.id).nodeType(node.type)?.pluginId ?? "core";

/**
 * Tells the plugin's failure ledger (H-04) how its node code did: a throw or a timeout is a
 * failure; a result, even a `failed` one, means the code worked. `core` steps are not counted.
 */
function reportNode(core: StepCore, job: Job, op: "node.run" | "node.resume", done: Timed): void {
  const sink = core.services.maybe(PluginFailures);
  if (!sink) return;
  if (done.fault) sink.report(job.space.id, job.pluginId, op, done.fault.error);
  else sink.ok(job.space.id, job.pluginId, op);
}

/** A node's `run`, within its policy's timeout, unless the daily cap says no first. */
export async function runNode(
  core: StepCore,
  job: Job,
  controller: AbortController,
): Promise<AnyResult> {
  try {
    if (await overDailyCap(core, job))
      return { status: "failed", error: budgetMessage("automation_day"), reason: "budget" };
    const done = await timed(
      () => job.type.run!(contextOf(core, job, controller)),
      job.policy.timeoutMs,
      controller,
    );
    reportNode(core, job, "node.run", done);
    return done.result;
  } catch (err) {
    return { status: "failed", error: errorText(err), reason: "error" };
  }
}

// ---------- the plan transaction ----------

/** One plan transaction's working state. */
interface PlanPass {
  core: StepCore;
  db: TenantDb;
  space: SpaceRef;
  run: AutomationRun;
  automationName: string;
  graph: AutomationGraph;
  trigger: GraphNode | null;
  at: Date;
  transitions: Transition[];
  jobs: Job[];
}

/** A queued run starts: its node rows are made and the trigger node succeeds with the payload. */
async function beginRun(p: PlanPass): Promise<void> {
  const runId = p.run.id;
  p.run = (await startAutomationRun(p.db, runId)) ?? p.run;
  await createNodeRuns(
    p.db,
    runId,
    p.graph.nodes.map((n) => n.id),
  );
  if (p.trigger)
    await updateNodeRun(
      p.db,
      runId,
      p.trigger.id,
      {
        status: "succeeded",
        attempt: 1,
        output: p.run.triggerPayload,
        startedAt: p.at,
        finishedAt: p.at,
      },
      ["pending"],
    );
  p.transitions.push({ kind: "run.started", runId });
}

async function skipNodes(
  p: PlanPass,
  ids: string[],
  byId: Map<string, AutomationNodeRun>,
): Promise<void> {
  const runId = p.run.id;
  for (const id of ids) {
    const done = await updateNodeRun(p.db, runId, id, { status: "skipped", finishedAt: p.at }, [
      "pending",
    ]);
    if (!done) continue;
    p.transitions.push({ kind: "node.skipped", runId, nodeId: id });
    // A step starting in this same pass may refer to it: "was skipped", not "no result yet".
    const row = byId.get(id);
    if (row) row.status = "skipped";
  }
}

/** The node's resolved config, or why it cannot start (a type that is gone, a bad reference). */
function prepareNode(
  p: PlanPass,
  node: GraphNode,
  type: NodeType | undefined,
  rows: AutomationNodeRun[],
): { config: unknown } | { problem: string } {
  if (!type)
    return {
      problem: `The step type "${node.type}" is no longer available. Its plugin may have been switched off.`,
    };
  if (type.kind !== "action" || !type.run)
    return { problem: `"${node.type}" is a trigger and cannot run as a step.` };
  try {
    return { config: resolveNodeConfig(node, type, scopeOf(p.run, p.automationName, rows, p.at)) };
  } catch (err) {
    if (err instanceof TemplateError || err instanceof ConfigProblem)
      return { problem: err.message };
    throw err;
  }
}

/** A node that cannot even start fails for good. True when that was written. */
async function failToStart(
  p: PlanPass,
  start: { node: GraphNode; row: AutomationNodeRun; type: NodeType | undefined },
  policy: NodePolicy,
  problem: string,
): Promise<boolean> {
  const { node, row, type } = start;
  const attempt = row.attempt + 1;
  const failed = await retryOrFail(
    p.core,
    p.db,
    { ...row, attempt },
    {
      policy,
      error: `${nodeName(node, type)} could not start. ${problem}`,
      reason: "error",
      from: ["pending"],
      retry: false,
    },
  );
  if (!failed) return false;
  await updateNodeRun(p.db, p.run.id, node.id, { attempt, startedAt: p.at });
  p.transitions.push({
    kind: "node.settled",
    runId: p.run.id,
    nodeId: node.id,
    attempt,
    status: "failed",
  });
  return true;
}

/** Marks one ready node `running` and queues its job. True when it failed to start instead. */
async function startNode(
  p: PlanPass,
  id: string,
  rows: AutomationNodeRun[],
  byId: Map<string, AutomationNodeRun>,
): Promise<boolean> {
  const runId = p.run.id;
  const node = p.graph.nodes.find((n) => n.id === id)!;
  const row = byId.get(id)!;
  const type = typeOf(p.core, p.space, node);
  const policy = policyOf(p.core, p.space, node);
  const prepared = prepareNode(p, node, type, rows);
  // `prepareNode` always names a problem when the type is gone; `!type` narrows it for below.
  if ("problem" in prepared || !type)
    return failToStart(
      p,
      { node, row, type },
      policy,
      "problem" in prepared ? prepared.problem : "",
    );
  const attempt = row.attempt + 1;
  const started = await updateNodeRun(
    p.db,
    runId,
    id,
    {
      status: "running",
      attempt,
      input: redactJson(p.core, prepared.config),
      startedAt: p.at,
      finishedAt: null,
      error: null,
      errorReason: null,
      nextAttemptAt: null,
      waitKind: null,
      waitRef: null,
    },
    ["pending"],
  );
  if (!started) return false;
  p.transitions.push({ kind: "node.started", runId, nodeId: id, attempt });
  p.jobs.push({
    space: p.space,
    run: p.run,
    automationName: p.automationName,
    node,
    type,
    config: prepared.config,
    attempt,
    policy,
    pluginId: pluginOf(p.core, p.space, node),
  });
  return false;
}

const snapshotOf = (rows: AutomationNodeRun[]) =>
  new Map<string, NodeSnapshot>(
    rows.map((r) => [
      r.nodeId,
      {
        status: r.status as NodeSnapshot["status"],
        port: r.port,
        nextAttemptAt: r.nextAttemptAt,
      },
    ]),
  );

/**
 * Skips and starts what the plan says. A node that cannot even start (a reference with no value,
 * a type that is gone) fails inside the step, which can skip others or end the run: plan again
 * until it settles.
 */
async function planRounds(
  p: PlanPass,
): Promise<{ nextWakeAt: Date | null; close: RunCloseState | null }> {
  let nextWakeAt: Date | null = null;
  let close: RunCloseState | null = null;
  for (let round = 0; round <= p.graph.nodes.length + 1; round++) {
    const rows = await listNodeRuns(p.db, p.run.id);
    const byId = new Map(rows.map((r) => [r.nodeId, r]));
    const decided = planStep(p.graph, snapshotOf(rows), {
      now: p.at,
      maxParallel: p.core.maxParallel,
      onFailure: (id) => {
        const node = p.graph.nodes.find((n) => n.id === id);
        return node ? policyOf(p.core, p.space, node).onFailure : "stop";
      },
      triggerId: p.trigger?.id ?? null,
    });
    await skipNodes(p, decided.skip, byId);
    let failedHere = false;
    for (const id of decided.start) if (await startNode(p, id, rows, byId)) failedHere = true;
    nextWakeAt = decided.nextWakeAt;
    close = decided.close;
    if (!failedHere) break;
  }
  return { nextWakeAt, close };
}

/** Closes the run. Nothing of a finished run may stay answerable: its approvals are cancelled. */
async function closeRun(p: PlanPass, close: RunCloseState): Promise<string[]> {
  const runId = p.run.id;
  const closed = await finishAutomationRun(p.db, runId, close);
  if (!closed) return [];
  p.run = closed;
  const cancelled = (await cancelApprovals(p.db, { automationRunId: runId })).map((a) => a.id);
  p.transitions.push({ kind: "run.closed", runId, status: close });
  return cancelled;
}

/**
 * One plan transaction, with the run row locked: decide what to skip and what to start, mark
 * those nodes `running`, or close the run. Null when the run is not active.
 */
export async function planRun(
  core: StepCore,
  db: TenantDb,
  space: SpaceRef,
  runId: string,
): Promise<Step | null> {
  const run = await lockAutomationRun(db, runId);
  if (!run || !ACTIVE.includes(run.status)) return null;
  const automation = await getAutomation(db, run.automationId);
  const graph = readGraph(run.graph);
  const p: PlanPass = {
    core,
    db,
    space,
    run,
    automationName: automation?.name ?? "Automation",
    graph,
    trigger: triggerOf(core, space, graph),
    at: core.now(),
    transitions: [],
    jobs: [],
  };
  if (run.status === "queued") await beginRun(p);
  const { nextWakeAt, close } = await planRounds(p);
  const cancelledApprovals = close && p.jobs.length === 0 ? await closeRun(p, close) : [];
  return {
    run: p.run,
    automationName: p.automationName,
    transitions: p.transitions,
    jobs: p.jobs,
    nextWakeAt,
    cancelledApprovals,
  };
}

// ---------- waiting nodes ----------

/** A waiting node as it stands, with what it waits for. */
export interface Waiting {
  run: AutomationRun;
  rows: AutomationNodeRun[];
  automationName: string;
  row: AutomationNodeRun;
  wait: WaitRef;
}

/** The node's row when it is still waiting in an active run, else null. */
export async function loadWaiting(
  space: SpaceRef,
  runId: string,
  nodeId: string,
): Promise<Waiting | null> {
  const loaded = await withSpaceDb(tenantOf(space), async (db) => {
    const run = await getAutomationRun(db, runId);
    if (!run || !ACTIVE.includes(run.status)) return null;
    const rows = await listNodeRuns(db, runId);
    const automation = await getAutomation(db, run.automationId);
    return { run, rows, automationName: automation?.name ?? "Automation" };
  });
  const row = loaded?.rows.find((r) => r.nodeId === nodeId);
  if (!loaded || !row || row.status !== "waiting" || !row.waitKind || !row.waitRef) return null;
  return { ...loaded, row, wait: { kind: row.waitKind, ref: row.waitRef } as WaitRef };
}

/** When a wait on a time is not due yet: that time. Otherwise null (check it now). */
export function dueLater(wait: WaitRef, now: Date): Date | null {
  if (wait.kind !== "until") return null;
  const due = new Date(wait.ref);
  return !Number.isNaN(due.getTime()) && due.getTime() > now.getTime() ? due : null;
}

/** True when a resume answered the same wait again: nothing changed. */
export const stillWaiting = (result: AnyResult, wait: WaitRef): boolean =>
  result.status === "waiting" && result.wait.kind === wait.kind && result.wait.ref === wait.ref;

/** A waiting node's `resume`, within its policy's timeout. Never throws. */
export async function resumeNode(core: StepCore, space: SpaceRef, w: Waiting): Promise<AnyResult> {
  const node = readGraph(w.run.graph).nodes.find((n) => n.id === w.row.nodeId);
  const type = node ? typeOf(core, space, node) : undefined;
  if (!node || !type?.resume)
    return {
      status: "failed",
      error: `The step type "${node?.type ?? w.row.nodeId}" is no longer available, so this step cannot continue.`,
      reason: "error",
    };
  const controller = new AbortController();
  try {
    // `{{now}}` reads the same on every wake-up: the time the attempt started.
    const config = resolveNodeConfig(
      node,
      type,
      scopeOf(w.run, w.automationName, w.rows, w.row.startedAt ?? core.now()),
    );
    const job: Job = {
      space,
      run: w.run,
      automationName: w.automationName,
      node,
      type,
      config,
      attempt: w.row.attempt,
      policy: policyOf(core, space, node),
      pluginId: pluginOf(core, space, node),
    };
    const done = await timed(
      () => type.resume!(contextOf(core, job, controller), w.wait),
      job.policy.timeoutMs,
      controller,
    );
    reportNode(core, job, "node.resume", done);
    return done.result;
  } catch (err) {
    return { status: "failed", error: errorText(err), reason: "error" };
  }
}

// ---------- recovery ----------

/**
 * A node left `running` by a dead worker becomes a failed attempt with reason `restart`, inside
 * the caller's transaction. Null when the run or the row moved on.
 */
export async function failOrphan(
  core: StepCore,
  db: TenantDb,
  space: SpaceRef,
  orphan: AutomationNodeRun,
): Promise<{
  run: AutomationRun;
  status: "pending" | "failed";
  nextAttemptAt: Date | null;
} | null> {
  const run = await lockAutomationRun(db, orphan.automationRunId);
  if (!run || !ACTIVE.includes(run.status)) return null;
  const row = await getNodeRun(db, orphan.automationRunId, orphan.nodeId);
  if (!row || row.status !== "running" || row.attempt !== orphan.attempt) return null;
  const node = readGraph(run.graph).nodes.find((n) => n.id === orphan.nodeId);
  const lookup = core.lookup(space.id);
  const type = node ? lookup.nodeType(node.type)?.value : undefined;
  const repeatable =
    node && type ? (extrasOf(type).repeatable?.(node.config, lookup) ?? false) : false;
  const failed = await retryOrFail(core, db, row, {
    policy: node ? policyOf(core, space, node) : DEFAULT_NODE_POLICY,
    error: repeatable
      ? "The app stopped while this step was running. It is safe to repeat, so it runs again."
      : "The app stopped while this step was running, so it is not known whether it finished.",
    reason: "restart",
    from: ["running"],
    retry: true,
    repeatable,
  });
  return failed ? { run, ...failed } : null;
}
