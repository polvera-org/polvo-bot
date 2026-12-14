// The pi harness (contract v2): one `node <pi> --mode rpc` child per run through
// `runHarnessDuplex`, driven by rpc.ts. Never the user's `~/.pi`: every run gets polvo's own
// folders (files.ts), `--no-extensions --no-skills --no-prompt-templates --no-themes --no-approve
// --offline`, pi's built-in tools limited by `--tools`, polvo's tools through pi's MCP client
// (`-e builtin:mcp`), and polvo's gate (`-e gate.mjs`) asking the host about every other call.
//
// pi has no sandbox and no approval gate of its own, so it cannot honour an untrusted run: that is
// refused up front, never run as something else. A computer run (the agent's own box, shell and
// network, #345) is launched as `@polvo/acp` launches one (`checkComputerLaunch`): the engine's
// env unchanged (the computer's HOME, PATH with the agent's shims first, git, proxy and broker
// variables), pi's pinned entry from the harness root and `node` from outside the run's folders.
// pi's own `<agent dir>/bin`, which it puts first on its commands' PATH, is the host's empty
// folder (files.ts).
import { accessSync, constants } from "node:fs";
import { mkdtemp, rm, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AcpError,
  HARNESS_ROOT,
  acpComputerRun,
  checkComputerLaunch,
  promptText,
  type LocalOps,
} from "@polvo/acp";
import { errorMessage, isCodedError } from "@polvo/base";
import {
  HARNESS_CONTRACT_VERSION,
  isAuxiliaryPurpose,
  type ApprovalMode,
  type Harness,
  type HarnessCapabilities,
  type HarnessHealth,
  type HarnessModel,
  type Logger,
  type PreparedRun,
  type RunHandle,
  type RunPermissionsService,
  type RunRequest,
  type SpaceRef,
} from "@polvo/kernel";
import { execCapture, failedHandle, runHarnessDuplex } from "@polvo/kernel/harness";

import {
  authCheckArgv,
  parseAuthCheckOutput,
  upstreamOf,
  type PiAuth,
  type PiAuthLender,
} from "./auth.js";
import { PiError } from "./errors.js";
import { PI_HARNESS_ID, resolveSessionPath, writePiRunFiles, type PiRunFiles } from "./files.js";
import { GATE_ALLOWED_TOOLS_ENV, GATE_CWD_ENV, GATE_DROPPED_ENV, GATE_KEY_FILE_ENV } from "./gate-extension.js";
import { PI_DEFAULT_MODELS, PI_MODELS, piModelRef } from "./models.js";
import { PI_NODE_MIN, PI_PIN } from "./pin.js";
import {
  PI_MODEL_HOSTS,
  PI_PROVIDERS,
  directEnvOf,
  keyHeadersOf,
  type PiProviderId,
} from "./providers.js";
import { createPiDriver, promptImages, type PiDriverOptions } from "./rpc.js";

/**
 * How long the proxy may hold one polvo tool call before answering with a handle. pi's MCP
 * client's own idle limit is not measured yet (#301), so this stays well under the five minutes
 * other clients allow.
 */
export const PI_TOOL_CALL_HOLD_MS = 45_000;

export const PI_CAPABILITIES: HarnessCapabilities = {
  resume: true,
  tools: true,
  // pi's own cost comes from its catalog, not from what a proxied or custom model bills: the
  // engine prices `usage` with PI_MODELS instead, so a run is never counted as free.
  cost: "none",
  usage: true,
  textDeltas: true,
  images: true,
  hardBudget: false,
  toolCallHoldMs: PI_TOOL_CALL_HOLD_MS,
  contextUsage: true,
  compaction: "self",
  // `compactRequest`: the driver sends pi's `compact` command instead of a prompt (`rpc.ts`).
  manualCompact: true,
  permissionPrompt: false,
  hostPrompts: true,
  untrusted: false,
  extraDirs: true,
  fork: true,
  autonomy: true,
};

/** pi 1.8.0's built-in tools, by the run's permission. */
const READ_TOOLS = ["read", "grep", "find", "ls"];
const EDIT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
/** In a `--tools` list, keeps polvo's MCP tools: a list without an `mcp__` entry drops them (1.8.0). */
const APP_TOOLS_PATTERN = "mcp__polvo__*";
/** The probe's checks, each. */
const PROBE_TIMEOUT_MS = 15_000;

