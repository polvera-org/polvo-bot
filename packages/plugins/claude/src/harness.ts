// The Claude Code harness: `claude -p --output-format stream-json` behind harness contract v2.
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

import { errorMessage } from "@polvo/base";
import { isAuxiliaryPurpose } from "@polvo/kernel";
import type {
  Harness,
  HarnessBilling,
  HarnessCapabilities,
  HarnessHealth,
  Logger,
  PreparedRun,
  RunHandle,
  RunRequest,
  UpstreamAuth,
} from "@polvo/kernel";
import { execCapture, failedHandle, runHarnessProcess, withRunContext } from "@polvo/kernel/harness";

import { ClaudeError } from "./errors.js";

import { buildClaudeArgs, CLAUDE_HARNESS_ID, computerRun, hasSkillsPlugin } from "./args.js";
import {
  API_KEY_ENV,
  authEnv,
  hasTokenEnv,
  isApiKeyAuth,
  NOT_SIGNED_IN,
  proxyEnv,
  TOKEN_ENV,
  upstreamAuthOf,
  type AuthLender,
  type ClaudeAuth,
} from "./auth.js";
import { removeRunFiles, skillDirName, SKILLS_PLUGIN_NAME, writeRunFiles } from "./files.js";
import { claudeSettings, sandboxCacheDirs, sandboxCacheEnv, type DevSandbox } from "./settings.js";
import { CLAUDE_MODELS } from "./models.js";
import { closeOpenTools, createStreamState, mapClaudeMessage } from "./stream.js";

export { CLAUDE_HARNESS_ID };

/**
 * How long the CLI waits on an MCP call that sends no response and no progress notification
 * (`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`, 5 minutes by default for an HTTP server). The proxy sends
 * no progress, so a held call is silent: this, not MCP_TOOL_TIMEOUT, is the real limit. Set
 * explicitly so a change of default cannot cut a held call short.
 */
export const CLAUDE_MCP_IDLE_TIMEOUT_MS = 300_000;

/**
 * Four minutes: a minute under the CLI's idle limit, so a held call (a long host tool) always
 * comes back with its pending handle. Past the limit the CLI aborted the call with no handle
 * (issue 244). A held approval lives as long, at most.
 */
export const CLAUDE_TOOL_CALL_HOLD_MS = CLAUDE_MCP_IDLE_TIMEOUT_MS - 60_000;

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
  // A bare `/compact` over the CLI or ACP (`compactRequest`).
  manualCompact: true,
  // Profile "untrusted" (design §6.1): `buildClaudeArgs` gives file tools only, no skills, no MCP,
  // no shell, no web, `dontAsk`/`acceptEdits` with no prompts, and refuses to resume.
  untrusted: true,
  // The agent's other folders, one `--add-dir` each with the checkout's rules (`buildClaudeArgs`).
  extraDirs: true,
  // `--resume <id> --fork-session` (RunRequest.fork): a copy of the conversation, the original untouched.
  fork: true,
  // Work without asking (design 9.3): `--dangerously-skip-permissions` in place of the permission
  // mode and the allow list; the deny list still holds on 2.1.322 (spike S8), but only for the
  // CLI's own tools and exact Bash prefixes: any other shell form gets past it. The engine's gate
  // decides; `autonomousRun` checks again, and says no without the model proxy.
  autonomy: true,
};

/** Hosts the CLI reached through a CONNECT proxy on 2.1.322 with nonessential traffic left on. */
export const CLAUDE_MODEL_HOSTS = ["api.anthropic.com"];

/**
 * Never in a run's environment: `IS_SANDBOX=1` lifts the CLI's refusal to skip permissions as
 * root (spike S8). Removed whatever put it there.
 */
export const CLAUDE_FORBIDDEN_ENV = ["IS_SANDBOX"] as const;

/** `env` without the variables no run may carry. */
export function withoutForbidden(env: Record<string, string>): Record<string, string> {
  const out = { ...env };
  for (const k of CLAUDE_FORBIDDEN_ENV) delete out[k];
  return out;
}

