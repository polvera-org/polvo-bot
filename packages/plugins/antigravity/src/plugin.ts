// The Antigravity plugin: manifest, settings, health and the harness registration (design §10).
// The harness is `@polvo/acp`'s, driven by `antigravityProfile`.
//
// What the host passes in `HostContext.env` (the composition root fills it; the plugin reads no
// process.env):
//   POLVO_ISOLATION         "none" in development: runs are the current user, signed in with
//                           their own Google login under HOME
//   HOME, USER              that user's home and name; read only when POLVO_ISOLATION is "none"
//   POLVO_ANTIGRAVITY_BIN   the installed `agy` (absolute), overridden by the plugin setting
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  approvalsFromSettings,
  approvalsSettingsField,
  createAcpHarness,
  type AcpAuth,
  type AcpAuthLender,
  type AcpHarness,
} from "@polvo/acp";
import {
  definePlugin,
  Redact,
  RunPermissions,
  type Plugin,
  type PluginFacts,
  type PluginManifest,
  type SpaceContext,
} from "@polvo/kernel";
import {
  BILLING_KEY,
  billingFromSettings,
  billingSettingsFields,
  buildHarnessEnv,
} from "@polvo/kernel/harness";

import { ANTIGRAVITY_MODELS } from "./models.js";
import { ANTIGRAVITY_ID, ANTIGRAVITY_MODEL_HOSTS, antigravityProfile } from "./profile.js";

export const ANTIGRAVITY_PLUGIN_ID = ANTIGRAVITY_ID;
/** The secret field for a Gemini API key. */
export const ANTIGRAVITY_API_KEY_SLOT = "apiKey";
const API_KEY_SLOT = ANTIGRAVITY_API_KEY_SLOT;

