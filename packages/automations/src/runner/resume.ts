// Waiting nodes and recovery in the runner's node step (H-19): resuming a node that waits on an
// approval, an agent run or a time, and turning a node a dead worker left `running` into a
// failed attempt.
import {
  getAutomation,
  getAutomationRun,
  getNodeRun,
  listNodeRuns,
  lockAutomationRun,
  withSpaceDb,
  type AutomationNodeRun,
  type AutomationRun,
  type TenantDb,
} from "@polvo/db";
import { DEFAULT_NODE_POLICY, type SpaceRef, type WaitRef } from "@polvo/kernel";

import { errorText } from "../errors.js";
import { readGraph } from "../graph/validate.js";
import { extrasOf } from "../nodes/extras.js";
import {
  ACTIVE,
  contextOf,
  pluginOf,
  policyOf,
  reportNode,
  resolveNodeConfig,
  retryOrFail,
  scopeOf,
  tenantOf,
  timed,
  typeOf,
  type AnyResult,
  type Job,
  type StepCore,
} from "./step.js";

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
