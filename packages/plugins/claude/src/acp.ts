// The Claude Code profile for the ACP transport (design §9): the pinned `claude-agent-acp` adapter
// (`node <entry>`), driving polvo's pinned CLI (`CLAUDE_CODE_EXECUTABLE`), never the CLI it
// bundles. The run's tools and rules are the `cli` transport's (`claudeRules`), handed over as
// `_meta.claudeCode.options` on every session/new, load and resume. A profile is data and pure
// functions: it never spawns and never reads the disk (the skills folder is written by
// `acp-harness.ts`, the homes and the launch by `@polvo/acp`).
//
// Read from the adapter's 0.112.0 source, not run here: `systemPrompt` is applied on load and
// resume too (the base resends it, byte-identical, so the cache holds), the current models are listed under their aliases and the
// alias is what `set_config_option` echoes (so `modelValue`), and with `CLAUDE_CODE_EXECUTABLE` set
// MCP servers go on the CLI's argv unless `mcpServersDelivery: "initialize"` (spike 2: verified).
import { join } from "node:path";

import { isRecord } from "@polvo/base";
import type { AcpAuth, AcpProfile, ToolCallView } from "@polvo/acp";
import { mcpToolName, type RunRequest } from "@polvo/kernel";

import { claudeBudgetUsd, claudeRules } from "./args.js";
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

/** `bins` keys: the adapter's entry (the recipe id), polvo's pinned CLI, and node. */
export const CLAUDE_ACP_BIN = "claude-acp";
export const CLAUDE_CLI_BIN = "claude";
export const NODE_BIN = "node";

/** claude-agent-acp 0.112.0's mode ids (spike 2). The same in `ask` and `auto`. */
export const CLAUDE_ACP_MODES = { read: "default", edit: "acceptEdits" } as const;
/** The adapter starts in `auto`; `bypassPermissions` is gone with `allowDangerouslySkipPermissions: false`. */
export const CLAUDE_ACP_FORBIDDEN_MODES = ["auto", "bypassPermissions"];

/**
 * The adapter's thinking display (`summarized` | `omitted`); off without it (spike 2). Thoughts
 * are not shown in v1 (the contract has no thinking event), but the summary costs nothing.
 */
export const THINKING_DISPLAY = "summarized";

/** Where `acp-harness.ts` writes a run's skills plugin: in the run's folder, as on `cli`. */
export const acpSkillsDir = (req: Pick<RunRequest, "runDir">): string =>
  join(req.runDir, "claude-plugin");

/** Whether a run gets the skills plugin. Untrusted runs are on `cli`; checked again anyway. */
export const acpHasSkills = (req: RunRequest): boolean =>
  req.skills.length > 0 && req.purpose !== "summary" && req.profile !== "untrusted";

export interface ClaudeAcpProfileOptions {
  /** Development: the CLI's sandbox around shell commands (`claudeSettings`). */
  sandbox: DevSandbox | null;
  /** Directories of node, npm/pnpm and git, put first on the run's PATH. */
  buildPath: string[];
  /** The `extraAllowedTools` setting. */
  extraAllowedTools: string[];
}

export const toClaudeAuth = (a: AcpAuth): ClaudeAuth =>
  a.kind === "secret" ? { kind: "token", value: a.value } : a;

export const toAcpAuth = (a: ClaudeAuth): AcpAuth =>
  a.kind === "token" ? { kind: "secret", value: a.value } : a;

