// A run of an automation, played at a believable pace: the steps light up in the order the real
// runner (`planStep` in @polvo/automations) would start them. A step is ready when every
// connection into it is decided; it runs when at least one was taken, else it is skipped. A branch
// takes one port. "Wait for my OK" and outward steps wait for a decision (state `waiting`, as the
// real runner); an agent step is `waiting` for its agent while it works. A failed step stops the
// run unless its policy says `continue`.
import {
  MAIN_AGENT_REF,
  findTemplates,
  type AutomationRunDto,
  type EditorCatalog,
  type NodeRunDto,
} from "@polvo/shared";

import type { MockContext } from "../http";
import {
  T,
  type AgentRow,
  type AutomationRow,
  type AutomationRunRow,
  type ThreadRow,
} from "../types";
import { mainAgentIdOf } from "./settings";

/** As `NO_MAIN_AGENT` of `@polvo/automations`. */
const NO_MAIN_AGENT =
  "This space has no main agent, so nothing was asked. Open an agent in Agents and choose Make main agent.";

/** As `PICKED_CHAT_OF_FORMER_MAIN` of `@polvo/automations`. */
export const PICKED_CHAT_OF_FORMER_MAIN =
  "The chat this step posts in belongs to your former main agent. Pick a chat of your main agent's in the step.";

/** How long each kind of step takes, in ms (scaled by the server's pace; 0 in tests). */
const TAKES: Record<string, number> = {
  trigger: 500,
  "core.prompt_agent": 2600,
  "core.call_tool": 1300,
  "core.branch": 500,
  "core.send_message": 700,
  "core.wait_approval": 300,
};

const cut = (text: string, max = 120) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** True when a step sends or publishes outside the app: it waits for the owner's OK first. */
export function asksFirst(
  node: { type: string; config: Record<string, unknown> },
  catalog: EditorCatalog,
): boolean {
  if (node.type === "core.call_tool")
    return catalog.tools.find((t) => t.name === node.config.tool)?.needsApproval === true;
  const info = catalog.nodeTypes.find((n) => n.type === node.type);
  return info?.mayAskApproval === true && info.category === "message";
}

// ---------- what each step "produced" ----------

