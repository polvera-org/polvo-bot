// The pi plugin: manifest, settings, health and the harness registration (#264). Off until the
// owner switches it on: it is for people who already use pi, and its real-provider check (#301)
// waits for the owner's go-ahead.
//
// What the host passes in `HostContext.env` (the composition root fills it; the plugin reads no
// process.env):
//   POLVO_PI_BIN      the pinned CLI's entry (`.../@earendil-works/pi-coding-agent/dist/bundle/cli.js`),
//                     overridden by the plugin setting
//   POLVO_BUILD_PATH  directories of node, npm/pnpm and git (PATH syntax): where `node` for pi is
//                     found first
//   PATH              where else to find `node`; never given to runs
import { accessSync, constants } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { approvalsFromSettings, approvalsSettingsField } from "@polvo/acp";
import {
  definePlugin,
  RunPermissions,
  type Plugin,
  type PluginFacts,
  type SpaceContext,
} from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";

import type { PiAuthLender } from "./auth.js";
import { createPiHarness } from "./harness.js";
import { PI_MODELS, piModelsFromSettings } from "./models.js";
import { PI_PIN, PI_RECIPE_ID } from "./pin.js";
import {
  PI_MODEL_HOSTS,
  PI_PROVIDER_IDS,
  PI_PROVIDERS,
  isPiProvider,
  type PiProviderId,
} from "./providers.js";

export const PI_PLUGIN_ID = PI_RECIPE_ID;
/** The secret field the provider's API key is stored in. */
export const PI_API_KEY_SLOT = "apiKey";
export const PI_PROVIDER_KEY = "provider";
const DEFAULT_PROVIDER: PiProviderId = "anthropic";

/** What the plugins page says about pi, also while it is off. */
export const PI_FACTS: PluginFacts = {
  abilities: [
    "Think, write and answer using Anthropic, OpenAI or OpenRouter models, with your API key.",
    "Read the files in the folders you give them, and change them or run commands once you approve (or, with approvals set to automatic, once polvo does).",
    "Use the skills and tools you give them.",
    "Read AGENTS.md from the folder. polvo removes a `.pi` folder from it before each run: it can start programs.",
    "Work on the agent's computer when it is on (POLVO_COMPUTER=on) and the agent works without asking: its commands get the computer's HOME, git and gh, as on Claude Code.",
  ],
  needs: [
    `The pi coding agent ${PI_PIN.version}, installed from this page.`,
    "An API key of the model provider you choose below.",
  ],
  contributes: () => ({
    harnesses: [
      {
        id: PI_PLUGIN_ID,
        name: "pi",
        models: PI_PROVIDER_IDS.flatMap((p) =>
          PI_MODELS[p].map((m) => ({ id: m.id, name: m.name })),
        ),
        reportsCost: false,
      },
    ],
    channels: [],
    tools: [],
    automationNodes: [],
    bundles: [],
  }),
};

interface HostSettings {
  buildPath: string[];
  searchPath: string | undefined;
  /** The pinned CLI's entry from the host; null: not installed. */
  piBin: string | null;
}

const splitList = (v: string | undefined, sep: string): string[] =>
  (v ?? "")
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);

export function hostSettings(env: Readonly<Record<string, string | undefined>>): HostSettings {
  return {
    buildPath: [...new Set(splitList(env.POLVO_BUILD_PATH, delimiter))],
    searchPath: env.PATH,
    piBin: env.POLVO_PI_BIN || null,
  };
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    // ignore: the answer is "not executable here"
    return false;
  }
}

/** The first executable `name` on `paths`, else `name` itself (the probe then says it is missing). */
function findOnPath(name: string, paths: (string | undefined)[]): string {
  for (const dir of paths.flatMap((p) => (p ? p.split(delimiter) : []))) {
    const candidate = join(dir, name);
    if (dir && isExecutable(candidate)) return candidate;
  }
  return name;
}

/**
 * pi's entry and the Node it runs on, from the plugin setting and the host only (never a run's
 * PATH). A missing entry is named as it is, so the probe and the run say so.
 */
export function piBins(
  config: Readonly<Record<string, unknown>>,
  host: HostSettings,
): { bin: string; node: string } {
  const setting =
    typeof config.binaryPath === "string" && config.binaryPath ? config.binaryPath : null;
  return {
    bin: setting ?? host.piBin ?? "pi (not installed)",
    node: findOnPath("node", [host.buildPath.join(delimiter), host.searchPath]),
  };
}

/** The chosen provider: the default when none was saved, null for one polvo does not know. */
export function providerOf(config: Readonly<Record<string, unknown>>): PiProviderId | null {
  const v = config[PI_PROVIDER_KEY];
  if (v === undefined || v === null || v === "") return DEFAULT_PROVIDER;
  return typeof v === "string" && isPiProvider(v) ? v : null;
}

