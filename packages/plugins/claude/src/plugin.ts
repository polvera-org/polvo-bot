// The Claude Code plugin: manifest, settings, health and the harness registration.
//
// What the host passes in `HostContext.env` (the composition root fills it; the plugin reads no
// process.env):
//   POLVO_ISOLATION        "none" in development: runs are the current user, with their own
//                          Claude Code login, their real HOME, the CLI's sandbox around every
//                          shell command, and prompts sent to polvo's permission tool
//   HOME, USER             that user's home and name; read only when POLVO_ISOLATION is "none"
//   POLVO_PERMISSION_TOOL  "unavailable" when the host cannot serve `permission`: prompts are then
//                          refused, also in development
//   POLVO_BUILD_PATH       directories of node, npm/pnpm and git (PATH syntax), put first on each
//                          run's PATH and readable inside the sandbox
//   POLVO_SANDBOX_DOMAINS  comma-separated hosts shell commands may reach when a run has network
//   PATH                   where to find `claude` when the setting is a bare name; never given to runs
//   POLVO_CLAUDE_BIN       default binary path, overridden by the plugin setting
//   POLVO_CLAUDE_ACP_BIN   the ACP adapter's entry (`dist/index.js`), for the `acp` transport
//   POLVO_CLAUDE_ACP_CLI_BIN  the CLI the adapter drives (its own pin, `CLAUDE_ACP_CLI_PIN`); unset:
//                          the `cli` transport's binary, as in development
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { approvalsFromSettings, approvalsSettingsField } from "@polvo/acp";
import {
  definePlugin,
  type Harness,
  type Plugin,
  type PluginFacts,
  type SpaceContext,
} from "@polvo/kernel";
import {
  billingFromSettings,
  billingSettingsFields,
  buildHarnessEnv,
  RunPermissions,
} from "@polvo/kernel/harness";

import { CLAUDE_ACP_BIN, CLAUDE_CLI_BIN, NODE_BIN } from "./acp.js";
import { createClaudeAcpHarness, type ClaudeTransport } from "./acp-harness.js";

import { authEnv, isApiKeyAuth, NOT_SIGNED_IN, type AuthLender, type ClaudeAuth } from "./auth.js";
import {
  CLAUDE_MODEL_HOSTS,
  createClaudeHarness,
  deepCheck,
  resolveBin,
  type ClaudeCredential,
} from "./harness.js";
import { CLAUDE_MODELS } from "./models.js";
import type { DevSandbox } from "./settings.js";

export const CLAUDE_PLUGIN_ID = "claude";
/** The secret field a pasted token, or one from signing in on the page, is stored in. */
export const CLAUDE_TOKEN_SLOT = "token";
const TOKEN_SLOT = CLAUDE_TOKEN_SLOT;

