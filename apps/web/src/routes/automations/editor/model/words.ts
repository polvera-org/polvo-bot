// The owner's words for steps, settings and results. The catalog speaks the engine's language
// ("Prompt an agent", "core.wait_approval", "costMicrousd"); the screen says "Ask Scout",
// "Wait for my OK" and "Scout's answer". Anything not listed here falls back to the catalog.
import {
  collectTemplates,
  describeSchedule,
  findTemplates,
  type AutomationNode,
  type EditorCatalog,
  type NodeTypeInfo,
  type OutputField,
  type ToolInfo,
} from "@polvo/shared";

import type { Graph } from "./graph";
import { humanSchedule } from "./schedule";

export interface AgentName {
  id: string;
  name: string;
}

/** What a step type is called when you add one. */
const ADD_LABEL: Record<string, string> = {
  "core.prompt_agent": "Ask an agent",
  "core.wait_approval": "Wait for my OK",
  "core.send_message": "Send me a message",
  "core.branch": "If… otherwise…",
  "core.call_tool": "Use a tool",
  "core.schedule": "At a time",
  "core.manual": "When I press run",
  "slack.message": "When a Slack message arrives",
  "slack.send": "Send to Slack",
};

/** One line under it in the add list. */
const ADD_HINT: Record<string, string> = {
  "core.prompt_agent": "An agent does something and answers.",
  "core.wait_approval": "Pause until you say yes. Saying no ends the run there.",
  "core.send_message": "A message in this automation's chat.",
  "core.branch": "Go one way or the other, depending on an earlier result.",
  "core.call_tool": "Run one tool from a plugin, like publishing a page.",
  "core.schedule": "Every day, some days, or every few hours.",
  "core.manual": "Only when you start it. Good for trying things out.",
  "slack.message": "When someone writes to polvo on Slack.",
  "slack.send": "Post in a Slack channel, after you approve the text.",
};

export const addLabel = (info: Pick<NodeTypeInfo, "type" | "label">) =>
  ADD_LABEL[info.type] ?? info.label;
export const addHint = (info: Pick<NodeTypeInfo, "type" | "description">) =>
  ADD_HINT[info.type] ?? info.description;

const agentName = (agents: AgentName[], id: unknown) =>
  typeof id === "string" ? agents.find((a) => a.id === id)?.name : undefined;

/** The title a new or changed step gets, from what it does: "Ask Scout", "Every weekday at 08:00". */
export function autoLabel(
  node: Pick<AutomationNode, "type" | "config">,
  catalog: EditorCatalog,
  agents: AgentName[],
): string {
  const c = node.config;
  switch (node.type) {
    case "core.schedule":
      return typeof c.at === "string" && c.at ? humanSchedule(c.at) : "At a time";
    case "core.manual":
      return "When I press run";
    case "core.prompt_agent": {
      const name = agentName(agents, c.agentId);
      return name ? `Ask ${name}` : "Ask an agent";
    }
    case "core.call_tool": {
      const preset = catalog.presets.find((p) => p.type === node.type && p.config.tool === c.tool);
      if (preset) return preset.label;
      const tool = catalog.tools.find((t) => t.name === c.tool);
      return tool ? tool.title : "Use a tool";
    }
    case "slack.message":
      return typeof c.place === "string" && c.place
        ? `A Slack message in ${c.place}`
        : "A Slack message";
    default: {
      const info = catalog.nodeTypes.find((t) => t.type === node.type);
      return ADD_LABEL[node.type] ?? info?.label ?? node.type;
    }
  }
}

/**
 * Is this label one the editor wrote (so it may follow the settings), or did the owner name the
 * step? A label that some setting of this step type would produce counts as written.
 */
export function isAutoLabel(
  node: Pick<AutomationNode, "type" | "config" | "label">,
  catalog: EditorCatalog,
  agents: AgentName[],
): boolean {
  if (!node.label.trim()) return true;
  if (node.label === autoLabel(node, catalog, agents)) return true;
  const info = catalog.nodeTypes.find((t) => t.type === node.type);
  if (node.label === info?.label || node.label === ADD_LABEL[node.type]) return true;
  if (node.type === "core.prompt_agent")
    return /^Ask \S.*$/.test(node.label) && agents.some((a) => node.label === `Ask ${a.name}`);
  return false;
}

