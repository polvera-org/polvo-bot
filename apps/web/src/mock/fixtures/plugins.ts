import type { AutomationNodeType, PluginManifest } from "@polvo/shared";

import type { PluginStateRow } from "../types";
import { ago, SPACE } from "./ids";

/** Node types every space has, with or without plugins. */
export const coreNodeTypes: AutomationNodeType[] = [
  {
    type: "core.schedule",
    kind: "trigger",
    label: "On a schedule",
    description: "Starts the automation at set times.",
    pluginId: null,
  },
  {
    type: "core.manual",
    kind: "trigger",
    label: "Run by hand",
    description: "Starts when you press Run.",
    pluginId: null,
  },
  {
    type: "core.agent_prompt",
    kind: "action",
    label: "Ask an agent",
    description: "Sends a prompt to an agent and waits for its answer.",
    pluginId: null,
  },
];

/** The four first-party plugins v1 ships. Host-level manifests; enablement is per space. */
export const pluginManifests: PluginManifest[] = [
  {
    id: "claude",
    name: "Claude",
    version: "1.0.0",
    summary: "Run agents on Claude Code.",
    description:
      "Adds the Claude harness. Sessions run through Claude Code with the agent's instructions, skills and allowed tools.",
    provides: ["harness"],
    contributes: {
      harnesses: [
        {
          id: "claude",
          name: "Claude",
          reportsCost: true,
          models: [
            { id: "sonnet", name: "Claude Sonnet" },
            { id: "opus", name: "Claude Opus" },
            { id: "haiku", name: "Claude Haiku" },
          ],
        },
      ],
      channels: [],
      automationNodes: [],
      bundles: [],
    },
    needsCredentials: [],
  },
  {
    id: "cursor",
    name: "Cursor",
    version: "1.0.0",
    summary: "Run agents on the Cursor agent CLI.",
    description: "Adds the Cursor harness. Cost is not reported, so budgets are estimates.",
    provides: ["harness"],
    contributes: {
      harnesses: [
        {
          id: "cursor",
          name: "Cursor",
          reportsCost: false,
          models: [
            { id: "auto", name: "Auto" },
            { id: "composer", name: "Composer" },
          ],
        },
      ],
      channels: [],
      automationNodes: [],
      bundles: [],
    },
    needsCredentials: [],
  },
  {
    id: "slack",
    name: "Slack",
    version: "1.0.0",
    summary: "Talk to agents from Slack and post results there.",
    description:
      "Adds a Slack channel, a trigger for incoming messages and an action that posts to a channel.",
    provides: ["channel", "automation_node"],
    contributes: {
      harnesses: [],
      channels: [{ id: "slack", name: "Slack" }],
      automationNodes: [
        {
          type: "slack.message",
          kind: "trigger",
          label: "Slack message",
          description: "Starts when someone messages the bot or mentions it.",
          pluginId: "slack",
        },
        {
          type: "slack.post",
          kind: "action",
          label: "Post to Slack",
          description: "Posts the previous step's output to a channel.",
          pluginId: "slack",
        },
      ],
      bundles: ["agent.support-triage"],
    },
    needsCredentials: ["bearer"],
  },
  {
    id: "research",
    name: "Research",
    version: "1.0.0",
    summary: "Gather news and sources into a daily digest.",
    description:
      "Adds research nodes, the Researcher agent, the research-digest skill and a morning digest routine. Data only: no code runs.",
    provides: ["automation_node", "bundled_content"],
    contributes: {
      harnesses: [],
      channels: [],
      automationNodes: [
        {
          type: "research.gather",
          kind: "action",
          label: "Gather sources",
          description: "Searches the configured feeds for new stories.",
          pluginId: "research",
        },
        {
          type: "research.digest",
          kind: "action",
          label: "Write digest",
          description: "Summarises gathered stories into a short digest.",
          pluginId: "research",
        },
      ],
      bundles: ["agent.researcher", "skill.research-digest", "automation.morning-digest"],
    },
    needsCredentials: ["api_key"],
  },
];

const state = (spaceId: string, pluginId: string, enabled: boolean): PluginStateRow => ({
  id: `${spaceId}:${pluginId}`,
  spaceId,
  pluginId,
  enabled,
  enabledAt: enabled ? ago(20) : null,
  config: {},
});

export const pluginStates = (): PluginStateRow[] => [
  state(SPACE.caci, "claude", true),
  state(SPACE.caci, "slack", true),
  state(SPACE.polvera, "claude", true),
  state(SPACE.polvera, "research", true),
  state(SPACE.muse, "claude", true),
  state(SPACE.muse, "cursor", true),
];