/** What the plugins page says about Claude Code, also while it is off. */
export const CLAUDE_FACTS: PluginFacts = {
  abilities: [
    "Think, write and answer using Claude.",
    "Read and change the files in the folders you give them.",
    "Run a short list of safe build commands, and ask you before anything else.",
    "Use the skills and tools you give them.",
  ],
  needs: [
    "Claude Code installed on this machine.",
    "A Claude sign-in: signed in on this machine, signed in from this page, or a token pasted below.",
  ],
  contributes: () => ({
    harnesses: [
      {
        id: "claude",
        name: "Claude Code",
        models: CLAUDE_MODELS.map((m) => ({ id: m.id, name: m.name })),
        reportsCost: true,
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
  /** Development (isolation `none`), with HOME known: shell commands run in the CLI's sandbox. */
  sandbox: DevSandbox | null;
  /** Prompts go to `mcp__polvo__permission` unless the setting says so: on in development. */
  permissionToolDefault: boolean;
  buildPath: string[];
  searchPath: string | undefined;
  defaultBin: string;
  /** The ACP adapter's entry; null: not installed (an `acp` run is then refused). */
  acpBin: string | null;
  /** The CLI the adapter drives (`CLAUDE_ACP_CLI_PIN`); null: the `cli` transport's binary. */
  acpCliBin: string | null;
}

const splitList = (v: string | undefined, sep: string | RegExp): string[] =>
  (v ?? "")
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);

export function hostSettings(env: Readonly<Record<string, string | undefined>>): HostSettings {
  const dev = env.POLVO_ISOLATION === "none";
  const devLogin = dev && env.HOME && env.USER ? { home: env.HOME, user: env.USER } : null;
  const buildPath = [...new Set(splitList(env.POLVO_BUILD_PATH, delimiter))];
  const domains = splitList(env.POLVO_SANDBOX_DOMAINS, ",");
  const sandbox =
    dev && env.HOME
      ? {
          home: env.HOME,
          buildPath,
          ...(domains.length ? { allowedDomains: domains } : {}),
        }
      : null;
  return {
    devLogin,
    sandbox,
    permissionToolDefault: dev && env.POLVO_PERMISSION_TOOL !== "unavailable",
    buildPath,
    searchPath: env.PATH,
    defaultBin: env.POLVO_CLAUDE_BIN || "claude",
    acpBin: env.POLVO_CLAUDE_ACP_BIN || null,
    acpCliBin: env.POLVO_CLAUDE_ACP_CLI_BIN || null,
  };
}

/** The `transport` setting: `cli` unless it says `acp`. */
export const transportFromSettings = (config: Readonly<Record<string, unknown>>): ClaudeTransport =>
  config.transport === "acp" ? "acp" : "cli";

/** What the `approvals` setting means for Claude (design §4.4). */
const APPROVALS_HELP =
  "Used with the ACP transport. Ask: you approve each command or change the allow rules do not cover. Auto: an edit run that passes polvo's checks for working without asking (its own run user, the model proxy, the container) is approved by polvo itself and each approval is noted on the run; anything else still asks. The deny rules hold in both.";

const splitRules = (v: unknown): string[] =>
  typeof v === "string"
    ? v
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

/**
 * Token secret first; then the developer's own login; else nothing (the run reports not signed
 * in). The token is lent: `fn` runs inside `ctx.secrets.use`, so the store's leak guard checks
 * what `fn` returns, and the token is never handed back out of the callback.
 */
function authLender(ctx: SpaceContext, host: HostSettings): AuthLender {
  const fallback: ClaudeAuth = host.devLogin
    ? { kind: "login", ...host.devLogin }
    : { kind: "none" };
  return async (fn) => {
    if (await ctx.secrets.has(TOKEN_SLOT))
      return ctx.secrets.use(TOKEN_SLOT, (s) => {
        const value = "value" in s ? s.value : "password" in s ? s.password : "";
        return fn(value ? { kind: "token", value } : fallback);
      });
    return fn(fallback);
  };
}

/** The `binaryPath` setting, else the host's default. */
const configuredBin = (ctx: SpaceContext, host: HostSettings) =>
  typeof ctx.config.binaryPath === "string" && ctx.config.binaryPath
    ? ctx.config.binaryPath
    : host.defaultBin;

/**
 * The `acp` transport's pinned artifacts, from the host only (never a run's PATH): the adapter,
 * the CLI it drives (its own pin, never the `cli` transport's, when the host installed it), and
 * the first `node` on the build path. A missing one refuses the run.
 */
const acpBins = (ctx: SpaceContext, host: HostSettings): Record<string, string> => ({
  [CLAUDE_ACP_BIN]: host.acpBin ?? "claude-agent-acp",
  [CLAUDE_CLI_BIN]: host.acpCliBin ?? resolveBin(configuredBin(ctx, host), [host.searchPath]),
  [NODE_BIN]: resolveBin("node", [host.buildPath.join(delimiter), host.searchPath]),
});

export function createClaudePlugin(): Plugin {
  let host: HostSettings = hostSettings({});

  // One record per space of whether the stored sign-in is an API key (which forces metered
  // billing). Read when the plugin is enabled and at each health check. Saving a key on the
  // plugin's page runs a health check right after the save while the plugin is on
  // (apps/api/src/routes/plugins.ts, `checkNow`). A run that starts in between, with the key
  // already swapped, is caught by the harness: its proxy grant and its start refuse an uncapped
  // run on an API key (`withUpstreamAuth`, `uncappedOnApiKey`).
  const credentials = new Map<string, ClaudeCredential>();
  const credentialOf = (ctx: SpaceContext): ClaudeCredential => {
    let c = credentials.get(ctx.space.id);
    if (!c) credentials.set(ctx.space.id, (c = { apiKey: null }));
    return c;
  };
  /** Only a yes or no comes out of the loan; unknown (null) when the sign-in cannot be read. */
  const readCredential = async (ctx: SpaceContext): Promise<void> => {
    const c = credentialOf(ctx);
    try {
      c.apiKey = await authLender(ctx, host)((auth) => Promise.resolve(isApiKeyAuth(auth)));
    } catch (err) {
      ctx.log.warn({ err }, "claude: the sign-in could not be read; its kind stays unknown");
      c.apiKey = null;
    }
  };

  const cliHarnessFor = (ctx: SpaceContext, auth: AuthLender, extraAllowedTools: string[]) =>
    createClaudeHarness({
      bin: configuredBin(ctx, host),
      searchPath: host.searchPath,
      auth,
      // The setting can turn it on; the host's default turns it on in development.
      permissionTool: ctx.config.permissionTool === true || host.permissionToolDefault,
      extraAllowedTools,
      buildPath: host.buildPath,
      sandbox: host.sandbox,
      billing: billingFromSettings(ctx.config),
      credential: credentialOf(ctx),
      log: ctx.log,
    });

  const harnessFor = (ctx: SpaceContext): Harness => {
    const credential = credentialOf(ctx);
    const auth = authLender(ctx, host);
    const extraAllowedTools = splitRules(ctx.config.extraAllowedTools);
    const cli = cliHarnessFor(ctx, auth, extraAllowedTools);
    if (transportFromSettings(ctx.config) !== "acp") return cli;
    return createClaudeAcpHarness({
      cli,
      credential,
      auth,
      bins: acpBins(ctx, host),
      approvals: approvalsFromSettings(ctx.config),
      permissions: ctx.services.maybe(RunPermissions),
      space: ctx.space,
      log: ctx.log,
      profile: { sandbox: host.sandbox, buildPath: host.buildPath, extraAllowedTools },
    });
  };

  /** A probe env like a run's: built from nothing, HOME a throwaway directory unless logging in. */
  async function withProbeEnv<T>(fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
    const home = await mkdtemp(join(tmpdir(), "polvo-claude-probe-"));
    try {
      return await fn(buildHarnessEnv({ home, tmpdir: home }));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }

  return definePlugin({
    manifest: {
      id: CLAUDE_PLUGIN_ID,
      name: "Claude Code",
      version: "1.0.0",
      apiVersion: 1,
      icon: "terminal-window",
      // `run-permissions`: the `acp` transport asks the owner through it (design §4.1).
      uses: { services: [RunPermissions.id], secrets: [TOKEN_SLOT], hosts: CLAUDE_MODEL_HOSTS },
      summary: "Runs agents on Claude Code, Anthropic's coding agent CLI.",
      description:
        "Agents chat, edit files and run commands through the `claude` CLI on this machine. polvo hands each run its instructions, skills and the app's tools, and reads back text, tool calls, cost and context use. Runs never bypass permissions: file edits in the agent's folder are accepted, a short list of build commands is allowed, and anything else is refused.",
      provides: ["harness", "ui"],
      defaultEnabled: true,
      settings: {
        fields: [
          {
            key: "binaryPath",
            kind: "text",
            label: "Claude Code binary",
            // No default: an empty setting falls back to POLVO_CLAUDE_BIN, then "claude".
            help: "Path to `claude`, or its name if it is on the server's PATH. Empty: the server's default.",
          },
          {
            key: TOKEN_SLOT,
            kind: "secret",
            label: "Claude Code token",
            help: "A token from `claude setup-token`, run on any computer with Claude Code, or an Anthropic API key. Signing in with your Claude account on this page fills it for you where the page offers that. In development the account you are signed in with is used when this is empty.",
            credentialType: "token",
          },
          {
            key: "extraAllowedTools",
            kind: "text",
            label: "Extra allowed commands",
            help: "Claude Code permission rules agents may use without asking, separated by commas, for example `Bash(make:*)`.",
          },
          {
            key: "permissionTool",
            kind: "toggle",
            label: "Ask polvo about other commands",
            help: "Instead of refusing a command that is not allowed, Claude Code asks polvo's `permission` tool. Always on in development.",
            default: false,
          },
          {
            key: "transport",
            kind: "select",
            label: "Transport",
            help: "How polvo talks to Claude Code. CLI: one `claude -p` per run, as before. ACP: the pinned Claude Code ACP adapter driving the same CLI, with every permission request answered by polvo (cards in Ask, see Approvals). Untrusted and fork runs always use the CLI.",
            options: [
              { value: "cli", label: "CLI" },
              { value: "acp", label: "ACP" },
            ],
            default: "cli",
          },
          approvalsSettingsField(APPROVALS_HELP),
          ...billingSettingsFields(
            "Pay per use: the cost Claude Code reports counts against your budgets and a run stops at its budget. Subscription: your Claude plan pays (a `claude setup-token` token, or your own sign-in in development), so runs count $0 here and stop at the turn and time limits below. Paid tools still count. An Anthropic API key is always pay per use.",
          ),
        ],
        actions: [{ id: "testPrompt", label: "Send a test prompt" }],
      },
    },
    facts: CLAUDE_FACTS,
    load(h) {
      host = hostSettings(h.env);
    },
    async enable(ctx) {
      await readCredential(ctx);
      ctx.register.harness(harnessFor(ctx));
    },
    async health(ctx) {
      await readCredential(ctx);
      const harness = harnessFor(ctx);
      const health = await withProbeEnv((env) => harness.probe({ env }));
      return {
        status: health.status,
        message: health.message,
        ...(health.version ? { detail: { version: health.version } } : {}),
      };
    },
    async action(ctx, id) {
      if (id !== "testPrompt") return { ok: false, message: `Unknown action ${id}.` };
      const bin = resolveBin(configuredBin(ctx, host), [host.searchPath]);
      // The test prompt runs inside the loan; only its ok/message comes back.
      return authLender(
        ctx,
        host,
      )((auth) =>
        auth.kind === "none"
          ? Promise.resolve({ ok: false, message: NOT_SIGNED_IN })
          : withProbeEnv((env) => deepCheck({ bin, env: { ...env, ...authEnv(auth) } })),
      );
    },
  });
}

/** The plugin object `apps/api` hands the kernel. */
export const claudePlugin = createClaudePlugin();