/** What the plugins page says about Antigravity, also while it is off. */
export const ANTIGRAVITY_FACTS: PluginFacts = {
  abilities: [
    "Think, write and answer using the models Antigravity offers (Gemini, and others Google hosts).",
    "Read and change the files in the folders you give them.",
    "Asks before every command, every file change outside its folder and every tool call, unless you set approvals to auto. Changes to files inside its folder are not asked, so it does not run read-only agents.",
    "Reads AGENTS.md and GEMINI.md from the folder. polvo removes `.agents/` and `.gemini/config.json` before each run: they can start programs without asking.",
    "Use the tools you give them.",
  ],
  needs: [
    "The Antigravity CLI (`agy`) installed on this machine.",
    "A Google sign-in from this page, or a Gemini API key pasted below.",
  ],
  contributes: () => ({
    harnesses: [
      {
        id: ANTIGRAVITY_ID,
        name: "Antigravity",
        models: ANTIGRAVITY_MODELS.map((m) => ({ id: m.id, name: m.name })),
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
  devLogin: { home: string; user: string } | null;
  defaultBin: string;
}

export function hostSettings(env: Readonly<Record<string, string | undefined>>): HostSettings {
  const dev = env.POLVO_ISOLATION === "none";
  return {
    devLogin: dev && env.HOME && env.USER ? { home: env.HOME, user: env.USER } : null,
    defaultBin: env.POLVO_ANTIGRAVITY_BIN ?? "",
  };
}

/**
 * The API key first; then the developer's own login; else the space's own Google sign-in (the
 * profile's token link). The key is lent: `fn` runs inside `ctx.secrets.use`.
 */
function authLender(ctx: SpaceContext, host: HostSettings): AcpAuthLender {
  const fallback: AcpAuth = host.devLogin ? { kind: "login", ...host.devLogin } : { kind: "space" };
  return async (fn) => {
    if (await ctx.secrets.has(API_KEY_SLOT))
      return ctx.secrets.use(API_KEY_SLOT, (s) => {
        const value = "value" in s ? s.value : "password" in s ? s.password : "";
        return fn(value ? { kind: "secret", value } : fallback);
      });
    return fn(fallback);
  };
}

/** A probe env like a run's: built from nothing, HOME a throwaway folder. */
async function withProbeEnv<T>(fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "polvo-antigravity-home-"));
  try {
    return await fn(buildHarnessEnv({ home, tmpdir: home }));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const APPROVALS_HELP =
  "Ask: Antigravity asks before every command, every file change outside its folder and every tool call, and you answer each one the rules do not cover; changes inside its folder are not asked. Auto: every agent on Antigravity works without asking, as if its own \"Work without asking\" switch were on, whenever polvo's checks for that pass, and it can then read and copy this space's Google sign-in or the API key saved here; polvo notes each approval on the run. A run that does not pass still asks.";

/** Said on the health line (review H2): which agents Antigravity will not run. */
export const READ_ONLY_NOTE =
  "Antigravity changes files in its folder without asking, so polvo does not start read-only agents or chat summaries on it.";

/** Billing defaults to the subscription a Google sign-in is; an API key always bills per use. */
const BILLING_FIELDS = billingSettingsFields(
  "Subscription: your Google plan pays, so runs count $0 here and stop at the turn and time limits below. Pay per use: polvo's estimate counts against your budgets. A Gemini API key is always billed per use.",
).map((f) => (f.key === BILLING_KEY ? { ...f, default: "subscription" } : f));

const ANTIGRAVITY_MANIFEST: PluginManifest = {
  id: ANTIGRAVITY_PLUGIN_ID,
  name: "Antigravity",
  version: "1.0.0",
  apiVersion: 1,
  icon: "planet",
  uses: { services: [RunPermissions.id, Redact.id], secrets: [API_KEY_SLOT], hosts: ANTIGRAVITY_MODEL_HOSTS },
  summary: "Runs agents on Google's Antigravity CLI.",
  description:
    "Agents chat, edit files and run commands through the Antigravity CLI on this machine. Each run starts with a home folder of its own. Antigravity asks before every command, every file change outside the agent's folder and every tool call, and polvo answers: from your rules, by asking you, or, with approvals set to auto, by allowing it and noting it on the run. Changes inside the folder are not asked, so read-only agents do not run on it, and a run that changes `.agents/` or `.gemini/config.json` is stopped. Its built-in web search does not ask either; the run's network rules are what stop it. Antigravity reports no cost, so polvo estimates it.",
  provides: ["harness", "ui"],
  // Off until the owner switches it on: not yet run end to end through polvo (README).
  defaultEnabled: false,
  settings: {
    fields: [
      {
        key: "binaryPath",
        kind: "text",
        label: "Antigravity CLI binary",
        help: "Absolute path to `agy`. Empty: the one this server installed.",
        advanced: true,
      },
      {
        key: API_KEY_SLOT,
        kind: "secret",
        label: "Gemini API key",
        help: "Used instead of the Google sign-in when set. Antigravity passes its whole environment to the commands it runs, so the agent can read this key.",
        credentialType: "api_key",
      },
      approvalsSettingsField(APPROVALS_HELP),
      ...BILLING_FIELDS,
    ],
  },
};

export function createAntigravityPlugin(): Plugin {
  let host: HostSettings = hostSettings({});
  // One harness per space while the plugin is on, so what enable and health learn about the
  // sign-in (an API key forces metered billing) is what the registered harness bills by.
  const live = new Map<string, AcpHarness>();

  const binOf = (ctx: SpaceContext) =>
    typeof ctx.config.binaryPath === "string" && ctx.config.binaryPath ? ctx.config.binaryPath : host.defaultBin;

  const harnessFor = (ctx: SpaceContext): AcpHarness =>
    createAcpHarness(antigravityProfile, {
      bins: { [ANTIGRAVITY_ID]: binOf(ctx) },
      auth: authLender(ctx, host),
      approvals: approvalsFromSettings(ctx.config),
      // No setting: the agent's "Work without asking" switch is the one consent (the editor warns
      // beside it). The harness still reports it only on the space's own sign-in or a stored key.
      ownLoginAutonomy: true,
      billing: billingFromSettings({ [BILLING_KEY]: "subscription", ...ctx.config }),
      permissions: ctx.services.maybe(RunPermissions),
      redact: ctx.services.maybe(Redact),
      space: ctx.space,
      log: ctx.log,
    });

  return definePlugin({
    manifest: ANTIGRAVITY_MANIFEST,
    facts: ANTIGRAVITY_FACTS,
    load(h) {
      host = hostSettings(h.env);
    },
    async enable(ctx) {
      const harness = harnessFor(ctx);
      // The engine reads billing when a run starts, before the run lends the sign-in: read it
      // now, or the first run after a restart is billed per use and stopped by the budget.
      await harness.readSignIn();
      live.set(ctx.space.id, harness);
      ctx.onDispose(() => {
        if (live.get(ctx.space.id) === harness) live.delete(ctx.space.id);
      });
      ctx.register.harness(harness);
    },
    async health(ctx) {
      // A key saved or removed since enable: health runs right after a save.
      const harness = live.get(ctx.space.id) ?? harnessFor(ctx);
      await harness.readSignIn();
      const health = await withProbeEnv((env) => harness.probe({ env }));
      return {
        status: health.status,
        message: `${health.message} ${READ_ONLY_NOTE}`,
        ...(health.version ? { detail: { version: health.version } } : {}),
      };
    },
  });
}

/** The plugin object `apps/api` hands the kernel. */
export const antigravityPlugin = createAntigravityPlugin();
