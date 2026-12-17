// The crabagent plugin: manifest, settings, health and the harness registration. The harness is
// the ACP base (`@polvo/acp`) with the crabagent profile (profile.ts).
//
// What the host passes in `HostContext.env` (the composition root fills it; the plugin reads no
// process.env):
//   POLVO_ISOLATION       "none" in development: no run user
//   POLVO_CRABAGENT_BIN   the `crab` binary (else the installed one), overridden by the plugin setting
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  approvalsFromSettings,
  approvalsSettingsField,
  createAcpHarness,
  type AcpAuthLender,
  type AcpHarness,
} from "@polvo/acp";
import { providerSettingsKeys } from "@polvo/base";
import {
  definePlugin,
  Redact,
  RunPermissions,
  type Plugin,
  type PluginFacts,
  type SpaceContext,
  type SettingsField,
} from "@polvo/kernel";
import { billingFromSettings, billingSettingsFields, buildHarnessEnv } from "@polvo/kernel/harness";

import {
  CRABAGENT_DEFAULT_PROVIDER,
  CRABAGENT_PROVIDER_MODELS,
  CRABAGENT_DEFAULT_COMPACT_AT,
  CRABAGENT_PROVIDERS,
  compactAtPct,
  modelContextProblems,
  modelPriceProblems,
  modelsFromSetting,
  windowTokens,
  type CrabagentProvider,
} from "./models.js";
import { CRABAGENT_CLI_PIN } from "./pin.js";
import {
  CRABAGENT_BACKENDS,
  CRABAGENT_BIN,
  CRAB_COMMAND,
  CRABAGENT_DEFAULT_BACKEND,
  CRABAGENT_DEFAULT_TEMPLATE,
  CRABAGENT_HARNESS_ID,
  CRABAGENT_MAX_TURNS_MAX,
  CRABAGENT_PROVIDER_HOSTS,
  NO_BACKEND,
  NO_RUN_USER,
  UNROUTABLE_PROVIDER,
  capabilitiesOf,
  crabagentProfile,
  crabagentSettleMs,
  crabagentRouteOf,
  hostOf,
  isOwnSandbox,
  type CrabagentBackend,
  type CrabagentProfileOptions,
} from "./profile.js";

export const CRABAGENT_PLUGIN_ID = "crabagent";
/** The secret field the provider's API key is stored in. */
export const CRABAGENT_API_KEY_SLOT = "apiKey";

/** Said on the health line: what the chosen backend asks of the host. */
export const DOCKER_BACKEND_NOTE =
  "Docker backend: the run user needs the Docker socket, which is as good as root on this computer. Use it only on a computer one person owns.";
export const LIBKRUN_BACKEND_NOTE = "libkrun backend: each sandbox is a microVM of the run user's own, with no daemon.";
export const POLVO_BACKEND_NOTE =
  "polvo's isolation: crabagent's tools run in its own process, as the space's run user or in the run's Sandcrab sandbox, like any other agent's.";

