// The crabagent profile: Sandcrab's own coding agent, one native binary launched as
// `crabagent --template <template> acp`, speaking ACP v1 on stdio. A profile is data and pure
// functions: it never spawns and never reads the disk.
//
// What sets it apart from every other harness: the agent's process runs none of the run's work.
// Each session gets a Sandcrab sandbox the agent creates itself, with the session's folders mounted
// at their own paths, and every file and command tool runs there. So:
// - `placement: "host"`: the process starts on the host as the space's run user even when harness
//   runs are sandboxed (`POLVO_ISOLATION=sandcrab`); it isolates its own tools. The model key and
//   polvo's MCP token stay in that process: crabagent passes a sandbox only what `--env` names,
//   and this profile never passes `--env`.
// - `sessionDirs`: the memory folders and the git mirrors are session folders too, or the links in
//   the checkout (`.polvo/memory/...`) and `git` would point at paths the sandbox does not have.
//   The mirrors are read-only (`_meta.sandcrab.readOnlyDirectories`).
// - Modes: `ask` for both run kinds. Every call that can change something is a request polvo
//   answers; `auto` is never current.
//
// Everything reaches the agent through the environment (no `.env` file is read in ACP mode, no
// secret on argv):
//   CRABAGENT_PROVIDER, CRABAGENT_BASE_URL, CRABAGENT_MODEL     the model provider
//   <the provider's key variable>                               the key (or the model proxy's token)
//   SANDCRAB_BACKEND                                            docker | libkrun, never a default
//   SANDCRAB_HOME, SANDCRAB_CRABD                               optional, from the plugin settings
// and one path on argv, `--templates-dir <dir>`, when the setting names one.
//   CRABAGENT_SESSIONS_DIR                                      the session journals (resume)
//   CRABAGENT_ACP_MODE, CRABAGENT_PERMISSION_TIMEOUT_SECS       ask; how long a request may wait
//   CRABAGENT_MCP_CALL_TIMEOUT_SECS                             longer than polvo holds a tool call
//   CRABAGENT_ALLOWED_ROOTS                                     the session's folders, nothing else
//   CRABAGENT_CONTEXT_WINDOW                                    optional, from the plugin settings
import { isAbsolute, join } from "node:path";

import { isRecord } from "@polvo/base";
import { AcpError, type AcpAuth, type AcpFailure, type AcpHomes, type AcpProfile, type LaunchInput, type ToolCallView } from "@polvo/acp";
import type { HarnessCapabilities, HarnessModel, RunRequest, UpstreamAuth } from "@polvo/kernel";

import { CRABAGENT_PROVIDER_MODELS, type CrabagentProvider } from "./models.js";

export const CRABAGENT_HARNESS_ID = "crabagent";
/** The `bins` key of the binary, and the recipe id (`POLVO_CRABAGENT_BIN`). */
export const CRABAGENT_BIN = "crabagent";

/** Both run kinds use `ask`: polvo's read/edit is enforced by the host's answers. */
export const CRABAGENT_MODES = { read: "ask", edit: "ask" } as const;
/** `auto` runs every call without asking. */
export const CRABAGENT_FORBIDDEN_MODES = ["auto"];

export const CRABAGENT_BACKENDS = ["docker", "libkrun"] as const;
export type CrabagentBackend = (typeof CRABAGENT_BACKENDS)[number];

export const CRABAGENT_DEFAULT_TEMPLATE = "ts-dev";

/** The variable each provider's key is read from (crabagent's defaults; `CRABAGENT_API_KEY_ENV` stays unset). */
export const CRABAGENT_KEY_ENV: Record<CrabagentProvider, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  opencode: "OPENCODE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  "openai-compatible": "OPENAI_API_KEY",
  openai: "OPENAI_API_KEY",
};

/** The model hosts of the providers with a fixed address. */
export const CRABAGENT_PROVIDER_HOSTS: Record<CrabagentProvider, string[]> = {
  anthropic: ["api.anthropic.com"],
  opencode: ["opencode.ai"],
  openrouter: ["openrouter.ai"],
  "openai-compatible": [],
  openai: ["api.openai.com"],
};

export const ANTHROPIC_API_BASE = "https://api.anthropic.com";
/** The one route crabagent's Anthropic client calls. */
export const CRABAGENT_PROXY_ROUTES = ["POST /v1/messages"];

/**
 * How long crabagent waits for an answer to a permission request before it counts as refused. An
 * owner may answer a card hours later; polvo's own run limits end a run long before this does.
 */