function dig(value: unknown, path: string[]): unknown {
  let cur = value;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function fill(text: string, outputs: Map<string, unknown>, trigger: unknown): string {
  let out = text;
  for (const part of findTemplates(text)) {
    const ref = part.ref;
    let value: unknown = "";
    if (ref?.kind === "node") value = dig(outputs.get(ref.nodeId), ref.path);
    else if (ref?.kind === "trigger") value = dig(trigger, ref.path);
    else if (ref?.kind === "now") value = new Date().toISOString();
    out = out.replace(part.raw, typeof value === "string" ? value : JSON.stringify(value ?? ""));
  }
  return out;
}

function agentAnswer(agentName: string, prompt: string): string {
  const p = prompt.toLowerCase();
  if (p.includes("digest") || p.includes("news") || p.includes("stories"))
    return [
      "Three things worth your time this morning:",
      "1. A new study says worked examples beat chat tutors for a first look at a topic.",
      "2. Two agent tools added per-task spending caps. Both are off by default.",
      "3. A plain guide to context windows is going around teachers' groups.",
      "Sources are in the run's details.",
    ].join("\n");
  if (p.includes("plan") || p.includes("summary") || p.includes("today"))
    return [
      "Here is today, in order:",
      "1. Finish the lesson draft on context windows (about an hour).",
      "2. Answer the two questions waiting on you in the Lesson Writer chat.",
      "3. Skip the inbox clean-up today; it can wait until Friday.",
    ].join("\n");
  if (p.includes("changelog") || p.includes("changed"))
    return "This week: a faster sign-in, the new page editor, and two fixes to the budget screen. Draft only; nothing was sent.";
  if (p.includes("review") || p.includes("wrong"))
    return "Two notes. Lesson 4 says a model 'remembers' the chat; say it re-reads it. Lesson 5's diagram labels are swapped.";
  if (p.includes("tidy") || p.includes("memory"))
    return "Merged 3 duplicate notes, archived 2 that are no longer true, rebuilt the index. Nothing deleted.";
  return `${agentName} here. Done: ${cut(prompt.replace(/\s+/g, " "), 90)}`;
}

function toolOutput(tool: string, input: Record<string, unknown>, runId: string): unknown {
  if (tool === "page_publish") {
    const name = typeof input.name === "string" && input.name ? input.name : "page";
    return { name, version: 4, liveUrl: `https://pages.polvo.local/${name}` };
  }
  if (tool === "page_list")
    return {
      pages: [
        {
          name: "zine",
          title: "The zine",
          status: "live",
          liveVersion: 3,
          latestVersion: 4,
          liveUrl: "https://pages.polvo.local/zine",
        },
      ],
    };
  if (tool.startsWith("research_")) {
    const stage = tool.slice("research_".length);
    return {
      researchRunId: `rr-${runId.slice(0, 8)}`,
      counts: { [stage]: stage === "score" ? 5 : 18 },
    };
  }
  return { ok: true };
}

function toolSummary(tool: string, output: unknown): string {
  const o = (output ?? {}) as Record<string, unknown>;
  if (tool === "page_publish") return `Live at ${String(o.liveUrl)}`;
  if (tool === "page_list") return "1 page";
  if (tool.startsWith("research_")) {
    const n = Object.values((o.counts ?? {}) as Record<string, number>)[0] ?? 0;
    return tool === "research_score" ? `${n} kept` : `${n} stories`;
  }
  return "Done";
}

function evaluate(left: string, op: string, right: string | undefined): boolean {
  const empty = (t: string) => ["", "null", "[]", "{}"].includes(t.replace(/\s+/g, ""));
  switch (op) {
    case "empty":
      return empty(left);
    case "not_empty":
      return !empty(left);
    case "eq":
      return left.trim() === (right ?? "").trim();
    case "ne":
      return left.trim() !== (right ?? "").trim();
    case "contains":
      return left.toLowerCase().includes((right ?? "").toLowerCase());
    case "gt":
      return Number(left) > Number(right);
    case "lt":
      return Number(left) < Number(right);
    default:
      return false;
  }
}

// ---------- the run ----------

/** Live runs: who decides a waiting step, and what each step answered. */
interface Live {
  outputs: Map<string, unknown>;
  ports: Map<string, string>;
  trigger: unknown;
  graph: Snapshot;
}
const live = new Map<string, Live>();

const runs = (ctx: MockContext) => ctx.db.table<AutomationRunRow>(T.automationRuns);

function patchNode(ctx: MockContext, runId: string, nodeId: string, patch: Partial<NodeRunDto>) {
  const run = runs(ctx).get(runId);
  if (!run) return;
  runs(ctx).update(runId, {
    nodes: run.nodes.map((n) => (n.nodeId === nodeId ? { ...n, ...patch } : n)),
  });
}

/** Starts a run by hand. The caller checked it can run. */
export function startRun(
  ctx: MockContext,
  automation: AutomationRow,
  catalog: EditorCatalog,
  by: { name: string; note?: string },
): AutomationRunDto & { spaceId: string } {
  const now = ctx.now();
  const triggerNode = automation.nodes.find((n) => n.kind === "trigger");
  const labelOf = new Map(automation.nodes.map((n) => [n.id, { type: n.type, label: n.label }]));
  const trigger = {
    by: by.name,
    ...(by.note ? { note: by.note } : {}),
    text: by.note ?? "",
    firedAt: now,
    manual: true,
    ...(triggerNode?.type === "core.schedule" ? { scheduledFor: now } : {}),
  };
  const run: AutomationRunRow = {
    id: ctx.uuid(),
    spaceId: automation.spaceId,
    automationId: automation.id,
    status: "running",
    trigger: "manual",
    startedAt: now,
    finishedAt: null,
    note: by.note ?? null,
    partial: false,
    retryOf: null,
    costMicrousd: 0,
    nodes: automation.nodes.map((n) => ({
      ...labelOf.get(n.id),
      nodeId: n.id,
      status: "pending",
      startedAt: null,
      finishedAt: null,
      summary: null,
      error: null,
      sessionId: null,
      waitingFor: null,
    })),
  };
  runs(ctx).insert(run);
  // The graph is a snapshot: editing the automation never changes a run in flight.
  const snapshot: Snapshot = structuredClone({ nodes: automation.nodes, edges: automation.edges });
  live.set(run.id, { outputs: new Map(), ports: new Map(), trigger, graph: snapshot });
  ctx.db
    .table<AutomationRow>(T.automations)
    .update(automation.id, { lastRunAt: now, lastRunStatus: "running" });
  ctx.later(150, () => advance(ctx, run.id, snapshot, catalog));
  return run;
}

type Snapshot = Pick<AutomationRow, "nodes" | "edges">;

/** One pass: start every ready step, skip the unreachable ones, close the run when done. */
function advance(ctx: MockContext, runId: string, graph: Snapshot, catalog: EditorCatalog) {
  const run = runs(ctx).get(runId);
  const state = live.get(runId);
  if (!run || !state || run.status !== "running") return;
  const status = new Map(run.nodes.map((n) => [n.nodeId, n.status]));
  const port = (id: string) => state.ports.get(id) ?? catalog.defaultPort;

  let changed = true;
  while (changed) {
    changed = false;
    for (const node of graph.nodes) {
      if (status.get(node.id) !== "pending") continue;
      const incoming = graph.edges.filter((e) => e.target === node.id);
      const decided = incoming.every((e) => {
        const s = status.get(e.source);
        return s === "succeeded" || s === "failed" || s === "skipped";
      });
      if (!decided) continue;
      const taken = incoming.some(
        (e) =>
          status.get(e.source) === "succeeded" &&
          (e.sourcePort ?? catalog.defaultPort) === port(e.source),
      );
      if (incoming.length > 0 && !taken) {
        status.set(node.id, "skipped");
        patchNode(ctx, runId, node.id, { status: "skipped" });
        changed = true;
        continue;
      }
      status.set(node.id, "running");
      patchNode(ctx, runId, node.id, { status: "running", startedAt: ctx.now() });
      begin(ctx, runId, node, graph, catalog);
    }
  }

  const all = [...status.values()];
  if (all.some((s) => s === "pending" || s === "running" || s === "waiting")) return;
  const failed = all.includes("failed");
  const end = ctx.now();
  const fresh = runs(ctx).get(runId);
  runs(ctx).update(runId, {
    status: failed ? "failed" : "succeeded",
    finishedAt: end,
    costMicrousd: (fresh?.nodes ?? []).reduce((sum, n) => sum + (n.costMicrousd ?? 0), 0),
  });
  ctx.db
    .table<AutomationRow>(T.automations)
    .update(run.automationId, { lastRunAt: end, lastRunStatus: failed ? "failed" : "succeeded" });
  live.delete(runId);
}

function finish(
  ctx: MockContext,
  runId: string,
  node: Snapshot["nodes"][number],
  graph: Snapshot,
  catalog: EditorCatalog,
  result:
    | { output: unknown; summary: string; port?: string; costMicrousd?: number }
    | { error: string; reason?: NodeRunDto["reason"] },
) {
  const run = runs(ctx).get(runId);
  const state = live.get(runId);
  if (!run || !state || run.status !== "running") return;
  if ("error" in result) {
    patchNode(ctx, runId, node.id, {
      status: "failed",
      finishedAt: ctx.now(),
      error: result.error,
      reason: result.reason ?? "error",
      waitingFor: null,
    });
    if (node.policy?.onFailure !== "continue") {
      // `stop`: everything not yet started is skipped; running steps may finish.
      const fresh = runs(ctx).get(runId);
      if (fresh)
        runs(ctx).update(runId, {
          nodes: fresh.nodes.map((n) => (n.status === "pending" ? { ...n, status: "skipped" } : n)),
        });
    }
  } else {
    state.outputs.set(node.id, result.output);
    if (result.port) state.ports.set(node.id, result.port);
    patchNode(ctx, runId, node.id, {
      status: "succeeded",
      finishedAt: ctx.now(),
      summary: result.summary,
      output: result.output,
      ...(result.costMicrousd ? { costMicrousd: result.costMicrousd } : {}),
      waitingFor: null,
    });
  }
  advance(ctx, runId, graph, catalog);
}

function begin(
  ctx: MockContext,
  runId: string,
  node: Snapshot["nodes"][number],
  graph: Snapshot,
  catalog: EditorCatalog,
) {
  const state = live.get(runId)!;
  const text = (v: unknown) => (typeof v === "string" ? fill(v, state.outputs, state.trigger) : "");
  const done = (r: Parameters<typeof finish>[5], ms: number) =>
    ctx.later(ms, () => finish(ctx, runId, node, graph, catalog, r));

  if (node.kind === "trigger") {
    done({ output: state.trigger, summary: "Started by hand" }, TAKES.trigger!);
    return;
  }
  if (node.type === "core.wait_approval" || asksFirst(node, catalog)) {
    // Waits for the owner. `decide()` carries on; an outward step then does its work.
    patchNode(ctx, runId, node.id, {
      status: "waiting",
      waitingFor: "approval",
      summary:
        node.type === "core.wait_approval"
          ? cut(text(node.config.summary).replace(/\s+/g, " "))
          : "Waiting for your OK before it goes out.",
    });
    return;
  }
  perform(ctx, runId, node, graph, catalog);
}

function perform(
  ctx: MockContext,
  runId: string,
  node: Snapshot["nodes"][number],
  graph: Snapshot,
  catalog: EditorCatalog,
) {
  const state = live.get(runId)!;
  const text = (v: unknown) => (typeof v === "string" ? fill(v, state.outputs, state.trigger) : "");
  const done = (r: Parameters<typeof finish>[5], ms: number) =>
    ctx.later(ms, () => finish(ctx, runId, node, graph, catalog, r));
  const c = node.config;
  switch (node.type) {
    case "core.prompt_agent": {
      // As the API: the main agent is read when the step runs.
      const agentId = c.agentId === MAIN_AGENT_REF ? mainAgentIdOf(ctx) : String(c.agentId);
      if (agentId === null) {
        done({ error: NO_MAIN_AGENT }, 300);
        return;
      }
      // As the API: a picked chat of the agent that was the main agent when it was picked is
      // still there, so the step says whose it is rather than that it is gone.
      if (c.agentId === MAIN_AGENT_REF && c.thread === "chat" && typeof c.threadId === "string") {
        const picked = ctx.db.table<ThreadRow>(T.threads).get(c.threadId);
        if (
          picked &&
          picked.kind === "agent" &&
          !picked.archived &&
          !picked.parentThreadId &&
          picked.agentId !== null &&
          picked.agentId !== agentId
        ) {
          done({ error: PICKED_CHAT_OF_FORMER_MAIN }, 300);
          return;
        }
      }
      const agent = ctx.db.table<AgentRow>(T.agents).get(agentId);
      patchNode(ctx, runId, node.id, {
        status: "waiting",
        waitingFor: "agent",
        summary: `${agent?.name ?? "The agent"} is working…`,
      });
      const answer = agentAnswer(agent?.name ?? "The agent", text(c.prompt));
      done(
        {
          output: {
            text: answer,
            state: "succeeded",
            sessionId: ctx.uuid(),
            runId: ctx.uuid(),
            costMicrousd: 38_000,
          },
          summary: cut(answer.split("\n")[0] ?? answer),
          costMicrousd: 38_000,
        },
        TAKES["core.prompt_agent"]!,
      );
      return;
    }
    case "core.call_tool": {
      const tool = String(c.tool);
      const input = Object.fromEntries(
        Object.entries((c.input ?? {}) as Record<string, unknown>).map(([k, v]) => [
          k,
          typeof v === "string" ? text(v) : v,
        ]),
      );
      const output = toolOutput(tool, input, runId);
      done({ output, summary: toolSummary(tool, output) }, TAKES["core.call_tool"]!);
      return;
    }
    case "core.branch": {
      const result = evaluate(
        text(c.left),
        String(c.op),
        c.right === undefined ? undefined : text(c.right),
      );
      done(
        { output: { result }, summary: result ? "Yes" : "No", port: result ? "true" : "false" },
        TAKES["core.branch"]!,
      );
      return;
    }
    case "core.send_message": {
      const said = text(c.text);
      done(
        { output: { messageId: ctx.uuid() }, summary: cut(said.replace(/\s+/g, " "), 200) },
        TAKES["core.send_message"]!,
      );
      return;
    }
    case "slack.send":
      done(
        { output: { externalId: `C0SHOP:${Date.now()}` }, summary: `Sent to ${String(c.place)}` },
        900,
      );
      return;
    default: {
      if (node.type.startsWith("research.")) {
        const tool = node.type.replace(".", "_");
        const output = toolOutput(tool, {}, runId);
        done({ output, summary: toolSummary(tool, output) }, 1200);
        return;
      }
      done({ output: {}, summary: "Done" }, 800);
    }
  }
}

/** The owner's answer to a waiting step. */
export function decide(
  ctx: MockContext,
  runId: string,
  nodeId: string,
  decision: "approve" | "deny",
  catalog: EditorCatalog,
): boolean {
  const run = runs(ctx).get(runId);
  const state = live.get(runId);
  const step = run?.nodes.find((n) => n.nodeId === nodeId);
  if (!run || !state || step?.status !== "waiting" || step.waitingFor !== "approval") return false;
  const graph = state.graph;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return false;
  if (decision === "deny") {
    finish(ctx, runId, node, graph, catalog, {
      error: "You said no to this, so this path of the run ends here.",
      reason: "denied",
    });
    return true;
  }
  if (node.type === "core.wait_approval") {
    finish(ctx, runId, node, graph, catalog, {
      output: { decidedAt: ctx.now(), decidedBy: "you" },
      summary: "You said yes.",
    });
    return true;
  }
  patchNode(ctx, runId, nodeId, {
    status: "running",
    waitingFor: null,
    summary: "Approved. Sending…",
  });
  perform(ctx, runId, node, graph, catalog);
  return true;
}

/** Stops a run: pending steps are skipped, running ones fail as cancelled. */
export function cancelRun(ctx: MockContext, runId: string): void {
  const run = runs(ctx).get(runId);
  if (!run || run.status !== "running") return;
  const end = ctx.now();
  runs(ctx).update(runId, {
    status: "canceled",
    finishedAt: end,
    nodes: run.nodes.map((n) =>
      n.status === "pending"
        ? { ...n, status: "skipped" }
        : n.status === "running" || n.status === "waiting"
          ? {
              ...n,
              status: "failed",
              error: "You stopped this run.",
              reason: "stopped" as const,
              finishedAt: end,
              waitingFor: null,
            }
          : n,
    ),
  });
  ctx.db
    .table<AutomationRow>(T.automations)
    .update(run.automationId, { lastRunAt: end, lastRunStatus: "canceled" });
  live.delete(runId);
}

/** A run left `running` by a reload has no player any more: close it as stopped. */
export function settleOrphans(ctx: MockContext, automationId: string): void {
  for (const r of runs(ctx).where((x) => x.automationId === automationId && x.status === "running"))
    if (!live.has(r.id)) cancelRun(ctx, r.id);
}