/** What the plugins page says about crabagent, also while it is off. */
export const CRABAGENT_FACTS: PluginFacts = {
  abilities: [
    "Think, write and answer using a model of the provider you choose: OpenRouter, OpenAI, any OpenAI-compatible server, or Anthropic.",
    "Read the files in the folders you give them, and change them or run commands once you approve (or, with approvals set to automatic, once polvo does). By default every file and command tool runs inside polvo's own isolation, like any other agent's: as the space's run user, or in the run's Sandcrab sandbox, strongest with Sandcrab isolation.",
    "Use the tools you give them.",
    "Read AGENTS.md and CLAUDE.md from the folders.",
    "Work on the agent's computer when it is on (POLVO_COMPUTER=on) and the agent works without asking: its commands get the computer's HOME, git and gh, as on Claude Code; its file tools stay limited to the agent's folders. With polvo's isolation only, not with libkrun or docker.",
  ],
  needs: [
    `crab ${CRABAGENT_CLI_PIN.version}, Sandcrab's agent, installed from this page (or its path below, or POLVO_CRABAGENT_BIN).`,
    "A server install, where polvo runs agents as a run user or in a Sandcrab sandbox. Without one (POLVO_ISOLATION=none), libkrun or docker under Advanced, that the run user can use, and the Sandcrab template built on this computer.",
    "The API key of the chosen provider pasted below.",
  ],
  contributes: () => ({
    harnesses: [
      {
        id: CRABAGENT_HARNESS_ID,
        name: "crabagent",
        models: CRABAGENT_PROVIDER_MODELS[CRABAGENT_DEFAULT_PROVIDER].map((m) => ({ id: m.id, name: m.name })),
        // As the plugins route says it while on: the default provider (OpenRouter) gives its cost.
        reportsCost: capabilitiesOf(CRABAGENT_DEFAULT_PROVIDER).cost !== "none",
      },
    ],
    channels: [],
    tools: [],
    automationNodes: [],
    bundles: [],
  }),
};

interface HostSettings {
  /** POLVO_ISOLATION=none: no run user, so no OS boundary around the agent's own process. */
  development: boolean;
  /** The binary from the host; null: not set. */
  bin: string | null;
}

export function hostSettings(env: Readonly<Record<string, string | undefined>>): HostSettings {
  return { development: env.POLVO_ISOLATION === "none", bin: env.POLVO_CRABAGENT_BIN || null };
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** Nothing saved: no value, or an empty one. */
const unset = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && !v.trim());
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | null =>
  typeof v === "string" && (all as readonly string[]).includes(v) ? (v as T) : null;
/** A path setting: absolute, or not used at all. */
const absolute = (v: unknown): string | null => {
  const p = text(v);
  return p && isAbsolute(p) ? p : null;
};

/**
 * The plugin's key for the most model requests crabagent makes in one turn of its own
 * (`SANDCRAB_AGENT_MAX_TURNS`).
 */
export const MAX_TURNS_KEY = "maxTurns";
/**
 * 1000, the issue's suggestion, not the agent's own default of 100: a long task took more than
 * 100 model requests and was cut short. Polvo's own run limits still end a run first in practice
 * (see the README): 320 of polvo's turns, each counted once per tool call, and 2 h.
 */
export const MAX_TURNS_DEFAULT = 1000;

/**
 * The most model requests per turn: a whole number from 1 to what crabagent's `--max-turns`
 * takes, or the default when the setting is empty or unusable.
 */
const maxTurns = (v: unknown): number => {
  const n = typeof v === "number" ? v : text(v) && /^\d+$/.test(text(v)!) ? Number(text(v)) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= CRABAGENT_MAX_TURNS_MAX ? n : MAX_TURNS_DEFAULT;
};
/** A template name as Sandcrab takes one; anything else is the default. */
const TEMPLATE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * The profile's options from the plugin's saved settings. The backend is polvo's isolation when
 * unset; a value that is not one of the three is null, and every run is refused with what to choose.
 */
export function profileOptions(config: Readonly<Record<string, unknown>>): CrabagentProfileOptions {
  const provider: CrabagentProvider = oneOf(config.provider, CRABAGENT_PROVIDERS) ?? CRABAGENT_DEFAULT_PROVIDER;
  const template = text(config.template);
  const modelKeys = providerSettingsKeys(provider);
  const baseUrl = text(config[modelKeys.baseUrl] ?? config.baseUrl);
  const compactAt = compactAtPct(config.compactAt);
  return {
    provider,
    // Anthropic and SubQ always use their fixed addresses.
    baseUrl: provider !== "anthropic" && provider !== "subq" && hostOf(baseUrl) ? baseUrl : null,
    backend: unset(config.backend) ? CRABAGENT_DEFAULT_BACKEND : oneOf<CrabagentBackend>(config.backend, CRABAGENT_BACKENDS),
    template: template && TEMPLATE.test(template) ? template : CRABAGENT_DEFAULT_TEMPLATE,
    models: modelsFromSetting(config.models ?? config[modelKeys.models], provider, config.modelPrices ?? config[modelKeys.prices], {
      context: config.modelContext,
      compactAt,
    }),
    sandcrabHome: absolute(config.sandcrabHome),
    crabd: absolute(config.crabdPath),
    templatesDir: absolute(config.templatesDir),
    contextWindow: windowTokens(config.contextWindow),
    compactAt,
    maxTurns: maxTurns(config[MAX_TURNS_KEY]),
  };
}

