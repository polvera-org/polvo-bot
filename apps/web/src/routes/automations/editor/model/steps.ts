// What the owner can add, with good defaults: a new step arrives already filled in from what came
// before it ("Send me Scout's answer"), so the shortest path is one tap.
import { nodeRef, type AutomationNode, type EditorCatalog } from "@polvo/shared";

import {
  connect,
  insertStep,
  makeNode,
  nodeById,
  type Graph,
  type NewStep,
  type Slot,
} from "./graph";
import { addHint, addLabel, asksFirst, autoLabel, type AgentName } from "./words";

export interface AddOption {
  key: string;
  label: string;
  hint: string;
  type: string;
  /** Preset settings (a preset is a step type with its settings filled in). */
  config?: Record<string, unknown>;
  idHint: string;
  /** Sends or publishes outside the app: it asks you first. */
  asksFirst: boolean;
  /** Section in the add list. */
  group: string;
}

const ID_HINT: Record<string, string> = {
  "core.prompt_agent": "ask",
  "core.wait_approval": "ok",
  "core.send_message": "tell",
  "core.branch": "check",
  "core.call_tool": "tool",
  "core.schedule": "when",
  "core.manual": "when",
  "slack.message": "when",
  "slack.send": "slack",
};
const idHintOf = (type: string) => ID_HINT[type] ?? type.split(".").pop() ?? "step";

const CORE_ORDER = [
  "core.prompt_agent",
  "core.wait_approval",
  "core.send_message",
  "core.branch",
  "core.call_tool",
];

/** Steps that can follow, in the order a newcomer would reach for them. */
export function addOptions(catalog: EditorCatalog): AddOption[] {
  const out: AddOption[] = [];
  for (const type of CORE_ORDER) {
    const info = catalog.nodeTypes.find((t) => t.type === type);
    if (!info) continue;
    out.push({
      key: type,
      label: addLabel(info),
      hint: addHint(info),
      type,
      idHint: idHintOf(type),
      asksFirst: false,
      group: "Steps",
    });
    if (type === "core.branch")
      for (const p of catalog.presets)
        out.push({
          key: p.id,
          label: p.label,
          hint: p.description,
          type: p.type,
          config: p.config,
          idHint: p.label.toLowerCase().split(" ").pop() ?? "step",
          asksFirst: asksFirst({ type: p.type, config: p.config }, catalog),
          group: "Steps",
        });
  }
  for (const info of catalog.nodeTypes) {
    if (info.kind !== "action" || info.pluginId === "core") continue;
    out.push({
      key: info.type,
      label: addLabel(info),
      hint: addHint(info),
      type: info.type,
      idHint: idHintOf(info.type),
      asksFirst: asksFirst({ type: info.type, config: {} }, catalog),
      group: `From ${info.pluginName}`,
    });
  }
  return out;
}

/** Ways to start, for the "When…" half of the sentence and for changing the trigger. */
export function triggerOptions(catalog: EditorCatalog): AddOption[] {
  const order = ["core.schedule", "core.manual"];
  const rank = (type: string) => (order.includes(type) ? order.indexOf(type) : 99);
  return catalog.nodeTypes
    .filter((t) => t.kind === "trigger")
    .sort((a, b) => rank(a.type) - rank(b.type))
    .map((info) => ({
      key: info.type,
      label: addLabel(info),
      hint: addHint(info),
      type: info.type,
      idHint: "when",
      asksFirst: false,
      group: "Start",
    }));
}

export const DEFAULT_AT = "mon,tue,wed,thu,fri 08:00";

/** The settings a new step starts with, given the step it follows. */
export function defaultConfig(
  type: string,
  previous: AutomationNode | undefined,
  preset?: Record<string, unknown>,
): Record<string, unknown> {
  if (preset) return structuredClone(preset);
  const answer = previous?.type === "core.prompt_agent" ? nodeRef(previous.id, "text") : undefined;
  switch (type) {
    case "core.schedule":
      return { at: DEFAULT_AT };
    case "core.manual":
    case "slack.message":
      return {};
    case "core.prompt_agent":
      return { agentId: "", prompt: "" };
    case "core.wait_approval":
      return {
        summary: answer
          ? `Here is what came back:\n\n${answer}\n\nShall I carry on?`
          : "Shall I carry on?",
      };
    case "core.send_message":
      return { text: answer ?? "" };
    case "core.branch":
      return answer ? { left: answer, op: "not_empty" } : { left: "", op: "not_empty" };
    case "core.call_tool":
      return { tool: "", input: {} };
    case "slack.send":
      return { place: "", text: answer ?? "" };
    default:
      if (type.startsWith("research.") && previous?.type.startsWith("research."))
        return { researchRunId: nodeRef(previous.id, "researchRunId") };
      return {};
  }
}

/** The step a slot follows, for defaults. */
export function previousOf(graph: Graph, slot: Slot): AutomationNode | undefined {
  if ("after" in slot) return nodeById(graph, slot.after);
  const edge = graph.edges.find((e) => e.id === slot.edgeId);
  return edge ? nodeById(graph, edge.source) : undefined;
}

/** Adds a step of `option` in `slot`, filled in. Returns the graph and the new step's id. */
export function addStep(
  graph: Graph,
  slot: Slot,
  option: AddOption,
  catalog: EditorCatalog,
  agents: AgentName[],
): { graph: Graph; id: string } {
  const config = defaultConfig(option.type, previousOf(graph, slot), option.config);
  const step: NewStep = {
    type: option.type,
    config,
    idHint: option.idHint,
    label: option.config ? option.label : autoLabel({ type: option.type, config }, catalog, agents),
  };
  const node = makeNode(graph, catalog, step);
  return { graph: insertStep(graph, slot, node), id: node.id };
}

export interface Sentence {
  trigger: { type: string; config: Record<string, unknown> };
  agentId: string;
  prompt: string;
  /** Post the agent's answer in the automation's chat. */
  tellMe: boolean;
}

/** "When … ask <agent> to … (and tell me)": a whole, valid automation. */
export function sentenceGraph(s: Sentence, catalog: EditorCatalog, agents: AgentName[]): Graph {
  let g: Graph = { nodes: [], edges: [] };
  const trigger = makeNode(g, catalog, {
    type: s.trigger.type,
    config: s.trigger.config,
    idHint: "when",
    label: autoLabel(s.trigger, catalog, agents),
  });
  g = { ...g, nodes: [trigger] };
  const askConfig = { agentId: s.agentId, prompt: s.prompt };
  const ask = makeNode(g, catalog, {
    type: "core.prompt_agent",
    config: askConfig,
    idHint: "ask",
    label: autoLabel({ type: "core.prompt_agent", config: askConfig }, catalog, agents),
  });
  g = connect({ ...g, nodes: [...g.nodes, ask] }, trigger.id, "out", ask.id);
  if (s.tellMe) {
    const tellConfig = { text: nodeRef(ask.id, "text") };
    const tell = makeNode(g, catalog, {
      type: "core.send_message",
      config: tellConfig,
      idHint: "tell",
      label: "Send me the answer",
    });
    g = connect({ ...g, nodes: [...g.nodes, tell] }, ask.id, "out", tell.id);
  }
  return g;
}

/** A name for an automation from its sentence: "Weekday digest from Scout". */
export function suggestName(s: Sentence, agents: AgentName[]): string {
  const agent = agents.find((a) => a.id === s.agentId)?.name;
  const words = s.prompt
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 6)
    .join(" ")
    .replace(/[.,;:!?]+$/, "");
  if (words) return words.charAt(0).toUpperCase() + words.slice(1);
  return agent ? `Ask ${agent}` : "New automation";
}
