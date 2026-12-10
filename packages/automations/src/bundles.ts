// Bundled automations (architecture 3.5, 9.6). A plugin ships an automation as data; installing
// copies it into the space as an ordinary, editable automation, switched off (AUTO-19).
// `source_plugin`, `source_key`, `source_version` and `source_hash` say where the copy came
// from. "Edited" is `content_hash <> source_hash`; "update available" is a higher bundled
// version. This file holds the pure parts; `automations.ts` does the database work.
import { MAIN_AGENT_REF } from "@polvo/base";
import type { Automation } from "@polvo/db";
import {
  canonicalJson,
  contentHash,
  type AutomationGraph,
  type Bundle,
  type BundledAutomation,
  type Registered,
} from "@polvo/kernel";

import { readGraph } from "./graph/validate.js";

/**
 * What the hashes cover: the name, the description and the graph without node positions, with
 * nodes and edges in a fixed order. Moving a node on the canvas is not an edit.
 */
export function hashProjection(a: { name: string; description: string; graph: unknown }): unknown {
  const graph = readGraph(a.graph);
  return {
    name: a.name,
    description: a.description,
    nodes: [...graph.nodes]
      .sort((x, y) => x.id.localeCompare(y.id))
      .map((n) => ({
        id: n.id,
        type: n.type,
        label: n.label ?? null,
        config: n.config,
        policy: n.policy ?? null,
      })),
    edges: [...graph.edges]
      .map((e) => ({ source: e.source, sourcePort: e.sourcePort ?? "out", target: e.target }))
      .sort((x, y) => canonicalJson(x).localeCompare(canonicalJson(y))),
  };
}

export const automationHash = (a: { name: string; description: string; graph: unknown }): string =>
  contentHash(hashProjection(a));

/**
 * A bundled graph names agents by their bundle key, because their ids only exist once they are
 * installed. This swaps each key for the installed agent's id, in fields whose name mentions an
 * agent. `agent:<key>` is accepted as well as the bare key.
 */
export function withAgentIds(
  graph: AutomationGraph,
  agents: Readonly<Record<string, string>>,
): AutomationGraph {
  return {
    nodes: graph.nodes.map((n) => ({
      ...n,
      config: mapAgentRefs(n.config, (key, value) =>
        Object.hasOwn(agents, key) ? agents[key]! : value,
      ) as Record<string, unknown>,
    })),
    edges: graph.edges.map((e) => ({ ...e })),
  };
}

/** The bundle keys among `keys` that a step of the graph names, where `withAgentIds` swaps them. */
export function agentKeysIn(graph: AutomationGraph, keys: readonly string[]): string[] {
  const named = new Set<string>();
  for (const n of graph.nodes)
    mapAgentRefs(n.config, (key, value) => {
      named.add(key);
      return value;
    });
  return keys.filter((k) => named.has(k));
}

/** Calls `fn` on each string in a field whose name mentions an agent (`agent:` prefix dropped). */
function mapAgentRefs(config: unknown, fn: (key: string, value: string) => string): unknown {
  const swap = (value: unknown, field: string): unknown => {
    if (typeof value === "string" && /agent/i.test(field))
      return fn(value.startsWith("agent:") ? value.slice("agent:".length) : value, value);
    if (Array.isArray(value)) return value.map((v) => swap(v, field));
    if (value !== null && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v, k)]));
    return value;
  };
  return swap(config, "");
}

/** Whether a prompt step of the graph asks the space's main agent (`MAIN_AGENT_REF`). */
export function asksMainAgent(graph: AutomationGraph): boolean {
  return graph.nodes.some(
    (n) => n.type === "core.prompt_agent" && n.config.agentId === MAIN_AGENT_REF,
  );
}

/** A config value that is exactly `{ "$param": "<name>" }`: filled from an instance's params (G10). */
export function isParamSlot(value: unknown): value is { $param: string } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === "$param" &&
    typeof (value as { $param: unknown }).$param === "string"
  );
}