export const CRABAGENT_PERMISSION_TIMEOUT_SECS = 24 * 60 * 60;

/**
 * How long the process may stay after the result before its group is killed: on stdin's end
 * crabagent destroys the session's sandbox, and it is gone at the latest 8 s after (its own
 * bound, in every state). Half a second more, so a process that keeps its word is never killed.
 * Measured with a Docker container (README, "Checked against"): 1.1 to 1.9 s.
 */
export const CRABAGENT_SETTLE_MS = 8500;

/**
 * How long polvo holds one call of its own tool (an approval the owner has not answered) before
 * it answers "pending" and the agent asks again with `wait`.
 */
export const CRABAGENT_TOOL_CALL_HOLD_MS = 180_000;
/**
 * `CRABAGENT_MCP_CALL_TIMEOUT_SECS`: how long crabagent waits for one MCP call (its default is
 * 120). The longer of the two, by a minute: polvo always answers by the hold above, so the agent
 * never gives up (`mcp_timeout`) on a call polvo is still holding for the owner.
 */
export const CRABAGENT_MCP_CALL_TIMEOUT_SECS = CRABAGENT_TOOL_CALL_HOLD_MS / 1000 + 60;

export const NOT_SIGNED_IN =
  "crabagent has no API key. Paste the key of the chosen provider on the crabagent plugin page.";

export const NO_BACKEND =
  "crabagent has no Sandcrab backend. Choose docker or libkrun on the crabagent plugin page; polvo never picks one.";
export const NO_MODEL =
  "crabagent has no model for this provider. Give the agent a model, or list models on the crabagent plugin page.";
export const NO_BASE_URL =
  "crabagent has no base URL. An OpenAI-compatible provider needs one (ending in /v1) on the crabagent plugin page.";

export interface CrabagentProfileOptions {
  provider: CrabagentProvider;
  /** For `openai-compatible` (required) and the presets (another address of the same API). Never for `anthropic`. */
  baseUrl: string | null;
  /** Null: no backend chosen, and every run is refused. */
  backend: CrabagentBackend | null;
  template: string;
  models: HarnessModel[];
  /** `SANDCRAB_HOME`: where the template pins live. Null: crabagent's default under the run's HOME. */
  sandcrabHome: string | null;
  /** `SANDCRAB_CRABD`. Null: crabagent's own lookup. */
  crabd: string | null;
  /**
   * `--templates-dir`: the folder holding the template (`<dir>/<template>/sandcrab.toml`). Null:
   * crabagent looks in `./templates` of the run's workdir, then `<SANDCRAB_HOME>/templates`.
   */
  templatesDir: string | null;
  /**
   * `CRABAGENT_CONTEXT_WINDOW`: the model's context window in tokens. Null: crabagent's own
   * figure (per model family, else 128000).
   */
  contextWindow?: number | null;
}

export function capabilitiesOf(provider: CrabagentProvider): HarnessCapabilities {
  return {
    resume: true,
    tools: true,
    // crabagent prices Anthropic's models only (`usage_update.cost`); any other has no cost, and
    // the engine estimates.
    cost: provider === "anthropic" ? "exact" : "none",
    usage: true,
    textDeltas: true,
    images: false,
    hardBudget: false,
    toolCallHoldMs: CRABAGENT_TOOL_CALL_HOLD_MS,
    contextUsage: true,
    // crabagent compacts its own conversation (at 80 % of the window, and when a request does
    // not fit) and says so in a `usage_update`.
    compaction: "self",
    // crabagent asks through the ACP bridge (`RunPermissions`), never the MCP `permission` tool.
    permissionPrompt: false,
    hostPrompts: true,
    extraDirs: true,
    autonomy: true,
  };
}

/** The host name of a base URL, or null when it is not an http(s) URL. */
export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname ? u.hostname : null;
  } catch {
    // ignore: not a URL, so no host
    return null;
  }
}

/** The hosts a run's model traffic goes to: the provider's, or the base URL's when one is set. */
export function modelHostsOf(o: Pick<CrabagentProfileOptions, "provider" | "baseUrl">): string[] {
  const own = o.provider === "anthropic" ? null : hostOf(o.baseUrl);
  return own ? [own] : [...CRABAGENT_PROVIDER_HOSTS[o.provider]];
}

