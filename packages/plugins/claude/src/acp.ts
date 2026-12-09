// The Claude Code profile for the ACP transport (design §9): the pinned `claude-agent-acp` adapter
// (`node <entry>`), driving polvo's pinned CLI (`CLAUDE_CODE_EXECUTABLE`), never the CLI it
// bundles. The run's tools and rules are the `cli` transport's (`claudeRules`), handed over as
// `_meta.claudeCode.options` on every session/new, load and resume. A profile is data and pure
// functions: it never spawns and never reads the disk (the skills folder is written by
// `acp-harness.ts`, the homes and the launch by `@polvo/acp`).
//
// Read from the adapter's 0.112.0 source, not run here: `systemPrompt` is applied on load and
// resume too (the base resends it, byte-identical, so the cache holds), and with
// `CLAUDE_CODE_EXECUTABLE` set MCP servers go on the CLI's argv unless `mcpServersDelivery:
// "initialize"` (spike 2: verified).
//
// The model (probed 2026-11-30, adapter 0.112.0, CLI 2.1.332, no network): it is set once, by
// `session/set_config_option`, which the base checks; never as `options.model`. A session started
// without one lists `default, sonnet, fable, opus, haiku`, and setting `fable` or
// `claude-fable-5-2` echoes `fable` (so `modelValue` sends the alias, and `sameModel` takes either
// name). Started with `options.model: "claude-fable-5-2"`, it listed Fable under that id only,
// with `default` current, and setting either name made a network call ("model not changed" in the
// probe): the run failed with "did not accept the model". Sonnet, Opus and Haiku kept their aliases.

import { isRecord } from "@polvo/base";
import type { AcpAuth, AcpProfile, ToolCallView } from "@polvo/acp";
import { mcpToolName, type RunRequest } from "@polvo/kernel";

import { claudeBudgetUsd, claudeRules, computerRun, skillsPluginDirOf } from "./args.js";
import {
  authEnv,
  isApiKeyAuth,
  NOT_SIGNED_IN,
  proxyEnv,
  upstreamAuthOf,
  type ClaudeAuth,
} from "./auth.js";
import {
  CLAUDE_ADAPTER_ENV,
  CLAUDE_ATTACHMENTS_LINE,
  CLAUDE_CAPABILITIES,
  CLAUDE_HARNESS_ID,
  CLAUDE_MODEL_HOSTS,
  runPath,
} from "./harness.js";
import { CLAUDE_MODEL_ALIASES, CLAUDE_MODELS } from "./models.js";
import { claudeSettings, sandboxCacheEnv, type DevSandbox } from "./settings.js";
import { claudeStepKind } from "./step-kind.js";

/** `bins` keys: the adapter's entry (the recipe id), polvo's pinned CLI, and node. */
export const CLAUDE_ACP_BIN = "claude-acp";
export const CLAUDE_CLI_BIN = "claude";
export const NODE_BIN = "node";

/** claude-agent-acp 0.112.0's mode ids (spike 2). The same in `ask` and `auto`. */
export const CLAUDE_ACP_MODES = { read: "default", edit: "acceptEdits" } as const;
/** The adapter starts in `auto`; `bypassPermissions` is gone with `allowDangerouslySkipPermissions: false`. */
export const CLAUDE_ACP_FORBIDDEN_MODES = ["auto", "bypassPermissions"];

/**
 * Off: the claude.ai account connectors (Gmail, Drive, ...), attached by default with a
 * subscription login, and their `mcp-proxy.anthropic.com` egress (spike 3, O-12).
 */
export const CLAUDEAI_MCP_ENV = { ENABLE_CLAUDEAI_MCP_SERVERS: "false" } as const;

/**
 * The adapter's thinking display (`summarized` | `omitted`); off without it (spike 2). Thoughts
 * are not shown in v1 (the contract has no thinking event), but the summary costs nothing.
 */
export const THINKING_DISPLAY = "summarized";

/**
 * Where `acp-harness.ts` places a run's skills plugin, as on `cli` (`skillsPluginDirOf`): the
 * state folder's hashed folder, else the runDir; null without skills. Untrusted runs are on
 * `cli`; checked again anyway.
 */
export const acpSkillsDir = (req: RunRequest): string | null => skillsPluginDirOf(req);

/** Whether a run gets the skills plugin. */
export const acpHasSkills = (req: RunRequest): boolean => acpSkillsDir(req) !== null;

