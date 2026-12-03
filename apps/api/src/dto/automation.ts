// Automations <-> the shared contract (`packages/shared/src/automations.ts`). The engine's graph has
// no `kind` on its steps and an optional label: `kind` comes from the catalog on the way out and is
// dropped on the way in. Everything the screens show that the engine does not store (the last run
// in one line, a run waiting for the owner, why it cannot run, a step's summary) is computed here
// from real rows.
import { skipNote, type AutomationView, type GraphIssue } from "@polvo/automations";
import type { AutomationNodeRun, AutomationRun } from "@polvo/db";
import type { AutomationGraph } from "@polvo/kernel";
import type {
  AutomationDto,
  AutomationEdge,
  AutomationNode,
  AutomationNodeInput,
  AutomationRunDto,
  DisabledReason,
  NodeRunDto,
} from "@polvo/shared";

const iso = (d: Date): string => d.toISOString();
const isoOrNull = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export type NodeKindOf = (type: string) => "trigger" | "action";

export interface GraphDto {
  nodes: AutomationNode[];
  edges: AutomationEdge[];
}

export function readGraphLoose(graph: unknown): AutomationGraph {
  const g = (graph ?? {}) as Partial<AutomationGraph>;
  return {
    nodes: Array.isArray(g.nodes) ? g.nodes : [],
    edges: Array.isArray(g.edges) ? g.edges : [],
  };
}

export function graphToDto(graph: unknown, kindOf: NodeKindOf): GraphDto {
  const g = readGraphLoose(graph);
  return {
    nodes: g.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      kind: kindOf(n.type),
      label: n.label ?? "",
      config: n.config ?? {},
      position: n.position ?? { x: 0, y: 0 },
      ...(n.policy ? { policy: n.policy } : {}),
    })),
    edges: g.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourcePort && e.sourcePort !== "out" ? { sourcePort: e.sourcePort } : {}),
    })),
  };
}

/** What the engine stores: no `kind`, no empty label, `out` left implicit. */
export function graphFromDto(dto: {
  nodes: (AutomationNodeInput | AutomationNode)[];
  edges: AutomationEdge[];
}): AutomationGraph {
  return {
    nodes: dto.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      ...(n.label ? { label: n.label } : {}),
      config: n.config,
      position: n.position,
      ...(n.policy && Object.keys(n.policy).length > 0 ? { policy: n.policy } : {}),
    })),
    edges: dto.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourcePort && e.sourcePort !== "out" ? { sourcePort: e.sourcePort } : {}),
    })),
  };
}

// ---------- runs ----------

const RUN_STATUS: Record<string, AutomationRunDto["status"]> = {
  queued: "queued",
  running: "running",
  succeeded: "succeeded",
  partial: "succeeded",
  failed: "failed",
  cancelled: "canceled",
  skipped: "canceled",
};

export const automationRunStatus = (s: string): AutomationRunDto["status"] => RUN_STATUS[s] ?? "failed";

const REASON: Record<string, NonNullable<NodeRunDto["reason"]>> = {
  error: "error",
  timeout: "timeout",
  budget: "budget",
  denied: "denied",
  expired: "expired",
  restart: "restart",
  cancelled: "stopped",
};

const NODE_STATES = new Set<NodeRunDto["status"]>(["pending", "running", "waiting", "succeeded", "failed", "skipped"]);

const cut = (text: string, max = 120): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const firstLine = (text: string): string => cut(text.split("\n").find((l) => l.trim() !== "") ?? text);
const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** One line on what a step did, or what it waits for. The engine keeps no summary of its own. */
function nodeSummary(n: AutomationNodeRun, type: string | undefined): string | null {
  const input = record(n.input);
  const output = record(n.output);
  if (n.status === "waiting") {
    if (n.waitKind === "approval")
      return type === "core.wait_approval"
        ? (str(input.summary) ?? "Shall it go on?")
        : "Waiting for your OK before it goes out.";
    // An agent step whose chat has a run going waits on a time, then asks again.
    if (n.waitKind === "until" && type === "core.prompt_agent") return "Waiting for the chat to be free.";
    return "Working on it…";
  }
  if (n.status !== "succeeded") return null;
  if (typeof output.summary === "string") return cut(output.summary);
  switch (type) {
    case "core.schedule":
      return output.manual === true ? "Started by hand" : "On its schedule";
    case "core.manual":
      return str(output.note) ? `Started by hand: ${cut(String(output.note), 80)}` : "Started by hand";
    case "core.prompt_agent":
      return str(output.text) ? firstLine(String(output.text)) : "The agent answered with nothing.";
    case "core.send_message":
      return str(input.text) ? cut(String(input.text)) : "Posted in its chat";
    case "core.branch":
      return output.result === true ? "Yes" : "No";
    case "core.wait_approval":
      return "You said yes.";
    default:
      return null;
  }
}