/**
 * The session journals: under the space's state folder, kept across runs (a resume reads them),
 * else under the run's folder (nothing survives the run). HOME stays the engine's.
 *
 * polvo makes the folder above (its own, writable by the run's group) and crabagent makes
 * `sessions` in it: crabagent exits at start when its sessions folder belongs to another user,
 * and a folder polvo made belongs to polvo's user, not to the run user the process runs as.
 */
export function crabagentHomes(req: RunRequest): AcpHomes {
  const own = join(req.stateDir ?? req.runDir, CRABAGENT_HARNESS_ID);
  return {
    env: { CRABAGENT_SESSIONS_DIR: join(own, "sessions") },
    args: [],
    make: req.stateDir ? [own] : [],
    perRun: req.stateDir ? [] : [own],
  };
}

/** The git mirrors: session folders the sandbox may read and never write. */
const readOnlyDirs = (req: RunRequest): string[] => [...new Set(req.mirrorDirs ?? [])];

/** What the sandbox needs besides the workdir and the extra folders: memory, then the mirrors. */
export function crabagentSessionDirs(req: RunRequest): string[] {
  const memory = [req.memoryDir, req.knowledgeDir].filter((d): d is string => typeof d === "string" && d.length > 0);
  return [...memory, ...readOnlyDirs(req)];
}

/**
 * `CRABAGENT_ALLOWED_ROOTS`: every folder the session is given, so crabagent itself refuses any
 * other (`directory_not_allowed`), whatever a later request asks for. Null when a path cannot be
 * written in a `:`-separated list or is not absolute: then the variable stays unset, and the
 * session's own list is the bound as before. The profile gives no skills folder.
 */
export function crabagentAllowedRoots(req: RunRequest): string | null {
  const roots = [...new Set([req.workdir, ...(req.extraDirs ?? []), ...crabagentSessionDirs(req)])];
  return roots.every((r) => isAbsolute(r) && !r.includes(":")) ? roots.join(":") : null;
}

const sandcrabOf = (value: Record<string, unknown>): Record<string, unknown> =>
  isRecord(value._meta) && isRecord(value._meta.sandcrab) ? value._meta.sandcrab : {};

/** A compaction crabagent reports in a `usage_update` (`reason`: `auto`, `manual` or `overflow`). */
export function crabagentCompaction(update: Record<string, unknown>): { trigger: "auto" | "manual"; preTokens?: number } | null {
  const c = sandcrabOf(update).compaction;
  if (!isRecord(c)) return null;
  const pre = typeof c.tokensBefore === "number" && Number.isFinite(c.tokensBefore) && c.tokensBefore >= 0 ? Math.round(c.tokensBefore) : null;
  return { trigger: c.reason === "manual" ? "manual" : "auto", ...(pre !== null ? { preTokens: pre } : {}) };
}

export const STOPPED_AT_REQUESTS = "crabagent stopped this turn at its limit of model requests. Say continue to go on.";

/** Why crabagent ended a turn at one of its own limits (`max_turn_requests`), for the owner. */
export function crabagentStopMessage(answer: Record<string, unknown>): string | null {
  if (answer.stopReason !== "max_turn_requests") return null;
  const stop = sandcrabOf(answer).stop;
  const said = isRecord(stop) && typeof stop.message === "string" ? stop.message.trim() : "";
  if (!isRecord(stop) || !said) return STOPPED_AT_REQUESTS;
  return stop.kind === "loop_detected"
    ? `crabagent stopped this turn: the model kept repeating the same calls (${said}).`
    : `crabagent stopped this turn at a limit: ${said}`;
}

export const CONTEXT_FULL =
  "This conversation no longer fits the model's context window, and compacting it did not help. Start a new chat, or ask for less at once.";

/** crabagent's prompt errors by `data.kind` and, for a model failure, `data.class`. */
export function crabagentClassifyError(err: { code: number; message: string; data?: unknown }): AcpFailure | null {
  const data = isRecord(err.data) ? err.data : {};
  switch (data.kind) {
    case "context_limit":
      return { message: CONTEXT_FULL, retry: false };
    case "sandbox_unavailable":
      return { message: `crabagent could not start its Sandcrab sandbox: ${err.message}`, retry: true };
    case "sandbox_lost":
      return { message: `crabagent lost its Sandcrab sandbox: ${err.message}`, retry: true };
    case "model_error":
      break;
    default:
      return null;
  }
  switch (data.class) {
    case "credits":
      return { message: `The model provider says the account is out of credit: ${err.message}`, retry: false };
    case "model_unavailable":
      return { message: `The model provider does not serve this model: ${err.message}`, retry: false };
    case "invalid_request":
      return { message: `The model provider refused the request: ${err.message}`, retry: false };
    case "rate_limited":
      return { message: `The model provider is limiting requests: ${err.message}`, retry: true };
    default:
      // `auth` is ACP's "authentication required" (the base's reading); anything else as it is.
      return null;
  }
}

