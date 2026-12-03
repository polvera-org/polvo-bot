// The plan transaction of the runner's node step (H-19): with the run row locked, decide what to
// skip and what to start, mark those nodes `running`, or close the run. The decision itself is
// the pure `planStep` (./plan.ts); this writes it down.
import type { AutomationNodeRun, AutomationRun, AutomationTx } from "@polvo/db";
import type { AutomationGraph, GraphNode, NodePolicy, NodeType, SpaceRef } from "@polvo/kernel";

import { TemplateError } from "../graph/templates.js";
import { nodeName, readGraph } from "../graph/validate.js";
import { earnsCard, isGate, planStep, type NodeSnapshot, type RunCloseState } from "./plan.js";
import type { Transition } from "./runner.js";
import {
  ACTIVE,
  ConfigProblem,
  pluginOf,
  policyOf,
  redactJson,
  resolveNodeConfig,
  retryOrFail,
  scopeOf,
  triggerOf,
  typeOf,
  type Job,
  type Step,
  type StepCore,
} from "./step.js";

/** One plan transaction's working state. */
interface PlanPass {
  core: StepCore;
  tx: AutomationTx;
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
  p.run = (await p.tx.startAutomationRun(runId)) ?? p.run;
  await p.tx.createNodeRuns(
    runId,
    p.graph.nodes.map((n) => n.id),
  );
  if (p.trigger)
    await p.tx.updateNodeRun(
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
    const done = await p.tx.updateNodeRun(runId, id, { status: "skipped", finishedAt: p.at }, [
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
    p.tx,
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
  await p.tx.updateNodeRun(p.run.id, node.id, { attempt, startedAt: p.at });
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
  const started = await p.tx.updateNodeRun(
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
    startedAt: p.at,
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
    const rows = await p.tx.listNodeRuns(p.run.id);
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
  const closed = await p.tx.finishAutomationRun(runId, close);
  if (!closed) return [];
  p.run = closed;
  const cancelled = (await p.tx.cancelApprovals({ automationRunId: runId })).map((a) => a.id);
  p.transitions.push({ kind: "run.closed", runId, status: close });
  return cancelled;
}

/** `isGate` with the space's tools: a `core.call_tool` is a gate only when its tool reads. */
function readGate(core: StepCore, space: SpaceRef): (node: GraphNode) => boolean {
  const lookup = core.lookup(space.id);
  return (node) => isGate(node, (name) => lookup.tool?.(name)?.value.effect === "read");
}

/**
 * One plan transaction, with the run row locked (`run`, as the lock read it): decide what to skip and what to start, mark
 * those nodes `running`, or close the run. Null when the run is not active.
 */
export async function planRun(
  core: StepCore,
  tx: AutomationTx,
  space: SpaceRef,
  run: AutomationRun | null,
): Promise<Step | null> {
  if (!run || !ACTIVE.includes(run.status)) return null;
  const automation = await tx.getAutomation(run.automationId);
  const graph = readGraph(run.graph);
  const p: PlanPass = {
    core,
    tx,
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
  const closing = close && p.jobs.length === 0 ? close : null;
  const cancelledApprovals = closing ? await closeRun(p, closing) : [];
  // No card yet: whether the run has earned one, from its nodes as this pass leaves them.
  const card =
    !p.run.cardMessageId &&
    earnsCard(graph, snapshotOf(await tx.listNodeRuns(p.run.id)), closing, p.trigger?.id ?? null, readGate(core, space));
  return {
    run: p.run,
    card,
    automationName: p.automationName,
    transitions: p.transitions,
    jobs: p.jobs,
    nextWakeAt,
    cancelledApprovals,
  };
}