/** The pinned artifact, from the plugin setting, else the host: an absolute path, or the run is refused. */
export function crabagentBins(config: Readonly<Record<string, unknown>>, host: HostSettings): Record<string, string> {
  return { [CRABAGENT_BIN]: text(config.binaryPath) ?? host.bin ?? CRAB_COMMAND };
}

/**
 * The stored key, else nothing. The key is lent: `fn` runs inside `ctx.secrets.use`, so the
 * store's leak guard checks what `fn` returns, and the key is never handed back out of it.
 */
function authLender(ctx: SpaceContext, provider: CrabagentProvider): AcpAuthLender {
  const scoped = providerSettingsKeys(provider).apiKey;
  return async (fn) => {
    const legacy = ctx.config.apiKeyProvider ?? provider;
    const slot = await ctx.secrets.has(scoped) ? scoped : legacy === provider ? CRABAGENT_API_KEY_SLOT : null;
    if (!slot || !(await ctx.secrets.has(slot))) return fn({ kind: "none" });
    return ctx.secrets.use(slot, (s) => {
      const value = "value" in s ? s.value : "password" in s ? s.password : "";
      return fn(value ? { kind: "secret", value } : { kind: "none" });
    });
  };
}

/** A probe env like a run's: built from nothing, HOME a throwaway directory. */
async function withProbeEnv<T>(fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "polvo-crabagent-probe-"));
  try {
    return await fn(buildHarnessEnv({ home, tmpdir: home }));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/** What `approvals` means for crabagent. */
const APPROVALS_HELP =
  "crabagent asks before every file change, every command and every tool of yours. Ask: you approve each one. Auto: every agent on crabagent works without asking, as if its own \"Work without asking\" switch were on, whenever polvo's checks for that pass; polvo notes each approval on the run. Its file and command tools stay inside polvo's isolation, or crabagent's own sandbox, either way. A run that does not pass and a read-only run still ask or are refused.";

const PROVIDER_LABELS: Record<CrabagentProvider, string> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  "openai-compatible": "OpenAI-compatible",
  anthropic: "Anthropic",
  subq: "SubQ",
  opencode: "OpenCode Console",
  "opencode-go": "OpenCode Go",
};

const PROVIDER_FIELDS = CRABAGENT_PROVIDERS.flatMap((provider): SettingsField[] => {
  const keys = providerSettingsKeys(provider);
  const fields: SettingsField[] = [
    {
      key: keys.apiKey,
      kind: "secret",
      label: `API key (${PROVIDER_LABELS[provider]})`,
      help: "The key of the provider chosen above, always billed per use by that provider.",
      credentialType: "api_key",
    },
    {
      key: keys.models,
      kind: "text",
      label: "Models",
      help: "Model IDs separated by commas, with the default first.",
      default: CRABAGENT_PROVIDER_MODELS[provider].map(({ id }) => id).join(", "),
    },
    {
      key: keys.prices,
      kind: "text",
      label: "Model prices",
      help: "USD per million tokens, as model = input / output. Separate prices with a semicolon.",
    },
  ];
  if (provider !== "anthropic" && provider !== "subq") fields.push({
    key: keys.baseUrl,
    kind: "text",
    label: "Base URL",
    help: "Required for an OpenAI-compatible server, ending in /v1. An alternate address for a preset requires libkrun or Docker.",
  });
  return fields;
});

