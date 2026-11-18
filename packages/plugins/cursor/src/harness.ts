// The Cursor harness: `cursor-agent -p --output-format stream-json` behind harness contract v2.
// See the README for what was verified on the real CLI and what was read from its bundle.
import { accessSync, constants } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative, sep } from "node:path";

import type {
  Harness,
  HarnessBilling,
  HarnessCapabilities,
  HarnessEvent,
  HarnessHealth,
  HarnessModel,
  Logger,
  PreparedRun,
  RunHandle,
  RunRequest,
} from "@polvo/kernel";
import {
  buildHarnessEnv,
  execCapture,
  failedHandle,
  runHarnessProcess,
} from "@polvo/kernel/harness";

import {
  authEnv,
  hasKeyEnv,
  NOT_SIGNED_IN,
  parseSignedIn,
  SIGNED_OUT_STDERR,
  type AuthLender,
  type CursorAuth,
} from "./auth.js";
import { keepsChats, removeRunFiles, writeRunFilesKeeping } from "./files.js";
import { toolsRunEnv } from "./mcp.js";
import { createModelCache, type ModelCache } from "./model-cache.js";
import { CURSOR_DEFAULT_MODEL, mergeModels, parseModelList, RETIRED_MODELS } from "./models.js";
import {
  cursorCliConfig,
  extraDirsOf,
  refuseHomeExec,
  repoPermissionFiles,
  repoPermissionsRefused,
} from "./permissions.js";
import { composePrompt } from "./prompt.js";
import {
  createStreamState,
  flushStream,
  mapCursorMessage,
  noResultDetail,
  noteErrorLine,
} from "./stream.js";

export const CURSOR_HARNESS_ID = "cursor";

/**
 * What has been checked against a real, signed-in CLI. Each flag turns a capability on, and a
 * flag goes true only after a run has shown it (README, "Turning a capability on").
 * - `resume`: `--resume <chatId>` continues a chat in print mode. The 2025.09.12 bundle has the
 *   code path; no run in development has shown it. The plugin switches it on per space when the
 *   owner's "Check continue" passed on the installed CLI (resume-check.ts).
 * - `partialOutput`: the CLI takes `--stream-partial-output` (not in 2025.09.12).
 * - `tools`: polvo's app tools through a per-run `$HOME/.cursor/mcp.json` and exact
 *   `Mcp(polvo:<tool>)` allow rules (seen on the homelab with 2026.11.10, architecture C §4). The
 *   plugin switches it on per space when "Polvo's tools" is on and the owner's "Check tools"
 *   passed on the installed CLI (mcp-check.ts).
 */
export interface CursorFeatures {
  resume: boolean;
  partialOutput: boolean;
  tools: boolean;
}

/** Nothing verified yet: the CLI on the development machine is signed out and would not update. */
export const CURSOR_VERIFIED_FEATURES: Readonly<CursorFeatures> = {
  resume: false,
  partialOutput: false,
  tools: false,
};

/**
 * The features a harness uses, read each time they are asked for: the plugin may pass a getter
 * (`resume` changes when a check passes or a health check reads a new CLI version), so they are
 * never copied out of `f`.
 */
export function liveFeatures(f: Partial<CursorFeatures> = {}): CursorFeatures {
  return {
    get resume() {
      return f.resume ?? CURSOR_VERIFIED_FEATURES.resume;
    },
    get partialOutput() {
      return f.partialOutput ?? CURSOR_VERIFIED_FEATURES.partialOutput;
    },
    get tools() {
      return f.tools ?? CURSOR_VERIFIED_FEATURES.tools;
    },
  };
}

/**
 * How long the MCP proxy holds an app tool call before answering with a handle (`wait`). Cursor
 * 2026.11.10 gave up on a tool that never answered with "MCP error -32001: Request timed out",
 * about 60s in (architecture C §4; the exact figure is unverified), so the hold ends well before.
 */