const sandcrabMeta = (call: ToolCallView): Record<string, unknown> => {
  const meta = call.meta?.sandcrab;
  return isRecord(meta) ? meta : {};
};

/**
 * The MCP server and tool behind a call, or null. crabagent puts both in `_meta.sandcrab` of the
 * `tool_call` and of the permission request's `toolCall`, as the host named them: `mcpServer` is
 * the `name` of the session's `mcpServers` entry and `mcpTool` the tool's name as its server
 * lists it, both verbatim. `toolName` is the model's name for it (`mcp__<server>__<tool>`, reduced
 * to `[A-Za-z0-9_-]`, cut and hashed when long), so it is never parsed.
 */
function mcpOf(call: ToolCallView): { server: string; tool: string } | null {
  const meta = sandcrabMeta(call);
  return typeof meta.mcpServer === "string" && meta.mcpServer && typeof meta.mcpTool === "string" && meta.mcpTool
    ? { server: meta.mcpServer, tool: meta.mcpTool }
    : null;
}

/** The polvo tool behind a call, or null. */
export function crabagentAppTool(call: ToolCallView): string | null {
  const mcp = mcpOf(call);
  return mcp?.server === "polvo" ? mcp.tool : null;
}

/** The Sandcrab tool's own name (`bash`, `file_edit`, ...), and the card's input under the canonical keys. */
export function crabagentDescribe(call: ToolCallView): { toolName: string; input: Record<string, unknown> } {
  const raw = call.rawInput ?? {};
  const mcp = mcpOf(call);
  if (mcp) return { toolName: `mcp.${mcp.server}.${mcp.tool}`, input: raw };
  const meta = sandcrabMeta(call);
  const toolName = typeof meta.toolName === "string" && meta.toolName ? meta.toolName : call.kind || "tool";
  const path = call.locations?.[0]?.path ?? call.diff?.path ?? (typeof raw.path === "string" ? raw.path : undefined);
  const file = path ? { file_path: path } : {};
  switch (call.kind) {
    case "execute":
      return { toolName, input: { ...raw, command: typeof raw.command === "string" ? raw.command : call.title } };
    case "edit":
    case "delete":
    case "move":
    case "read":
      return { toolName, input: file };
    default:
      return { toolName, input: raw };
  }
}

/**
 * The run's own cost: `_meta.sandcrab.runCostUsd`, the cost since this process started (one
 * process per run). `cost.amount` is the whole session's, earlier runs included, and the engine
 * adds a run's cost to what it already has.
 */
export function crabagentCost(update: Record<string, unknown>): number | null {
  const meta = isRecord(update._meta) && isRecord(update._meta.sandcrab) ? update._meta.sandcrab : {};
  return typeof meta.runCostUsd === "number" && Number.isFinite(meta.runCostUsd) ? meta.runCostUsd : null;
}

/** Loopback (the model proxy, polvo's MCP server) never goes through the egress proxy. */
const NO_PROXY = "127.0.0.1,localhost";

/** A run through the model proxy: its URL and the per-run token in the key's place, never the key. */
export function crabagentProxyEnv(proxy: { url: string; token: string }): Record<string, string> {
  return { ANTHROPIC_BASE_URL: proxy.url, ANTHROPIC_API_KEY: proxy.token, NO_PROXY, no_proxy: NO_PROXY };
}

export function crabagentUpstreamAuth(auth: AcpAuth): UpstreamAuth | null {
  if (auth.kind !== "secret" || !auth.value) return null;
  return { baseUrl: ANTHROPIC_API_BASE, headers: { "x-api-key": auth.value }, routes: [...CRABAGENT_PROXY_ROUTES] };
}

