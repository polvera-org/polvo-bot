// Runs started by hand: run now, retry, and reading one run with its steps.
import { randomUUID } from "node:crypto";

import {
  getAutomationRun,
  listNodeRuns,
  type AutomationNodeRun,
  type AutomationRun,
} from "@polvo/db";
import { canonicalJson, type AutomationGraph, type SpaceRef } from "@polvo/kernel";

import { AutomationError } from "../errors.js";
import { topoOrder, topology } from "../graph/topology.js";
import { graphFacts, issuesText, readGraph, validateGraph } from "../graph/validate.js";
import { extrasOf } from "../nodes/extras.js";
import { fullLookup, mustGet, type AutomationsCtx } from "./ctx.js";
import type { RunDetail } from "./types.js";

const RETRYABLE_RUNS: readonly string[] = ["failed", "partial", "cancelled"];

export async function runNow(
  c: AutomationsCtx,
  space: SpaceRef,
  automationId: string,
  by: { userId: string; note?: string },
): Promise<AutomationRun> {
  const automation = await mustGet(space, automationId);
  const env = await fullLookup(c, space);
  const errors = validateGraph(automation.graph, env).filter((i) => i.severity === "error");
  if (errors.length > 0)
    throw new AutomationError(
      "invalid_graph",
      `"${automation.name}" cannot run yet. ${issuesText(errors)}`,
      errors,
    );
  const { trigger } = graphFacts(automation.graph, env);
  const triggerType = trigger ? env.nodeType(trigger.type)?.value : undefined;
  const at = c.now();
  // The trigger's own fields first, so references to them still resolve on a run by hand.
  const payload = {
    ...(trigger && triggerType
      ? (extrasOf(triggerType).manualPayload?.(trigger.config, at) ?? {})
      : {}),
    by: by.userId,
    ...(by.note ? { note: by.note } : {}),
    text: by.note ?? "",
    firedAt: at.toISOString(),
    manual: true,
  };
  const fired = await c.triggers.fire(space, automationId, {
    triggerType: "core.manual",
    key: `manual:${randomUUID()}`,
    payload,
    onBusy: "refuse",
    evenIfDisabled: true,
    firedBy: by.userId,
  });
  if (!fired)
    throw new AutomationError("not_found", "That automation does not exist in this space.");
  return fired.run;
}

/** A run with its node rows; null when it does not exist. */
export async function loadRun(
  space: SpaceRef,
  automationRunId: string,
): Promise<{ run: AutomationRun; nodes: AutomationNodeRun[] } | null> {
  const run = await getAutomationRun(space, automationRunId);
  return run ? { run, nodes: await listNodeRuns(space, automationRunId) } : null;
}

export async function getRun(space: SpaceRef, automationRunId: string): Promise<RunDetail | null> {
  const loaded = await loadRun(space, automationRunId);
  if (!loaded) return null;
  const graph = readGraph(loaded.run.graph);
  const targets = new Set(graph.edges.map((e) => e.target));
  // The last step that succeeded, in the order the graph runs.
  const succeeded = new Map(
    loaded.nodes.filter((n) => n.status === "succeeded").map((n) => [n.nodeId, n]),
  );
  const last = topoOrder(graph)
    .order.filter((id) => targets.has(id) && succeeded.has(id))
    .map((id) => succeeded.get(id)!)
    .at(-1);
  return {
    ...loaded,
    graph,
    result: last ? { nodeId: last.nodeId, output: last.output } : null,
    waitingOn: loaded.nodes
      .filter((n) => n.status === "waiting" && n.waitKind && n.waitRef)
      .map((n) => ({ nodeId: n.nodeId, kind: n.waitKind!, ref: n.waitRef! })),
  };
}

export async function retryRun(
  c: AutomationsCtx,
  space: SpaceRef,
  automationRunId: string,
  by: { userId: string },
): Promise<AutomationRun> {
  const old = await loadRun(space, automationRunId);
  if (!old) throw new AutomationError("not_found", "That run does not exist.");
  if (!RETRYABLE_RUNS.includes(old.run.status))
    throw new AutomationError(
      "wrong_state",
      old.run.status === "succeeded"
        ? "That run succeeded, so there is nothing to retry. Use Run now for a fresh run."
        : `That run is ${old.run.status}; only a failed, partial or cancelled run can be retried.`,
    );
  const automation = await mustGet(space, old.run.automationId);
  const env = await fullLookup(c, space);
  const errors = validateGraph(automation.graph, env).filter((i) => i.severity === "error");
  if (errors.length > 0)
    throw new AutomationError(
      "invalid_graph",
      `"${automation.name}" cannot run as it is now. ${issuesText(errors)}`,
      errors,
    );

  const oldGraph = readGraph(old.run.graph);
  const oldRows = new Map(old.nodes.map((n) => [n.nodeId, n]));
  const definition = (graph: AutomationGraph, id: string): string => {
    const node = graph.nodes.find((n) => n.id === id);
    const incoming = graph.edges
      .filter((e) => e.target === id)
      .map((e) => `${e.source}:${e.sourcePort ?? "out"}`)
      .sort();
    return canonicalJson({
      type: node?.type ?? null,
      config: node?.config ?? null,
      policy: node?.policy ?? null,
      incoming,
    });
  };
  const fired = await c.triggers.fire(space, automation.id, {
    triggerType: old.run.triggerType,
    key: `retry:${old.run.id}:${randomUUID()}`,
    payload: old.run.triggerPayload,
    onBusy: "refuse",
    evenIfDisabled: true,
    retryOf: old.run.id,
    // The retrier, not whoever started the first run (its payload's `by`), is recorded.
    firedBy: by.userId,
    async seed(tx, run) {
      // The new run executes the automation as it is now. A step keeps its earlier result
      // when it succeeded, it is unchanged, and so is everything that leads into it.
      const graph = readGraph(run.graph);
      const { parents } = topology(graph);
      const reused = new Set<string>();
      await tx.createNodeRuns(
        run.id,
        graph.nodes.map((n) => n.id),
      );
      for (const id of topoOrder(graph).order) {
        const before = oldRows.get(id);
        if (before?.status !== "succeeded") continue;
        if (definition(graph, id) !== definition(oldGraph, id)) continue;
        if (!(parents.get(id) ?? []).every((p) => reused.has(p))) continue;
        reused.add(id);
        await tx.updateNodeRun(run.id, id, {
          status: "succeeded",
          attempt: before.attempt,
          input: before.input,
          output: before.output,
          port: before.port,
          startedAt: before.startedAt,
          finishedAt: before.finishedAt,
        });
      }
    },
  });
  if (!fired)
    throw new AutomationError("not_found", "That automation does not exist in this space.");
  return fired.run;
}