/** Adapter variables. `req.env` wins over these; auth wins over both. */
export const CLAUDE_ADAPTER_ENV: Readonly<Record<string, string>> = {
  MCP_TOOL_TIMEOUT: String(CLAUDE_TOOL_CALL_HOLD_MS + 60_000),
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(CLAUDE_MCP_IDLE_TIMEOUT_MS),
  // With nonessential traffic on, the CLI also reached a telemetry host through the proxy; with
  // this set only api.anthropic.com was seen (2.1.322, through a logging CONNECT proxy).
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  // Belt and braces with `autoMemoryEnabled: false` in the settings file.
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  DISABLE_AUTOUPDATER: "1",
  // DISABLE_AUTOUPDATER stops only the background check; this also refuses `claude update` and
  // `claude install`, which would otherwise put a second ~350 MB copy in the run's HOME (spike S6).
  DISABLE_UPDATES: "1",
  // No background commands: the run ends with its turn and its processes are stopped then, so a
  // command left running would die unread. Takes `run_in_background` off the Bash tool and runs
  // every command in the foreground (read in the 2.1.332 bundle, not yet run for real).
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  // With background off, the Bash tool still kills a command at its default 2-minute timeout
  // unless the agent passes one, and a check can take several minutes. Ten minutes, the CLI's
  // own maximum (BASH_MAX_TIMEOUT_MS is not set: its default is never below this one; 2.1.332).
  BASH_DEFAULT_TIMEOUT_MS: "600000",
};

export interface ClaudeHarnessOptions {
  /** The binary: an absolute path, or a name looked up on the run's PATH, then on `searchPath`. */
  bin?: string;
  /** Extra directories to find a bare `bin` in (the host's PATH). Not given to the child. */
  searchPath?: string;
  /**
   * Lends how runs sign in, once per run, for the length of one call (see `AuthLender`). Skipped
   * when `req.env` already carries a credential.
   */
  auth?: AuthLender;
  /** Capability flag: send prompts for the harness's own tools to `mcp__polvo__permission`. */
  permissionTool?: boolean;
  /** Extra permission rules for edit runs, e.g. `Bash(make:*)`. */
  extraAllowedTools?: string[];
  /** Directories of node, npm/pnpm and git, from the host: put first on the run's PATH. */
  buildPath?: string[];
  /** Development on the owner's machine: confine shell commands with the CLI's sandbox. */
  sandbox?: DevSandbox | null;
  uuid?: () => string;
  /**
   * How the owner pays (plugin settings). Subscription applies only while the credential is
   * known not to be an API key (`credential`): an API key is billed per token, so it is metered.
   */
  billing?: HarnessBilling;
  /** What the sign-in was last seen to be; the plugin keeps one per space. */
  credential?: ClaudeCredential;
  /** Gets one line per run start naming the transport (`cli`), so the server shows which served it. */
  log?: Logger;
}

/**
 * Whether the stored sign-in is an Anthropic API key. Null: not known yet. The plugin reads it when
 * it starts and at each health check; every run and proxy grant updates it from what it was lent.
 */
export interface ClaudeCredential {
  apiKey: boolean | null;
}

/** Subscription only while the credential is known not to be an API key; metered otherwise. */
export function effectiveBilling(
  declared: HarnessBilling | undefined,
  credential: ClaudeCredential,
): HarnessBilling {
  if (!declared) return { mode: "metered" };
  if (declared.mode === "subscription" && credential.apiKey !== false)
    return { ...declared, mode: "metered" };
  return declared;
}

/**
 * A run refused before anything started (no cap on an API key, a prepare that failed): a fresh
 * attempt would be refused too, so the engine does not start a resumed run over (`retry: false`).
 */
const refused = (message: string): RunHandle => failedHandle(message, undefined, { retry: false });

/** Records what a lent sign-in is; `none` (env or proxy carries it) tells nothing. */
export function observeCredential(credential: ClaudeCredential, auth: ClaudeAuth): void {
  if (auth.kind !== "none") credential.apiKey = isApiKeyAuth(auth);
}

/**
 * The engine gave no dollar cap (a subscription run), but the credential is billed per token. The
 * run is refused rather than spend without a cap, and the credential is marked so the next run is
 * metered.
 */
export function uncappedOnApiKey(
  req: RunRequest,
  auth: ClaudeAuth,
  credential: ClaudeCredential,
): boolean {
  const apiKey =
    isApiKeyAuth(auth) ||
    Boolean(req.env[API_KEY_ENV]) ||
    (req.modelProxy ? credential.apiKey === true : false);
  if (!apiKey || Number.isFinite(req.limits.maxCostMicrousd)) return false;
  credential.apiKey = true;
  return true;
}

export const API_KEY_NOT_SUBSCRIPTION =
  "The Claude Code key is an Anthropic API key, which is billed per token, so this run was not started as a subscription run. polvo now counts it as pay per use. Send the message again.";

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    // ignore: the answer is "not executable here"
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