function launch(o: CrabagentProfileOptions, i: LaunchInput): { argv: string[]; env: Record<string, string> } {
  const { req, bins } = i;
  // Refused here, before anything starts: crabagent would exit with its own error, and polvo
  // never chooses a backend for the owner.
  if (!o.backend) throw new AcpError("refused_run", NO_BACKEND);
  if (o.provider === "openai-compatible" && !o.baseUrl) throw new AcpError("refused_run", NO_BASE_URL);
  const model = req.model ?? o.models[0]?.id ?? null;
  // Anthropic has crabagent's own default; every other provider needs a model.
  if (!model && o.provider !== "anthropic") throw new AcpError("refused_run", NO_MODEL);
  const roots = crabagentAllowedRoots(req);
  return {
    argv: [
      bins[CRABAGENT_BIN] ?? CRABAGENT_BIN,
      "--template",
      o.template,
      // Without it a run finds no template: its cwd is the checkout, not Sandcrab's repository.
      ...(o.templatesDir ? ["--templates-dir", o.templatesDir] : []),
      "acp",
    ],
    env: {
      CRABAGENT_PROVIDER: o.provider,
      // Never for Anthropic: it would win over the model proxy's `ANTHROPIC_BASE_URL`.
      ...(o.baseUrl && o.provider !== "anthropic" ? { CRABAGENT_BASE_URL: o.baseUrl } : {}),
      ...(model ? { CRABAGENT_MODEL: model } : {}),
      SANDCRAB_BACKEND: o.backend,
      ...(o.sandcrabHome ? { SANDCRAB_HOME: o.sandcrabHome } : {}),
      ...(o.crabd ? { SANDCRAB_CRABD: o.crabd } : {}),
      // The mode a session starts in; hardening sets it again and checks the report.
      CRABAGENT_ACP_MODE: CRABAGENT_MODES.read,
      CRABAGENT_PERMISSION_TIMEOUT_SECS: String(CRABAGENT_PERMISSION_TIMEOUT_SECS),
      CRABAGENT_MCP_CALL_TIMEOUT_SECS: String(CRABAGENT_MCP_CALL_TIMEOUT_SECS),
      ...(roots ? { CRABAGENT_ALLOWED_ROOTS: roots } : {}),
      ...(o.contextWindow ? { CRABAGENT_CONTEXT_WINDOW: String(o.contextWindow) } : {}),
    },
  };
}

export function crabagentProfile(o: CrabagentProfileOptions): AcpProfile {
  const anthropic = o.provider === "anthropic";
  return {
    id: CRABAGENT_HARNESS_ID,
    name: "crabagent",
    modelHosts: modelHostsOf(o),
    capabilities: capabilitiesOf(o.provider),
    models: o.models.length > 0 ? o.models.map((m) => ({ ...m })) : CRABAGENT_PROVIDER_MODELS[o.provider].map((m) => ({ ...m })),
    probeBin: CRABAGENT_BIN,
    launch: (i) => launch(o, i),
    homes: crabagentHomes,
    // On the host, as the run user: its tools run in the sandbox it makes (top of this file).
    placement: "host",
    sessionDirs: crabagentSessionDirs,
    // No `computer`: a computer run is refused. Its tools would run in crabagent's sandbox, not
    // in the agent's computer.
    modes: { ...CRABAGENT_MODES },
    forbiddenModes: [...CRABAGENT_FORBIDDEN_MODES],
    // crabagent sends `current_mode_update` after every `session/set_mode`, changed or not.
    modeReport: "always",
    modelOptions: () => [],
    sessionMeta: ({ req }) => {
      const readOnly = readOnlyDirs(req);
      return readOnly.length > 0 ? { sandcrab: { readOnlyDirectories: readOnly } } : undefined;
    },
    persona: "std",
    mcpServer: (mcp) => ({
      type: "http",
      name: mcp.name,
      url: mcp.url,
      headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
    }),
    appTool: crabagentAppTool,
    describe: crabagentDescribe,
    ...(anthropic ? { cost: crabagentCost } : {}),
    compaction: crabagentCompaction,
    stopMessage: crabagentStopMessage,
    classifyError: crabagentClassifyError,
    // crabagent reads AGENTS.md and CLAUDE.md of the session's folders as instructions and
    // nothing that starts a program; nothing is stripped.
    controlFiles: [],
    auth: {
      env: (a): Record<string, string> => (a.kind === "secret" ? { [CRABAGENT_KEY_ENV[o.provider]]: a.value } : {}),
      metered: (a) => a.kind === "secret",
      notSignedIn: NOT_SIGNED_IN,
    },
    // The model proxy routes Anthropic's `/v1/messages` only: with that provider the key stays
    // host-side. Any other provider carries its key in the process's env (README, "The key").
    ...(anthropic ? { proxyEnv: crabagentProxyEnv, upstreamAuth: crabagentUpstreamAuth } : {}),
  };
}
