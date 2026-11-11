// The Claude Code harness: `claude -p --output-format stream-json` behind harness contract v2.
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import type {
  Harness,
  HarnessCapabilities,
  HarnessHealth,
  PreparedRun,
  RunHandle,
  RunRequest,
} from "@polvo/kernel";
import { execCapture, failedHandle, runHarnessProcess } from "@polvo/kernel/harness";

import { buildClaudeArgs } from "./args.js";
import {
  API_KEY_ENV,
  authEnv,
  hasTokenEnv,
  NOT_SIGNED_IN,
  proxyEnv,
  TOKEN_ENV,
  upstreamAuthOf,
  type ClaudeAuth,
} from "./auth.js";
import { removeRunFiles, writeRunFiles } from "./files.js";
import { claudeSettings, sandboxCacheDirs, sandboxCacheEnv, type DevSandbox } from "./settings.js";
import { CLAUDE_MODELS } from "./models.js";
import { closeOpenTools, createStreamState, mapClaudeMessage } from "./stream.js";

export const CLAUDE_HARNESS_ID = "claude";

/** Ten minutes: the CLI honours MCP_TOOL_TIMEOUT (verified on 2.1.322), set a minute above it. */
export const CLAUDE_TOOL_CALL_HOLD_MS = 600_000;

export const CLAUDE_CAPABILITIES: HarnessCapabilities = {
  resume: true,
  tools: true,
  cost: "exact",
  usage: true,
  textDeltas: true,
  images: true,
  hardBudget: true,
  toolCallHoldMs: CLAUDE_TOOL_CALL_HOLD_MS,
  contextUsage: true,
  compaction: "self",
  // Profile "untrusted" (design §6.1): `buildClaudeArgs` gives file tools only, no skills, no MCP,
  // no shell, no web, `dontAsk`/`acceptEdits` with no prompts, and refuses to resume.
  untrusted: true,
};

/** Hosts the CLI reached through a CONNECT proxy on 2.1.322 with nonessential traffic left on. */
export const CLAUDE_MODEL_HOSTS = ["api.anthropic.com"];

/** Adapter variables. `req.env` wins over these; auth wins over both. */
export const CLAUDE_ADAPTER_ENV: Readonly<Record<string, string>> = {
  MCP_TOOL_TIMEOUT: String(CLAUDE_TOOL_CALL_HOLD_MS + 60_000),
  // With nonessential traffic on, the CLI also reached a telemetry host through the proxy; with
  // this set only api.anthropic.com was seen (2.1.322, through a logging CONNECT proxy).
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  // Belt and braces with `autoMemoryEnabled: false` in the settings file.
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  DISABLE_AUTOUPDATER: "1",
};

