import type { AutomationNodeType, PluginManifest } from "@polvo/shared";

import type { PluginStateRow } from "../types";
import { GITHUB_SCENARIOS, githubManifest, type GithubScenario } from "./github";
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
    name: "Claude Code",
    version: "1.0.0",
    summary: "A program your agents can think with.",
    description:
      "Claude Code does the thinking when an agent chats, edits files or runs commands. polvo hands it the agent's instructions, skills and tools, and reads back what it says and what it costs.",
    provides: ["harness", "ui"],
    abilities: [
      "Think, write and answer in their own voice using Claude.",
      "Read and change the files in the folders you give them.",
      "Run a short list of safe build commands, and ask you before anything else.",
      "Use the skills and tools you give them.",
    ],
    needs: [
      "Claude Code installed on this machine.",
      "A Claude sign-in: signed in on this machine, signed in from this page, or a token pasted below.",
    ],
    requires: [],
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
      tools: [],
      bundles: [],
    },
    settings: {
      fields: [
        {
          key: "token",
          kind: "secret",
          label: "Claude sign-in token",
          help: "A token from `claude setup-token`, run on any computer with Claude Code, or an Anthropic API key. Signing in with your Claude account on this page fills it for you where the page offers that. In development the account you are signed in with is used when this is empty.",
          credentialType: "api_key",
        },
        {
          key: "binaryPath",
          kind: "text",
          label: "Where Claude Code is installed",
          help: "Leave it as claude if typing claude in a terminal works. Otherwise paste the full path, found with `which claude`.",
          default: "claude",
          advanced: true,
        },
        {
          key: "extraAllowedTools",
          kind: "text",
          label: "Extra commands agents may run without asking",
          help: "Separate them with commas, for example `Bash(make:*)`. Everything else is refused or asked about.",
          advanced: true,
        },
        {
          key: "permissionTool",
          kind: "toggle",
          label: "Ask polvo about other commands",
          help: "Instead of refusing a command that is not allowed, Claude Code asks you in the chat. Always on when you run polvo on your own computer.",
          default: false,
          advanced: true,
        },
        {
          key: "billing",
          kind: "select",
          label: "Billing",
          help: "Pay per use: the cost Claude Code reports counts against your budgets and a run stops at its budget. Subscription: your Claude plan pays (a `claude setup-token` token, or your own sign-in in development), so runs count $0 here and stop at the turn and time limits below. Paid tools still count. An Anthropic API key is always pay per use.",
          options: [
            { value: "metered", label: "Pay per use (API prices)" },
            { value: "subscription", label: "Subscription (flat plan)" },
          ],
          default: "metered",
        },
        {
          key: "subscriptionMaxTurns",
          kind: "number",
          label: "Subscription: most turns per run",
          help: "Used only with a subscription. A run stops after this many turns. The server's own limit still applies if it is lower.",
          default: 80,
        },
        {
          key: "subscriptionTimeoutMin",
          kind: "number",
          label: "Subscription: longest run, in minutes",
          help: "Used only with a subscription. A run stops after this many minutes. The server's own limit still applies if it is lower.",
          default: 30,
        },
      ],
      actions: [
        {
          id: "testPrompt",
          label: "Try it",
          help: "Sends one tiny prompt and shows the answer. It costs next to nothing.",
        },
      ],
    },
    needsCredentials: [],
  },
  {
    id: "cursor",
    name: "Cursor",
    version: "1.0.0",
    summary: "Another program your agents can think with.",
    description:
      "Cursor's agent program can do the same work as Claude Code. It does not report what a run costs, so budgets for agents that use it are estimates.",
    provides: ["harness"],
    abilities: [
      "Think, write and answer using the models Cursor offers.",
      "Read and change the files in the folders you give them.",
      "Use the skills and tools you give them.",
    ],
    needs: [
      "The Cursor agent program installed on this machine.",
      "A Cursor sign-in: either signed in on this machine, or an API key pasted below.",
    ],
    requires: [],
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
      tools: [],
      bundles: [],
    },
    settings: {
      fields: [
        {
          key: "apiKey",
          kind: "secret",
          label: "Cursor API key",
          help: "Not needed if you are signed in on this machine (run `cursor-agent login` once). Otherwise create a key in Cursor, under Settings, then Integrations.",
          credentialType: "api_key",
        },
        {
          key: "binaryPath",
          kind: "text",
          label: "Where the Cursor agent is installed",
          help: "Leave it as cursor-agent if typing cursor-agent in a terminal works. Otherwise paste the full path, found with `which cursor-agent`.",
          default: "cursor-agent",
          advanced: true,
        },
        {
          key: "billing",
          kind: "select",
          label: "Billing",
          help: "Pay per use: the estimate counts against your budgets and a run stops at its budget. Subscription: your Cursor plan pays, so runs count $0 here and stop at the turn and time limits below. Paid tools still count.",
          options: [
            { value: "metered", label: "Pay per use (API prices)" },
            { value: "subscription", label: "Subscription (flat plan)" },
          ],
          default: "metered",
        },
        {
          key: "subscriptionMaxTurns",
          kind: "number",
          label: "Subscription: most turns per run",
          help: "Used only with a subscription. A run stops after this many turns. The server's own limit still applies if it is lower.",
          default: 80,
        },
        {
          key: "subscriptionTimeoutMin",
          kind: "number",
          label: "Subscription: longest run, in minutes",
          help: "Used only with a subscription. A run stops after this many minutes. The server's own limit still applies if it is lower.",
          default: 30,
        },
        {
          key: "continueChats",
          kind: "toggle",
          label: "Continue chats (experimental)",
          help: "Each message continues the agent's Cursor chat instead of starting a new one. It can be switched on once Check continue has passed on the installed Cursor CLI version, and it switches off when a check fails or the CLI is updated.",
          default: false,
        },
        {
          key: "appTools",
          kind: "toggle",
          label: "Polvo's tools (experimental)",
          help: "Agents on Cursor can use polvo's tools: hand work to other agents, merge their work, run checks. It can be switched on once Check tools has passed on the installed Cursor CLI version, and it switches off when a check fails or the CLI is updated.",
          default: false,
        },
      ],
      actions: [
        {
          id: "testPrompt",
          label: "Try it",
          help: "Sends one tiny prompt and shows the answer.",
        },
        { id: "checkResume", label: "Check continue" },
        { id: "checkTools", label: "Check tools" },
      ],
    },
    needsCredentials: [],
  },
  {
    id: "slack",
    name: "Slack",
    version: "1.0.0",
    summary: "Talk to your agents from Slack, and let Slack messages start automations.",
    description:
      "Connects one Slack app to this space. You message the bot from your phone and it is the same conversation as in polvo. A message in a channel you choose can start an automation, and an automation can post its result to Slack after you approve it.",
    provides: ["channel", "automation_node"],
    abilities: [
      "Be messaged from Slack, in the same conversation you have here.",
      "Start an automation when you write in a Slack channel.",
      "Post an automation's result to Slack, once you have approved it.",
    ],
    needs: [
      "A Slack app for this space, with its two tokens.",
      "Your Slack member ID, so only you can give orders.",
    ],
    requires: [],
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
      tools: [],
      bundles: ["agent.support-triage"],
    },
    settings: {
      fields: [
        {
          key: "botToken",
          kind: "secret",
          label: "Bot token",
          help: "In your Slack app: OAuth & Permissions, then Bot User OAuth Token. It starts with xoxb-.",
          required: true,
          credentialType: "bearer",
        },
        {
          key: "appToken",
          kind: "secret",
          label: "App token",
          help: "In your Slack app: Basic Information, then App-Level Tokens. Create one with the connections:write scope. It starts with xapp-.",
          required: true,
          credentialType: "bearer",
        },
        {
          key: "ownerUserId",
          kind: "text",
          label: "Your Slack member ID",
          help: "In Slack, open your profile, choose the three dots, then Copy member ID. It looks like U01ABCDE23. Messages from anyone else are ignored.",
          required: true,
        },
        {
          key: "trustedSenders",
          kind: "text",
          label: "Who gets the agent's computer",
          help: "Optional. Slack member IDs, separated by commas. A message from someone listed here runs with the agent's computer: a shell with open internet, git push and gh with your GitHub token. Leave it empty and no Slack message does. polvo checks the member ID Slack sends with the message, never a name. Only the space's owner can change this list.",
        },
        {
          key: "defaultAgent",
          kind: "select",
          label: "Who answers a direct message",
          help: "The agent you talk to when you message the bot without naming one.",
          options: { from: "agents" },
        },
        {
          key: "mirrorReplies",
          kind: "toggle",
          label: "Show replies from polvo in the Slack thread too",
          help: "When you answer a Slack conversation here, the answer also appears in Slack.",
          default: true,
          advanced: true,
        },
      ],
      actions: [
        {
          id: "test",
          label: "Try it",
          help: "Asks Slack who the bot is, to show the connection works.",
        },
      ],
    },
    // A short copy of the guide `@polvo/plugin-slack` ships (`slackSetupGuide`).
    setupGuide: {
      title: "Connect a Slack app",
      intro:
        "Each space has its own Slack app, so two companies never share a bot. It takes about five minutes.",
      steps: [
        {
          title: "Create the app from our manifest",
          body: 'Open api.slack.com/apps, choose "Create New App", then "From a manifest", and paste the text below.',
          copy: JSON.stringify(
            { display_information: { name: "polvo" }, settings: { socket_mode_enabled: true } },
            null,
            2,
          ),
        },
        {
          title: "Install it to your workspace",
          body: 'Choose "Install to Workspace", then copy the token that starts with xoxb- into "Bot token".',
        },
        {
          title: "Make an app-level token",
          body: 'Under App-Level Tokens, add the `connections:write` scope and copy the token that starts with xapp- into "App token".',
        },
      ],
      scopes: [],
      events: [],
      manifest: { display_information: { name: "polvo" }, settings: { socket_mode_enabled: true } },
    },
    needsCredentials: [],
  },
  {
    id: "research",
    name: "Research",
    version: "1.0.0",
    summary: "Research tools, and a ready-made morning digest.",
    description:
      "Gives agents tools to search the web, news and feeds. Comes with a Researcher agent, a skill for writing digests and a morning digest routine. The routine is added switched off, so nothing runs until you say so.",
    provides: ["tool_provider", "automation_node", "bundled_content"],
    abilities: [
      "Search the web and read recent news.",
      "Follow feeds, GitHub and YouTube channels for new stories.",
      "Write a short digest of what is new, and send it to your chats every morning.",
    ],
    needs: ["A web search key. Some of the other sources have an optional key too."],
    requires: [],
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
      tools: [
        {
          name: "research_web",
          label: "Search the web",
          description: "Looks something up and returns the best sources.",
        },
        {
          name: "research_news",
          label: "Read recent news",
          description: "Finds stories from the last few days on a topic.",
        },
        {
          name: "research_feeds",
          label: "Check feeds",
          description: "Reads the feeds, GitHub projects and YouTube channels you follow.",
        },
      ],
      bundles: ["agent.researcher", "skill.research-digest", "automation.morning-digest"],
    },
    settings: {
      fields: [
        {
          key: "sonarKey",
          kind: "secret",
          label: "Web search key",
          help: "Create one at perplexity.ai, in the API settings. It starts with pplx-.",
          required: true,
          credentialType: "api_key",
        },
        {
          key: "githubToken",
          kind: "secret",
          label: "GitHub token",
          help: "Lets Research look through GitHub without hitting its limits. Create a read-only one in GitHub, under Settings, Developer settings, Personal access tokens.",
          credentialType: "bearer",
        },
        {
          key: "depth",
          kind: "select",
          label: "How thorough",
          help: "Quick reads fewer sources and is cheaper. Thorough checks more of them.",
          options: [
            { value: "quick", label: "Quick" },
            { value: "standard", label: "Standard" },
            { value: "thorough", label: "Thorough" },
          ],
          default: "standard",
        },
        {
          key: "maxStories",
          kind: "number",
          label: "Most stories to read each time",
          help: "A number from 1 to 50. More stories cost more.",
          default: 20,
          advanced: true,
        },
        {
          key: "skipSeen",
          kind: "toggle",
          label: "Skip stories you have already seen",
          help: "Leaves out anything that was in an earlier digest.",
          default: true,
          advanced: true,
        },
      ],
      actions: [
        {
          id: "testSearch",
          label: "Try a search",
          help: "Runs one small search and shows the first result.",
        },
      ],
    },
    needsCredentials: [],
  },
  githubManifest,
];