export const CURSOR_TOOL_CALL_HOLD_MS = 40_000;

/**
 * What the plugin last learnt about the installed CLI, shared by the harness a space registers and
 * the ones its health checks build: each probe records the version it read.
 */
export interface CursorCli {
  version: string | null;
}

export const createCursorCli = (version: string | null = null): CursorCli => ({ version });

/**
 * `--add-dir <path>` ("Add an additional workspace root directory", repeatable): in 2026.11.10,
 * not in 2025.09.12. Taken as 2026 and later; an unknown version says no.
 */
export function supportsAddDir(version: string | null): boolean {
  const year = version ? Number(/^(\d{4})\./.exec(version)?.[1]) : NaN;
  return Number.isFinite(year) && year >= 2026;
}

export function cursorCapabilities(
  f: CursorFeatures,
  cli: CursorCli = createCursorCli(),
): HarnessCapabilities {
  const caps: HarnessCapabilities = {
    resume: f.resume,
    // Live, below: on only where the owner switched "Polvo's tools" on and "Check tools" passed.
    tools: false,
    cost: "none",
    usage: false,
    textDeltas: f.partialOutput,
    // Cursor's docs say the agent reads images named in the prompt; not shown with polvo yet.
    images: false,
    hardBudget: false,
    toolCallHoldMs: CURSOR_TOOL_CALL_HOLD_MS,
    contextUsage: false,
    compaction: "engine",
    // Not for untrusted content (design §6.5, S-02). Cursor's reads cannot be confined to the
    // checkout: a deny beats any allow, so the root that holds the checkout (all of /Users in
    // development) stays readable, and what it read could leave in the review text. Its rules are
    // read from its bundle, not seen in a run, and app tools (and so a model proxy) don't work.
    untrusted: false,
  };
  // The agent's other folders (`--add-dir`), when the CLI last probed has the flag. Read live, so
  // a health check after a CLI update turns it on without re-enabling the plugin.
  Object.defineProperty(caps, "extraDirs", {
    enumerable: true,
    get: () => supportsAddDir(cli.version),
  });
  // Live too: the plugin's "Continue chats" goes off when a health check reads another version.
  Object.defineProperty(caps, "resume", { enumerable: true, get: () => f.resume });
  // Live as well, for the same reason. App approvals are decided on the host (the proxy holds the
  // call), so `permissionPrompt` stays unset: Cursor's own tools still cannot ask.
  Object.defineProperty(caps, "tools", { enumerable: true, get: () => f.tools });
  return caps;
}

/** The sentence the app shows about what Cursor runs cannot do. */
export const CURSOR_LIMITS =
  "Cursor can't ask before it acts: it edits files only inside the agent's folders, runs only a short list of build commands, can't use polvo's tools, and starts each message as a fresh chat.";

/** The same in development (`POLVO_ISOLATION=none`), where Cursor has no shell sandbox. */
export const CURSOR_DEV_LIMITS =
  "On this computer Cursor runs as you with no sandbox around its commands: polvo can't stop an allowed command from reading or changing anything your account can, and Cursor can read files anywhere except a few credential folders. So it may not run node, npm, npx or pnpm here; polvo-site still runs and builds the page's own code. It can't ask before it acts, can't use polvo's tools, and starts each message as a fresh chat.";

const FRESH_CHAT = "starts each message as a fresh chat";
const NO_TOOLS = ", can't use polvo's tools";

/**
 * The limits sentence; with "Continue chats" in effect it no longer says every message is fresh,
 * and with "Polvo's tools" in effect it no longer says the tools are out of reach.
 */
export const cursorLimits = (development: boolean, resume = false, tools = false): string => {
  let limits = development ? CURSOR_DEV_LIMITS : CURSOR_LIMITS;
  if (resume) limits = limits.replace(FRESH_CHAT, "continues each chat (experimental)");
  if (tools) limits = limits.replace(NO_TOOLS, "");
  return limits;
};

