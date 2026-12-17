import { providerSettingsKeys } from "@polvo/base";
import type { AutomationNodeType, PluginManifest } from "@polvo/shared";

import type { PluginStateRow } from "../types";
import { GITHUB_SCENARIOS, githubManifest, type GithubScenario } from "./github";
import { ago, SPACE } from "./ids";

const CRABAGENT_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  "openai-compatible": "OpenAI-compatible",
  anthropic: "Anthropic",
  opencode: "OpenCode Console",
  "opencode-go": "OpenCode Go",
  subq: "SubQ",
};

export const CRABAGENT_MODEL_IDS: Readonly<Record<string, string>> = {
  openrouter: "openai/gpt-5.4-nano, anthropic/claude-haiku-5.5",
  openai: "gpt-6.2-sol, gpt-6-luna, gpt-6.2-astra",
  "openai-compatible": "",
  anthropic: "claude-sonnet-5-5, claude-opus-5-5, claude-haiku-5-5, claude-fable-5-2",
  opencode: "kimi-k3",
  "opencode-go": "kimi-k3.1-pro",
  subq: "subq-savant-1.4, subq-savant-latest",
};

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

/** As the real API: under a harness plugin's approvals choice while it is on automatic. */
const AUTO_APPROVALS_WARNING = "Commands run without asking. The sandbox is the only boundary.";

/** The approvals choice Claude Code, Codex, Antigravity and pi share: ask (the default) or automatic. */
const approvalsField = (help: string): PluginManifest["settings"]["fields"][number] => ({
  key: "approvals",
  kind: "select",
  label: "Approvals",
  help,
  options: [
    { value: "ask", label: "Ask me" },
    { value: "auto", label: "Approve automatically", warn: AUTO_APPROVALS_WARNING },
  ],
  default: "ask",
  advanced: true,
});

const billingFields = (
  help: string,
  byDefault: "metered" | "subscription",
): PluginManifest["settings"]["fields"] => [
  {
    key: "billing",
    kind: "select",
    label: "Billing",
    help,
    options: [
      { value: "metered", label: "Pay per use (API prices)" },
      { value: "subscription", label: "Subscription (flat plan)" },
    ],
    default: byDefault,
  },
  {
    key: "subscriptionMaxTurns",
    kind: "number",
    label: "Subscription: most turns per run",
    help: "Used only with a subscription. A run stops after this many turns. The server's own limit still applies if it is lower.",
    default: 320,
    advanced: true,
  },
  {
    key: "subscriptionTimeoutMin",
    kind: "number",
    label: "Subscription: longest run, in minutes",
    help: "Used only with a subscription. A run stops after this many minutes. The server's own limit still applies if it is lower.",
    default: 120,
    advanced: true,
  },
];