/** Where the image installs harness CLIs (deploy/workspace/README.md, "Harness CLIs"). */
export const HARNESS_DIR = "/opt/polvo-harness";

/**
 * A computer run's binary (agent's computer design 12, G4): its PATH reaches tool homes inside
 * HOME, which the space's untrusted runs share, so the name is never looked up there. Only the
 * host's PATH is searched, and the result must be an absolute path under `HARNESS_DIR`.
 */
export function computerBin(bin: string, searchPath: string | undefined): string {
  const found = resolveBin(bin, [searchPath]);
  // resolve() folds `..`, so `/opt/polvo-harness/../home/x/claude` is refused.
  if (!isAbsolute(found) || !resolve(found).startsWith(`${HARNESS_DIR}/`))
    throw new ClaudeError(
      "bad_path",
      `a computer run starts the CLI from ${HARNESS_DIR} only, not "${bin}"`,
    );
  return resolve(found);
}

/** `buildPath` first, then the run's own PATH; duplicates and empty entries dropped. */
export function runPath(buildPath: string[], runPathValue: string | undefined): string | undefined {
  if (buildPath.length === 0) return runPathValue;
  const dirs = [...buildPath, ...(runPathValue ? runPathValue.split(delimiter) : [])];
  return [...new Set(dirs.filter(Boolean))].join(delimiter);
}

/**
 * The voice calls the engine carries in front of the owner's typed text (engine `runs/carried.ts`,
 * `carriedCallsBlock`): its intro, the data block, then "The owner's message:". The block's body
 * cannot close it early (`dataBlock` defuses every tag in it), so the first closing tag is its own.
 */
const CARRIED_CALLS_HEAD =
  /^Since your last turn the owner spoke with you on [\s\S]*?\n<\/voice-call-[0-9a-f]+>\n\nThe owner's message:\n\n/;

/** A skill's name at the start of the owner's typed text: "/review-pr", then a space or the end. */
const SKILL_AT_START = /^\/([a-z0-9-]+)(?=\s|$)/;

/**
 * Owner text that starts with one of the run's skills ("/review-pr look at #12", as the composer
 * offers them) gets the name the skills plugin lists it under, `/polvo:review-pr`. It is a hint for
 * the model's `Skill` tool, not a CLI slash command: the CLI runs a command only at the very start
 * of its input, and the prompt opens with the run's context frame (`withRunContext`), with this
 * text inside the owner-message frame. The frame stays first, because it is what keeps owner text
 * apart from context (kernel `harness/context.ts`). The skill is matched at the start of the
 * owner's typed text, after any carried voice calls. Only a skill the run has, and only when the
 * plugin is written for it; anything else starting with "/" is left as typed.
 */
export function withSkillNamespace(req: Pick<RunRequest, "prompt" | "skills" | "purpose" | "profile">): string {
  if (!hasSkillsPlugin(req)) return req.prompt;
  const head = CARRIED_CALLS_HEAD.exec(req.prompt)?.[0] ?? "";
  const typed = req.prompt.slice(head.length);
  const m = SKILL_AT_START.exec(typed);
  const skill = m ? req.skills.find((s) => s.name === m[1]) : undefined;
  if (!m || !skill) return req.prompt;
  return `${head}/${SKILLS_PLUGIN_NAME}:${skillDirName(skill.name)}${typed.slice(m[0].length)}`;
}

/**
 * The line above the attachment list. Any type may be attached (#718): the Read tool opens text,
 * pictures and PDFs; anything else is opened by its path with other tools.
 */
export const CLAUDE_ATTACHMENTS_LINE =
  "Attached files, relative to the working directory. The Read tool opens text, pictures and PDFs; open any other type by its path with your other tools:";

/**
 * The prompt, plus the attachments as paths (CLAUDE_ATTACHMENTS_LINE), behind the
 * run's framed context (`req.context`: the time, a carried summary, the record) when it has one.
 * The instructions stay in the system prompt file, the same bytes every run. `nonce`: for tests.
 */
export function promptWithAttachments(req: RunRequest, nonce?: string): string {
  // A compact run is the bare slash command: no frame, no skill rewrite, no attachments.
  if (req.purpose === "compact") return req.prompt;
  let message = withSkillNamespace(req);
  if (req.attachments.length > 0) {
    const list = req.attachments.map((a) => `- ${a.path} (${a.mime})`).join("\n");
    message = `${message}\n\n${CLAUDE_ATTACHMENTS_LINE}\n${list}`;
  }
  return withRunContext(req, message, nonce);
}