/** The settings most installs leave alone. */
const ADVANCED_FIELDS = [
  {
    key: "template",
    kind: "text",
    label: "Sandcrab template",
    help: "The template a sandbox is made from. Its image must be built and pinned on this computer (Sandcrab's `templates/build.sh`).",
    default: CRABAGENT_DEFAULT_TEMPLATE,
    advanced: true,
  },
  {
    key: "templatesDir",
    kind: "text",
    label: "Sandcrab templates folder",
    help: "Absolute path of the folder that holds the template's own folder (`--templates-dir`). Empty: crabagent looks in `templates` under the Sandcrab state folder, and a run fails with \"template not found\" when it is not there.",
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
    help: `When crabagent compacts the conversation on its own: this share of the model's context window, after the 20000 tokens it keeps for the answer. A whole number from 1 to 100; 100 waits until the conversation no longer fits. The default of every model without its own under Model context; an agent's own setting wins over both. Empty: crabagent's own ${CRABAGENT_DEFAULT_COMPACT_AT} %.`,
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
    key: MAX_TURNS_KEY,
    kind: "number",
    label: "Most model requests per turn",
    help: "crabagent's own cap on the model requests it makes in one turn of its work (SANDCRAB_AGENT_MAX_TURNS; its default is 100). Past it, crabagent stops and asks you to say continue. Polvo's run limits still apply on top: a run ends at 320 turns or 2 hours, whatever this says. A very high value can burn a lot of tokens in one turn.",
    default: MAX_TURNS_DEFAULT,
    advanced: true,
  },
  {
    key: "binaryPath",
    kind: "text",
    label: "crab binary",
    help: "Absolute path of `crab`. Empty: POLVO_CRABAGENT_BIN, else the one installed from this page.",
    advanced: true,
  },
] as const;