/**
 * The stored key, lent: `fn` runs inside `ctx.secrets.use`, so the store's leak guard checks what
 * `fn` returns, and the key never leaves the callback.
 */
function authLender(ctx: SpaceContext, provider: PiProviderId | null): PiAuthLender {
  return async (fn) => {
    if (!provider || !(await ctx.secrets.has(PI_API_KEY_SLOT))) return fn({ kind: "none" });
    return ctx.secrets.use(PI_API_KEY_SLOT, (s) => {
      const value = "value" in s ? s.value : "password" in s ? s.password : "";
      return fn(value ? { kind: "key", provider, value } : { kind: "none" });
    });
  };
}

/** A probe env like a run's: built from nothing, HOME a throwaway directory. */
async function withProbeEnv<T>(fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "polvo-pi-home-"));
  try {
    return await fn(buildHarnessEnv({ home, tmpdir: home }));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/** What `approvals` means for pi. */
const APPROVALS_HELP =
  "pi has no approval step of its own; polvo's gate asks about every command and file change outside the agent's folders. Ask: you approve each one. Auto: an agent on pi works without asking whenever polvo's checks for that pass, as if its own \"Work without asking\" switch were on; polvo notes each approval on the run. A read-only run, and anything touching `.pi`, `.claude` or polvo's own run files, is still refused.";

export function createPiPlugin(): Plugin {
  let host: HostSettings = hostSettings({});

  const harnessFor = (ctx: SpaceContext) => {
    const provider = providerOf(ctx.config);
    return createPiHarness({
      ...piBins(ctx.config, host),
      provider,
      auth: authLender(ctx, provider),
      ...(provider === "openrouter" && (ctx.config.models || ctx.config.modelPrices)
        ? { models: piModelsFromSettings(ctx.config) }
        : {}),
      approvals: approvalsFromSettings(ctx.config),
      permissions: ctx.services.maybe(RunPermissions),
      space: ctx.space,
      log: ctx.log,
    });
  };

  return definePlugin({
    manifest: {
      id: PI_PLUGIN_ID,
      name: "pi",
      version: "1.0.0",
      apiVersion: 1,
      icon: "terminal-window",
      // `run-permissions`: every call pi's gate sends is answered through it.
      uses: {
        services: [RunPermissions.id],
        secrets: [PI_API_KEY_SLOT],
        hosts: [...PI_MODEL_HOSTS],
      },
      summary: "Runs agents on the pi coding agent, for people who already use pi.",
      description: `Agents chat, read files, and change files or run commands through the pinned pi coding agent (${PI_PIN.version}) on this machine, with polvo's own settings, never your \`~/.pi\`. pi asks for nothing itself: polvo's gate answers each command and change, by asking you or, with approvals set to automatic, by itself. Model traffic goes through polvo with the API key you paste here. pi's cost is estimated by polvo from the tokens a run uses. A \`.pi\` folder in the agent's folders is removed before each run. On a server with the agent's computer on (POLVO_COMPUTER=on), an agent set to Work without asking runs on pi in its own computer: its commands get the computer's HOME, PATH with the agent's tools first and its git settings, and are allowed and noted without a card. Untrusted runs are not offered on pi.`,
      provides: ["harness", "ui"],
      // Off until the owner switches it on: checked only against loopback fakes so far (#301).
      defaultEnabled: false,
      settings: {
        fields: [
          {
            key: PI_PROVIDER_KEY,
            kind: "select",
            label: "Model provider",
            help: "Whose models pi uses. Paste that provider's API key below.",
            options: PI_PROVIDER_IDS.map((p) => ({ value: p, label: PI_PROVIDERS[p].name })),
            default: DEFAULT_PROVIDER,
          },
          {
            key: PI_API_KEY_SLOT,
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
          approvalsSettingsField(APPROVALS_HELP),
          {
            key: "binaryPath",
            kind: "text",
            label: "pi CLI",
            help: "Path to pi's `dist/bundle/cli.js`. Empty: the one installed from this page.",
            advanced: true,
          },
        ],
      },
    },
    facts: PI_FACTS,
    load(h) {
      host = hostSettings(h.env);
    },
    enable(ctx) {
      ctx.register.harness(harnessFor(ctx));
    },
    async health(ctx) {
      const health = await withProbeEnv((env) => harnessFor(ctx).probe({ env }));
      return {
        status: health.status,
        message: health.message,
        ...(health.version ? { detail: { version: health.version } } : {}),
      };
    },
  });
}

/** The plugin object `apps/api` hands the kernel (#300). */
export const piPlugin = createPiPlugin();