/**
 * Hosts the CLI talks to. Seen through a logging proxy on 2026.11.10 (one `-p` run): api2.cursor.sh
 * (auth, models, config) and agentn.global.api5.cursor.sh (the agent stream; the name looks
 * regional, hence the wildcard). repo42.cursor.sh is the indexing backend, from the 2025 bundle.
 */
export const CURSOR_MODEL_HOSTS = ["api2.cursor.sh", "*.api5.cursor.sh", "repo42.cursor.sh"];

export interface CursorHarnessOptions {
  /** The binary: an absolute path, or a name looked up on the run's PATH, then on `searchPath`. */
  bin?: string;
  searchPath?: string;
  /**
   * Lends how runs sign in, once per run, for the length of one call (see `AuthLender`). Skipped
   * when `req.env` already carries a key.
   */
  auth?: AuthLender;
  /** Extra commands edit runs may use, as Shell(...) bodies such as `make` or `cargo:build*`. */
  extraShellAllow?: string[];
  /** Development (`POLVO_ISOLATION=none`): no shell sandbox, so a shorter command list. */
  development?: boolean;
  /** Directories of node, npm/pnpm and git, from the host: put first on the run's PATH. */
  buildPath?: string[];
  /** The plugin's "Default model" setting; without it the CLI uses the account's own pick. */
  defaultModel?: string | null;
  /**
   * Defaults to CURSOR_VERIFIED_FEATURES. Only a verification run may say more. Read live
   * (`liveFeatures`): a getter here is asked again at every run.
   */
  features?: Partial<CursorFeatures>;
  /**
   * Where `models()` keeps the live list. The plugin passes one per space, so a health check can
   * refresh it; without it the harness keeps its own.
   */
  modelCache?: ModelCache;
  /** The CLI version seen by the last probe; the plugin passes one per space. */
  cli?: CursorCli;
  /** How the owner pays (plugin settings). Absent: metered, estimate factor 1. */
  billing?: HarnessBilling;
  /** Where a run that goes without its chat folder says so (the plugin's space log). */
  log?: Pick<Logger, "warn">;
}

/** A run ready to spawn; `resumable`: its chat outlives it. `notice`: told at its start. */
type Prepared = { run: PreparedRun; resumable: boolean; notice: string | null };

/** How long `cursor-agent --list-models` may take before the curated list is used. */
export const CURSOR_LIST_MODELS_TIMEOUT_MS = 20_000;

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

export function runPath(buildPath: string[], runPathValue: string | undefined): string | undefined {
  if (buildPath.length === 0) return runPathValue;
  const dirs = [...buildPath, ...(runPathValue ? runPathValue.split(delimiter) : [])];
  return [...new Set(dirs.filter(Boolean))].join(delimiter);
}

/** `2025.09.12-4852336` from `--version`. */
export function parseVersion(stdout: string): string | null {
  return /\d{4}\.\d{1,2}\.\d{1,2}(?:-[0-9a-f]+)?/.exec(stdout)?.[0] ?? null;
}

/**
 * Argv after the binary. No prompt (stdin), no key (env), never --force or --yolo.
 *
 * `--trust`: 2026.11 print mode stops on a workspace-trust prompt and exits 1 unless the directory
 * is trusted. It trusts only the cwd, which is the run's own checkout or scratch folder, and
 * grants no permission: what may run or be written is still the cli-config.json allow/deny list.
 * 2025.09.12 does not know the flag (it answers "unknown option"); that version is not supported.
 *
 * The model: the request's, else the plugin default, else `auto`. Always passed, so an account
 * whose own default is a retired model (sonnet-4 answers "Provider Error") still runs.
 *
 * App tools need no flag: `--approve-mcps` is never passed. On 2026.11.10 it let `curl` run with
 * no allow rule (architecture C §4); the per-run `Mcp(polvo:<tool>)` rules are enough.
 */