export interface PiHarnessOptions {
  /** pi's entry (`dist/bundle/cli.js` of the pinned install), run with `node`. */
  bin: string;
  /** The Node pi runs on (>= PI_NODE_MIN). */
  node: string;
  /** The provider the owner chose; null: none yet, so runs are refused. */
  provider: PiProviderId | null;
  models?: readonly HarnessModel[];
  /** The stored API key, lent per call. Absent: none. */
  auth?: PiAuthLender;
  approvals?: ApprovalMode;
  /** Answers the gate's requests (the owner, or a stored rule). Absent: every request is refused. */
  permissions?: RunPermissionsService | null;
  space?: SpaceRef | null;
  log?: Logger;
  /** Where a computer run's pinned pi entry must lie. Default `/opt/polvo-harness`; tests only. */
  harnessRoot?: string;
  /** Tests. */
  settleMs?: number;
  setupTimeoutMs?: number;
  statsTimeoutMs?: number;
  ops?: Partial<LocalOps>;
}

/** Why pi cannot run `req` at all, or null. */
export function piRefusal(req: RunRequest): string | null {
  if (req.profile === "untrusted")
    return "pi has no sandbox for an untrusted run, so this run was not started.";
  if (req.permission !== "edit" && req.permission !== "read")
    return `pi does not know the permission "${String(req.permission)}", so this run was not started.`;
  // Without the proxy the provider key sits in pi's env, which its commands get, and a computer
  // run's commands have open https and run without asking.
  if (acpComputerRun(req) && !req.modelProxy)
    return "pi takes computer runs only through polvo's model proxy, so the provider key never reaches its commands. The proxy is off for this run, so it was not started.";
  return null;
}

type Session = PiDriverOptions["session"];

interface Prepared {
  prepared: PreparedRun;
  files: PiRunFiles;
  session: Session;
  mcpOn: boolean;
}

/** What a computer run needs of pi: its host tool is `node`; pi's entry is pinned. */
const PI_COMPUTER = { name: "pi", computer: { hostBins: ["node"] } };

/**
 * A computer run's launch keeps the computer's guarantees (`checkComputerLaunch`), or a `PiError`
 * with the same code: `bad_path` (an entry from elsewhere) or `refused_run` (a changed variable).
 */
function checkPiComputerLaunch(
  o: PiHarnessOptions,
  req: RunRequest,
  argv: string[],
  env: Record<string, string>,
): void {
  try {
    checkComputerLaunch({
      req,
      profile: PI_COMPUTER,
      bins: { pi: o.bin, node: o.node },
      argv,
      env,
      root: o.harnessRoot ?? HARNESS_ROOT,
    });
  } catch (err) {
    if (err instanceof AcpError)
      throw new PiError(err.code === "bad_path" ? "bad_path" : "refused_run", err.message, {
        cause: err,
      });
    throw err;
  }
}

/** `node`'s `vX.Y.Z` is at least `min`. */
function atLeast(version: string, min: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/, "")
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const [a, b] = [parse(version), parse(min)];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

interface ArgsInput {
  req: RunRequest;
  files: PiRunFiles;
  provider: PiProviderId;
  session: Session;
  /** The session file a resume or fork opens. */
  from: string | null;
  mcpOn: boolean;
}

/**
 * The folder pi writes the run's session in: the space's kept sessions folder, but a fork's copy
 * goes to the run's own folder (`files.forkSessionsDir`), so it is removed with the run however
 * the run ends, even before pi names the file.
 */
function sessionDirOf(files: PiRunFiles, session: Session): string {
  if (session !== "fork") return files.sessionsDir;
  if (!files.forkSessionsDir)
    throw new PiError(
      "refused_run",
      "This pi fork has no folder of its own for its copy, so the run was not started.",
    );
  return files.forkSessionsDir;
}