export interface ClaudeAcpProfileOptions {
  /** Development: the CLI's sandbox around shell commands (`claudeSettings`). */
  sandbox: DevSandbox | null;
  /** Directories of node, npm/pnpm and git, put first on the run's PATH. */
  buildPath: string[];
  /** The `extraAllowedTools` setting. */
  extraAllowedTools: string[];
}

/** Claude has no stored space login (its sign-in is a token secret): `space` is nothing. */
export const toClaudeAuth = (a: AcpAuth): ClaudeAuth =>
  a.kind === "secret" ? { kind: "token", value: a.value } : a.kind === "space" ? { kind: "none" } : a;

export const toAcpAuth = (a: ClaudeAuth): AcpAuth =>
  a.kind === "token" ? { kind: "secret", value: a.value } : a;

/** The model's alias when the adapter lists it under one (`claude-haiku-5-5` → `haiku`). */
export function claudeModelValue(model: string): string {
  const alias = Object.entries(CLAUDE_MODEL_ALIASES).find(([, id]) => id === model)?.[0];
  return alias ?? model;
}

/** The full id behind an alias (`fable` → `claude-fable-5-2`); anything else as it is. */
const claudeModelId = (model: string): string =>
  (Object.hasOwn(CLAUDE_MODEL_ALIASES, model) ? CLAUDE_MODEL_ALIASES[model] : undefined) ?? model;

/** Whether two `model` values name the same model: an alias and its full id, or equal values. */
export const claudeSameModel = (a: string, b: string): boolean => claudeModelId(a) === claudeModelId(b);

/** The CLI's tool name: `_meta.claudeCode.toolName`, else the request's `name`. */
function toolNameOf(call: ToolCallView): string | null {
  const own = call.meta?.claudeCode;
  const meta: Record<string, unknown> = isRecord(own) ? own : {};
  if (typeof meta.toolName === "string" && meta.toolName) return meta.toolName;
  return call.name ?? null;
}

const APP_PREFIX = mcpToolName("");

/** The polvo tool behind a call (`mcp__polvo__<tool>`), or null. */
export function claudeAppTool(call: ToolCallView): string | null {
  const name = toolNameOf(call);
  return name?.startsWith(APP_PREFIX) ? name.slice(APP_PREFIX.length) || null : null;
}

/**
 * `_meta.claudeCode.options` for a run (design §9). The same with `req.autonomy`: only the
 * bridge's answer changes, and bypass stays disabled (`autonomy: false` for the settings).
 */
export function claudeAcpOptions(req: RunRequest, o: ClaudeAcpProfileOptions): Record<string, unknown> {
  const plugin = acpSkillsDir(req);
  const rules = claudeRules({ req, skills: plugin !== null, extraAllowedTools: o.extraAllowedTools });
  // The SDK's budget counts this process only (spike 3, O-2): the cap alone, no prior cost.
  const budget = claudeBudgetUsd({ ...req, priorCostMicrousd: 0 });
  return {
    settingSources: [],
    allowDangerouslySkipPermissions: false,
    // Without it, a CLI named by CLAUDE_CODE_EXECUTABLE gets the MCP headers on argv (spike 2).
    mcpServersDelivery: "initialize",
    // With `CLAUDEAI_MCP_ENV`: no claude.ai account connectors (spike 3, O-12).
    strictMcpConfig: true,
    tools: rules.tools,
    allowedTools: rules.allow,
    disallowedTools: rules.deny,
    settings: claudeSettings({ ...req, autonomy: false }, o.sandbox),
    maxTurns: Math.max(1, Math.floor(req.limits.maxTurns)),
    ...(budget !== null ? { maxBudgetUsd: budget } : {}),
    // No `model`: hardening sets it through `set_config_option` and checks it (see the header).
    // O-13: an accepted option key (spike 3, read); the plugin folder itself not yet run.
    plugins: plugin ? [{ type: "local", path: plugin }] : [],
  };
}

/** `usage_update.cost.amount` in USD, or null. */
function costAmount(update: Record<string, unknown>): number | null {
  const cost = update.cost;
  if (!isRecord(cost) || typeof cost.amount !== "number" || !Number.isFinite(cost.amount)) return null;
  if (typeof cost.currency === "string" && cost.currency !== "USD") return null;
  return cost.amount;
}