export interface ClaudeHarnessOptions {
  /** The binary: an absolute path, or a name looked up on the run's PATH, then on `searchPath`. */
  bin?: string;
  /** Extra directories to find a bare `bin` in (the host's PATH). Not given to the child. */
  searchPath?: string;
  /** How runs sign in, asked once per run. Skipped when `req.env` already carries a credential. */
  auth?: () => Promise<ClaudeAuth>;
  /** Capability flag: send prompts for the harness's own tools to `mcp__polvo__permission`. */
  permissionTool?: boolean;
  /** Extra permission rules for edit runs, e.g. `Bash(make:*)`. */
  extraAllowedTools?: string[];
  /** Directories of node, npm/pnpm and git, from the host: put first on the run's PATH. */
  buildPath?: string[];
  /** Development on the owner's machine: confine shell commands with the CLI's sandbox. */
  sandbox?: DevSandbox | null;
  uuid?: () => string;
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** A bare name is looked up on the given PATH strings; a path is returned as is. */
export function resolveBin(bin: string, paths: (string | undefined)[]): string {
  if (bin.includes("/")) return bin;
  for (const dir of paths.flatMap((p) => (p ? p.split(delimiter) : []))) {
    const candidate = join(dir, bin);
    if (dir && isExecutable(candidate)) return candidate;
  }
  return bin;
}

/** `buildPath` first, then the run's own PATH; duplicates and empty entries dropped. */
export function runPath(buildPath: string[], runPathValue: string | undefined): string | undefined {
  if (buildPath.length === 0) return runPathValue;
  const dirs = [...buildPath, ...(runPathValue ? runPathValue.split(delimiter) : [])];
  return [...new Set(dirs.filter(Boolean))].join(delimiter);
}

/** The prompt, plus the attachments as paths the Read tool opens (images included). */
export function promptWithAttachments(req: RunRequest): string {
  if (req.attachments.length === 0) return req.prompt;
  const list = req.attachments.map((a) => `- ${a.path} (${a.mime})`).join("\n");
  return `${req.prompt}\n\nAttached files, relative to the working directory. Open them with the Read tool:\n${list}`;
}

export function createClaudeHarness(o: ClaudeHarnessOptions = {}): Harness {
  const binName = o.bin ?? "claude";
  const uuid = o.uuid ?? randomUUID;

  const withPath = (env: Record<string, string>): Record<string, string> => {
    const path = runPath(o.buildPath ?? [], env.PATH);
    return path === undefined ? env : { ...env, PATH: path };
  };

  async function authFor(env: Record<string, string>): Promise<ClaudeAuth> {
    if (hasTokenEnv(env) || !o.auth) return { kind: "none" };
    return o.auth();
  }

  async function prepareWith(req: RunRequest, conversationId: string): Promise<PreparedRun> {
    const summary = req.purpose === "summary";
    const mode = req.conversationId ? "resume" : "start";
    // S-01: through the model proxy the child holds a per-run token only, never the credential.
    const proxied = req.modelProxy ?? null;
    const auth: ClaudeAuth = proxied ? { kind: "none" } : await authFor(req.env);
    const bin = resolveBin(binName, [req.env.PATH, o.searchPath]);
    // Development: the space's own package caches, the only writable place besides the checkout.
    const cacheEnv = o.sandbox ? sandboxCacheEnv(req, o.sandbox) : {};
    if (o.sandbox)
      await Promise.all(
        Object.values(sandboxCacheDirs(req)).map((d) => mkdir(d, { recursive: true, mode: 0o700 })),
      );
    // Untrusted (design §6.1): no skills and no app tools are even written.
    const untrusted = req.profile === "untrusted";
    const files = await writeRunFiles(req, {
      withSkills: !summary && !untrusted,
      withMcp: !summary && !untrusted,
      settings: claudeSettings(req, o.sandbox ?? null),
    });
    const args = buildClaudeArgs({
      req,
      mode,
      conversationId,
      settingsFile: files.settingsFile,
      mcpConfigFile: files.mcpConfigFile,
      instructionsFile: files.instructionsFile,
      pluginDir: files.pluginDir,
      permissionTool: o.permissionTool ?? false,
      extraAllowedTools: o.extraAllowedTools ?? [],
    });
    return {
      argv: [bin, ...args],
      stdin: promptWithAttachments(req),
      env: withPath(
        proxied
          ? {
              ...CLAUDE_ADAPTER_ENV,
              ...withoutCredentials(req.env),
              ...cacheEnv,
              ...proxyEnv(proxied),
            }
          : { ...CLAUDE_ADAPTER_ENV, ...req.env, ...cacheEnv, ...authEnv(auth) },
      ),
      cleanup: () => removeRunFiles(files),
    };
  }

  async function run(req: RunRequest, mode: "start" | "resume"): Promise<RunHandle> {
    if (mode === "resume" && !req.conversationId)
      return failedHandle("cannot resume: no conversation id");
    const conversationId = mode === "resume" ? req.conversationId! : uuid();
    const r: RunRequest = mode === "start" ? { ...req, conversationId: null } : req;
    let prepared: PreparedRun;
    try {
      prepared = await prepareWith(r, conversationId);
    } catch (err) {
      return failedHandle(
        `claude: could not prepare the run (${err instanceof Error ? err.message : String(err)})`,
      );
    }
    const state = createStreamState({
      conversationId,
      workdir: req.workdir,
      priorCostMicrousd: req.priorCostMicrousd,
      model: req.model,
    });
    return runHarnessProcess({
      req,
      prepared,
      name: "claude",
      // Known before the first byte (--session-id / --resume), so the engine can store it at once.
      initial: [{ kind: "conversation", id: conversationId }],
      map: (message) => mapClaudeMessage(message, state),
      flush: () => closeOpenTools(state),
    });
  }

  async function probe(opts: {
    binary?: string;
    env: Record<string, string>;
  }): Promise<HarnessHealth> {
    const bin = resolveBin(opts.binary ?? binName, [opts.env.PATH, o.searchPath]);
    if (!bin.includes("/") || !isExecutable(bin))
      return {
        status: "unavailable",
        message: `The Claude Code CLI (${opts.binary ?? binName}) was not found. Install it (https://claude.com/claude-code) or set its path in the plugin settings.`,
      };
    let auth: ClaudeAuth;
    try {
      auth = await authFor(opts.env);
    } catch {
      auth = { kind: "none" };
    }
    const env = { ...CLAUDE_ADAPTER_ENV, ...opts.env, ...authEnv(auth) };
    const version = await execCapture(bin, ["--version"], { env, timeoutMs: 15_000 });
    if (!version.ok)
      return {
        status: "unavailable",
        message: `The Claude Code CLI did not start (${version.error}).`,
      };
    const v = /\d+\.\d+\.\d+/.exec(version.stdout)?.[0];
    const named = v ? `Claude Code ${v}` : "Claude Code";
    const withVersion = (h: HarnessHealth): HarnessHealth => (v ? { ...h, version: v } : h);
    if (hasTokenEnv(env))
      return withVersion({
        status: "ok",
        message: `${named}, with a token. The token is checked on the first run.`,
      });
    // `auth status` prints the account's email and organisation: only `loggedIn` is read.
    const status = await execCapture(bin, ["auth", "status", "--json"], { env, timeoutMs: 15_000 });
    if (parseLoggedIn(status.stdout) === true)
      return withVersion({
        status: "ok",
        message: `${named}, signed in with the account of the user running polvo.`,
      });
    return withVersion({ status: "unavailable", message: NOT_SIGNED_IN });
  }

  return {
    id: CLAUDE_HARNESS_ID,
    name: "Claude Code",
    // Prompts for its own tools go to polvo's `permission` tool exactly when configured to.
    capabilities: { ...CLAUDE_CAPABILITIES, permissionPrompt: o.permissionTool ?? false },
    modelHosts: CLAUDE_MODEL_HOSTS,
    models: () => Promise.resolve(CLAUDE_MODELS.map((m) => ({ ...m }))),
    probe,
    prepare: (req) => prepareWith(req, req.conversationId ?? uuid()),
    start: (req) => run(req, "start"),
    resume: (req) => run(req, "resume"),
    // S-01: a stored token or API key is proxied; a keychain login (development) is not.
    upstreamAuth: async () => (o.auth ? upstreamAuthOf(await o.auth()) : null),
  };
}

/** The run env without any Claude credential variable (the proxy carries it instead). */
function withoutCredentials(env: Record<string, string>): Record<string, string> {
  const out = { ...env };
  for (const k of [TOKEN_ENV, API_KEY_ENV, "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"])
    delete out[k];
  return out;
}

/** `loggedIn` from `claude auth status --json`, which prints one JSON object, maybe over several lines. */
export function parseLoggedIn(stdout: string): boolean | null {
  const candidates = [stdout, ...stdout.split("\n")];
  for (const c of candidates) {
    try {
      const v: unknown = JSON.parse(c);
      if (v && typeof v === "object" && "loggedIn" in v) return v.loggedIn === true;
    } catch {
      // not this one
    }
  }
  return null;
}

export interface DeepCheckResult {
  ok: boolean;
  message: string;
}

/**
 * The owner's "Run a test prompt": one trivial prompt on the cheapest model, no tools, no session
 * kept. Costs a fraction of a cent. Only run when the owner asks.
 */
export async function deepCheck(o: {
  bin: string;
  env: Record<string, string>;
  model?: string;
  timeoutMs?: number;
}): Promise<DeepCheckResult> {
  const cwd = await mkdtemp(join(tmpdir(), "polvo-claude-check-"));
  try {
    const out = await execCapture(
      o.bin,
      [
        "-p",
        "--output-format",
        "json",
        "--no-session-persistence",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--permission-mode",
        "dontAsk",
        "--permission-prompts",
        "none",
        "--tools",
        "",
        "--max-turns",
        "1",
        "--model",
        o.model ?? "haiku",
      ],
      {
        env: { ...CLAUDE_ADAPTER_ENV, ...o.env },
        cwd,
        stdin: "Reply with the single word ok.",
        timeoutMs: o.timeoutMs ?? 90_000,
      },
    );
    type Result = {
      type?: unknown;
      is_error?: unknown;
      result?: unknown;
      total_cost_usd?: unknown;
    };
    const result = ((): Result | null => {
      try {
        const v: unknown = JSON.parse(out.stdout);
        return v && typeof v === "object" && (v as Result).type === "result" ? v : null;
      } catch {
        return null;
      }
    })();
    if (!result)
      return { ok: false, message: `The test prompt failed (${out.error ?? "no result"}).` };
    if (result.is_error === true || !out.ok)
      return {
        ok: false,
        message: `The test prompt failed: ${typeof result.result === "string" ? result.result.slice(0, 200) : (out.error ?? "error")}`,
      };
    const cost =
      typeof result.total_cost_usd === "number"
        ? ` It cost $${result.total_cost_usd.toFixed(4)}.`
        : "";
    return { ok: true, message: `Claude Code answered a test prompt.${cost}` };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