/** The flags after `node <pi>`. */
function piArgs({ req, files, provider: p, session, from, mcpOn }: ArgsInput): string[] {
  const summary = isAuxiliaryPurpose(req.purpose);
  const args = [
    "--mode",
    "rpc",
    "--agent-dir",
    files.agentDir,
    "--offline",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-approve",
  ];
  if (summary) args.push("--no-context-files");
  if (mcpOn) args.push("-e", "builtin:mcp");
  // The gate last: it sees each call after every other extension.
  args.push("-e", files.gateFile);
  if (session === "none") args.push("--no-session");
  else {
    // A fork reads `from` in the kept folder and writes its copy in the run's own.
    args.push("--session-dir", sessionDirOf(files, session));
    if (from) args.push(session === "fork" ? "--fork" : "--session", from);
  }
  if (files.skillsDir) args.push("--skill", files.skillsDir);
  if (files.systemFile) args.push("--append-system-prompt", files.systemFile);
  args.push("--model", piModelRef(p, req.model ?? PI_DEFAULT_MODELS[p]));
  if (summary) args.push("--no-tools");
  else {
    const tools = req.permission === "read" ? READ_TOOLS : EDIT_TOOLS;
    args.push("--tools", [...tools, ...(mcpOn ? [APP_TOOLS_PATTERN] : [])].join(","));
  }
  return args;
}

/**
 * pi's env: the engine's, with pi offline, the gate's grant, cwd and key file
 * (`POLVO_GATE_KEY_FILE`; never the credential itself, #367), and the run's own HOME, except for a
 * computer run, which keeps the computer's (`files.home` null).
 */
function piEnv(i: { req: RunRequest; files: PiRunFiles; mcpOn: boolean }): Record<string, string> {
  const { req, files, mcpOn } = i;
  return {
    ...req.env,
    // A computer run keeps the computer's HOME (`files.home` null).
    ...(files.home ? { HOME: files.home } : {}),
    PI_OFFLINE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    // The model proxy and polvo's tools are on loopback: never through the egress proxy.
    NO_PROXY: req.env.NO_PROXY ?? "127.0.0.1,localhost",
    [GATE_ALLOWED_TOOLS_ENV]: mcpOn
      ? req.mcp!.tools.filter((t) => t !== "permission").join(",")
      : "",
    [GATE_CWD_ENV]: req.workdir,
    // The model credential never: the gate takes it from the key file (#367).
    ...(files.keyFile ? { [GATE_KEY_FILE_ENV]: files.keyFile } : {}),
  };
}

/**
 * The run's model credential as the gate sets it on pi's requests: the proxy's per-run token, else
 * the lent key; null without either.
 */
function keyOf(
  req: RunRequest,
  provider: PiProviderId,
  auth: PiAuth,
): Record<string, string> | null {
  if (req.modelProxy) return keyHeadersOf(provider, req.modelProxy.token);
  return auth.kind === "key" && auth.value ? keyHeadersOf(provider, auth.value) : null;
}

/** The session file a resume opens, or a refusal. */
async function sessionFrom(req: RunRequest, files: PiRunFiles): Promise<string | null> {
  if (!req.conversationId) return null;
  if (!req.stateDir)
    throw new PiError(
      "refused_run",
      "This pi run has no state folder, so its conversation cannot be continued.",
    );
  const path = await resolveSessionPath(files.sessionsDir, req.conversationId);
  // ignore: a session that cannot be read is gone, said below
  const st = await stat(path).catch(() => null);
  if (!st?.isFile())
    throw new PiError(
      "refused_run",
      `The pi conversation ${req.conversationId} is gone, so it cannot be continued.`,
    );
  return path;
}

/**
 * The health check: pi's entry is there, its Node is new enough, and `pi auth check` takes the
 * stored key (in its variable, with a throwaway agent dir, offline). Never throws.
 */