/** The adapter env the run's own env does not set (`req.env` wins, as on `cli`). */
function adapterEnv(req: RunRequest): Record<string, string> {
  return Object.fromEntries(Object.entries(CLAUDE_ADAPTER_ENV).filter(([k]) => req.env[k] === undefined));
}

export function claudeAcpProfile(o: ClaudeAcpProfileOptions): AcpProfile {
  return {
    id: CLAUDE_HARNESS_ID,
    name: "Claude Code",
    modelHosts: [...CLAUDE_MODEL_HOSTS],
    // The adapter asks through the ACP bridge (`RunPermissions`), never the MCP `permission` tool.
    capabilities: { ...CLAUDE_CAPABILITIES, permissionPrompt: false, hostPrompts: true },
    models: CLAUDE_MODELS,
    probeBin: CLAUDE_ACP_BIN,
    launch: ({ req, bins }) => {
      // A computer run's PATH is the engine's, unchanged: the agent's shims first (design 3.3).
      const path = computerRun(req) ? req.env.PATH : runPath(o.buildPath, req.env.PATH);
      return {
        argv: [bins[NODE_BIN] ?? NODE_BIN, bins[CLAUDE_ACP_BIN] ?? CLAUDE_ACP_BIN],
        env: {
          ...adapterEnv(req),
          ...(o.sandbox ? sandboxCacheEnv(req) : {}),
          ...(path !== undefined && path !== req.env.PATH ? { PATH: path } : {}),
          // polvo's pinned CLI, never the one the adapter bundles (design §6.2).
          CLAUDE_CODE_EXECUTABLE: bins[CLAUDE_CLI_BIN] ?? CLAUDE_CLI_BIN,
          CLAUDE_CODE_THINKING_DISPLAY: THINKING_DISPLAY,
          ...CLAUDEAI_MCP_ENV,
        },
      };
    },
    // HOME stays `req.home`, as on `cli`.
    homes: () => ({ env: {}, args: [], make: [], perRun: [] }),
    // A computer run: the adapter and polvo's CLI from the harness root (as `computerBin` on
    // `cli`), node from the host's build path, and the engine's env unchanged (the launch keeps
    // PATH, HOME stays). Its rules are `claudeRules`'s for the run; the host answers allow_once
    // for a gate-approved one, never a bypass.
    computer: { hostBins: [NODE_BIN] },
    modes: { ...CLAUDE_ACP_MODES },
    forbiddenModes: [...CLAUDE_ACP_FORBIDDEN_MODES],
    modelOptions: () => [],
    modelValue: claudeModelValue,
    sameModel: claudeSameModel,
    sessionMeta: ({ req }) => ({ claudeCode: { options: claudeAcpOptions(req, o) } }),
    persona: "std",
    attachmentsLine: CLAUDE_ATTACHMENTS_LINE,
    mcpServer: (mcp) => ({
      type: "http",
      name: mcp.name,
      url: mcp.url,
      headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
    }),
    appTool: claudeAppTool,
    // The CLI's own tool names, so "always allow" rules made on `cli` keep matching; its inputs
    // already use the canonical keys (`command`, `file_path`, `url`, `query`, `description`).
    describe: (call) => ({ toolName: toolNameOf(call) ?? (call.kind || "tool"), input: call.rawInput ?? {} }),
    // A row's kind by the CLI's tool name, as on `cli`; with no name, the ACP kind's.
    stepKind: (call) => {
      const name = toolNameOf(call);
      return name ? claudeStepKind(name) : null;
    },
    // Cumulative per process, from zero after a resume in a new one (spike 3, O-2): with one
    // process per run, the last value is the run's own cost; the engine adds it to the prior.
    cost: (update) => costAmount(update),
    // `.claude/**` edits are denied by rule; `.mcp.json` is inert with `settingSources: []`.
    controlFiles: [],
    // NotebookEdit's new cell text (#446): `source` reads as a path to the bridge's key rules.
    textKeys: ["new_source"],
    auth: {
      env: (a) => authEnv(toClaudeAuth(a)),
      metered: (a) => isApiKeyAuth(toClaudeAuth(a)),
      notSignedIn: NOT_SIGNED_IN,
    },
    proxyEnv,
    upstreamAuth: (a) => upstreamAuthOf(toClaudeAuth(a)),
  };
}