/**
 * Fills every `{ "$param": name }` slot in the nodes' config from `params` (G10). `missing`
 * names the slots `params` has no value for; they are left as they are, and the caller refuses
 * the install. Values are copied, so the rendered graph shares nothing with `params`.
 */
export function renderParams(
  graph: AutomationGraph,
  params: Readonly<Record<string, unknown>>,
): { graph: AutomationGraph; missing: string[] } {
  const missing = new Set<string>();
  const fill = (value: unknown): unknown => {
    if (isParamSlot(value)) {
      if (!Object.hasOwn(params, value.$param) || params[value.$param] === undefined) {
        missing.add(value.$param);
        return value;
      }
      return structuredClone(params[value.$param]);
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  return {
    graph: {
      nodes: graph.nodes.map((n) => ({ ...n, config: fill(n.config) as Record<string, unknown> })),
      edges: graph.edges.map((e) => ({ ...e })),
    },
    missing: [...missing].sort(),
  };
}

/** The longest automation name the owner can save (`service/save.ts` `checkInput`). */
const NAME_MAX = 120;

/**
 * An instance's name: "Review new PRs · polvera-org/polvo-bot" (G10). Clipped to 120
 * characters, so the owner can still save the automation under its own name.
 */
export function instanceName(entryName: string, instance: string): string {
  const name = `${entryName} · ${instance}`;
  return name.length <= NAME_MAX ? name : `${name.slice(0, NAME_MAX - 1)}…`;
}

export interface BundledEntry {
  pluginId: string;
  entry: BundledAutomation;
}

/** Every bundled automation the space's enabled plugins offer. */
export function bundledAutomations(bundles: Registered<Bundle>[]): BundledEntry[] {
  return bundles.flatMap((b) =>
    (b.value.automations ?? []).map((entry) => ({ pluginId: b.pluginId, entry })),
  );
}

export interface SourceStatus {
  plugin: string;
  key: string;
  installedVersion: number;
  /** The version the plugin ships now. Null when the plugin is off or dropped the entry. */
  latestVersion: number | null;
  /** The owner changed the copy since it was installed or last updated. */
  edited: boolean;
  updateAvailable: boolean;
}

/** Where an automation came from and how it compares with its source. Null for one made by hand. */
export function sourceStatus(
  automation: Pick<
    Automation,
    "sourcePlugin" | "sourceKey" | "sourceVersion" | "sourceHash" | "contentHash"
  >,
  bundles: Registered<Bundle>[],
): SourceStatus | null {
  if (!automation.sourcePlugin || !automation.sourceKey) return null;
  const installedVersion = Number(automation.sourceVersion ?? 0) || 0;
  const source = bundledAutomations(bundles).find(
    (b) => b.pluginId === automation.sourcePlugin && b.entry.key === automation.sourceKey,
  );
  const latestVersion = source?.entry.version ?? null;
  return {
    plugin: automation.sourcePlugin,
    key: automation.sourceKey,
    installedVersion,
    latestVersion,
    edited: Boolean(automation.sourceHash) && automation.contentHash !== automation.sourceHash,
    updateAvailable: latestVersion !== null && latestVersion > installedVersion,
  };
}

/** Node ids that differ between two graphs, for showing the owner what an update changes. */
export function graphDiff(
  current: unknown,
  incoming: unknown,
): { added: string[]; removed: string[]; changed: string[]; edgesChanged: boolean } {
  const a = hashProjection({ name: "", description: "", graph: current }) as {
    nodes: { id: string }[];
    edges: unknown[];
  };
  const b = hashProjection({ name: "", description: "", graph: incoming }) as typeof a;
  const before = new Map(a.nodes.map((n) => [n.id, canonicalJson(n)]));
  const after = new Map(b.nodes.map((n) => [n.id, canonicalJson(n)]));
  return {
    added: [...after.keys()].filter((id) => !before.has(id)),
    removed: [...before.keys()].filter((id) => !after.has(id)),
    changed: [...after.keys()].filter((id) => before.has(id) && before.get(id) !== after.get(id)),
    edgesChanged: canonicalJson(a.edges) !== canonicalJson(b.edges),
  };
}