/**
 * The child's env before PATH: through the model proxy (S-01) the run's env without credentials
 * plus the proxy's per-run token, else the run's env plus the sign-in.
 */
function childEnv(
  req: RunRequest,
  cacheEnv: Record<string, string>,
  auth: ClaudeAuth,
): Record<string, string> {
  const proxied = req.modelProxy ?? null;
  return proxied
    ? { ...CLAUDE_ADAPTER_ENV, ...withoutCredentials(req.env), ...cacheEnv, ...proxyEnv(proxied) }
    : { ...CLAUDE_ADAPTER_ENV, ...req.env, ...cacheEnv, ...authEnv(auth) };
}

export function createClaudeHarness(o: ClaudeHarnessOptions = {}): Harness {
  const binName = o.bin ?? "claude";
  const uuid = o.uuid ?? randomUUID;
  // Without a lender nothing but the run's env can carry a key, and `run` checks that.
  const credential: ClaudeCredential = o.credential ?? { apiKey: o.auth ? null : false };
  const observe = (auth: ClaudeAuth) => observeCredential(credential, auth);

  // Every run's env ends here: IS_SANDBOX is taken out whatever put it in (spike S8).
  // A computer run's PATH is the engine's, unchanged: the agent's shims first (design 3.3).
  const withPath = (env: Record<string, string>, computer = false): Record<string, string> => {
    const path = computer ? env.PATH : runPath(o.buildPath ?? [], env.PATH);
    return withoutForbidden(path === undefined ? env : { ...env, PATH: path });
  };

  /** Runs `fn` with the sign-in `env` needs: none when it carries a credential already. */
  function withAuthFor<T>(
    env: Record<string, string>,
    fn: (auth: ClaudeAuth) => Promise<T>,
  ): Promise<T> {
    if (hasTokenEnv(env) || !o.auth) return fn({ kind: "none" });
    return o.auth(fn);
  }

  /** A run's sign-in: none through the model proxy (S-01), which carries the credential instead. */
  const withRunAuth = <T>(req: RunRequest, fn: (auth: ClaudeAuth) => Promise<T>): Promise<T> =>
    req.modelProxy ? fn({ kind: "none" }) : withAuthFor(req.env, fn);

  async function prepareWith(
    req: RunRequest,
    conversationId: string,
    auth: ClaudeAuth,
  ): Promise<PreparedRun> {
    const summary = isAuxiliaryPurpose(req.purpose);
    const mode = req.conversationId ? "resume" : "start";
    const computer = computerRun(req);
    const bin = computer
      ? computerBin(binName, o.searchPath)
      : resolveBin(binName, [req.env.PATH, o.searchPath]);
    // Development: the space's own package caches, the only writable place besides the checkout.
    const cacheEnv = o.sandbox ? sandboxCacheEnv(req) : {};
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
      ...(o.log ? { log: o.log } : {}),
    });
    let args: string[];
    try {
      args = buildClaudeArgs({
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
    } catch (err) {
      // A refused run (S8, an untrusted resume) leaves none of its own files behind. The skills
      // folder in the space's state folder is shared and kept (`placeSkillsPlugin`).
      await removeRunFiles(files);
      throw err;
    }
    return {
      argv: [bin, ...args],
      stdin: promptWithAttachments(req),
      env: withPath(childEnv(req, cacheEnv, auth), computer),
      cleanup: () => removeRunFiles(files),
    };
  }

  async function run(req: RunRequest, mode: "start" | "resume"): Promise<RunHandle> {
    if (mode === "resume" && !req.conversationId)
      return failedHandle("cannot resume: no conversation id");
    const conversationId = mode === "resume" ? req.conversationId! : uuid();
    const r: RunRequest = mode === "start" ? { ...req, conversationId: null } : req;
    // The same line as the ACP base's, with this transport.
    o.log?.info(
      { runId: req.runId, harness: CLAUDE_HARNESS_ID, transport: "cli", computer: computerRun(req), autonomy: req.autonomy === true },
      "harness run start",
    );
    // The child is spawned inside the loan: a stored token reaches its env (proxy off) without
    // ever being returned. The handle that comes back holds no credential.
    try {
      return await withRunAuth(r, async (auth) => {
        observe(auth);
        if (uncappedOnApiKey(r, auth, credential)) return refused(API_KEY_NOT_SUBSCRIPTION);
        let prepared: PreparedRun;
        try {
          prepared = await prepareWith(r, conversationId, auth);
        } catch (err) {
          return refused(`claude: could not prepare the run (${errorMessage(err)})`);
        }
        // A fork gets a new conversation id from the CLI (system/init): it is reported from there.
        const forked = mode === "resume" && req.fork === true;
        const state = createStreamState({
          conversationId: forked ? null : conversationId,
          workdir: req.workdir,
          priorCostMicrousd: req.priorCostMicrousd,
          model: req.model,
        });
        return runHarnessProcess({
          req,
          prepared,
          name: "claude",
          // Known before the first byte (--session-id / --resume), so the engine can store it at once.
          initial: forked ? [] : [{ kind: "conversation", id: conversationId }],
          map: (message) => mapClaudeMessage(message, state),
          flush: () => closeOpenTools(state),
        });
      });
    } catch (err) {
      return failedHandle(`claude: could not read the sign-in (${errorMessage(err)})`);
    }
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
    return probeInLoan(
      (fn) => withAuthFor(opts.env, fn),
      (auth) => {
        observe(auth);
        return checkCli(bin, opts.env, auth);
      },
    );
  }

  return {
    id: CLAUDE_HARNESS_ID,
    name: "Claude Code",
    // A getter: the credential can change (a new key saved) without the plugin restarting.
    get billing() {
      return effectiveBilling(o.billing, credential);
    },
    // Prompts for its own tools go to polvo's `permission` tool exactly when configured to.
    capabilities: { ...CLAUDE_CAPABILITIES, permissionPrompt: o.permissionTool ?? false },
    modelHosts: CLAUDE_MODEL_HOSTS,
    models: () => Promise.resolve(CLAUDE_MODELS.map((m) => ({ ...m }))),
    probe,
    // Returns the child env: with a stored token and no proxy that is the credential, and a
    // guarded secret store refuses it. The engine never calls this; it uses start/resume, which
    // spawn inside the loan.
    prepare: (req) =>
      withRunAuth(req, (auth) => prepareWith(req, req.conversationId ?? uuid(), auth)),
    start: (req) => run(req, "start"),
    resume: (req) => run(req, "resume"),
    // S-01: a stored token or API key is proxied; a keychain login (development) is not. The
    // credential is lent to the engine's grant inside the loan; only the run token comes back.
    withUpstreamAuth: async <T>(fn: (auth: UpstreamAuth) => T | Promise<T>): Promise<T | null> => {
      const lend = o.auth;
      if (!lend) return null;
      return lend(async (auth) => {
        // The engine read `billing` before asking for this grant. If it said subscription (the
        // run has no dollar cap) and the key lent now is billed per token, no proxy token is
        // minted for it: the credential is marked, so the run is refused at its start and the
        // next one is metered.
        const plannedSubscription = effectiveBilling(o.billing, credential).mode === "subscription";
        observe(auth);
        if (plannedSubscription && isApiKeyAuth(auth))
          throw new ClaudeError("api_key_not_subscription", API_KEY_NOT_SUBSCRIPTION);
        const upstream = upstreamAuthOf(auth);
        return upstream ? await fn(upstream) : null;
      });
    },
  };
}

/**
 * Runs the probe's checks inside the sign-in loan, so only the health (no credential) comes back.
 * A sign-in that cannot be read is probed as none. Never throws.
 */
async function probeInLoan(
  lend: AuthLender,
  check: (auth: ClaudeAuth) => Promise<HarnessHealth>,
): Promise<HarnessHealth> {
  let lent = false;
  try {
    return await lend((auth) => {
      lent = true;
      return check(auth);
    });
  } catch (err) {
    if (!lent) return check({ kind: "none" });
    return {
      status: "unavailable",
      message: `The Claude Code check failed (${errorMessage(err)}).`,
    };
  }
}

/** `--version`, then whether the CLI is signed in: by a token in its env, or its own login. */
async function checkCli(
  bin: string,
  probeEnv: Record<string, string>,
  auth: ClaudeAuth,
): Promise<HarnessHealth> {
  const env = { ...CLAUDE_ADAPTER_ENV, ...probeEnv, ...authEnv(auth) };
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

/** The run env without any Claude credential variable (the proxy carries it instead). */
export function withoutCredentials(env: Record<string, string>): Record<string, string> {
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
      // ignore: not JSON on its own; the next candidate is tried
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
        // ignore: no JSON result is reported as "no result" just below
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