export function buildCursorArgs(o: {
  req: RunRequest;
  mode: "start" | "resume";
  features: CursorFeatures;
  /** The plugin's default model, when the request names none. */
  defaultModel?: string | null;
}): string[] {
  const args = ["-p", "--trust", "--output-format", "stream-json"];
  if (o.features.partialOutput) args.push("--stream-partial-output");
  if (o.mode === "resume" && o.req.conversationId) args.push("--resume", o.req.conversationId);
  args.push("--model", o.req.model ?? o.defaultModel ?? CURSOR_DEFAULT_MODEL);
  // The agent's other folders (2026.x). The caller drops them when the CLI lacks the flag.
  for (const d of extraDirsOf(o.req)) args.push("--add-dir", d);
  return args;
}

/** `env` with the build path prepended to PATH, when there is one. */
function envWithBuildPath(
  buildPath: string[] | undefined,
  env: Record<string, string>,
): Record<string, string> {
  const path = runPath(buildPath ?? [], env.PATH);
  return path === undefined ? env : { ...env, PATH: path };
}

export function createCursorHarness(o: CursorHarnessOptions = {}): Harness {
  const binName = o.bin ?? "cursor-agent";
  const features = liveFeatures(o.features);
  const cli = o.cli ?? createCursorCli();
  const capabilities = cursorCapabilities(features, cli);
  const withPath = (env: Record<string, string>) => envWithBuildPath(o.buildPath, env);

  /** Runs `fn` with the sign-in `env` needs: none when it carries a key already. */
  function withAuthFor<T>(
    env: Record<string, string>,
    fn: (auth: CursorAuth) => Promise<T>,
  ): Promise<T> {
    if (hasKeyEnv(env) || !o.auth) return fn({ kind: "none" });
    return o.auth(fn);
  }

  // Returns the child env: with a stored key that is the credential, and a guarded secret store
  // refuses it. The engine never calls this; it uses start/resume, which spawn inside the loan.
  const prepare = (req: RunRequest): Promise<PreparedRun> =>
    withAuthFor(req.env, async (auth) => (await prepareWith(req, auth)).run);

  async function prepareWith(asked: RunRequest, auth: CursorAuth): Promise<Prepared> {
    // Extra folders only when this CLI takes `--add-dir`; never for an untrusted run.
    const req: RunRequest = {
      ...asked,
      extraDirs: capabilities.extraDirs ? extraDirsOf(asked) : [],
    };
    const summary = req.purpose === "summary";
    const mode = req.conversationId ? "resume" : "start";
    const childEnv = { ...req.env, ...authEnv(auth) };
    // Polvo's tools: only while switched on and checked, never for a summary or an untrusted run.
    const mcp =
      capabilities.tools && req.mcp && !summary && req.profile !== "untrusted" ? req.mcp : null;
    const bin = resolveBin(binName, [req.env.PATH, o.searchPath]);
    // S-02: cursor-agent merges allow rules from these files. Refused before anything is written.
    // The extra folders too: whether 2026.x merges `.cursor/cli.json` from an added root is unknown.
    const stops = [childEnv.HOME, req.home].filter((h): h is string => Boolean(h));
    const planted = (
      await Promise.all(
        [req.workdir, ...(req.extraDirs ?? [])].map((d) => repoPermissionFiles(d, stops)),
      )
    ).flat();
    if (planted.length)
      throw new Error(
        repoPermissionsRefused(
          planted.map((f) => (f.startsWith(req.workdir + sep) ? relative(req.workdir, f) : f)),
        ),
      );
    // F1: the scan above stops at HOME, but the CLI reads `<HOME>/.cursor/mcp.json` itself and
    // starts what it lists. Checked on the HOME the run would otherwise use (and the space's)
    // before a tools run's own HOME is written: a planted file refuses every run, polvo's never.
    // As the run user when there is one: the host cannot look inside a users-mode space HOME.
    await refuseHomeExec(stops, { runAs: req.runAs });
    // Chats are kept in `<stateDir>/cursor/<sha16>` (CURSOR_CONFIG_DIR), not under HOME, so a run
    // with polvo's tools (a new HOME per attempt) continues its chat the same way.
    const { files, resumable, notice } = await writeRunFilesKeeping(req, {
      keep: keepsChats(req, features.resume),
      resuming: mode === "resume",
      log: o.log,
      withSkills: !summary,
      tools: mcp
        ? {
            mcp,
            signInFrom:
              auth.kind === "apiKey" || hasKeyEnv(req.env) ? null : (childEnv.HOME ?? null),
          }
        : null,
      config: ({ configDir, skillsDir, home }) =>
        cursorCliConfig({
          req,
          configDir,
          skillsDir,
          home: childEnv.HOME ?? null,
          runHome: home,
          mcpTools: mcp?.tools ?? [],
          extraShellAllow: o.extraShellAllow ?? [],
          development: o.development ?? false,
        }),
    });
    // With tools the CLI gets the attempt's own HOME, which holds `.cursor/mcp.json`.
    const env = files.home ? toolsRunEnv(childEnv, files.home, mcp!.url, req.home) : childEnv;
    return {
      resumable,
      notice,
      run: {
        argv: [
          bin,
          ...buildCursorArgs({ req, mode, features, defaultModel: o.defaultModel ?? null }),
        ],
        stdin: composePrompt(req, files.skills),
        env: withPath({
          ...env,
          // Config, permissions, chats and per-project state (CURSOR_DATA_DIR) stay out of ~/.cursor.
          CURSOR_CONFIG_DIR: files.configDir,
          CURSOR_DATA_DIR: files.configDir,
        }),
        cleanup: () => removeRunFiles(files),
      },
    };
  }

  async function run(req: RunRequest, mode: "start" | "resume"): Promise<RunHandle> {
    if (mode === "resume") {
      if (!capabilities.resume)
        throw new Error("cursor: resuming a chat is not verified for this CLI yet");
      if (!req.conversationId) return failedHandle("cannot resume: no conversation id");
    }
    const chosen = await usableModel(req.model ?? o.defaultModel ?? null, modelCache);
    const r: RunRequest = {
      ...req,
      model: chosen.model,
      ...(mode === "start" ? { conversationId: null } : {}),
    };
    // The child is spawned inside the loan: a stored key reaches its env without ever being
    // returned. The handle that comes back holds no credential.
    try {
      return await withAuthFor(r.env, async (auth) => {
        let prepared: Prepared;
        try {
          prepared = await prepareWith(r, auth);
        } catch (err) {
          return failedHandle(
            `cursor: could not prepare the run (${err instanceof Error ? err.message : String(err)})`,
          );
        }
        return spawnRun({
          req: r,
          prepared: prepared.run,
          auth,
          features,
          resumable: prepared.resumable,
          notices: [chosen.notice, prepared.notice].filter((n): n is string => n !== null),
        });
      });
    } catch (err) {
      return failedHandle(
        `cursor: could not read the sign-in (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  const modelCache =
    o.modelCache ??
    createModelCache({
      load: () =>
        listLiveModels({
          bin: binName,
          searchPath: o.searchPath,
          buildPath: o.buildPath,
          lend: (fn) => withAuthFor({}, fn),
        }),
    });

  async function probe(opts: {
    binary?: string;
    env: Record<string, string>;
  }): Promise<HarnessHealth> {
    const bin = resolveBin(opts.binary ?? binName, [opts.env.PATH, o.searchPath]);
    if (!bin.includes("/") || !isExecutable(bin))
      return {
        status: "unavailable",
        message: `The Cursor CLI (${opts.binary ?? binName}) was not found. Install it (https://cursor.com/cli) or set its path in the plugin settings.`,
      };
    return probeInLoan(
      (fn) => withAuthFor(opts.env, fn),
      (auth) => probeAs(bin, opts.env, auth, cli),
    );
  }

  return {
    id: CURSOR_HARNESS_ID,
    name: "Cursor",
    capabilities,
    ...(o.billing ? { billing: o.billing } : {}),
    modelHosts: CURSOR_MODEL_HOSTS,
    models: () => modelCache.get(),
    probe,
    prepare,
    start: (req) => run(req, "start"),
    resume: (req) => run(req, "resume"),
  };
}

/** Spawns a prepared run and maps its stream; inside the sign-in loan (`auth` is only read). */
function spawnRun(o: {
  req: RunRequest;
  prepared: PreparedRun;
  auth: CursorAuth;
  features: CursorFeatures;
  /** The chat is kept past the run (`Prepared.resumable`). */
  resumable: boolean;
  notices: string[];
}): RunHandle {
  const { req, prepared, auth } = o;
  const state = createStreamState({
    conversationId: req.conversationId,
    workdir: req.workdir,
    partialOutput: o.features.partialOutput,
  });
  const initial: HarnessEvent[] = [
    ...(req.conversationId ? [{ kind: "conversation" as const, id: req.conversationId }] : []),
    ...o.notices.map((message) => ({ kind: "error" as const, message, fatal: false })),
  ];
  // Without resume the chat lives in the runDir and is removed with the run: its id is not
  // reported, so a session never keeps an id that a later resume could not find.
  const resumable = o.resumable;
  let detail: string | null = null;
  // Set once the handle exists; a line is never read before that.
  let stopChild = (): void => undefined;
  const handle = runHarnessProcess({
    req,
    prepared,
    name: "cursor-agent",
    initial,
    map: (message) => {
      const events = mapCursorMessage(message, state).filter(
        (ev) => resumable || ev.kind !== "conversation",
      );
      // The CLI answers in another chat than the one asked for: stopped before it says or does
      // anything (init comes first), so the engine's fresh start can take over.
      if (state.chatMismatch) stopChild();
      return events;
    },
    rawLine: (line) => noteErrorLine(state, line),
    flush: (exit) => {
      const out = flushStream(state);
      if (state.gotResult) return out;
      if (SIGNED_OUT_STDERR.test(exit.stderrTail))
        out.push({ kind: "error", message: NOT_SIGNED_IN, fatal: false });
      detail = noResultDetail({
        errorLines: state.errorLines,
        stderrTail: exit.stderrTail,
        secrets: auth.kind === "apiKey" ? [auth.value] : [],
      });
      return out;
    },
  });
  let stopping = false;
  stopChild = () => {
    if (stopping) return;
    stopping = true;
    void handle.cancel().catch(() => undefined);
  };
  return withNoResultDetail(handle, () => detail);
}

/**
 * The model a run is given: the one asked for, unless it is retired or a live list says the
 * account does not offer it; then `auto`, with a notice. Nothing named: `auto`.
 */
export async function usableModel(
  asked: string | null,
  cache: Pick<ModelCache, "known">,
): Promise<{ model: string; notice: string | null }> {
  if (!asked) return { model: CURSOR_DEFAULT_MODEL, notice: null };
  const offered = RETIRED_MODELS.has(asked) ? false : await cache.known(asked).catch(() => null);
  if (offered !== false) return { model: asked, notice: null };
  return {
    model: CURSOR_DEFAULT_MODEL,
    notice: `Cursor does not offer the model "${asked}", so this run uses ${CURSOR_DEFAULT_MODEL} (Cursor's own pick). Pick a current model for this agent or in the Cursor plugin settings.`,
  };
}

const NO_RESULT = "cursor-agent exited without a result";

/**
 * Adds why to the kernel's "cursor-agent exited without a result (code 1, ...)" fatal error, from
 * what the CLI printed (see `noResultDetail`), so the run's error says more than an exit code.
 */
export function withNoResultDetail(handle: RunHandle, detail: () => string | null): RunHandle {
  async function* events(): AsyncGenerator<HarnessEvent> {
    for await (const ev of handle.events) {
      const why =
        ev.kind === "error" && ev.fatal && ev.message.startsWith(NO_RESULT) ? detail() : null;
      yield why && ev.kind === "error" ? { ...ev, message: `${ev.message}: ${why}` } : ev;
    }
  }
  return { ...handle, events: events() };
}

/**
 * The account's models from `cursor-agent --list-models`, merged with the curated metadata; null
 * when the CLI cannot list (missing, too old: 2025.09.12 answers "unknown option", signed out,
 * offline, timed out). Spawned inside the sign-in loan like a run, with a throwaway HOME and config
 * dir; only parsed ids and names come back out of the loan, never the key.
 */
export async function listLiveModels(o: {
  bin: string;
  searchPath?: string | undefined;
  lend: AuthLender;
  buildPath?: string[] | undefined;
  timeoutMs?: number;
}): Promise<HarnessModel[] | null> {
  const home = await mkdtemp(join(tmpdir(), "polvo-cursor-models-"));
  try {
    const base = buildHarnessEnv({ home });
    const bin = resolveBin(o.bin, [base.PATH, o.searchPath]);
    if (!bin.includes("/") || !isExecutable(bin)) return null;
    const live = await o.lend(async (auth) => {
      const env = {
        ...base,
        ...authEnv(auth),
        CURSOR_CONFIG_DIR: home,
        CURSOR_DATA_DIR: home,
      };
      const out = await execCapture(bin, ["--list-models"], {
        env: envWithBuildPath(o.buildPath, env),
        cwd: home,
        timeoutMs: o.timeoutMs ?? CURSOR_LIST_MODELS_TIMEOUT_MS,
      });
      if (!out.ok) return [];
      const key = auth.kind === "apiKey" ? auth.value : null;
      // A CLI that echoed the key would have it refused by the store's guard; drop such lines here.
      return parseModelList(out.stdout).filter(
        (m) => !key || (!m.id.includes(key) && !m.name.includes(key)),
      );
    });
    return live.length ? mergeModels(live) : null;
  } catch {
    return null;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/**
 * Runs the probe's checks inside the sign-in loan, so only the health (no credential) comes back.
 * A sign-in that cannot be read is probed as none. Never throws.
 */
async function probeInLoan(
  lend: AuthLender,
  check: (auth: CursorAuth) => Promise<HarnessHealth>,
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
      message: `The Cursor check failed (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}

async function probeAs(
  bin: string,
  env: Record<string, string>,
  auth: CursorAuth,
  cli?: CursorCli,
): Promise<HarnessHealth> {
  // The CLI creates or repairs cli-config.json in its config dir on start: point it at a
  // throwaway directory so a probe never touches ~/.cursor.
  const configDir = await mkdtemp(join(tmpdir(), "polvo-cursor-probe-"));
  try {
    return await probeWith(
      bin,
      {
        ...env,
        ...authEnv(auth),
        CURSOR_CONFIG_DIR: configDir,
        CURSOR_DATA_DIR: configDir,
      },
      cli,
    );
  } finally {
    await rm(configDir, { recursive: true, force: true });
  }
}

async function probeWith(
  bin: string,
  env: Record<string, string>,
  cli?: CursorCli,
): Promise<HarnessHealth> {
  const version = await execCapture(bin, ["--version"], { env, timeoutMs: 15_000 });
  if (!version.ok)
    return { status: "unavailable", message: `The Cursor CLI did not start (${version.error}).` };
  const v = parseVersion(version.stdout);
  if (cli) cli.version = v;
  const named = v ? `Cursor Agent ${v}` : "Cursor Agent";
  const withVersion = (h: HarnessHealth): HarnessHealth => (v ? { ...h, version: v } : h);
  if (hasKeyEnv(env))
    return withVersion({
      status: "ok",
      message: `${named}, with an API key. The key is checked on the first run.`,
    });
  // `status` reads the stored tokens only (2025.09.12). Its output is parsed, never shown.
  const status = await execCapture(bin, ["status"], { env, timeoutMs: 15_000 });
  if (parseSignedIn(status.stdout) === true)
    return withVersion({
      status: "ok",
      message: `${named}, signed in with the account of the user running polvo.`,
    });
  return withVersion({ status: "unavailable", message: NOT_SIGNED_IN });
}

/**
 * `cursor-agent --version` alone, without a sign-in: so a space knows its CLI's flags before the
 * first health check. A throwaway HOME and config dir, as a probe. Null when it cannot tell.
 */
export async function readCliVersion(o: {
  bin: string;
  searchPath?: string | undefined;
  timeoutMs?: number;
}): Promise<string | null> {
  const home = await mkdtemp(join(tmpdir(), "polvo-cursor-version-"));
  try {
    const env = buildHarnessEnv({ home });
    const bin = resolveBin(o.bin, [env.PATH, o.searchPath]);
    if (!bin.includes("/") || !isExecutable(bin)) return null;
    const out = await execCapture(bin, ["--version"], {
      env: { ...env, CURSOR_CONFIG_DIR: home, CURSOR_DATA_DIR: home },
      cwd: home,
      timeoutMs: o.timeoutMs ?? 15_000,
    });
    return out.ok ? parseVersion(out.stdout) : null;
  } catch {
    return null;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export interface DeepCheckResult {
  ok: boolean;
  message: string;
}

/**
 * The owner's "Send a test prompt": one trivial prompt in an empty temporary folder, with no shell
 * and no writes allowed, and its config and chat removed afterwards. Only run when the owner asks.
 */
export async function deepCheck(o: {
  bin: string;
  env: Record<string, string>;
  timeoutMs?: number;
}): Promise<DeepCheckResult> {
  const root = await mkdtemp(join(tmpdir(), "polvo-cursor-check-"));
  try {
    const harness = createCursorHarness({ bin: o.bin });
    // A refusal (F1: a file in HOME's .cursor that would start a program) is the answer.
    let prepared: PreparedRun;
    try {
      prepared = await harness.prepare({
        runId: "deep-check",
        prompt: "Reply with the single word ok.",
        attachments: [],
        workdir: root,
        home: o.env.HOME ?? root,
        runDir: root,
        conversationId: null,
        model: null,
        instructions: "",
        skills: [],
        mcp: null,
        permission: "read",
        network: false,
        env: o.env,
        limits: {
          timeoutMs: 90_000,
          idleTimeoutMs: 90_000,
          maxTurns: 1,
          maxCostMicrousd: 0,
          killGraceMs: 1_000,
        },
        priorCostMicrousd: 0,
        runAs: null,
        purpose: "summary",
      });
    } catch (err) {
      return {
        ok: false,
        message: `The test prompt could not run (${err instanceof Error ? err.message : String(err)})`,
      };
    }
    const [bin, ...args] = prepared.argv;
    const out = await execCapture(
      bin!,
      args.map((a) => (a === "stream-json" ? "json" : a)),
      {
        env: prepared.env,
        cwd: root,
        stdin: prepared.stdin ?? "",
        timeoutMs: o.timeoutMs ?? 90_000,
      },
    );
    const result = ((): { type?: unknown; is_error?: unknown } | null => {
      try {
        const v = JSON.parse(out.stdout.trim().split("\n").at(-1) ?? "") as {
          type?: unknown;
          is_error?: unknown;
        } | null;
        return v && typeof v === "object" && v.type === "result" ? v : null;
      } catch {
        return null;
      }
    })();
    if (result && result.is_error !== true && out.ok)
      return { ok: true, message: "Cursor answered a test prompt." };
    if (SIGNED_OUT_STDERR.test(out.stderr)) return { ok: false, message: NOT_SIGNED_IN };
    return { ok: false, message: `The test prompt failed (${out.error ?? "no result"}).` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