export function createCrabagentPlugin(): Plugin {
  let host: HostSettings = hostSettings({});
  // One harness per space while the plugin is on (as Codex): what enable and health learn about
  // the sign-in is what the registered harness bills by.
  const live = new Map<string, AcpHarness>();

  const harnessFor = (ctx: SpaceContext): AcpHarness => {
    const options = profileOptions(ctx.config);
    const settleMs = crabagentSettleMs(options.backend);
    return createAcpHarness(crabagentProfile(options), {
      bins: crabagentBins(ctx.config, host),
      auth: authLender(ctx, options.provider),
      approvals: approvalsFromSettings(ctx.config),
      // Without a model-proxy route the run carries its key (as Codex): the agent's "Work
      // without asking" switch is the one consent. A routed provider goes through the proxy.
      ...(crabagentRouteOf(options) ? {} : { ownLoginAutonomy: true }),
      billing: billingFromSettings(ctx.config),
      permissions: ctx.services.maybe(RunPermissions),
      redact: ctx.services.maybe(Redact),
      space: ctx.space,
      log: ctx.log,
      // Time for crabagent to destroy its own sandbox after the result, before the group is
      // killed. polvo's isolation: nothing of crabagent's to take down, the ACP default.
      ...(settleMs !== undefined ? { settleMs } : {}),
    });
  };

  return definePlugin({
    manifest: {
      id: CRABAGENT_PLUGIN_ID,
      name: "crabagent",
      version: "1.0.0",
      apiVersion: 1,
      icon: "terminal-window",
      // `run-permissions`: every request crabagent makes is answered through it. The hosts of an
      // OpenAI-compatible base URL are the owner's own and cannot be listed here; a run's egress
      // follows the harness's `modelHosts`, which has them.
      uses: {
        services: [RunPermissions.id, Redact.id],
        secrets: [CRABAGENT_API_KEY_SLOT, ...CRABAGENT_PROVIDERS.map((p) => providerSettingsKeys(p).apiKey)],
        hosts: [...new Set(Object.values(CRABAGENT_PROVIDER_HOSTS).flat())],
      },
      summary: "Runs agents on crabagent, Sandcrab's own coding agent, inside polvo's own isolation.",
      description:
        "Agents chat, read files, and change files or run commands through the `crab` binary (Sandcrab's agent) on this machine. By default it runs inside polvo's own isolation, like any other agent: as the space's run user, or in the run's Sandcrab sandbox, which is strongest. Its file and command tools run in its own process there, so it gets a per-run token from polvo's model proxy in place of the key, and a provider the proxy cannot reach is refused. On a computer one person owns (POLVO_ISOLATION=none), crabagent can instead make a Sandcrab sandbox of its own per conversation (libkrun or docker, under Advanced), with the agent's folders mounted and nothing else; it holds the model key there only for an OpenAI-compatible server or a provider on a base URL of its own. Every change, command and tool of yours is a request polvo answers, by asking you or, with approvals set to automatic, by itself. polvo hands each run its instructions and the app's tools and reads back text, tool calls and context use.",
      provides: ["harness", "ui"],
      // Off until the owner switches it on: not checked against the real binary yet (README).
      defaultEnabled: false,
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
            default: CRABAGENT_DEFAULT_PROVIDER,
          },
          {
            key: CRABAGENT_API_KEY_SLOT,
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
          ...PROVIDER_FIELDS,
          {
            key: "baseUrl",
            kind: "text",
            label: "Base URL",
            help: "Required for OpenAI-compatible, ending in the version segment (`.../v1`). For OpenRouter (or an OpenCode preset): another address of the same service. Another address for a preset takes it off polvo's model proxy, and the key then sits in crabagent's process. Not used for Anthropic.",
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
            default: CRABAGENT_DEFAULT_BACKEND,
            advanced: true,
          },
          ...ADVANCED_FIELDS,
          approvalsSettingsField(APPROVALS_HELP),
          ...billingSettingsFields(
            "An API key is always pay per use, so Subscription changes nothing here: crabagent always bills per use. The cost counts against your budgets and a run stops at its budget. With OpenRouter the cost is what OpenRouter says it billed, and with Anthropic crabagent prices it itself; with OpenAI and the others polvo estimates it from the tokens used and each model's list price, or the price under Model prices.",
          ),
        ],
      },
    },
    facts: CRABAGENT_FACTS,
    load(h) {
      host = hostSettings(h.env);
    },
    async enable(ctx) {
      const harness = harnessFor(ctx);
      // The engine reads billing when a run starts, before the run lends the key: read it now.
      await harness.readSignIn();
      live.set(ctx.space.id, harness);
      ctx.onDispose(() => {
        if (live.get(ctx.space.id) === harness) live.delete(ctx.space.id);
      });
      ctx.register.harness(harness);
    },
    async health(ctx) {
      const options = profileOptions(ctx.config);
      // Before the probe: a run would be refused, and this says what to do.
      if (!options.backend) return { status: "unavailable", message: NO_BACKEND };
      if (options.backend === "polvo" && host.development) return { status: "unavailable", message: NO_RUN_USER };
      if (!isOwnSandbox(options.backend) && !crabagentRouteOf(options)) {
        return { status: "unavailable", message: UNROUTABLE_PROVIDER };
      }
      const harness = live.get(ctx.space.id) ?? harnessFor(ctx);
      await harness.readSignIn();
      const health = await withProbeEnv((env) => harness.probe({ env }));
      const note = { polvo: POLVO_BACKEND_NOTE, docker: DOCKER_BACKEND_NOTE, libkrun: LIBKRUN_BACKEND_NOTE }[options.backend];
      const prices = modelPriceProblems(ctx.config.modelPrices ?? ctx.config[providerSettingsKeys(options.provider).prices], options.models);
      const context = modelContextProblems(ctx.config.modelContext, options.models);
      return {
        status: health.status,
        message: [health.message, note, ...prices, ...context].join(" "),
        ...(health.version ? { detail: { version: health.version } } : {}),
      };
    },
  });
}

/** The plugin object `apps/api` hands the kernel. */
export const crabagentPlugin = createCrabagentPlugin();
