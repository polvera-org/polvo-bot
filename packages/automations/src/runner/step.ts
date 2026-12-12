// One node's step through a run (H-19): the node policy, a node's config, the timeout around a
// node's own work, storing its result and the retry policy. The plan transaction that starts
// nodes is in ./plan-run.ts, and resuming and recovery in ./resume.ts. Everything here works on
// what it is given: the runner (./runner.ts) keeps the process state (locks, in-flight handles,
// timers) and calls in.
import { errorMessage } from "@polvo/base";
import {
  automationSpendSince,
  getAutomation,
  getSpaceSettings,
  type AutomationNodeRun,
  type AutomationRun,
  type AutomationTx,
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
} from "@polvo/kernel";

import {
  isWholeTemplate,
  resolveConfig,
  setAt,
  stringifyValue,
  valueAt,
  type TemplateScope,
} from "../graph/templates.js";
import { budgetMessage } from "../nodes/actions.js";
import { extrasOf, type SpaceLookup } from "../nodes/extras.js";
import { stepKey } from "./step-key.js";
import { dayStart } from "../schedule/slots.js";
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
  /** When this attempt started: the node's `deadline` counts from it. */
  startedAt: Date;
  policy: NodePolicy;
  /** The plugin that registered the node type (`core` for the built-in steps). */
  pluginId: string;
}

export type AnyResult = NodeResult<unknown> & { costMicrousd?: number };

/** What one plan transaction decided. */
export interface Step {
  run: AutomationRun;
  automationName: string;
  /** Post the run's card now (`earnsCard`): it has none, and has done something worth one. */
  card: boolean;
  transitions: Transition[];
  jobs: Job[];
  nextWakeAt: Date | null;
  cancelledApprovals: string[];
}

export class ConfigProblem extends Error {}

export const redactJson = <T>(core: StepCore, value: T): T =>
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
  const automation = await getAutomation(job.space, job.run.automationId);
  const cap =
    automation?.dailyCapMicrousd ?? (await getSpaceSettings(job.space)).automationDailyCapMicrousd;
  const spent = await automationSpendSince(
    job.space,
    job.run.automationId,
    dayStart(core.now(), job.space.timezone),
  );
  return spent >= cap;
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
  tx: AutomationTx,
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
  const updated = await tx.updateNodeRun(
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
      problem: `The step returned something that cannot be stored as JSON: ${errorMessage(err)}.`,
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
  tx: AutomationTx,
  at: { space: SpaceRef; run: AutomationRun; row: AutomationNodeRun; node: GraphNode | undefined },
  result: AnyResult,
  from: "running" | "waiting",
): Promise<{ status: string; nextAttemptAt: Date | null } | null> {
  const { space, run, row, node } = at;
  const policy = node ? policyOf(core, space, node) : DEFAULT_NODE_POLICY;
  const type = node ? typeOf(core, space, node) : undefined;
  const cost = Math.max(0, Math.round(result.costMicrousd ?? 0));
  if (cost > 0) {
    await tx.addAutomationRunCost(run.id, cost);
    await tx.updateNodeRun(run.id, row.nodeId, { costMicrousd: row.costMicrousd + cost });
  }

  if (result.status === "waiting") {
    const updated = await tx.updateNodeRun(
      run.id,
      row.nodeId,
      { status: "waiting", waitKind: result.wait.kind, waitRef: result.wait.ref },
      [from],
    );
    return updated ? { status: "waiting", nextAttemptAt: null } : null;
  }

  if (result.status === "failed")
    return retryOrFail(core, tx, row, {
      policy,
      error: result.error || "The step failed.",
      reason: result.reason ?? "error",
      from: [from],
    });

  const checked = checkOutput(core, result, type);
  if ("problem" in checked)
    return retryOrFail(core, tx, row, {
      policy,
      error: checked.problem,
      reason: "error",
      from: [from],
      retry: false,
    });
  const updated = await tx.updateNodeRun(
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

/**
 * A step's held timeouts, by its controller: `contextOf` hands them to the node as `holdTimeout`,
 * so time a node spends queued (for a sandbox slot) is not counted against its policy's timeout.
 */
const holds = new WeakMap<AbortController, () => () => void>();

/**
 * Runs `fn`, or answers a timeout failure and aborts the signal when it takes too long. The clock
 * stops while the node holds it (`holdTimeout`): `ms` is time spent working, not queued.
 */
export function timed(
  fn: () => Promise<AnyResult>,
  ms: number,
  controller: AbortController,
): Promise<Timed> {
  return new Promise<Timed>((resolve) => {
    const thrown = (err: unknown): Timed => ({
      result: { status: "failed", error: errorMessage(err), reason: "error" },
      fault: { error: err },
    });
    let left = ms;
    let armedAt = Date.now();
    let held = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fire = () => {
      controller.abort();
      const error = `The step did not finish within ${ms >= 1000 ? `${Math.round(ms / 1000)} seconds` : `${ms} ms`}.`;
      resolve({
        result: { status: "failed", error, reason: "timeout" },
        fault: { error: new Error(error) },
      });
    };
    const arm = () => {
      armedAt = Date.now();
      timer = setTimeout(fire, Math.max(0, left));
      timer.unref();
    };
    const disarm = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    holds.set(controller, () => {
      if (held++ === 0 && timer) {
        disarm();
        left -= Date.now() - armedAt;
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--held === 0 && !controller.signal.aborted) arm();
      };
    });
    arm();
    let work: Promise<AnyResult>;
    try {
      work = fn();
    } catch (err) {
      // Thrown before it returned a promise: the same failure as a rejection.
      disarm();
      resolve(thrown(err));
      return;
    }
    work.then(
      (r) => {
        disarm();
        held = -Infinity;
        resolve({ result: r, fault: null });
      },
      (err: unknown) => {
        disarm();
        held = -Infinity;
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
    idempotencyKey: stepKey(job.run.id, job.node.id, job.attempt),
    config: job.config,
    trigger: job.run.triggerPayload,
    services: core.services,
    signal: controller.signal,
    log: core.log.child({ spaceId: job.space.id, automationRunId: job.run.id, nodeId: job.node.id }),
    holdTimeout: () => holds.get(controller)?.() ?? (() => {}),
    deadline: new Date(job.startedAt.getTime() + job.policy.timeoutMs),
  };
}

/** The plugin that registered a node's type, from the registry (`core` when it is gone). */
export const pluginOf = (core: StepCore, space: SpaceRef, node: GraphNode): string =>
  core.lookup(space.id).nodeType(node.type)?.pluginId ?? "core";

/**
 * Tells the plugin's failure ledger (H-04) how its node code did: a throw or a timeout is a
 * failure; a result, even a `failed` one, means the code worked. `core` steps are not counted.
 */
export function reportNode(
  core: StepCore,
  job: Job,
  op: "node.run" | "node.resume",
  done: Timed,
): void {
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
    return { status: "failed", error: errorMessage(err), reason: "error" };
  }
}
