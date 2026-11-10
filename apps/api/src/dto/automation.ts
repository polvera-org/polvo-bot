// Automation graph <-> DTO. The engine's graph has `sourcePort` on edges and no `kind` on nodes;
// shared's DTO has `kind` and (for now) no `sourcePort`. The API sends `sourcePort` along anyway
// and accepts it back (see `dto/pending.ts`), so a branch survives a round trip.
import type { AutomationView } from "@polvo/automations";
import type { AutomationGraph } from "@polvo/kernel";
import type { AutomationDto, AutomationEdge, AutomationNode } from "@polvo/shared";

import { automationRunStatus, iso, isoOrNull } from "./map.js";

export type NodeKindOf = (type: string) => "trigger" | "action";

export interface GraphDto {
  nodes: AutomationNode[];
  edges: (AutomationEdge & { sourcePort?: string })[];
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
    })),
    edges: g.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourcePort && e.sourcePort !== "out" ? { sourcePort: e.sourcePort } : {}),
    })),
  };
}

export function graphFromDto(dto: GraphDto): AutomationGraph {
  return {
    nodes: dto.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      ...(n.label ? { label: n.label } : {}),
      config: n.config,
      position: n.position,
    })),
    edges: dto.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourcePort ? { sourcePort: e.sourcePort } : {}),
    })),
  };
}

/** The view as the DTO, plus the facts the editor needs (pending additions, see `dto/pending.ts`). */
export function automationDto(
  v: AutomationView,
  kindOf: NodeKindOf,
): AutomationDto & {
  issues: AutomationView["issues"];
  runnable: boolean;
  triggerSummary: string;
  nextRunAt: string | null;
  updateAvailable: boolean;
  edited: boolean;
} {
  const a = v.automation;
  const { nodes, edges } = graphToDto(a.graph, kindOf);
  const installedBy =
    a.sourcePlugin === null ? null : a.sourcePlugin === "bundles" ? "market" : a.sourcePlugin;
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    enabled: a.enabled,
    nodes,
    edges,
    installedBy,
    marketEntryId: a.sourcePlugin === "bundles" ? a.sourceKey : null,
    lastRunAt: isoOrNull(a.lastRunAt),
    lastRunStatus: a.lastRunStatus ? automationRunStatus(a.lastRunStatus) : null,
    createdAt: iso(a.createdAt),
    updatedAt: iso(a.updatedAt),
    issues: v.issues,
    runnable: v.runnable,
    triggerSummary: v.triggerSummary,
    nextRunAt: isoOrNull(v.nextRunAt),
    updateAvailable: v.source?.updateAvailable ?? false,
    edited: v.source?.edited ?? false,
  };
}
