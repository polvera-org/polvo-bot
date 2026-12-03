// The Cursor plugin: manifest, settings, health and the harness registration.
//
// What the host passes in `HostContext.env` (the composition root fills it; the plugin reads no
// process.env), the same names as the Claude plugin:
//   POLVO_ISOLATION   "none" in development: runs are the current user, with their own
//                     `cursor-agent login` and real HOME
//   HOME, USER        that user's home and name; read only when POLVO_ISOLATION is "none"
//   POLVO_BUILD_PATH  directories of node, npm/pnpm and git (PATH syntax), put first on each run's PATH
//   PATH              where to find `cursor-agent` when the setting is a bare name; never given to runs
//   POLVO_CURSOR_BIN  default binary path, overridden by the plugin setting
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import {
  definePlugin,
  type Plugin,
  type PluginFacts,
  type PluginManifest,
  type SpaceContext,
} from "@polvo/kernel";
import { billingFromSettings, billingSettingsFields, buildHarnessEnv } from "@polvo/kernel/harness";

import { authEnv, type AuthLender, type CursorAuth } from "./auth.js";
import { createVersionWatch, type CursorCli } from "./cli.js";
import {
  createCursorCli,
  createCursorHarness,
  CURSOR_LIMITS,
  CURSOR_MODEL_HOSTS,
  cursorLimits,
  deepCheck,
  listLiveModels,
  readCliVersion,
  resolveBin,
} from "./harness.js";
import { APP_TOOLS, TOOLS_CHECK_KEY, TOOLS_LABELS, toolsCheck, toolsLock } from "./mcp-check.js";
import { createModelCache, type ModelCache } from "./model-cache.js";
import { CURSOR_DEFAULT_MODEL, CURSOR_MODELS } from "./models.js";
import {
  CONTINUE_CHATS,
  continueLock,
  createResumeChecks,
  effectiveResume,
  parseCheckRecord,
  RESUME_CHECK_KEY,
  resumeCheck,
  type ResumeCheckRecord,
} from "./resume-check.js";

export const CURSOR_PLUGIN_ID = "cursor";
const API_KEY_SLOT = "apiKey";