/** A run and its steps as the screens read them. Steps without a row (a skipped firing) read as skipped. */
export function automationRunDto(r: AutomationRun, nodes: AutomationNodeRun[], timezone = "UTC"): AutomationRunDto {
  const graph = readGraphLoose(r.graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const rows = new Map(nodes.map((n) => [n.nodeId, n]));
  const ids = [...graph.nodes.map((n) => n.id), ...nodes.map((n) => n.nodeId).filter((id) => !byId.has(id))];
  const trigger = r.triggerType.startsWith("core.") ? r.triggerType.slice(5) : (r.triggerType.split(".")[0] ?? r.triggerType);
  const payload = record(r.triggerPayload);
  const skipReason = r.status === "skipped" && (r.skipReason === "missed" || r.skipReason === "overlap" || r.skipReason === "budget") ? r.skipReason : null;
  return {
    id: r.id,
    automationId: r.automationId,
    status: automationRunStatus(r.status),
    trigger,
    nodes: ids.map((id): NodeRunDto => {
      const node = byId.get(id);
      const n = rows.get(id);
      if (!n)
        return {
          nodeId: id,
          status: r.status === "skipped" || r.status === "cancelled" ? "skipped" : "pending",
          startedAt: null,
          finishedAt: null,
          summary: null,
          error: null,
          sessionId: null,
          waitingFor: null,
          costMicrousd: null,
          reason: null,
          ...(node ? { type: node.type, label: node.label ?? "" } : {}),
        };
      const status = NODE_STATES.has(n.status as NodeRunDto["status"]) ? (n.status as NodeRunDto["status"]) : "pending";
      return {
        nodeId: id,
        status,
        startedAt: isoOrNull(n.startedAt),
        finishedAt: isoOrNull(n.finishedAt),
        summary: nodeSummary(n, node?.type),
        error: n.error,
        sessionId: n.sessionId,
        waitingFor: status === "waiting" ? (n.waitKind === "approval" ? "approval" : "agent") : null,
        ...(n.output !== null && n.output !== undefined ? { output: n.output } : {}),
        costMicrousd: n.costMicrousd > 0 ? n.costMicrousd : null,
        reason: status === "failed" ? (REASON[n.errorReason ?? "error"] ?? "error") : null,
        ...(node ? { type: node.type, label: node.label ?? "" } : {}),
      };
    }),
    startedAt: iso(r.startedAt ?? r.createdAt),
    finishedAt: isoOrNull(r.finishedAt ?? (r.status === "skipped" ? r.createdAt : null)),
    missedReason: skipReason ? skipNote(skipReason, r.triggerPayload, timezone) : null,
    skipReason,
    partial: r.status === "partial",
    note: str(payload.note),
    costMicrousd: r.costMicrousd,
    retryOf: r.retryOf,
  };
}

/** One line on how a run went, for the list: why it did not happen, where it stopped, what it came to. */
export function runSummaryLine(run: AutomationRunDto): string | null {
  if (run.missedReason) return run.missedReason;
  if (run.nodes.some((n) => n.status === "waiting" && n.waitingFor === "approval")) return "Waiting for your OK";
  if (run.status === "running" || run.status === "queued") return "Working on it";
  const failed = run.nodes.find((n) => n.status === "failed");
  if (failed) {
    if (failed.reason === "denied") return "You said no";
    if (failed.reason === "stopped") return "You stopped it";
    return failed.error ? cut(failed.error, 90) : "A step didn't work";
  }
  const done = [...run.nodes].reverse().find((n) => n.status === "succeeded" && n.summary && n.type !== "core.schedule" && n.type !== "core.manual");
  return done?.summary ? cut(done.summary, 90) : null;
}

// ---------- automations ----------

export interface AutomationFacts {
  kindOf: NodeKindOf;
  timeZone: string;
  /** Plugin names by id, for "Needs Slack turned on". */
  pluginName: (pluginId: string) => string | undefined;
  /** Plugins switched on in this space. */
  pluginOn: (pluginId: string) => boolean;
  lastRun: AutomationRunDto | null;
  waitingRunId: string | null;
  threadId: string | null;
}

/** Why it cannot run: a plugin that is off, or errors to fix. Null when it can. */
export function disabledReasonOf(issues: GraphIssue[], graph: AutomationGraph, facts: Pick<AutomationFacts, "pluginName" | "pluginOn">): DisabledReason | null {
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length === 0) return null;
  for (const issue of errors) {
    if (issue.code !== "unknown_type") continue;
    const type = graph.nodes.find((n) => n.id === issue.nodeId)?.type ?? "";
    const pluginId = type.split(".")[0] ?? "";
    const name = facts.pluginName(pluginId);
    if (name && !facts.pluginOn(pluginId))
      return { kind: "needs_plugin", text: `Needs ${name} turned on`, pluginId, pluginName: name, fixes: errors.length };
  }
  return {
    kind: "needs_fix",
    text: errors.length === 1 ? "1 thing to fix" : `${errors.length} things to fix`,
    fixes: errors.length,
  };
}

/** The view as the contract's `AutomationDto`, every computed field filled. */
export function automationDto(v: AutomationView, facts: AutomationFacts): AutomationDto {
  const a = v.automation;
  const graph = readGraphLoose(a.graph);
  const { nodes, edges } = graphToDto(graph, facts.kindOf);
  const installedBy = a.sourcePlugin === null ? null : a.sourcePlugin === "bundles" ? "market" : a.sourcePlugin;
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    enabled: a.enabled,
    nodes,
    edges,
    installedBy,
    marketEntryId: a.sourcePlugin === null ? null : a.sourceKey,
    lastRunAt: isoOrNull(a.lastRunAt),
    lastRunStatus: facts.lastRun?.status ?? (a.lastRunStatus ? automationRunStatus(a.lastRunStatus) : null),
    createdAt: iso(a.createdAt),
    updatedAt: iso(a.updatedAt),
    dailyCapMicrousd: a.dailyCapMicrousd,
    version: a.version,
    issues: v.issues,
    runnable: v.runnable,
    triggerSummary: v.triggerSummary,
    nextRunAt: isoOrNull(v.nextRunAt),
    timeZone: facts.timeZone,
    source: v.source,
    disabledReason: disabledReasonOf(v.issues, graph, facts),
    offReason: a.enabled ? null : a.disabledReason,
    lastRunId: facts.lastRun?.id ?? null,
    lastRunSummary: facts.lastRun ? runSummaryLine(facts.lastRun) : null,
    waitingRunId: facts.waitingRunId,
    threadId: facts.threadId,
  };
}
