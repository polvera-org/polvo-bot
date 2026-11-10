// What a plugin gives, in the owner's words, whether or not it is switched on (PLG-1). The kernel
// only knows the contributions of a plugin that is enabled in a space; the plugins page also has to
// explain what switching one on would give. So: abilities and needs per first-party plugin, written
// here from each package's README, and the contributions of a switched-off plugin read from the
// package itself (its model list, its tool and step definitions, its bundle), never invented.
import type { NodeType, ToolDef } from "@polvo/kernel";
import { CLAUDE_MODELS } from "@polvo/plugin-claude";
import { CURSOR_MODELS } from "@polvo/plugin-cursor";
import { bundle as researchBundle, buildContributions, parseConfig } from "@polvo/plugin-research";
import type { ClientFactory, Store } from "@polvo/plugin-research";
import { createSlackPostTool, slackAppManifest, slackSetupGuide } from "@polvo/plugin-slack";
import type { PluginManifest, PluginSetupGuide } from "@polvo/shared";

type Contributes = PluginManifest["contributes"];

export interface PluginFacts {
  abilities: string[];
  needs: string[];
  /** What it contributes when switched on, for a plugin that is off in this space. */
  contributes: () => Contributes;
  /** A guide the settings screen shows above the fields (Slack's app setup). */
  setupGuide?: () => PluginSetupGuide;
}

const empty = (): Contributes => ({ harnesses: [], channels: [], automationNodes: [], tools: [], bundles: [] });

const toolsOf = (tools: ToolDef[]) =>
  tools
    .filter((t) => !t.surface || t.surface.includes("agent"))
    .map((t) => ({ name: t.name, label: t.title, description: t.description }));

const nodesOf = (pluginId: string, nodes: Pick<NodeType, "type" | "kind" | "label" | "description">[]) =>
  nodes.map((n) => ({ type: n.type, kind: n.kind, label: n.label, description: n.description, pluginId }));

/** Never called: the definitions are read for their names and words only. */
const inert = (): never => {
  throw new Error("not available while the plugin is switched off");
};

function researchContributes(): Contributes {
  const c = buildContributions({
    config: parseConfig({}),
    clients: inert as unknown as ClientFactory,
    store: inert as unknown as Store,
    now: () => new Date(),
  });
  return {
    ...empty(),
    tools: toolsOf(c.tools),
    automationNodes: nodesOf("research", c.nodes),
    bundles: [
      ...(researchBundle.automations ?? []),
      ...(researchBundle.agents ?? []),
      ...(researchBundle.skills ?? []),
    ].map((e) => e.key),
  };
}

function slackContributes(): Contributes {
  const tool = createSlackPostTool({ slackFor: inert, sentLog: inert });
  return {
    ...empty(),
    channels: [{ id: "slack", name: "Slack" }],
    tools: toolsOf([tool as unknown as ToolDef]),
    automationNodes: nodesOf("slack", [
      {
        type: "slack.message",
        kind: "trigger",
        label: "A Slack message",
        description:
          "Starts when you write to the bot in Slack: a direct message, a mention, or any message of yours in a channel it watches.",
      },
      { type: "slack.send", kind: "action", label: "Send to Slack", description: "Posts a message in Slack, after you approve the exact text." },
    ]),
  };
}

const FACTS: Record<string, PluginFacts> = {
  claude: {
    abilities: [
      "Think, write and answer using Claude.",
      "Read and change the files in the folders you give them.",
      "Run a short list of safe build commands, and ask you before anything else.",
      "Use the skills and tools you give them.",
    ],
    needs: [
      "Claude Code installed on this machine.",
      "A Claude sign-in: signed in on this machine, or a token pasted below.",
    ],
    contributes: () => ({
      ...empty(),
      harnesses: [
        { id: "claude", name: "Claude Code", models: CLAUDE_MODELS.map((m) => ({ id: m.id, name: m.name })), reportsCost: true },
      ],
    }),
  },
  cursor: {
    abilities: [
      "Think, write and answer using the models Cursor offers.",
      "Read and change the files in the folders you give them.",
      "Use the skills and tools you give them.",
    ],
    needs: [
      "The Cursor agent program (`cursor-agent`) installed on this machine.",
      "A Cursor sign-in: run `cursor-agent login` in a terminal, or paste an API key below.",
    ],
    contributes: () => ({
      ...empty(),
      harnesses: [
        { id: "cursor", name: "Cursor", models: CURSOR_MODELS.map((m) => ({ id: m.id, name: m.name })), reportsCost: false },
      ],
    }),
  },
  slack: {
    abilities: [
      "Be messaged from Slack, in the same conversation you have here.",
      "Start an automation when you write in Slack.",
      "Post to Slack, once you have approved the exact text.",
    ],
    needs: [
      "A Slack app for this space, made from the manifest below, with its two tokens.",
      "Your Slack member ID, so only you can give orders.",
    ],
    contributes: slackContributes,
    setupGuide: () => ({
      ...slackSetupGuide,
      steps: slackSetupGuide.steps.map((s) => ({ ...s })),
      scopes: slackSetupGuide.scopes.map((s) => ({ ...s })),
      events: slackSetupGuide.events.map((e) => ({ ...e })),
      manifest: slackAppManifest(),
    }),
  },
  research: {
    abilities: [
      "Search the web and read recent news.",
      "Follow feeds, news and web searches for the topics you choose.",
      "Write a short, sourced digest of what is new, every morning.",
    ],
    needs: [
      "The topics you follow and the sources to read, below.",
      "Optional: an OpenRouter key for summaries and dossiers, and a DeepAPI key for web and social searches.",
    ],
    contributes: researchContributes,
  },
};

const cache = new Map<string, Contributes>();

export function factsOf(pluginId: string): PluginFacts | null {
  return FACTS[pluginId] ?? null;
}

/** The contributions of a switched-off plugin, from its package. Empty for a plugin we know nothing of. */
export function offContributes(pluginId: string): Contributes {
  const hit = cache.get(pluginId);
  if (hit) return hit;
  let value = empty();
  try {
    value = FACTS[pluginId]?.contributes() ?? empty();
  } catch {
    value = empty();
  }
  cache.set(pluginId, value);
  return value;
}
