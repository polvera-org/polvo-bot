// The Cursor harness: `cursor-agent -p --output-format stream-json` behind harness contract v2.
// See the README for what was verified on the real CLI and what was read from its bundle.
import { accessSync, constants } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative, sep } from "node:path";

import type {
  Harness,
  HarnessCapabilities,
  HarnessEvent,
  HarnessHealth,
  HarnessModel,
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
import { removeRunFiles, writeRunFiles } from "./files.js";
import { createModelCache, type ModelCache } from "./model-cache.js";
import { mergeModels, parseModelList } from "./models.js";
import { cursorCliConfig, repoPermissionFiles, repoPermissionsRefused } from "./permissions.js";
import { composePrompt } from "./prompt.js";
import { createStreamState, flushStream, mapCursorMessage } from "./stream.js";

export const CURSOR_HARNESS_ID = "cursor";

/**
 * What has been checked against a real, signed-in CLI. Each flag turns a capability on, and a
 * flag goes true only after a run has shown it (README, "Turning a capability on").
 * - `resume`: `--resume <chatId>` continues a chat in print mode. The 2025.09.12 bundle has the
 *   code path; no run has shown it.
 * - `partialOutput`: the CLI takes `--stream-partial-output` (not in 2025.09.12).
 */
export interface CursorFeatures {
  resume: boolean;
  partialOutput: boolean;
}

/** Nothing verified yet: the CLI on the development machine is signed out and would not update. */
export const CURSOR_VERIFIED_FEATURES: Readonly<CursorFeatures> = {
  resume: false,
  partialOutput: false,
};

/** Unknown for this CLI; the architecture's default for a harness whose timeout is unknown. */
export const CURSOR_TOOL_CALL_HOLD_MS = 45_000;

export function cursorCapabilities(f: CursorFeatures): HarnessCapabilities {
  return {
    resume: f.resume,
    // Without --force, print mode refuses every MCP call (no allow rule applies to them in
    // 2025.09.12), and --force is never used. So the app's tools cannot be offered.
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
}

/** The sentence the app shows about what Cursor runs cannot do. */
export const CURSOR_LIMITS =
  "Cursor can't ask before it acts: it edits files only inside the conversation's folder, runs only a short list of build commands, can't use polvo's tools, and starts each message as a fresh chat.";

/** The same in development (`POLVO_ISOLATION=none`), where Cursor has no shell sandbox. */
export const CURSOR_DEV_LIMITS =
  "On this computer Cursor runs as you with no sandbox around its commands: polvo can't stop an allowed command from reading or changing anything your account can, and Cursor can read files anywhere except a few credential folders. So it may not run node, npm, npx or pnpm here; polvo-site still runs and builds the page's own code. It can't ask before it acts, can't use polvo's tools, and starts each message as a fresh chat.";

export const cursorLimits = (development: boolean): string =>
  development ? CURSOR_DEV_LIMITS : CURSOR_LIMITS;

/**
 * Hosts the CLI talks to, from the 2025.09.12 bundle: the agent backend and the repository
 * indexing backend. Not yet observed through a logging proxy.
 */
export const CURSOR_MODEL_HOSTS = ["api2.cursor.sh", "repo42.cursor.sh"];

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
  /** Defaults to CURSOR_VERIFIED_FEATURES. Only a verification run may say more. */
  features?: Partial<CursorFeatures>;
  /**
   * Where `models()` keeps the live list. The plugin passes one per space, so a health check can
   * refresh it; without it the harness keeps its own.
   */
  modelCache?: ModelCache;
}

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

/** Argv after the binary. No prompt (stdin), no key (env), never --force. */
export function buildCursorArgs(o: {
  req: RunRequest;
  mode: "start" | "resume";
  features: CursorFeatures;
  /** The plugin's default model, when the request names none. */
  defaultModel?: string | null;
}): string[] {
  const args = ["-p", "--output-format", "stream-json"];
  if (o.features.partialOutput) args.push("--stream-partial-output");
  if (o.mode === "resume" && o.req.conversationId) args.push("--resume", o.req.conversationId);
  const model = o.req.model ?? o.defaultModel ?? null;
  if (model) args.push("--model", model);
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
  const features: CursorFeatures = { ...CURSOR_VERIFIED_FEATURES, ...o.features };
  const capabilities = cursorCapabilities(features);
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
    withAuthFor(req.env, (auth) => prepareWith(req, auth));

  async function prepareWith(req: RunRequest, auth: CursorAuth): Promise<PreparedRun> {
    const summary = req.purpose === "summary";
    const mode = req.conversationId ? "resume" : "start";
    const childEnv = { ...req.env, ...authEnv(auth) };
    const bin = resolveBin(binName, [req.env.PATH, o.searchPath]);
    // S-02: cursor-agent merges allow rules from these files. Refused before anything is written.
    const planted = await repoPermissionFiles(
      req.workdir,
      [childEnv.HOME, req.home].filter((h): h is string => Boolean(h)),
    );
    if (planted.length)
      throw new Error(
        repoPermissionsRefused(
          planted.map((f) => (f.startsWith(req.workdir + sep) ? relative(req.workdir, f) : f)),
        ),
      );
    const files = await writeRunFiles(req, {
      persistentConfig: features.resume,
      withSkills: !summary,
      config: ({ configDir, skillsDir }) =>
        cursorCliConfig({
          req,
          configDir,
          skillsDir,
          home: childEnv.HOME ?? null,
          extraShellAllow: o.extraShellAllow ?? [],
          development: o.development ?? false,
        }),
    });
    return {
      argv: [
        bin,
        ...buildCursorArgs({ req, mode, features, defaultModel: o.defaultModel ?? null }),
      ],
      stdin: composePrompt(req, files.skills),
      env: withPath({
        ...childEnv,
        // Config, permissions, chats and per-project state (CURSOR_DATA_DIR) stay out of ~/.cursor.
        CURSOR_CONFIG_DIR: files.configDir,
        CURSOR_DATA_DIR: files.configDir,
      }),
      cleanup: () => removeRunFiles(files),
    };
  }

  async function run(req: RunRequest, mode: "start" | "resume"): Promise<RunHandle> {
    if (mode === "resume") {
      if (!capabilities.resume)
        throw new Error("cursor: resuming a chat is not verified for this CLI yet");
      if (!req.conversationId) return failedHandle("cannot resume: no conversation id");
    }
    const r: RunRequest = mode === "start" ? { ...req, conversationId: null } : req;
    // The child is spawned inside the loan: a stored key reaches its env without ever being
    // returned. The handle that comes back holds no credential.
    try {
      return await withAuthFor(r.env, async (auth) => {
        let prepared: PreparedRun;
        try {
          prepared = await prepareWith(r, auth);
        } catch (err) {
          return failedHandle(
            `cursor: could not prepare the run (${err instanceof Error ? err.message : String(err)})`,
          );
        }
        const state = createStreamState({
          conversationId: r.conversationId,
          workdir: req.workdir,
          partialOutput: features.partialOutput,
        });
        const initial: HarnessEvent[] = r.conversationId
          ? [{ kind: "conversation", id: r.conversationId }]
          : [];
        return runHarnessProcess({
          req,
          prepared,
          name: "cursor-agent",
          initial,
          map: (message) => mapCursorMessage(message, state),
          flush: (exit) => {
            const out = flushStream(state);
            if (!state.gotResult && SIGNED_OUT_STDERR.test(exit.stderrTail))
              out.push({ kind: "error", message: NOT_SIGNED_IN, fatal: false });
            return out;
          },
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
      (auth) => probeAs(bin, opts.env, auth),
    );
  }

  return {
    id: CURSOR_HARNESS_ID,
    name: "Cursor",
    capabilities,
    modelHosts: CURSOR_MODEL_HOSTS,
    models: () => modelCache.get(),
    probe,
    prepare,
    start: (req) => run(req, "start"),
    resume: (req) => run(req, "resume"),
  };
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
): Promise<HarnessHealth> {
  // The CLI creates or repairs cli-config.json in its config dir on start: point it at a
  // throwaway directory so a probe never touches ~/.cursor.
  const configDir = await mkdtemp(join(tmpdir(), "polvo-cursor-probe-"));
  try {
    return await probeWith(bin, {
      ...env,
      ...authEnv(auth),
      CURSOR_CONFIG_DIR: configDir,
      CURSOR_DATA_DIR: configDir,
    });
  } finally {
    await rm(configDir, { recursive: true, force: true });
  }
}

async function probeWith(bin: string, env: Record<string, string>): Promise<HarnessHealth> {
  const version = await execCapture(bin, ["--version"], { env, timeoutMs: 15_000 });
  if (!version.ok)
    return { status: "unavailable", message: `The Cursor CLI did not start (${version.error}).` };
  const v = parseVersion(version.stdout);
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
    const prepared = await harness.prepare({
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