async function probePi(
  o: PiHarnessOptions,
  lend: PiAuthLender,
  opts: { binary?: string; env: Record<string, string> },
): Promise<HarnessHealth> {
  const provider = o.provider;
  const bin = opts.binary ?? o.bin;
  const down = (message: string, version?: string): HarnessHealth => ({
    status: "unavailable",
    message,
    ...(version ? { version } : {}),
  });
  try {
    accessSync(bin, constants.R_OK);
  } catch {
    // ignore: the answer is "not installed here"
    return down(`pi is not installed (${bin} is missing). Install it from the pi plugin page.`);
  }
  const node = await execCapture(o.node, ["--version"], {
    env: opts.env,
    timeoutMs: PROBE_TIMEOUT_MS,
    stdin: "",
  });
  const nodeVersion = node.stdout.trim();
  if (!node.ok || !/^v\d+\.\d+\.\d+/.test(nodeVersion))
    return down(`The Node that runs pi did not start (${node.error ?? "no version"}).`);
  if (!atLeast(nodeVersion, PI_NODE_MIN))
    return down(`pi needs Node ${PI_NODE_MIN} or newer; this server has ${nodeVersion}.`);
  if (!provider) return down("Choose a model provider on the pi plugin page.");
  const name = PI_PROVIDERS[provider].name;
  const agentDir = await mkdtemp(join(tmpdir(), "polvo-pi-probe-"));
  try {
    const base = { ...opts.env, HOME: agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" };
    const v = await execCapture(o.node, [bin, "--agent-dir", agentDir, "--version"], {
      env: base,
      timeoutMs: PROBE_TIMEOUT_MS,
      stdin: "",
    });
    const version = v.ok ? v.stdout.trim().split("\n").at(-1) : undefined;
    return await lend(async (auth) => {
      if (auth.kind !== "key" || !auth.value.trim())
        return down(`Paste your ${name} API key on the pi plugin page.`, version);
      // The key in its variable only, never on argv; never `--credentials` or a print command.
      const r = await execCapture(
        o.node,
        [bin, ...authCheckArgv(provider), "--agent-dir", agentDir],
        {
          env: { ...base, ...directEnvOf(provider, auth.value) },
          timeoutMs: PROBE_TIMEOUT_MS,
          stdin: "",
        },
      );
      const check = parseAuthCheckOutput(r.stdout);
      if (check?.status === "ready")
        return {
          status: "ok",
          message: `pi ${version ?? PI_PIN.version} is ready with your ${name} key.`,
          ...(version ? { version } : {}),
        };
      const why = check
        ? `${check.status}${check.reason ? `, ${check.reason}` : ""}`
        : (r.error ?? "no answer");
      return down(
        `pi does not accept the ${name} key (${why}). Check the key on the pi plugin page.`,
        version,
      );
    });
  } catch (err) {
    return down(`pi could not be checked (${errorMessage(err)}).`);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
}

export function createPiHarness(o: PiHarnessOptions): Harness {
  const provider = o.provider;
  const lend: PiAuthLender = o.auth ?? ((fn) => fn({ kind: "none" }));

  /** Writes the run's files and builds its command line. `auth`: the lent key, when no proxy. */
  async function prepareWith(req: RunRequest, auth: PiAuth): Promise<Prepared> {
    const refused = piRefusal(req);
    if (refused) throw new PiError("refused_run", refused);
    if (!provider)
      throw new PiError("provider", "The pi plugin has no model provider. Choose one on its page.");
    const files = await writePiRunFiles(req, {
      provider,
      key: keyOf(req, provider, auth),
      ...(o.models ? { models: o.models } : {}),
      ...(o.log ? { log: o.log } : {}),
      ...(o.ops ? { ops: o.ops } : {}),
    });
    try {
      const summary = isAuxiliaryPurpose(req.purpose);
      const mcpOn = req.mcp !== null && !summary;
      const from = await sessionFrom(req, files);
      const session: Session = !req.stateDir ? "none" : from && req.fork ? "fork" : "report";
      const argv = [o.node, o.bin, ...piArgs({ req, files, provider, session, from, mcpOn })];
      const env = piEnv({ req, files, mcpOn });
      const secrets = [
        req.mcp?.token,
        req.modelProxy?.token,
        auth.kind === "key" ? auth.value : undefined,
      ];
      const line = argv.join("\u0000");
      if (secrets.some((s) => s && line.includes(s)))
        throw new PiError(
          "refused_run",
          "A secret would have reached pi's command line, so the run was not started.",
        );
      // pi's env is what its commands get (and can read from /proc all run long): no secret there.
      // The refusal names the variables, never a value (#485).
      const carrying = Object.entries(env)
        .filter(([, v]) => secrets.some((s) => s && v.includes(s)))
        .map(([k]) => k)
        .sort();
      if (carrying.length > 0)
        throw new PiError(
          "refused_run",
          `A secret would have reached pi's environment (in ${carrying.join(", ")}), so the run was not started.`,
        );
      if (acpComputerRun(req)) checkPiComputerLaunch(o, req, argv, env);
      return { prepared: { argv, env, cleanup: () => files.cleanup() }, files, session, mcpOn };
    } catch (err) {
      await files.cleanup();
      throw err;
    }
  }

  /** `fn` with the key when the run talks to the provider itself; none through the proxy. */
  const withAuthFor = <T>(req: RunRequest, fn: (auth: PiAuth) => Promise<T>): Promise<T> =>
    req.modelProxy ? fn({ kind: "none" }) : lend(fn);

  async function launch(req: RunRequest, auth: PiAuth): Promise<RunHandle> {
    let p: Prepared;
    try {
      p = await prepareWith(req, auth);
    } catch (err) {
      const message = errorMessage(err);
      // A refusal (the run, a path, the provider) meets the same answer on a retry.
      if (
        isCodedError(err, "refused_run") ||
        isCodedError(err, "bad_path") ||
        isCodedError(err, "provider")
      )
        return failedHandle(`pi: ${message}`, undefined, { retry: false });
      return failedHandle(`pi: ${message}`);
    }
    // Which runs pi served, as the ACP base logs its own: after every refusal, before the spawn.
    o.log?.info(
      {
        runId: req.runId,
        harness: PI_HARNESS_ID,
        transport: "rpc",
        computer: acpComputerRun(req),
        autonomy: req.autonomy === true,
      },
      "harness run start",
    );
    let forkFile: string | null = null;
    const cleanup = async () => {
      // A fork's copy of the session is the run's alone: it goes with it, at once when pi named it,
      // and with the run's own sessions folder (`forkSessionsDir`) in any case.
      // ignore: a copy already gone is what cleanup wants
      if (forkFile) await unlink(forkFile).catch(() => undefined);
      forkFile = null;
      await p.prepared.cleanup();
    };
    const images = await promptImages(req, o.log ? { log: o.log } : {});
    const driver = createPiDriver({
      req,
      sessionsDir: sessionDirOf(p.files, p.session),
      session: p.session,
      message: promptText(req),
      images,
      mcpOn: p.mcpOn,
      permissions: {
        // pi's HOME, where its tools expand `~`: the run's own, or the computer's (`piEnv`).
        home: p.files.home ?? req.home,
        skillsDir: p.files.skillsDir,
        permissions: o.permissions,
        space: o.space,
        ...(o.log ? { log: o.log } : {}),
      },
      onSessionFile: (f) => {
        if (p.session === "fork") forkFile = f;
      },
      ...(o.log ? { log: o.log } : {}),
      ...(o.setupTimeoutMs ? { setupTimeoutMs: o.setupTimeoutMs } : {}),
      ...(o.statsTimeoutMs ? { statsTimeoutMs: o.statsTimeoutMs } : {}),
    });
    return runHarnessDuplex({
      req,
      prepared: { ...p.prepared, cleanup },
      name: "pi",
      drive: (t, emit) => driver.drive(t, emit),
      onCancel: () => driver.onCancel(),
      ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
    });
  }

  const run = (req: RunRequest): Promise<RunHandle> =>
    withAuthFor(req, (auth) => launch(req, auth));

  return {
    id: PI_HARNESS_ID,
    name: "pi",
    contractVersion: HARNESS_CONTRACT_VERSION,
    capabilities: PI_CAPABILITIES,
    modelHosts: [...PI_MODEL_HOSTS],
    // What the gate always removes from pi's env, so its commands never see it. A granted
    // OpenRouter or OpenAI key's variables are not here: the gate keeps their proxy token (#417).
    reservedEnv: [...GATE_DROPPED_ENV],
    billing: { mode: "metered" },
    approvals: o.approvals ?? "ask",
    models: () => Promise.resolve([...(o.models ?? PI_MODELS[provider ?? "anthropic"])]),
    probe: (opts) => probePi(o, lend, opts),
    // The engine calls start/resume, which spawn inside the loan; prepare hands the child env back,
    // so with a stored key and no proxy a guarded secret store refuses it.
    prepare: (req) => withAuthFor(req, async (auth) => (await prepareWith(req, auth)).prepared),
    start(req) {
      if (req.conversationId)
        return Promise.resolve(failedHandle("pi: start was given a conversation id; use resume."));
      return run(req);
    },
    resume(req) {
      if (!req.conversationId)
        return Promise.resolve(failedHandle("pi: resume needs a conversation id."));
      return run(req);
    },
    async withUpstreamAuth(fn) {
      if (!provider) return null;
      return lend(async (auth) => {
        const upstream =
          auth.kind === "key" && auth.provider === provider ? upstreamOf(auth) : null;
        return upstream ? await fn(upstream) : null;
      });
    },
  };
}