/** What the plugins page says about Cursor, also while it is off. */
export const CURSOR_FACTS: PluginFacts = {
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
    harnesses: [
      {
        id: "cursor",
        name: "Cursor",
        models: CURSOR_MODELS.map((m) => ({ id: m.id, name: m.name })),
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
  /** POLVO_ISOLATION=none: no OS boundary around runs. */
  development: boolean;
  devLogin: { home: string; user: string } | null;
  buildPath: string[];
  searchPath: string | undefined;
  defaultBin: string;
}

const splitList = (v: string | undefined, sep: string | RegExp): string[] =>
  (v ?? "")
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);

export function hostSettings(env: Readonly<Record<string, string | undefined>>): HostSettings {
  const dev = env.POLVO_ISOLATION === "none";
  return {
    development: dev,
    devLogin: dev && env.HOME && env.USER ? { home: env.HOME, user: env.USER } : null,
    buildPath: [...new Set(splitList(env.POLVO_BUILD_PATH, delimiter))],
    searchPath: env.PATH,
    defaultBin: env.POLVO_CURSOR_BIN || "cursor-agent",
  };
}

/** `make, cargo:build*` → Shell(...) bodies. Parentheses are refused: one rule per entry. */
export function splitCommands(v: unknown): string[] {
  return typeof v === "string"
    ? v
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter((s) => s && !/[()]/.test(s))
    : [];
}

/**
 * API key first; then the developer's own login; else nothing (the run reports not signed in).
 * The key is lent: `fn` runs inside `ctx.secrets.use`, so the store's leak guard checks what `fn`
 * returns, and the key is never handed back out of the callback.
 */
function authLender(ctx: SpaceContext, host: HostSettings): AuthLender {
  const fallback: CursorAuth = host.devLogin
    ? { kind: "login", ...host.devLogin }
    : { kind: "none" };
  return async (fn) => {
    if (await ctx.secrets.has(API_KEY_SLOT))
      return ctx.secrets.use(API_KEY_SLOT, (s) => {
        const value = "value" in s ? s.value : "password" in s ? s.password : "";
        return fn(value ? { kind: "apiKey", value } : fallback);
      });
    return fn(fallback);
  };
}

/** A probe env like a run's: built from nothing, HOME a throwaway directory unless logging in. */
async function withProbeEnv<T>(fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "polvo-cursor-home-"));
  try {
    return await fn(buildHarnessEnv({ home, tmpdir: home }));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/** Static: every setting and button the plugins page shows. */
const CURSOR_MANIFEST: PluginManifest = {
  id: CURSOR_PLUGIN_ID,
  name: "Cursor",
  version: "1.0.0",
  apiVersion: 1,
  icon: "cursor",
  uses: { services: [], secrets: [API_KEY_SLOT], hosts: CURSOR_MODEL_HOSTS },
  summary: "Runs agents on Cursor's agent CLI.",
  description: `Agents chat, edit files and run commands through the \`cursor-agent\` CLI on this machine. polvo hands each run its instructions and skills and reads back its text and tool calls. Runs never use \`--force\`: file edits inside the agent's folder are allowed, a short list of build commands is allowed, and anything else is refused. ${CURSOR_LIMITS} In development (no isolation) Cursor has no shell sandbox, so node, npm, npx and pnpm are not allowed there. Cursor reports no cost, so polvo estimates it at API list prices; that is not what a Cursor subscription bills. With billing set to Subscription, that estimate is shown as an API-equivalent figure and not counted as spend, and runs are stopped by turns and time instead.`,
  provides: ["harness", "ui"],
  // Off until the owner switches it on: the CLI is unverified against a signed-in run, and in
  // development it has no shell sandbox (see README, "Limits").
  defaultEnabled: false,
  settings: {
    fields: [
      {
        key: "binaryPath",
        kind: "text",
        label: "Cursor CLI binary",
        // No default: an empty setting falls back to POLVO_CURSOR_BIN, then "cursor-agent".
        help: "Path to `cursor-agent`, or its name if it is on the server's PATH. Empty: the server's default.",
        advanced: true,
      },
      {
        key: API_KEY_SLOT,
        kind: "secret",
        label: "Cursor API key",
        help: "Create one in the Cursor dashboard under API Keys. In development the account you signed in with (`cursor-agent login`) is used when this is empty.",
        credentialType: "api_key",
      },
      {
        key: "defaultModel",
        kind: "select",
        label: "Default model",
        help: `Used when an agent names no model. Empty: Cursor's own pick (${CURSOR_DEFAULT_MODEL}). Agents can name any model your Cursor account offers.`,
        options: CURSOR_MODELS.map((m) => ({ value: m.id, label: m.name })),
        advanced: true,
      },
      {
        key: "estimateFactor",
        kind: "number",
        label: "Estimate factor",
        help: "Cursor reports no cost. polvo estimates it from the text a run handles at API list prices, times this number.",
        default: 1,
        advanced: true,
      },
      ...billingSettingsFields(
        "Pay per use: the estimate counts against your budgets and a run stops at its budget. Subscription: your Cursor plan pays, so runs count $0 here and stop at the turn and time limits below. Paid tools still count.",
      ),
      {
        key: "extraAllowedCommands",
        kind: "text",
        label: "Extra allowed commands",
        help: "Commands agents may run without asking, separated by commas, for example `make` or `cargo:build*`.",
        advanced: true,
      },
      {
        key: CONTINUE_CHATS,
        kind: "toggle",
        label: "Continue chats (experimental)",
        help: "Each message continues the agent's Cursor chat instead of starting a new one. It can be switched on once Check continue has passed on the installed Cursor CLI version, and it switches off when a check fails or the CLI is updated.",
        default: false,
        advanced: true,
      },
      {
        key: APP_TOOLS,
        kind: "toggle",
        label: "Polvo's tools (experimental)",
        help: "Agents on Cursor can use polvo's tools: hand work to other agents, merge their work, run checks. It can be switched on once Check tools has passed on the installed Cursor CLI version, and it switches off when a check fails or the CLI is updated.",
        default: false,
        advanced: true,
      },
    ],
    actions: [
      { id: "testPrompt", label: "Send a test prompt" },
      { id: "checkResume", label: "Check continue" },
      { id: "checkTools", label: "Check tools" },
    ],
  },
};

/**
 * "Check continue" and "Check tools", each proving one setting. The last check of a space is in
 * the plugin's data, so it outlives a restart (see resume-check.ts). Read at every run: a check
 * that passes or fails counts from the next run.
 */
function createChecks(waitMs: number | undefined) {
  const checkContinue = {
    checks: createResumeChecks({ waitMs }),
    setting: CONTINUE_CHATS,
    key: RESUME_CHECK_KEY,
    run: resumeCheck,
  };
  const checkTools = {
    checks: createResumeChecks({ waitMs, labels: TOOLS_LABELS }),
    setting: APP_TOOLS,
    key: TOOLS_CHECK_KEY,
    run: toolsCheck,
  };
  return { checkContinue, checkTools };
}
type Check = ReturnType<typeof createChecks>["checkContinue"];

/** A space's last check of `c`, as the plugin trusts it; none while its last result was not kept. */
const checkOf = (c: Check, ctx: SpaceContext): ResumeCheckRecord | null =>
  c.checks.unkept(ctx.space.id) ? null : parseCheckRecord(ctx.data.get(c.key));

/**
 * When a check's setting is in effect. A self-update is noticed before the version counts (see
 * cli.ts): the version is unknown at once, so neither "Continue chats" nor "Polvo's tools" is in
 * effect on a changed binary (fail closed), and once `--version` reads another version the kernel
 * settles the locks, switching both off until each is checked on the new version.
 */
function createGates(o: {
  checks: ReturnType<typeof createChecks>;
  read: (ctx: SpaceContext) => ReturnType<typeof readCliVersion>;
  lookMs: number | undefined;
  freshMs: number | undefined;
}) {
  const watch = createVersionWatch<SpaceContext>({
    read: o.read,
    changed: (ctx, from, to) => {
      ctx.log.info({ from, to }, "the Cursor CLI changed since its version was last read");
      ctx.locksChanged();
    },
    lookMs: o.lookMs,
    freshMs: o.freshMs,
  });
  /** Whether `c`'s setting is in effect: on, with a passed check for this CLI version. */
  const enabledBy = (c: Check, ctx: SpaceContext, cli: CursorCli) => {
    const on = effectiveResume({
      setting: ctx.config[c.setting],
      check: checkOf(c, ctx),
      version: watch.versionOf(cli, ctx),
    });
    if (on) watch.refreshIfOld(cli, ctx);
    return on;
  };
  /** What the page shows locked, by setting key; read through the watch, so an update counts. */
  const locksOf = (ctx: SpaceContext, cli: CursorCli) => {
    const version = watch.versionOf(cli, ctx);
    return {
      [CONTINUE_CHATS]: continueLock(checkOf(o.checks.checkContinue, ctx), version),
      [APP_TOOLS]: toolsLock(checkOf(o.checks.checkTools, ctx), version),
    };
  };
  return { enabledBy, locksOf };
}

export function createCursorPlugin(
  o: { checkWaitMs?: number; binLookMs?: number; versionFreshMs?: number } = {},
): Plugin {
  let host: HostSettings = hostSettings({});

  const binOf = (ctx: SpaceContext) =>
    typeof ctx.config.binaryPath === "string" && ctx.config.binaryPath
      ? ctx.config.binaryPath
      : host.defaultBin;

  // One live model list per space. `enable` runs again on a settings save (a new scope), which
  // starts a fresh list; a health check marks it stale and lists again in the background.
  const modelCaches = new Map<string, ModelCache>();
  const newModelCache = (ctx: SpaceContext): ModelCache =>
    createModelCache({
      load: () =>
        listLiveModels({
          bin: binOf(ctx),
          searchPath: host.searchPath,
          buildPath: host.buildPath,
          lend: authLender(ctx, host),
        }),
    });

  // One CLI record per space: every probe (health, test prompt) writes the version it read, and the
  // registered harness reads it for the capabilities that depend on the CLI (`extraDirs`).
  const clis = new Map<string, CursorCli>();
  // The version a space's last scope knew, by binary: a settings save (a new scope) starts from it
  // instead of from nothing, so "Continue chats" does not read as unchecked until the next probe.
  const lastKnown = new Map<string, { bin: string; cli: CursorCli }>();
  const cliOf = (ctx: SpaceContext): CursorCli => {
    let cli = clis.get(ctx.space.id);
    if (!cli) clis.set(ctx.space.id, (cli = createCursorCli()));
    return cli;
  };

  const { checkContinue, checkTools } = createChecks(o.checkWaitMs);

  const { enabledBy, locksOf } = createGates({
    checks: { checkContinue, checkTools },
    read: (ctx) => readCliVersion({ bin: binOf(ctx), searchPath: host.searchPath }),
    lookMs: o.binLookMs,
    freshMs: o.versionFreshMs,
  });

  const harnessFor = (
    ctx: SpaceContext,
    modelCache: ModelCache = modelCaches.get(ctx.space.id) ?? newModelCache(ctx),
    cli: CursorCli = cliOf(ctx),
  ) =>
    createCursorHarness({
      modelCache,
      cli,
      // A getter: asked at every run, so a passing check or a new CLI version applies at once.
      features: {
        get resume() {
          return enabledBy(checkContinue, ctx, cli);
        },
        get tools() {
          // Same rule as resume (`effectiveTools`): the setting, a passed check, this CLI version.
          return enabledBy(checkTools, ctx, cli);
        },
      },
      bin: binOf(ctx),
      searchPath: host.searchPath,
      auth: authLender(ctx, host),
      extraShellAllow: splitCommands(ctx.config.extraAllowedCommands),
      development: host.development,
      defaultModel:
        typeof ctx.config.defaultModel === "string" && ctx.config.defaultModel
          ? ctx.config.defaultModel
          : null,
      buildPath: host.buildPath,
      billing: billingFromSettings(ctx.config, {
        ...(typeof ctx.config.estimateFactor === "number"
          ? { estimateFactor: ctx.config.estimateFactor }
          : {}),
      }),
      log: ctx.log,
    });

  return definePlugin({
    manifest: CURSOR_MANIFEST,
    facts: CURSOR_FACTS,
    load(h) {
      host = hostSettings(h.env);
    },
    enable(ctx) {
      const cache = newModelCache(ctx);
      modelCaches.set(ctx.space.id, cache);
      // `enable` runs again on a settings save (maybe a new binary): a fresh CLI record, with the
      // version the last scope knew when the binary is the same (and what that binary looked like,
      // so the watch still sees an update).
      const bin = binOf(ctx);
      const known = lastKnown.get(ctx.space.id);
      const cli = known?.bin === bin ? { ...known.cli } : createCursorCli();
      const seeded = cli.seen;
      clis.set(ctx.space.id, cli);
      ctx.onDispose(() => {
        if (modelCaches.get(ctx.space.id) === cache) modelCaches.delete(ctx.space.id);
        lastKnown.set(ctx.space.id, { bin, cli: { ...cli } });
        if (clis.get(ctx.space.id) === cli) clis.delete(ctx.space.id);
      });
      ctx.register.harness(harnessFor(ctx, cache, cli));
      // Read the version now, so the capabilities are right before the first health check. A
      // probe that ran meanwhile wins.
      void readCliVersion({ bin, searchPath: host.searchPath }).then((r) => {
        if (r && r.version !== null && cli.seen === seeded) Object.assign(cli, r);
      });
    },
    async health(ctx) {
      const harness = harnessFor(ctx);
      const health = await withProbeEnv((env) => harness.probe({ env }));
      // A sign-in or CLI update may change what the account offers.
      const cache = modelCaches.get(ctx.space.id);
      if (cache && health.status === "ok") {
        cache.invalidate();
        void cache.get();
      }
      return {
        status: health.status,
        message: health.message,
        detail: {
          ...(health.version ? { version: health.version } : {}),
          limits: cursorLimits(
            host.development,
            harness.capabilities.resume,
            harness.capabilities.tools,
          ),
        },
      };
    },
    // "Continue chats" only with a passed check for the installed CLI: the kernel refuses to switch
    // it on otherwise, and switches it off when a check fails or a probe reads another version.
    // The same for "Polvo's tools" and "Check tools".
    settingLocks: (ctx) => locksOf(ctx, cliOf(ctx)),
    async action(ctx, id) {
      if (id !== "testPrompt" && id !== "checkResume" && id !== "checkTools")
        return { ok: false, message: `Unknown action ${id}.` };
      const cli = cliOf(ctx);
      const harness = harnessFor(ctx, undefined, cli);
      const probe = () => withProbeEnv((env) => harness.probe({ env }));
      const bin = resolveBin(binOf(ctx), [host.searchPath]);
      // "Check continue" (two prompts) and "Check tools" (one prompt against stub MCP servers):
      // probed first, then run inside the loan; only passed and a message come back. The result
      // is kept with the version the probe read.
      if (id !== "testPrompt") {
        const c = id === "checkTools" ? checkTools : checkContinue;
        return c.checks.press({
          space: ctx.space.id,
          settingOn: ctx.config[c.setting] === true,
          probe: async () => {
            const health = await probe();
            return health.status === "ok"
              ? { ok: true, version: cli.version }
              : { ok: false, message: health.message };
          },
          run: () =>
            authLender(
              ctx,
              host,
            )((auth) => withProbeEnv((env) => c.run({ bin, env: { ...env, ...authEnv(auth) } }))),
          save: (record) => ctx.data.set(c.key, record),
        });
      }
      const health = await probe();
      if (health.status !== "ok") return { ok: false, message: health.message };
      // The test prompt runs inside the loan; only its ok/message comes back.
      return authLender(
        ctx,
        host,
      )((auth) => withProbeEnv((env) => deepCheck({ bin, env: { ...env, ...authEnv(auth) } })));
    },
  });
}

/** The plugin object `apps/api` hands the kernel. */
export const cursorPlugin = createCursorPlugin();