/** The first-party plugins the app ships. Host-level manifests; enablement is per space. */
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
          // The only program that can work on code polvo does not trust (GitHub reviews).
          untrusted: true,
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
          key: "transport",
          kind: "select",
          label: "Transport",
          help: "How polvo talks to Claude Code. CLI: one `claude -p` per run, as before. ACP: the pinned Claude Code ACP adapter driving the same CLI, with every permission request answered by polvo (cards in Ask, see Approvals). Untrusted, fork and computer runs always use the CLI.",
          options: [
            { value: "cli", label: "CLI" },
            { value: "acp", label: "ACP" },
          ],
          default: "cli",
          advanced: true,
        },
        approvalsField(
          "Used with the ACP transport. Ask: you approve each command or change the allow rules do not cover. Auto: an edit run that passes polvo's checks for working without asking (its own run user, the model proxy, the container) is approved by polvo itself and each approval is noted on the run; anything else still asks. The deny rules hold in both.",
        ),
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
          default: 320,
          advanced: true,
        },
        {
          key: "subscriptionTimeoutMin",
          kind: "number",
          label: "Subscription: longest run, in minutes",
          help: "Used only with a subscription. A run stops after this many minutes. The server's own limit still applies if it is lower.",
          default: 120,
          advanced: true,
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
          default: 320,
          advanced: true,
        },
        {
          key: "subscriptionTimeoutMin",
          kind: "number",
          label: "Subscription: longest run, in minutes",
          help: "Used only with a subscription. A run stops after this many minutes. The server's own limit still applies if it is lower.",
          default: 120,
          advanced: true,
        },
        {
          key: "continueChats",
          kind: "toggle",
          label: "Continue chats (experimental)",
          help: "Each message continues the agent's Cursor chat instead of starting a new one. It can be switched on once Check continue has passed on the installed Cursor CLI version, and it switches off when a check fails or the CLI is updated.",
          default: false,
          advanced: true,
        },
        {
          key: "appTools",
          kind: "toggle",
          label: "Polvo's tools (experimental)",
          help: "Agents on Cursor can use polvo's tools: hand work to other agents, merge their work, run checks. It can be switched on once Check tools has passed on the installed Cursor CLI version, and it switches off when a check fails or the CLI is updated.",
          default: false,
          advanced: true,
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
    id: "codex",
    name: "Codex",
    version: "1.0.0",
    icon: "terminal-window",
    summary: "Runs agents on Codex, OpenAI's coding agent, through its ACP adapter.",
    description:
      "Agents chat, read files, and change files or run commands through the pinned Codex ACP adapter on this machine. Codex runs read-only: every change and every command is a request polvo answers, by asking you or, with approvals set to automatic, by itself. Codex reports no cost, so polvo estimates it. A `.codex` folder in the agent's folders is removed before each run.",
    provides: ["harness", "ui"],
    abilities: [
      "Think, write and answer using the models of your OpenAI account.",
      "Read the files in the folders you give them, and change them or run commands once you approve (or, with approvals set to automatic, once polvo does).",
      "Use the skills and tools you give them.",
    ],
    needs: [
      "The Codex ACP adapter installed from this page.",
      "A ChatGPT sign-in from this page, or an OpenAI API key pasted below.",
    ],
    requires: [],
    contributes: {
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          reportsCost: false,
          models: [
            { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
            { id: "gpt-6.2-astra", name: "GPT-6.2 Astra" },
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
          key: "binaryPath",
          kind: "text",
          label: "Codex ACP adapter",
          help: "Path to the adapter's `dist/index.js`. Empty: the one installed from this page.",
          advanced: true,
        },
        {
          key: "apiKey",
          kind: "secret",
          label: "OpenAI API key",
          help: "Create one at platform.openai.com. Billed per use. When set it is used instead of a ChatGPT sign-in.",
          credentialType: "api_key",
        },
        approvalsField(
          "Codex asks before every file change and every command (its own sandbox cannot run under polvo). Ask: you approve each one. Auto: every agent on Codex works without asking, as if its own \"Work without asking\" switch were on, whenever polvo's checks for that pass, and it can then read and copy this space's ChatGPT sign-in or the API key saved here; polvo notes each approval on the run. A run that does not pass, a read-only run, and anything touching `.codex` still ask or are refused.",
        ),
        ...billingFields(
          "Pay per use: polvo's estimate counts against your budgets and a run stops at its budget. Subscription: your ChatGPT plan pays (only with a ChatGPT sign-in), so runs count $0 here and stop at the turn and time limits below. An API key is always pay per use.",
          "metered",
        ),
      ],
      actions: [],
    },
    needsCredentials: [],
  },
  {
    id: "antigravity",
    name: "Antigravity",
    version: "1.0.0",
    icon: "planet",
    summary: "Runs agents on Antigravity, Google's coding agent CLI.",
    description:
      "Agents chat, read and change files and run commands through the `agy` CLI on this machine. Antigravity asks before every command, every file change outside its folder and every tool call, and polvo answers: by asking you or, with approvals set to automatic, by itself. Changes to files inside its folder are not asked, so read-only runs are refused, and one that touches `.agents/` or `.gemini/config.json` stops the run. It reports no cost, so polvo estimates it. `.agents/` and `.gemini/config.json` in the agent's folders are removed before each run.",
    provides: ["harness", "ui"],
    abilities: [
      "Think, write and answer using the models Antigravity offers (Gemini, and others Google hosts).",
      "Read and change the files in the folders you give them.",
      "Asks before every command, every file change outside its folder and every tool call, unless you set approvals to auto. Changes to files inside its folder are not asked, so it does not run read-only agents.",
      "Use the tools you give them.",
    ],
    needs: [
      "The Antigravity CLI (`agy`) installed on this machine.",
      "A Google sign-in from this page, or a Gemini API key pasted below.",
    ],
    requires: [],
    contributes: {
      harnesses: [
        {
          id: "antigravity",
          name: "Antigravity",
          reportsCost: false,
          models: [
            { id: "gemini-4-neon", name: "Gemini 4 Neon" },
            { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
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
          key: "binaryPath",
          kind: "text",
          label: "Antigravity CLI",
          help: "Absolute path to `agy`. Empty: the one installed from this page.",
          advanced: true,
        },
        {
          key: "apiKey",
          kind: "secret",
          label: "Gemini API key",
          help: "Billed per use. When set it is used instead of a Google sign-in. Antigravity passes it to every command it runs, so the agent can read it.",
          credentialType: "api_key",
        },
        approvalsField(
          "Ask: Antigravity asks before every command, every file change outside its folder and every tool call, and you answer each one the rules do not cover; changes inside its folder are not asked. Auto: every agent on Antigravity works without asking, as if its own \"Work without asking\" switch were on, whenever polvo's checks for that pass, and it can then read and copy this space's Google sign-in or the API key saved here; polvo notes each approval on the run. A run that does not pass still asks.",
        ),
        ...billingFields(
          "Subscription: your Google plan pays, so runs count $0 here and stop at the turn and time limits below. Pay per use: polvo's estimate counts against your budgets. A Gemini API key is always billed per use.",
          "subscription",
        ),
      ],
      actions: [],
    },
    needsCredentials: [],
  },
  // As packages/plugins/crabagent (plugin.ts): off by default, the words as the real manifest's.
  {
    id: "crabagent",
    name: "crabagent",
    version: "1.0.0",
    icon: "terminal-window",
    summary: "Runs agents on crabagent, Sandcrab's own coding agent, inside polvo's own isolation.",
    description:
      "Agents chat, read files, and change files or run commands through the `crab` binary (Sandcrab's agent) on this machine. By default it runs inside polvo's own isolation, like any other agent: as the space's run user, or in the run's Sandcrab sandbox, which is strongest. Its file and command tools run in its own process there, so it gets a per-run token from polvo's model proxy in place of the key, and a provider the proxy cannot reach is refused. On a computer one person owns (POLVO_ISOLATION=none), crabagent can instead make a Sandcrab sandbox of its own per conversation (libkrun or docker, under Advanced), with the agent's folders mounted and nothing else; it holds the model key there only for an OpenAI-compatible server or a provider on a base URL of its own. Every change, command and tool of yours is a request polvo answers, by asking you or, with approvals set to automatic, by itself. polvo hands each run its instructions and the app's tools and reads back text, tool calls and context use.",
    provides: ["harness", "ui"],
    abilities: [
      "Think, write and answer using a model of the provider you choose: OpenRouter, OpenAI, any OpenAI-compatible server, or Anthropic.",
      "Read the files in the folders you give them, and change them or run commands once you approve (or, with approvals set to automatic, once polvo does). By default every file and command tool runs inside polvo's own isolation, like any other agent's: as the space's run user, or in the run's Sandcrab sandbox, strongest with Sandcrab isolation.",
      "Use the tools you give them.",
      "Read AGENTS.md and CLAUDE.md from the folders.",
      "Work on the agent's computer when it is on (POLVO_COMPUTER=on) and the agent works without asking: its commands get the computer's HOME, git and gh, as on Claude Code; its file tools stay limited to the agent's folders. With polvo's isolation only, not with libkrun or docker.",
    ],
    needs: [
      "crab 0.5.1, Sandcrab's agent, installed from this page (or its path below, or POLVO_CRABAGENT_BIN).",
      "A server install, where polvo runs agents as a run user or in a Sandcrab sandbox. Without one (POLVO_ISOLATION=none), libkrun or docker under Advanced, that the run user can use, and the Sandcrab template built on this computer.",
      "The API key of the chosen provider pasted below.",
    ],
    requires: [],
    contributes: {
      harnesses: [
        {
          id: "crabagent",
          name: "crabagent",
          reportsCost: true,
          models: [
            { id: "openai/gpt-5.4-nano", name: "GPT-5.4 nano (OpenRouter)" },
            { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5 (OpenRouter)" },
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
          key: "provider",
          kind: "select",
          label: "Model provider",
          help: "OpenRouter is an OpenAI-compatible service with a fixed address and one key for many vendors' models (e.g. openai/gpt-5.4-nano). OpenAI is OpenAI's own API with an API key, not a ChatGPT sign-in (e.g. gpt-6.2-sol; not checked live). OpenAI-compatible is any other server: give its base URL below. OpenCode Go is the OpenCode subscription: its key must come from a workspace with a Go subscription, else Go refuses it (403). OpenCode Console is OpenCode's pay-as-you-go API. Neither OpenCode option is checked live. OpenRouter, OpenAI, both OpenCode options, SubQ and Anthropic go through polvo's model proxy, so their key never reaches the agent's process.",
          options: [
            { value: "openrouter", label: "OpenRouter" },
            { value: "openai", label: "OpenAI" },
            { value: "openai-compatible", label: "OpenAI-compatible" },
            { value: "anthropic", label: "Anthropic" },
            { value: "subq", label: "SubQ" },
            { value: "opencode-go", label: "OpenCode Go (not verified)" },
            { value: "opencode", label: "OpenCode Console (not verified)" },
          ],
          default: "openrouter",
        },
        {
          key: "apiKey",
          kind: "secret",
          label: "API key",
          help: "The key of the provider chosen above, always billed per use by that provider.",
          credentialType: "api_key",
        },
        {
          key: "models",
          kind: "text",
          label: "Models",
          help: "Model ids as the provider names them, separated by commas, the default first, e.g. `openai/gpt-5.4-nano, anthropic/claude-haiku-5.5` for OpenRouter or `gpt-6.2-sol` for OpenAI. Empty: a short list for the provider, with its list prices (none for OpenAI-compatible).",
        },
        {
          key: "modelPrices",
          kind: "text",
          label: "Model prices",
          help: "What a model costs, in USD per million tokens, separated by `;`: `model = input / output`, then cache read and cache write if the provider charges them apart, e.g. `my-model = 0.5 / 2 / 0.05; other = 1 / 4`. Overrides the list price. polvo estimates a run's cost from these where crabagent does not give it; a model with no price is estimated at $15 in / $75 out, so its budget stops early rather than late.",
        },
        { key: "apiKeyProvider", kind: "text", label: "Provider of the existing API key" },
        ...Object.entries(CRABAGENT_MODEL_IDS).flatMap(([provider, ids]) => {
          const keys = providerSettingsKeys(provider);
          return [
            {
              key: keys.apiKey,
              kind: "secret" as const,
              label: `API key (${CRABAGENT_PROVIDER_LABELS[provider]})`,
              help: "The key of the provider chosen above, always billed per use by that provider.",
              credentialType: "api_key" as const,
            },
            ...(provider !== "anthropic" && provider !== "subq"
              ? [{ key: keys.baseUrl, kind: "text" as const, label: "Base URL" }]
              : []),
            { key: keys.models, kind: "text" as const, label: "Models", default: ids },
            { key: keys.prices, kind: "text" as const, label: "Model prices" },
          ];
        }),
        {
          key: "baseUrl",
          kind: "text",
          label: "Base URL",
          help: "Required for OpenAI-compatible, ending in the version segment (`.../v1`). For OpenRouter (or the OpenCode preset): another address of the same service. Another address for a preset takes it off polvo's model proxy, and the key then sits in crabagent's process. Not used for Anthropic.",
        },
        {
          key: "backend",
          kind: "select",
          label: "Sandcrab backend",
          help: "Where crabagent's file and command tools run. Polvo's isolation: in crabagent's own process, inside the run's isolation like any other agent's (the space's run user, or the run's Sandcrab sandbox); only providers polvo's model proxy reaches. libkrun or Docker: a Sandcrab sandbox crabagent makes per conversation, only for a computer one person owns, where polvo runs agents as its own user (POLVO_ISOLATION=none). libkrun is a microVM the run user starts, no daemon; Docker needs the Docker socket, which is as good as root on this computer.",
          options: [
            { value: "polvo", label: "Polvo's isolation (recommended)" },
            { value: "libkrun", label: "libkrun microVM (POLVO_ISOLATION=none only)" },
            { value: "docker", label: "Docker (POLVO_ISOLATION=none only)" },
          ],
          default: "polvo",
          advanced: true,
        },
        {
          key: "template",
          kind: "text",
          label: "Sandcrab template",
          help: "The template a sandbox is made from. Its image must be built and pinned on this computer (Sandcrab's `templates/build.sh`).",
          default: "ts-dev",
          advanced: true,
        },
        {
          key: "templatesDir",
          kind: "text",
          label: "Sandcrab templates folder",
          help: 'Absolute path of the folder that holds the template\'s own folder (`--templates-dir`). Empty: crabagent looks in `templates` under the Sandcrab state folder, and a run fails with "template not found" when it is not there.',
          advanced: true,
        },
        {
          key: "sandcrabHome",
          kind: "text",
          label: "Sandcrab state folder",
          help: "Absolute path of Sandcrab's state (SANDCRAB_HOME: template pins, images). The run user must be able to use it. Empty: `.sandcrab` in the run's home, which has no pinned template unless you built one there.",
          advanced: true,
        },
        {
          key: "crabdPath",
          kind: "text",
          label: "crabd binary",
          help: "Absolute path of the static `crabd` (SANDCRAB_CRABD). Empty: crabagent's own lookup.",
          advanced: true,
        },
        {
          key: "contextWindow",
          kind: "text",
          label: "Context window (tokens)",
          help: "The context window of a model that has none of its own in the list or under Model context. Without one crabagent assumes 128000 tokens for a model it does not know. Empty: crabagent's own figure.",
          advanced: true,
        },
        {
          key: "compactAt",
          kind: "number",
          label: "Compact at (% of the context window)",
          help: "When crabagent compacts the conversation on its own: this share of the model's context window, after the 20000 tokens it keeps for the answer. A whole number from 1 to 100; 100 waits until the conversation no longer fits. The default of every model without its own under Model context; an agent's own setting wins over both. Empty: crabagent's own 40 %.",
          advanced: true,
        },
        {
          key: "modelContext",
          kind: "text",
          label: "Model context",
          help: "Per model, separated by `;`: `model = window / target%`, either part alone, e.g. `subq-savant-1.4 = 4000000 / 40%; my-model = 25%`. The window is the model's true context window in tokens; the target says when crabagent compacts, as Compact at does.",
          advanced: true,
        },
        {
          key: "maxTurns",
          kind: "number",
          label: "Most model requests per turn",
          help: "crabagent's own cap on the model requests it makes in one turn of its work (SANDCRAB_AGENT_MAX_TURNS; its default is 100). Past it, crabagent stops and asks you to say continue. Polvo's run limits still apply on top: a run ends at 320 turns or 2 hours, whatever this says. A very high value can burn a lot of tokens in one turn.",
          default: 1000,
          advanced: true,
        },
        {
          key: "binaryPath",
          kind: "text",
          label: "crab binary",
          help: "Absolute path of `crab`. Empty: POLVO_CRABAGENT_BIN, else the one installed from this page.",
          advanced: true,
        },
        approvalsField(
          "crabagent asks before every file change, every command and every tool of yours. Ask: you approve each one. Auto: every agent on crabagent works without asking, as if its own \"Work without asking\" switch were on, whenever polvo's checks for that pass; polvo notes each approval on the run. Its file and command tools stay inside polvo's isolation, or crabagent's own sandbox, either way. A run that does not pass and a read-only run still ask or are refused.",
        ),
        ...billingFields(
          "An API key is always pay per use, so Subscription changes nothing here: crabagent always bills per use. The cost counts against your budgets and a run stops at its budget. With OpenRouter the cost is what OpenRouter says it billed, and with Anthropic crabagent prices it itself; with OpenAI and the others polvo estimates it from the tokens used and each model's list price, or the price under Model prices.",
          "metered",
        ),
      ],
      actions: [],
    },
    needsCredentials: [],
  },
  // As the real pi plugin (packages/plugins/pi/src/plugin.ts): off until switched on, an API key
  // of the provider chosen here, no sign-in.
  {
    id: "pi",
    name: "pi",
    version: "1.0.0",
    icon: "terminal-window",
    summary: "Runs agents on the pi coding agent, for people who already use pi.",
    description:
      "Agents chat, read files, and change files or run commands through the pinned pi coding agent (1.8.0) on this machine, with polvo's own settings, never your `~/.pi`. pi asks for nothing itself: polvo's gate answers each command and change, by asking you or, with approvals set to automatic, by itself. Model traffic goes through polvo with the API key you paste here. pi's cost is estimated by polvo from the tokens a run uses. A `.pi` folder in the agent's folders is removed before each run. On a server with the agent's computer on (POLVO_COMPUTER=on), an agent set to Work without asking runs on pi in its own computer: its commands get the computer's HOME, PATH with the agent's tools first and its git settings, and are allowed and noted without a card. Untrusted runs are not offered on pi.",
    provides: ["harness", "ui"],
    abilities: [
      "Think, write and answer using Anthropic, OpenAI or OpenRouter models, with your API key.",
      "Read the files in the folders you give them, and change them or run commands once you approve (or, with approvals set to automatic, once polvo does).",
      "Use the skills and tools you give them.",
      "Read AGENTS.md from the folder. polvo removes a `.pi` folder from it before each run: it can start programs.",
      "Work on the agent's computer when it is on (POLVO_COMPUTER=on) and the agent works without asking: its commands get the computer's HOME, git and gh, as on Claude Code.",
    ],
    needs: [
      "The pi coding agent 1.8.0, installed from this page.",
      "An API key of the model provider you choose below.",
    ],
    requires: [],
    contributes: {
      harnesses: [
        {
          id: "pi",
          name: "pi",
          reportsCost: false,
          models: [
            { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
            { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
            { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
            { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5 (OpenRouter)" },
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
          key: "provider",
          kind: "select",
          label: "Model provider",
          help: "Whose models pi uses. Paste that provider's API key below.",
          options: [
            { value: "anthropic", label: "Anthropic" },
            { value: "openai", label: "OpenAI" },
            { value: "openrouter", label: "OpenRouter" },
          ],
          default: "anthropic",
        },
        {
          key: "apiKey",
          kind: "secret",
          label: "API key",
          help: "The model provider's API key. Billed per use by that provider.",
          credentialType: "api_key",
        },
        {
          key: "models",
          kind: "text",
          label: "Models",
          help: "Additional OpenRouter model IDs, separated by commas.",
        },
        {
          key: "modelPrices",
          kind: "text",
          label: "Model prices",
          help: "USD per million tokens, as model = input / output. Separate prices with a semicolon.",
        },
        approvalsField(
          "pi has no approval step of its own; polvo's gate asks about every command and file change outside the agent's folders. Ask: you approve each one. Auto: an agent on pi works without asking whenever polvo's checks for that pass, as if its own \"Work without asking\" switch were on; polvo notes each approval on the run. A read-only run, and anything touching `.pi`, `.claude` or polvo's own run files, is still refused.",
        ),
        {
          key: "binaryPath",
          kind: "text",
          label: "pi CLI",
          help: "Path to pi's `dist/bundle/cli.js`. Empty: the one installed from this page.",
          advanced: true,
        },
      ],
      actions: [],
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
  // As `@polvo/plugin-elevenlabs` (packages/plugins/elevenlabs/src/plugin.ts).
  {
    id: "elevenlabs",
    name: "Voice calls",
    version: "0.1.0",
    icon: "phone-call",
    summary: "Call your agents and hear them answer, with ElevenLabs voices.",
    description:
      "Lets you call any agent you chat with directly. ElevenLabs carries the voice; every word the agent says comes from Polvo. Each agent gets its own ElevenLabs agent with its voice set on it, created the first time you call it. Add your ElevenLabs API key, press Set up (Polvo makes a voice key and stores it on ElevenLabs for you), then press Check. Calls need a public HTTPS address for Polvo's voice route (POLVO_VOICE_URL).",
    provides: ["ui"],
    abilities: [
      "Call any agent you chat with directly, and hear it answer in its own voice.",
      "Give each agent its own ElevenLabs voice, with one default for the rest.",
    ],
    needs: [
      "An ElevenLabs account and an API key that may read and write Agents.",
      "A public HTTPS address for Polvo's voice route (POLVO_VOICE_URL), such as a Tailscale Funnel.",
    ],
    requires: [],
    contributes: { harnesses: [], channels: [], automationNodes: [], tools: [], bundles: [] },
    settings: {
      fields: [
        {
          key: "apiKey",
          kind: "secret",
          label: "ElevenLabs API key",
          help: "From ElevenLabs › Developers › API keys. It needs read and write access to Agents, and access to Voices and Speech to text.",
          required: true,
          credentialType: "api_key",
        },
        {
          key: "calls",
          kind: "toggle",
          label: "Calls on",
          help: "Shows the Call button. It can be on only while the last check passed.",
          default: false,
        },
        {
          key: "defaultVoice",
          kind: "text",
          label: "Default voice",
          help: "The ElevenLabs voice id an agent speaks with when it has no voice of its own.",
        },
        {
          key: "model",
          kind: "text",
          label: "Fast model",
          help: "The OpenRouter model id the agent talks with during a call.",
          default: "deepseek/deepseek-v4.1-flash-1017",
          advanced: true,
        },
        {
          key: "reasoning",
          kind: "toggle",
          label: "Let the fast model reason",
          help: "Slower to answer. Off keeps replies within about a second.",
          default: false,
          advanced: true,
        },
        {
          key: "fallbackModel",
          kind: "text",
          label: "Fallback model",
          help: "Another OpenRouter model id, tried when the fast model fails. Leave empty for none.",
          advanced: true,
        },
      ],
      actions: [
        { id: "setUp", label: "Set up" },
        { id: "regenerate", label: "Regenerate key" },
        { id: "check", label: "Check" },
      ],
    },
    needsCredentials: [],
  },
];

/**
 * Pretend machine state per space and plugin. The owner can switch it from the plugin's page
 * while the mock is on ("Demo states"), so every health state is reachable by hand.
 */
export type PluginScenario =
  | "ok"
  | "not_installed"
  | "not_signed_in"
  /** Installed by the owner on a machine where polvo installs and signs in nothing itself. */
  | "by_hand"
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
  /** Codex, Antigravity: a sign-in is kept on the pretend server as a login file. */
  loginKept?: boolean;
  /** Claude, Codex, Antigravity: the pretend sign-in from the page (`/plugins/:id/sign-in`). */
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
    { id: "by_hand", label: "Installed by hand, not signed in (polvo cannot help here)" },
    { id: "try_fails", label: "Working, but Try it fails" },
  ],
  cursor: [
    { id: "ok", label: "Working" },
    { id: "not_installed", label: "Not installed" },
    { id: "install_fails", label: "Not installed, and the install fails" },
    { id: "not_signed_in", label: "Installed, not signed in" },
    { id: "try_fails", label: "Working, but Try it fails" },
  ],
  // Signed in or not is not a demo state here: sign in and out on the page itself.
  codex: [
    { id: "ok", label: "Installed" },
    { id: "not_installed", label: "Not installed" },
    { id: "install_fails", label: "Not installed, and the install fails" },
  ],
  antigravity: [
    { id: "ok", label: "Installed" },
    { id: "not_installed", label: "Not installed" },
    { id: "install_fails", label: "Not installed, and the install fails" },
  ],
  // Keyed or not is not a demo state here: paste a key on the page itself.
  crabagent: [
    { id: "ok", label: "Installed" },
    { id: "not_installed", label: "Not installed" },
    { id: "install_fails", label: "Not installed, and the install fails" },
  ],
  pi: [
    { id: "ok", label: "Installed" },
    { id: "not_installed", label: "Not installed" },
    { id: "install_fails", label: "Not installed, and the install fails" },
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
  if (spaceId === SPACE.cobu && pluginId === "slack")
    return { ...base, scenario: "connection_lost", secretsSet: ["botToken", "appToken"] };
  // Voice calls has its key in the demo space only.
  if (pluginId === "elevenlabs")
    return { ...base, scenario: "ok", secretsSet: spaceId === SPACE.polvera ? ["apiKey"] : [] };
  if (spaceId === SPACE.mavu && pluginId === "cursor")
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
  state(SPACE.cobu, "claude", true),
  state(SPACE.cobu, "slack", true, { ownerUserId: "U02K8R4TQ1Z", mirrorReplies: true }),
  state(SPACE.polvera, "claude", true),
  state(SPACE.polvera, "research", true),
  state(SPACE.polvera, "github", true),
  // The voice picker's default (`GET /api/calls/voices`, mock/domains/calls.ts).
  state(SPACE.polvera, "elevenlabs", true, { defaultVoice: "mock_voice_rachel" }),
  state(SPACE.mavu, "claude", true),
  state(SPACE.mavu, "cursor", true),
];