/**
 * Pretend machine state per space and plugin. The owner can switch it from the plugin's page
 * while the mock is on ("Demo states"), so every health state is reachable by hand.
 */
export type PluginScenario =
  | "ok"
  | "not_installed"
  | "not_signed_in"
  | "install_fails"
  | "try_fails"
  | "connection_lost"
  | "source_down"
  | GithubScenario;

export interface PluginRuntimeRow {
  id: string;
  spaceId: string;
  pluginId: string;
  scenario: PluginScenario;
  /** Keys of secret fields that hold a value. The values themselves are never kept. */
  secretsSet: string[];
  checkedAt: string;
  /** Cursor: "Check continue" passed on the installed CLI, so Continue chats may be on. */
  resumeChecked?: boolean;
  /** Cursor: the last "Check continue" failed (the page says so instead of "Not checked yet"). */
  resumeFailed?: boolean;
  /** Claude, Cursor: when the pretend install of the CLI started (`POST /plugins/:id/install`). */
  installStartedAt?: string;
  /** Claude, Cursor: what the last pretend install said when it failed. */
  installError?: string;
  /** Claude: the pretend "Log in with your Claude account" (`/plugins/:id/sign-in`). */
  signIn?: {
    id: string;
    state: "starting" | "waiting" | "checking" | "signed_in" | "failed" | "cancelled" | "expired";
    /** When it entered this state. */
    at: string;
    expiresAt: string;
    error: string | null;
    /** Set once a code was sent: whether Claude "accepts" it. */
    accepted?: boolean;
  };
  /** Cursor: "Check tools" passed on the installed CLI, so Polvo's tools may be on. */
  toolsChecked?: boolean;
  /** Cursor: the last "Check tools" failed. */
  toolsFailed?: boolean;
}