/** The model's alias when the adapter lists it under one (`claude-haiku-5-5` → `haiku`). */
export function claudeModelValue(model: string): string {
  const alias = Object.entries(CLAUDE_MODEL_ALIASES).find(([, id]) => id === model)?.[0];
  return alias ?? model;
}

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
  const skills = acpHasSkills(req);
  const rules = claudeRules({ req, skills, extraAllowedTools: o.extraAllowedTools });
  const budget = claudeBudgetUsd(req);
  return {
    settingSources: [],
    allowDangerouslySkipPermissions: false,
    // Without it, a CLI named by CLAUDE_CODE_EXECUTABLE gets the MCP headers on argv (spike 2).
    mcpServersDelivery: "initialize",
    // O-12: the claude.ai account connectors are still attached with this (spike 2); untrusted
    // runs stay on `cli` until the option that turns them off is known.
    strictMcpConfig: true,
    tools: rules.tools,
    allowedTools: rules.allow,
    disallowedTools: rules.deny,
    settings: claudeSettings({ ...req, autonomy: false }, o.sandbox),
    maxTurns: Math.max(1, Math.floor(req.limits.maxTurns)),
    ...(budget !== null ? { maxBudgetUsd: budget } : {}),
    ...(req.model ? { model: req.model } : {}),
    // O-13: the SDK's `plugins` option, not yet run with the adapter.
    plugins: skills ? [{ type: "local", path: acpSkillsDir(req) }] : [],
  };
}

/** `usage_update.cost.amount` in USD, or null. */
function costAmount(update: Record<string, unknown>): number | null {
  const cost = update.cost;
  if (!isRecord(cost) || typeof cost.amount !== "number" || !Number.isFinite(cost.amount)) return null;
  if (typeof cost.currency === "string" && cost.currency !== "USD") return null;
  return cost.amount;
}

/**
 * The run's cost from `usage_update.cost` (design §3.5). O-2 is open: spike 2 saw it grow across
 * the processes of one session, spike 1 saw it restart. So when the first value a run sees is at
 * least the conversation's prior cost it is read as per session (the prior cost is taken off),
 * otherwise as per process. This is the only place to change once O-2 is settled.
 */
function createCostReader(): (update: Record<string, unknown>, req: RunRequest) => number | null {
  const first = new WeakMap<RunRequest, number>();
  return (update, req) => {
    const amount = costAmount(update);
    if (amount === null) return null;
    if (!first.has(req)) first.set(req, amount);
    const prior = Math.max(0, req.priorCostMicrousd) / 1e6;
    return first.get(req)! >= prior ? Math.max(0, amount - prior) : amount;
  };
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
    capabilities: { ...CLAUDE_CAPABILITIES, permissionPrompt: true },
    models: CLAUDE_MODELS,
    probeBin: CLAUDE_ACP_BIN,
    launch: ({ req, bins }) => {
      const path = runPath(o.buildPath, req.env.PATH);
      return {
        argv: [bins[NODE_BIN] ?? NODE_BIN, bins[CLAUDE_ACP_BIN] ?? CLAUDE_ACP_BIN],
        env: {
          ...adapterEnv(req),
          ...(o.sandbox ? sandboxCacheEnv(req) : {}),
          ...(path !== undefined && path !== req.env.PATH ? { PATH: path } : {}),
          // polvo's pinned CLI, never the one the adapter bundles (design §6.2).
          CLAUDE_CODE_EXECUTABLE: bins[CLAUDE_CLI_BIN] ?? CLAUDE_CLI_BIN,
          CLAUDE_CODE_THINKING_DISPLAY: THINKING_DISPLAY,
        },
      };
    },
    // HOME stays `req.home`, as on `cli`.
    homes: () => ({ env: {}, args: [], make: [], perRun: [] }),
    modes: { ...CLAUDE_ACP_MODES },
    forbiddenModes: [...CLAUDE_ACP_FORBIDDEN_MODES],
    modelOptions: () => [],
    modelValue: claudeModelValue,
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
    cost: createCostReader(),
    // `.claude/**` edits are denied by rule; `.mcp.json` is inert with `settingSources: []`.
    controlFiles: [],
    auth: {
      env: (a) => authEnv(toClaudeAuth(a)),
      metered: (a) => isApiKeyAuth(toClaudeAuth(a)),
      notSignedIn: NOT_SIGNED_IN,
    },
    proxyEnv,
    upstreamAuth: (a) => upstreamAuthOf(toClaudeAuth(a)),
  };
}