const short = (t: string, max = 90) => {
  const one = t.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** Text with references read out as their plain names. */
export function readable(text: string, names: (raw: string) => string | undefined): string {
  let out = text;
  for (const part of findTemplates(text)) out = out.replace(part.raw, names(part.raw) ?? "…");
  return out;
}

const OP_WORDS: Record<string, string> = {
  eq: "is",
  ne: "is not",
  contains: "contains",
  gt: "is more than",
  lt: "is less than",
  empty: "is empty",
  not_empty: "has something in it",
};
export const opWord = (op: string) => OP_WORDS[op] ?? op;
export const OP_NEEDS_RIGHT = ["eq", "ne", "contains", "gt", "lt"];

/** One line under the step's title: what it is set to do, or what it still needs. */
export function stepSummary(
  node: AutomationNode,
  catalog: EditorCatalog,
  agents: AgentName[],
  names: (raw: string) => string | undefined,
): string {
  const c = node.config;
  const say = (v: unknown, empty: string) =>
    typeof v === "string" && v.trim() ? short(readable(v, names)) : empty;
  switch (node.type) {
    case "core.schedule":
      return typeof c.at === "string" && c.at ? `${humanSchedule(c.at)}, your time` : "Pick when";
    case "core.manual":
      return "Runs when you press Run it now";
    case "core.prompt_agent":
      return agentName(agents, c.agentId) ? say(c.prompt, "Say what to ask") : "Pick who to ask";
    case "core.send_message":
      return say(c.text, "Write the message");
    case "core.wait_approval":
      return say(c.summary, "Say what to ask you");
    case "core.branch": {
      const left = say(c.left, "");
      if (!left) return "Pick what to check";
      const op = typeof c.op === "string" ? c.op : "";
      const right = OP_NEEDS_RIGHT.includes(op) ? ` "${say(c.right, "…")}"` : "";
      return `If ${left} ${opWord(op)}${right}`;
    }
    case "core.call_tool": {
      const tool = catalog.tools.find((t) => t.name === c.tool);
      if (!tool) return "Pick a tool";
      const input = (c.input ?? {}) as Record<string, unknown>;
      const first = Object.values(input).find(
        (v): v is string => typeof v === "string" && v.trim() !== "",
      );
      return first
        ? short(`${tool.title}: ${readable(first, names)}`)
        : (tool.description.split(". ")[0] ?? tool.title);
    }
    case "slack.message":
      return [
        typeof c.place === "string" && c.place ? `In ${c.place}` : "Any channel",
        typeof c.contains === "string" && c.contains ? `containing "${c.contains}"` : "",
      ]
        .filter(Boolean)
        .join(", ");
    case "slack.send":
      return typeof c.place === "string" && c.place
        ? `To ${c.place}: ${say(c.text, "…")}`
        : "Pick a channel";
    default: {
      const info = catalog.nodeTypes.find((t) => t.type === node.type);
      return info ? short(info.description) : "A step this space does not have";
    }
  }
}

/** True when a step sends or publishes outside the app: it asks you before it does. */
export function asksFirst(
  node: Pick<AutomationNode, "type" | "config">,
  catalog: EditorCatalog,
): boolean {
  if (node.type === "core.call_tool")
    return catalog.tools.find((t) => t.name === node.config.tool)?.needsApproval === true;
  const info = catalog.nodeTypes.find((n) => n.type === node.type);
  return info?.mayAskApproval === true && info.category === "message";
}

/** True when running the step may cost money (an agent, or a paid tool). */
export function costsMoney(
  node: Pick<AutomationNode, "type" | "config">,
  catalog: EditorCatalog,
): boolean {
  if (node.type === "core.prompt_agent") return true;
  if (node.type === "core.call_tool")
    return catalog.tools.find((t) => t.name === node.config.tool)?.paid === true;
  return false;
}

// ---------- results of earlier steps, in plain words ----------

export interface RefOption {
  /** What is stored: `{{nodes.ask.output.text}}`. */
  raw: string;
  /** What the owner reads: "Scout's answer". */
  label: string;
  /** A muted hint: "text", "a link". */
  hint?: string;
  /** Group heading: the step's title, or "About this run". */
  group: string;
}

/** Field phrases for known results. Fields not listed (ids, costs) are tucked away. */
const OUTPUT_WORDS: Record<string, Record<string, string>> = {
  "core.prompt_agent": { text: "answer" },
  "core.branch": { result: "yes or no" },
  "core.wait_approval": { decidedAt: "time you said yes" },
  "core.manual": {
    text: "note you typed when you ran it",
    by: "name of who ran it",
    firedAt: "start time",
  },
  "core.schedule": { scheduledFor: "scheduled time" },
  "slack.message": {
    text: "message's text",
    "sender.name": "sender's name",
    "place.name": "channel",
  },
  "slack.send": {},
  "core.send_message": {},
};
const TOOL_WORDS: Record<string, Record<string, string>> = {
  page_publish: {
    liveUrl: "The page's address",
    name: "The page's name",
    version: "The page's version",
  },
  page_list: { pages: "The list of pages" },
};

const possessive = (name: string) => (name.endsWith("s") ? `${name}'` : `${name}'s`);

/** "Scout's answer", or "The answer from “Rank what matters”". */
function resultName(node: AutomationNode, agents: AgentName[], word: string): string {
  if (node.type === "core.prompt_agent") {
    const name = agentName(agents, node.config.agentId);
    if (name) return `${possessive(name)} ${word}`;
  }
  return `The ${word} from “${node.label}”`;
}

/** What a step answers, as references with plain names. */
export function outputsOf(
  node: AutomationNode,
  catalog: EditorCatalog,
): { fields: OutputField[]; words: Record<string, string>; tool?: ToolInfo } {
  if (node.type === "core.call_tool") {
    const tool = catalog.tools.find((t) => t.name === node.config.tool);
    return {
      fields: tool?.outputs ?? [],
      words: TOOL_WORDS[tool?.name ?? ""] ?? {},
      ...(tool ? { tool } : {}),
    };
  }
  const info = catalog.nodeTypes.find((t) => t.type === node.type);
  return { fields: info?.outputs ?? [], words: OUTPUT_WORDS[node.type] ?? {} };
}

const humanField = (path: string) =>
  path
    .split(".")
    .pop()!
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();

/**
 * Everything a step may insert: results of the steps that lead into it, then facts about the run.
 * Known fields come first with their plain names; the rest sit under `more` for the curious.
 */
export function referenceOptions(
  graph: Graph,
  stepId: string,
  upstream: Set<string>,
  catalog: EditorCatalog,
  agents: AgentName[],
): { main: RefOption[]; more: RefOption[] } {
  const main: RefOption[] = [];
  const more: RefOption[] = [];
  for (const node of graph.nodes) {
    if (!upstream.has(node.id) || node.id === stepId) continue;
    const { fields, words, tool } = outputsOf(node, catalog);
    const isTrigger = node.kind === "trigger";
    const group = isTrigger ? "What started it" : node.label;
    for (const f of fields) {
      const raw = isTrigger ? `{{trigger.${f.path}}}` : `{{nodes.${node.id}.output.${f.path}}}`;
      const word = words[f.path];
      if (word) {
        const label = tool ? word : isTrigger ? `The ${word}` : resultName(node, agents, word);
        main.push({ raw, label, group, hint: f.type });
      } else if (!f.path.includes(".") || !fields.some((p) => f.path.startsWith(`${p.path}.`))) {
        more.push({
          raw,
          label: isTrigger
            ? `The ${humanField(f.path)}`
            : resultName(node, agents, humanField(f.path)),
          group,
          hint: f.type,
        });
      }
    }
    if (fields.length === 0 && !isTrigger)
      more.push({
        raw: `{{nodes.${node.id}.output}}`,
        label: resultName(node, agents, "result"),
        group,
      });
  }
  main.push({ raw: "{{now}}", label: "The current time", group: "About this run" });
  more.push({
    raw: "{{automation.name}}",
    label: "This automation's name",
    group: "About this run",
  });
  return { main, more };
}

/** A name for any reference written in a step's settings, or undefined when it reads as nothing known. */
export function referenceNamer(
  graph: Graph,
  catalog: EditorCatalog,
  agents: AgentName[],
): (raw: string) => string | undefined {
  const all = new Map<string, string>();
  const everyone = new Set(graph.nodes.map((n) => n.id));
  for (const n of graph.nodes) {
    const { main, more } = referenceOptions(graph, `__${n.id}`, everyone, catalog, agents);
    for (const o of [...main, ...more]) if (!all.has(o.raw)) all.set(o.raw, o.label);
  }
  return (raw) => {
    const known = all.get(raw.replace(/\s+/g, ""));
    if (known) return known;
    // The short form `{{ask.output.text}}` names the same thing.
    const part = findTemplates(raw)[0];
    if (part?.ref?.kind === "node")
      return all.get(
        `{{nodes.${part.ref.nodeId}.output${part.ref.path.length ? `.${part.ref.path.join(".")}` : ""}}}`,
      );
    return undefined;
  };
}

/** Every reference a step's settings use, for the "uses" line and for renames. */
export const referencesIn = (node: AutomationNode) =>
  collectTemplates(node.config).map((t) => t.raw);

/** Plain words for a schedule in a list ("Every day at 08:00"), the catalog's own phrasing. */
export const scheduleLine = describeSchedule;

/** Kind of a step for its icon and colour. */
export type StepLook =
  | "clock"
  | "hand-start"
  | "agent"
  | "ok"
  | "message"
  | "branch"
  | "tool"
  | "publish"
  | "slack"
  | "research"
  | "unknown";

export function stepLook(
  node: Pick<AutomationNode, "type" | "config">,
  catalog: EditorCatalog,
): StepLook {
  switch (node.type) {
    case "core.schedule":
      return "clock";
    case "core.manual":
      return "hand-start";
    case "core.prompt_agent":
      return "agent";
    case "core.wait_approval":
      return "ok";
    case "core.send_message":
      return "message";
    case "core.branch":
      return "branch";
    case "core.call_tool":
      return node.config.tool === "page_publish" ? "publish" : "tool";
    default:
      if (node.type.startsWith("slack.")) return "slack";
      if (node.type.startsWith("research.")) return "research";
      return catalog.nodeTypes.some((t) => t.type === node.type) ? "tool" : "unknown";
  }
}