export const SCENARIOS: Record<string, { id: PluginScenario; label: string }[]> = {
  claude: [
    { id: "ok", label: "Working" },
    { id: "not_installed", label: "Not installed" },
    { id: "install_fails", label: "Not installed, and the install fails" },
    { id: "not_signed_in", label: "Installed, not signed in" },
    { id: "try_fails", label: "Working, but Try it fails" },
  ],
  cursor: [
    { id: "ok", label: "Working" },
    { id: "not_installed", label: "Not installed" },
    { id: "install_fails", label: "Not installed, and the install fails" },
    { id: "not_signed_in", label: "Installed, not signed in" },
    { id: "try_fails", label: "Working, but Try it fails" },
  ],
  slack: [
    { id: "ok", label: "Connected" },
    { id: "connection_lost", label: "Connection lost" },
  ],
  research: [
    { id: "ok", label: "Working" },
    { id: "source_down", label: "A source is down" },
  ],
  // The GitHub screen (Settings → GitHub) offers these itself; see `fixtures/github.ts`.
  github: GITHUB_SCENARIOS.map((s) => ({ id: s.id, label: s.label })),
};

/** What a space starts with. The demo space (polvera) shows a working plugin and one that needs a key. */
export function defaultRuntime(spaceId: string, pluginId: string): PluginRuntimeRow {
  const base = { id: `${spaceId}:${pluginId}`, spaceId, pluginId, checkedAt: ago(0, 0, 6) };
  // GitHub is connected in the demo space and not anywhere else.
  if (pluginId === "github")
    return spaceId === SPACE.polvera
      ? { ...base, scenario: "ok", secretsSet: ["token"] }
      : { ...base, scenario: "no_token", secretsSet: [] };
  if (spaceId === SPACE.caci && pluginId === "slack")
    return { ...base, scenario: "connection_lost", secretsSet: ["botToken", "appToken"] };
  if (spaceId === SPACE.muse && pluginId === "cursor")
    return { ...base, scenario: "not_signed_in", secretsSet: [] };
  return { ...base, scenario: "ok", secretsSet: [] };
}

const state = (
  spaceId: string,
  pluginId: string,
  enabled: boolean,
  config: Record<string, unknown> = {},
): PluginStateRow => ({
  id: `${spaceId}:${pluginId}`,
  spaceId,
  pluginId,
  enabled,
  enabledAt: enabled ? ago(20) : null,
  config,
});

export const pluginStates = (): PluginStateRow[] => [
  state(SPACE.caci, "claude", true),
  state(SPACE.caci, "slack", true, { ownerUserId: "U02K8R4TQ1Z", mirrorReplies: true }),
  state(SPACE.polvera, "claude", true),
  state(SPACE.polvera, "research", true),
  state(SPACE.polvera, "github", true),
  state(SPACE.muse, "claude", true),
  state(SPACE.muse, "cursor", true),
];
