// The composition root (step `assemble`): builds every package for real and wires them into one
// process, in the order the package READMEs require.
//
//   safety (redactor, credentials, budget, workspaces, egress) → kernel → engine (+ delegation)
//   → engine.provide() (+ Budget, Redact) → kernel.load(plugins) → engine.start()
//   → per space: kernel.openSpace → delegation.recoverSpace → engine.openSpace → automations.openSpace
//   → pages.reconcile → automations.start()
//
// Nothing here is a fake. Tests inject fakes through `ComposeOptions` (a harness plugin in place of
// Claude and Cursor, the Slack plugin pointed at its fake, a clock for the scheduler).
import { createHmac, hkdfSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAutomations } from "@polvo/automations";
import type { Automations, AutomationsDeps } from "@polvo/automations";
import { catalog } from "@polvo/bundles";
import {
  closeDatabase,
  describeDb,
  implicitSqliteWarning,
  listPluginStates,
  listSpaces,
  migrateAll,
  openDatabase,
  savePluginData,
  savePluginState,
} from "@polvo/db";
import type { DbConfig, OpenDatabase } from "@polvo/db";
import {
  createBudgetService,
  createCredentialStore,
  OrchestrationService,
  createDelegation,
  createEgressProxy,
  createEngine,
  createOrchestration,
  createWorkWatcher,
  WorkWatcherService,
  createIsolationSelfTest,
  createHarnessInstaller,
  createHarnessLogin,
  createSecretRedactor,
  engineConfigFromEnv,
  isSensitivePath,
  isWorkspaceContainer,
  killUidProcesses,
} from "@polvo/engine";
import type {
  EgressDecision,
  EgressProxy,
  Engine,
  EngineConfig,
  HarnessInstaller,
  HarnessLogin,
  IsolationProbes,
  OrchestrationConfig,
  RouterCandidate,
  RouterHook,
} from "@polvo/engine";
import { Budget, BundledAgents, PluginFailures, Redact, createKernel } from "@polvo/kernel";
import type { Kernel, Plugin, PluginStateStore, SpaceRef } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import {
  createDbPagesRepo,
  createDbSpaceResolver,
  createDeployStore,
  createLocalTarget,
  createPagesServer,
  createPagesService,
  pagesHost,
} from "@polvo/pages";
import type { PagesServer, PagesService } from "@polvo/pages";
import { createAssist, createRouter, routerConfigFromEnv } from "@polvo/router";
import type { Candidate } from "@polvo/router";
import type { HarnessCheck } from "@polvo/shared";
import { webToolsHost, type FetchLike } from "@polvo/web-tools";
import { createWorkspaces, loopbackGitBaseFromEnv } from "@polvo/workspaces";
import type { DestinationStream, Logger } from "pino";

import { createApp } from "./app.js";
import type { App } from "./app.js";
import { createAuth, toHeaders } from "./auth.js";
import type { Auth } from "./auth.js";
import type { ApiConfig } from "./config.js";
import type { ApiDeps } from "./deps.js";
import { createApiLogger } from "./logger.js";
import { MARKET_PLUGIN, createBundledAgents, createMarket, installPluginBundleDeps } from "./market/service.js";
import { ensureHarnessUser } from "./ops/harness-user.js";
import { checkIsolationAtBoot, createOpsSocket, opsSocketPath } from "./ops/isolation.js";
import { GitHubWork, firstPartyPlugins, harnessLoginRecipes, harnessRecipes, harnessesForProbe } from "./plugins/registry.js";
import { createHostNotifier } from "./push/index.js";
import type { PushSender } from "./push/index.js";
import { spaceRefOf } from "./routes/instance.js";
import { webKeys } from "./web-keys.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface ComposeOptions {
  /** The host environment: HOME, USER, PATH, POLVO_* ports and binaries. Default `process.env`. */
  env?: Env;
  /** Replaces the harness plugins (Claude Code and Cursor). Tests pass the kernel's fake harness. */
  harnessPlugins?: Plugin[];
  /** Replaces the Slack plugin (tests: `createSlackPluginForFake`). */
  slackPlugin?: Plugin;
  /** Replaces the research plugin (tests: one over the plugin's fake clients). */
  researchPlugin?: Plugin;
  /** The fetch behind `search_web` and `ask_web` (tests: a fake; never the real APIs). */
  webFetch?: FetchLike;
  /** Loaded after the others. */
  extraPlugins?: Plugin[];
  /** Overrides of the engine's configuration (tests: short timeouts). */
  engine?: Partial<EngineConfig>;
  /** The scheduler's clock and timers (tests). */
  automations?: Pick<AutomationsDeps, "now" | "timers" | "tickMs" | "graceMs">;
  /** Overrides of orchestration's configuration (tests: a manual report batch timer). */
  orchestration?: Partial<OrchestrationConfig>;
  /** Replaces the setup screen's CLI check (tests: no real CLI is asked). */
  harnessProbe?: ApiDeps["harnessProbe"];
  /** Where log lines go. Default stdout. */
  logDestination?: DestinationStream;
  /** SSE comment interval (tests). */
  sseHeartbeatMs?: number;
  version?: string;
  hostLabel?: string;
  /** Replaces the Web Push sender (tests: a fake that records; never a real push service). */
  pushSender?: PushSender;
  /** Replaces probes of the isolation self-test (tests: this machine has no setpriv or nftables). */
  isolationProbes?: Partial<IsolationProbes>;
  /** Replaces the harness CLI installer (tests: one over a temporary folder and a fake server). */
  harnessInstaller?: HarnessInstaller;
  /** Replaces the harness sign-in (tests: one over a fake CLI). */
  harnessLogin?: HarnessLogin;
}

export interface Listening {
  api: string;
  pages: string;
  mcp: string;
}

export interface Composed {
  app: App;
  deps: ApiDeps;
  kernel: Kernel;
  engine: Engine;
  automations: Automations;
  pages: PagesService;
  auth: Auth;
  /** The site-kit and build tools runs see first on their PATH. */
  buildPath: string[];
  /** Listens on the API port and the pages port. Resolves with the bound URLs. */
  start(): Promise<Listening>;
  /** Stops in reverse order. Safe to call twice. */
  stop(): Promise<void>;
}

/** Ports beside the API's own, from the env (architecture 14.1). 0 picks a free one. */
export function sidePorts(env: Env): { mcp: number; pages: number; egress: number } {
  const port = (name: string, def: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${name} must be a port number (got "${raw}").`);
    return n;
  };
  return { mcp: port("POLVO_MCP_PORT", 4421), pages: port("POLVO_PAGES_PORT", 4430), egress: port("POLVO_EGRESS_PORT", 4422) };
}

const API_VERSION = "0.1.0";
/** Bounds the research stages (15 min) and anything else an automation step runs. */
const TOOL_TIMEOUT_MS = 16 * 60_000;
const PROBE_CACHE_MS = 60_000;

/** The kernel's plugin state (settings and each plugin's own data) in the space's `plugin_state` table. */
const dbPluginStore: PluginStateStore = {
  async list(space) {
    const rows = await listPluginStates(space);
    return rows.map((r) => ({
      pluginId: r.pluginId,
      enabled: r.enabled,
      config: (r.config as Record<string, unknown>) ?? {},
      data: (r.data as Record<string, unknown>) ?? {},
    }));
  },
  async save(space, s) {
    await savePluginState(space, s);
  },
  async saveData(space, pluginId, data) {
    await savePluginData(space, pluginId, data);
  },
};

// ── Build path: what a run's PATH starts with ─────────────────────────────────────────────────

const which = (bin: string, searchPath: string | undefined): string | null => {
  for (const dir of (searchPath ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

const realDir = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * The directories of node, pnpm/npm and git, plus what `polvo-site` needs: a `polvo-site`
 * executable (a small wrapper under the data directory), the site-kit package, `@polvo/ui` and
 * pnpm's package store. The Claude plugin puts these first on every run's PATH and makes them
 * readable inside its sandbox, so an agent can build a page with nothing installed in its folder.
 */
export function harnessBuildPath(env: Env, dataDir: string): string[] {
  const base = env.POLVO_BUILD_PATH?.trim()
    ? env.POLVO_BUILD_PATH.split(path.delimiter).filter(Boolean)
    : [
        path.dirname(process.execPath),
        ...["pnpm", "npm", "git"].flatMap((b) => {
          const found = which(b, env.PATH);
          return found ? [path.dirname(found)] : [];
        }),
      ];
  const kit = siteKitPaths(dataDir);
  return [...new Set([...(kit ? [kit.wrapperBin] : []), ...base, ...(kit ? kit.readable : [])])];
}

/**
 * `polvo-site` by name (the package ships `polvo-site.mjs`): a small wrapper under the data
 * directory, in the directory returned. Each run has its own OS user in the workspace container,
 * outside the service's group; the service's umask, or a file an older build left, would shut
 * those users out, so the modes are set on every start. The wrapper holds two paths and no secret.
 */
export function siteKitWrapper(dataDir: string, cli: string): string {
  const wrapperBin = path.join(dataDir, "tools", "polvo-site", "bin");
  mkdirSync(wrapperBin, { recursive: true });
  const file = path.join(wrapperBin, "polvo-site");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  for (const p of [path.join(dataDir, "tools"), path.dirname(wrapperBin), wrapperBin, file]) chmodSync(p, 0o755);
  return wrapperBin;
}

function siteKitPaths(dataDir: string): { wrapperBin: string; readable: string[] } | null {
  let entry: string;
  try {
    entry = fileURLToPath(import.meta.resolve("@polvo/site-kit"));
  } catch {
    return null;
  }
  const root = realDir(path.resolve(path.dirname(entry), ".."));
  const cli = path.join(root, "bin", "polvo-site.mjs");
  if (!existsSync(cli)) return null;
  const wrapperBin = siteKitWrapper(dataDir, cli);
  const readable = [path.join(root, "bin")];
  const ui = path.join(root, "node_modules", "@polvo", "ui");
  if (existsSync(ui)) readable.push(realDir(ui));
  const vite = path.join(root, "node_modules", "vite");
  if (existsSync(vite)) {
    const real = realDir(vite);
    const at = real.lastIndexOf(`${path.sep}.pnpm${path.sep}`);
    if (at > 0) readable.push(real.slice(0, at + "/.pnpm".length));
  }
  return { wrapperBin, readable };
}

/** POLVO_CLAUDE_BIN and POLVO_CURSOR_BIN default to the installed CLIs' `current` paths. */
function withInstalledBins(env: Env, installer: HarnessInstaller): Env {
  const out: Record<string, string | undefined> = { ...env };
  for (const [name, id] of [
    ["POLVO_CLAUDE_BIN", "claude"],
    ["POLVO_CURSOR_BIN", "cursor"],
  ] as const)
    if (!env[name]?.trim()) out[name] = installer.binPath(id) ?? undefined;
  return out;
}

/** What plugins see as `HostContext.env` (the harness plugins' table in their READMEs). */
function kernelEnv(env: Env, config: ApiConfig, buildPath: string[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {
    POLVO_ISOLATION: config.isolation,
    HOME: env.HOME,
    USER: env.USER,
    PATH: env.PATH,
    POLVO_BUILD_PATH: buildPath.join(path.delimiter),
  };
  // POLVO_GITHUB_*: host env only (design §6.8), never plugin settings, so a settings edit cannot
  // redirect the GitHub token; the live check points them at a fake GitHub.
  for (const k of [
    "POLVO_CLAUDE_BIN",
    "POLVO_CURSOR_BIN",
    "POLVO_SANDBOX_DOMAINS",
    "POLVO_SLACK_API_BASE",
    "POLVO_GITHUB_API_BASE",
    "POLVO_GITHUB_GIT_BASE",
  ])
    if (env[k]?.trim()) out[k] = env[k];
  // The GitHub plugin's loop-guard mark key (review R-05): HKDF-SHA256 of the credentials master
  // key, like the per-space credential keys, under its own label. Plugins never see the master key.
  if (config.credentialsMasterKey) out.POLVO_GITHUB_MARK_KEY = githubMarkKey(config.credentialsMasterKey);
  // Never POLVO_PERMISSION_TOOL=unavailable: the engine always serves `permission`.
  return out;
}

function githubMarkKey(masterKeyHex: string): string {
  const ikm = Buffer.from(masterKeyHex, "hex");
  return Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), "polvo/github/run-mark/v1", 32)).toString("hex");
}

// ── Router hook ───────────────────────────────────────────────────────────────────────────────

const DEFAULT_MODEL = "default";

/** `@polvo/router` behind the engine's `RouterHook`. Without a key it answers at once, with no call. */
export function routerHook(router: ReturnType<typeof createRouter>): RouterHook {
  const toCandidate = (c: RouterCandidate): Candidate => ({
    harness: c.harness,
    model: c.model ?? DEFAULT_MODEL,
    name: [c.harnessName, c.modelName].filter(Boolean).join(" "),
    tier: c.tier ?? "balanced",
  });
  return {
    async pick(_space, req) {
      const decision = await router.route(
        {
          prompt: req.prompt,
          agent: req.agent,
          candidates: req.candidates.map(toCandidate),
          hasWorkspace: false,
          hasAttachments: req.hasAttachments,
        },
        toCandidate(req.fallback),
      );
      const chosen =
        req.candidates.find(
          (c) => c.harness === decision.candidate.harness && (c.model ?? DEFAULT_MODEL) === decision.candidate.model,
        ) ?? req.fallback;
      return {
        harness: chosen.harness,
        model: chosen.model,
        source: decision.source,
        reason: decision.reason,
        costMicrousd: decision.costMicrousd,
        ...(decision.skipped ? { skipped: decision.skipped } : {}),
      };
    },
  };
}

// ── Harness probe for the setup screen ────────────────────────────────────────────────────────

function createHarnessProbe(env: Env, config: ApiConfig, buildPath: string[]): ApiDeps["harnessProbe"] {
  let cached: { at: number; value: HarnessCheck[] } | null = null;
  let inFlight: Promise<HarnessCheck[]> | null = null;
  const devLogin = config.isolation === "none" && env.HOME && env.USER ? { home: env.HOME, user: env.USER } : null;

  async function probeAll(): Promise<HarnessCheck[]> {
    const home = mkdtempSync(path.join(tmpdir(), "polvo-probe-"));
    try {
      const probeEnv = buildHarnessEnv({ home, tmpdir: home });
      const results = await Promise.all(
        harnessesForProbe({ env, devLogin, buildPath }).map(async (h) => ({ h, health: await h.probe({ env: probeEnv }) })),
      );
      return results.map(({ h, health }) => ({
        id: h.id,
        name: h.name,
        installed: health.status === "ok" || Boolean(health.version),
        version: health.version ?? null,
        ready: health.status === "ok",
        hint: health.status === "ok" ? null : health.message,
      }));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  return async ({ recheck }) => {
    if (!recheck && cached && Date.now() - cached.at < PROBE_CACHE_MS) return cached.value;
    inFlight ??= probeAll().finally(() => {
      inFlight = null;
    });
    const value = await inFlight;
    cached = { at: Date.now(), value };
    return value;
  };
}

/**
 * `POLVO_HARNESS_AUTO_INSTALL`: each named CLI with nothing installed yet is installed in the
 * background, as if the owner had clicked Install. Never on a host that does not manage them.
 */
function autoInstallHarnesses(installer: HarnessInstaller, ids: string[], log: Logger): void {
  for (const id of ids)
    void (async () => {
      const s = await installer.status(id);
      if (!s?.managed || s.installed !== null) return;
      log.info({ harness: id, version: s.pinned }, "installing a harness CLI at start (POLVO_HARNESS_AUTO_INSTALL)");
      await installer.install(id);
    })().catch((err: unknown) =>
      log.warn({ harness: id, err: err instanceof Error ? err.message : String(err) }, "harness CLI install at start did not begin"),
    );
}

/**
 * Opens the configured database, migrated. Postgres: the landlord and every space schema first,
 * then the process pool. SQLite: opening migrates the landlord; each space file on first use.
 */
async function openMigrated(cfg: DbConfig): Promise<OpenDatabase> {
  if (cfg.kind === "postgres") {
    await migrateAll(cfg.url);
    // A database left open by an earlier composition in this process (tests) gives way.
    await closeDatabase();
  }
  return openDatabase(cfg);
}

// ── The composition ───────────────────────────────────────────────────────────────────────────

export async function compose(config: ApiConfig, opts: ComposeOptions = {}): Promise<Composed> {
  const env: Env = opts.env ?? process.env;
  const ports = sidePorts(env);
  mkdirSync(config.dataDir, { recursive: true });
  const dataDir = realpathSync(config.dataDir);

  // Safety first: everything below logs through the redactor.
  const redactor = createSecretRedactor({ hostEnv: env });
  const log: Logger = createApiLogger({ level: config.logLevel, redactor }, opts.logDestination);
  if (config.isolation === "none")
    log.warn(
      "UNSAFE: no isolation (POLVO_ISOLATION=none with POLVO_UNSAFE_NO_ISOLATION=1). Agents run as this OS user with its own files, logins and network. Only the no-credentials wall applies; there is no separate user and no egress filter.",
    );

  // Migrations run before anything opens a space (architecture 11.4).
  const dbWarning = implicitSqliteWarning(env, config.database);
  if (dbWarning) log.warn({ database: describeDb(config.database) }, dbWarning);
  const database = await openMigrated(config.database);
  log.info({ database: describeDb(config.database) }, `database: ${describeDb(config.database)}`);

  const credentials = createCredentialStore({ masterKey: config.credentialsMasterKey, redactor });
  const budget = createBudgetService();
  // Plain http only to a loopback fake GitHub (POLVO_GITHUB_GIT_BASE), never in production.
  const loopbackGitBase = loopbackGitBaseFromEnv(env);
  const workspaces = createWorkspaces({
    dataDir,
    isSensitivePath,
    knownHostsFile: path.join(dataDir, "known_hosts"),
    ...(loopbackGitBase ? { allowLoopbackHttp: { base: loopbackGitBase } } : {}),
  });
  let egress: EgressProxy | null = null;
  let egressPort: number | null = null;
  // Each CONNECT's decision goes to the engine's egress log (`run_egress`, agent's computer design
  // 10) once the engine exists; host names only, never the token.
  let onEgressDecision: ((d: EgressDecision) => void) | null = null;
  if (config.isolation === "users") {
    egress = createEgressProxy({
      port: ports.egress,
      log: log.child({ area: "egress" }),
      onDecision: (d) => onEgressDecision?.(d),
    });
    egressPort = (await egress.listen()).port;
    // Sandbox steps run in a network of their own and reach the proxy through this socket
    // (engine sandbox/netns.ts). DATA/untrusted is 0711: a slot reaches the socket by its name.
    const untrustedDir = path.join(dataDir, "untrusted");
    if (existsSync(untrustedDir)) await egress.listenUnix(path.join(untrustedDir, "egress.sock"));
  }

  const engineConfig = engineConfigFromEnv(
    { ...env, POLVO_ISOLATION: config.isolation },
    {
      dataDir,
      isolation: config.isolation,
      maxRuns: config.maxRuns,
      mcpPort: ports.mcp,
      egressAllow: config.egressAllow,
      toolTimeoutMs: TOOL_TIMEOUT_MS,
      agentPool: config.agentPool,
      ...opts.engine,
    },
  );
  // The walls, tested as the first pool uid now that the egress proxy listens (design 9.3). Not
  // applicable (nothing privileged runs) with isolation none or outside the workspace container.
  // Reported only, unless POLVO_REQUIRE_ISOLATION=1.
  const isolation = createIsolationSelfTest({
    config: engineConfig,
    probeAs: config.agentPool ? { uid: config.agentPool.first, gid: config.agentPool.first } : null,
    lastPoolAs: config.agentPool ? { uid: config.agentPool.last, gid: config.agentPool.last } : null,
    sandboxAs: engineConfig.untrustedPool
      ? { uid: engineConfig.untrustedPool.first, gid: engineConfig.untrustedPool.first }
      : null,
    loginAs: config.harnessLoginUid != null ? { uid: config.harnessLoginUid, gid: config.harnessLoginUid } : null,
    egressPort,
    egressSocket: egress?.socketPath() ?? null,
    // The computer gate's lines (design 5.1, G1 and G2): only with POLVO_COMPUTER on, since
    // nothing else reads them and the data walk adds to the boot.
    computer: engineConfig.computerOn
      ? { database: config.database, dataDir }
      : null,
    log: log.child({ area: "isolation" }),
    ...(opts.isolationProbes ? { probes: opts.isolationProbes } : {}),
  });
  try {
    await checkIsolationAtBoot(isolation, { requireIsolation: config.requireIsolation ?? false, log });
  } catch (err) {
    if (egress) await egress.close();
    await database.close();
    throw err;
  }

  const buildPath = harnessBuildPath(env, dataDir);

  // The harness CLIs: in the workspace container this process installs them (design amendment
  // 1), and the plugins run `/opt/polvo-harness/<id>/current/<bin>` unless POLVO_*_BIN says
  // otherwise. The new CLI's `--version` runs as the reserved check uid, never a space's (review
  // M3): the entrypoint always sets it in the container. Elsewhere the owner installs.
  const managedHarness = isWorkspaceContainer(env);
  const checkUid = config.harnessCheckUid ?? null;
  if (managedHarness && config.isolation === "users" && checkUid === null)
    throw new Error("POLVO_HARNESS_CHECK_UID is not set: the workspace entrypoint sets it from the image. Rebuild the image.");
  const harnessInstaller =
    opts.harnessInstaller ??
    createHarnessInstaller({
      managed: managedHarness,
      recipes: harnessRecipes(),
      log: log.child({ area: "harness-install" }),
      versionAs: managedHarness && checkUid !== null ? { uid: checkUid, gid: checkUid } : null,
      stopUid: killUidProcesses,
    });
  const harnessEnv = managedHarness ? withInstalledBins(env, harnessInstaller) : env;

  // "Log in with your Claude account": the CLI's own sign-in, run on this server as the reserved
  // sign-in uid (POLVO_HARNESS_LOGIN_UID, the image's `polvo-harness-login`), through the egress
  // proxy with the sign-in hosts only. Only in the workspace container with users isolation;
  // anywhere else the page says why and offers pasting a token. A missing uid (an image older
  // than this code) is not a boot error: the sign-in is just not offered.
  const loginUid = config.harnessLoginUid ?? null;
  const loginRecipes = harnessLoginRecipes();
  const harnessLogin =
    opts.harnessLogin ??
    createHarnessLogin({
      recipes: loginRecipes.map((r) => r.recipe),
      unavailable: !managedHarness
        ? "Signing in from this page works when polvo runs in its workspace container. On this machine, paste a token instead."
        : config.isolation !== "users" || !egress
          ? "Signing in from this page needs the workspace container's isolation. Paste a token instead."
          : loginUid === null
            ? "This server has no sign-in user (POLVO_HARNESS_LOGIN_UID): update the polvo image, or paste a token instead."
            : null,
      loginAs: loginUid !== null ? { uid: loginUid, gid: loginUid } : null,
      homeRoot: path.join(dataDir, "harness-login"),
      binPath: (id) => harnessInstaller.binPath(id),
      egress,
      stopUid: killUidProcesses,
      log: log.child({ area: "harness-login" }),
    });

  // Pages: the store, the service, the target. The listener starts in `start()`.
  const pagesBase = (config.pagesUrl ?? `http://127.0.0.1:${ports.pages}`).replace(/\/+$/, "");
  const store = createDeployStore(path.join(dataDir, "pages"));
  const pages = createPagesService({
    repo: createDbPagesRepo(),
    spaces: createDbSpaceResolver(),
    store,
    target: createLocalTarget(store, { baseUrl: pagesBase }),
    log: log.child({ area: "pages" }),
  });
  await pages.init();

  // The kernel is built with `automations.host` in it; automations read the kernel lazily.
  // eslint-disable-next-line prefer-const -- assigned below, read later by closures
  let kernel!: Kernel;
  // eslint-disable-next-line prefer-const -- same
  let market!: ReturnType<typeof createMarket>;
  const automations = createAutomations({
    kernel: () => kernel,
    log: log.child({ area: "automations" }),
    bundleDeps: async (space, req) => {
      const fromCatalog = await market.bundleDeps(space, req);
      return { agents: await installPluginBundleDeps(kernel, space, req, fromCatalog.agents) };
    },
    ...opts.automations,
  });
  kernel = createKernel({
    store: dbPluginStore,
    log: log.child({ area: "kernel" }),
    secrets: (space, pluginId) => credentials.pluginSecrets(space, pluginId),
    host: [
      automations.host,
      pagesHost(pages),
      // `search_web` and `ask_web`: every agent has them (a sandboxed run cannot reach the web).
      webToolsHost({ keys: webKeys(config, credentials, log), ...(opts.webFetch ? { fetch: opts.webFetch } : {}) }),
    ],
    env: kernelEnv(harnessEnv, config, buildPath),
    // Plugin `uses` declarations are audited; POLVO_PLUGIN_STRICT=1 refuses undeclared services.
    strictPlugins: env.POLVO_PLUGIN_STRICT === "1",
  });

  const routerCfg = routerConfigFromEnv({
    POLVO_OPENROUTER_API_KEY: config.openrouterApiKey ?? undefined,
    POLVO_ROUTER_MODEL: config.routerModel ?? undefined,
    POLVO_ROUTER_FALLBACK: config.routerFallback ?? undefined,
  });
  const redact = (t: string) => redactor.redact(t);
  const engineOptions = {
    config: engineConfig,
    log: log.child({ area: "engine" }),
    registry: (spaceId: string) => kernel.registry(spaceId),
    events: kernel.events,
    services: kernel.services,
    redactor,
    credentials,
    budget,
    workspaces,
    egress,
    isolation,
    router: routerHook(createRouter({ ...routerCfg, redact })),
  };
  const engine = createEngine(engineOptions);
  onEgressDecision = (d) => engine.runs.recordEgress(d);
  const delegation = createDelegation(engine, engineOptions);
  engine.extend(delegation);
  // Merging children uses `git merge-tree --write-tree`: below git 2.38 the API does not start.
  await workspaces.assertGit();
  const orchestration = createOrchestration(engine, opts.orchestration);
  engine.extend(orchestration.extension);
  kernel.services.provide(OrchestrationService, orchestration);
  // The Work strip's rows (agent-computer design 8.4): read from GitHub through the GitHub
  // plugin's connection after each computer run (the runner calls `observe`) and once a minute.
  const work = createWorkWatcher({
    github: () => kernel.services.maybe(GitHubWork) ?? null,
    workspaces,
    spaces: engine.internals.spaces,
    redactor,
    log: log.child({ area: "work" }),
  });
  kernel.services.provide(WorkWatcherService, work);
  engine.provide();
  // `engine.provide()` may or may not register these (a parallel step adds Budget): never twice.
  if (!kernel.services.maybe(Budget)) kernel.services.provide(Budget, budget);
  if (!kernel.services.maybe(Redact)) kernel.services.provide(Redact, redactor);
  // The kernel's failure ledger: the tool pipeline, the node runner and the intake report into the
  // same `PluginStatus` the plugins page shows (H-04).
  if (!kernel.services.maybe(PluginFailures)) kernel.services.provide(PluginFailures, kernel.failures);
  // A plugin's tool asks for its bundled agent by key (contract G2); GitHub's are core agents.
  if (!kernel.services.maybe(BundledAgents))
    kernel.services.provide(
      BundledAgents,
      createBundledAgents(
        kernel,
        async (space, key) =>
          (await market.bundleDeps(space, { pluginId: MARKET_PLUGIN, key, agents: [key], skills: [] })).agents[key],
      ),
    );

  await kernel.load([
    ...firstPartyPlugins({
      ...(opts.harnessPlugins ? { harnesses: opts.harnessPlugins } : {}),
      ...(opts.slackPlugin ? { slack: opts.slackPlugin } : {}),
      ...(opts.researchPlugin ? { research: opts.researchPlugin } : {}),
    }),
    ...(opts.extraPlugins ?? []),
  ]);
  const { mcpUrl } = await engine.start();
  work.start();

  const auth = createAuth(config);
  const opened = new Set<string>();
  /** Opens in progress, so a retry and a request never open one space twice at once. */
  const opening = new Map<string, Promise<void>>();
  /** Spaces whose open failed (H-03): kept degraded, retried on their next request. */
  const degraded = new Map<string, { space: SpaceRef; error: string; since: string }>();
  /** Undoes a half-done open, so the next try starts clean. Each step ignores "was not open". */
  const undoOpen = async (spaceId: string) => {
    await automations.closeSpace(spaceId).catch(() => undefined);
    await engine.closeSpace(spaceId).catch(() => undefined);
    await kernel.closeSpace(spaceId).catch(() => undefined);
  };
  // Web Push listens to approvals and finished runs from here on; off without VAPID keys.
  const push = createHostNotifier({ vapid: config.vapid ?? null, events: kernel.events, engine, log, sender: opts.pushSender });
  const deps: ApiDeps = {
    config,
    log,
    push,
    kernel,
    engine,
    credentials,
    workspaces,
    automations,
    pages: { service: pages },
    catalog,
    assist: createAssist({ ...routerCfg, redact }),
    redactor,
    spaces: {
      open(space) {
        if (opened.has(space.id)) return Promise.resolve();
        const running = opening.get(space.id);
        if (running) return running;
        const p = (async () => {
          try {
            await ensureHarnessUser(config, space);
            await kernel.openSpace(space);
            // `engine.openSpace` runs each extension's recovery (delegation) before its own.
            await engine.openSpace(space);
            await automations.openSpace(space);
          } catch (err) {
            await undoOpen(space.id);
            throw err;
          }
          opened.add(space.id);
          if (degraded.delete(space.id)) log.info({ space: space.slug }, "space opened on retry");
        })().finally(() => opening.delete(space.id));
        opening.set(space.id, p);
        return p;
      },
      async close(spaceId) {
        if (!opened.has(spaceId)) return;
        opened.delete(spaceId);
        await automations.closeSpace(spaceId);
        await engine.closeSpace(spaceId);
        await kernel.closeSpace(spaceId);
      },
      degraded: () => [...degraded.values()].map((d) => ({ spaceId: d.space.id, error: d.error, since: d.since })),
    },
    isolation,
    harnessProbe: opts.harnessProbe ?? createHarnessProbe(harnessEnv, config, buildPath),
    harnessInstaller,
    harnessLogin,
    harnessLoginSlots: Object.fromEntries(loginRecipes.map((r) => [r.recipe.id, r.slot])),
    version: opts.version ?? API_VERSION,
    hostLabel: opts.hostLabel ?? (config.isolation === "none" ? "This computer (no isolation, unsafe)" : "This computer"),
  };
  market = createMarket(deps);

  // Every active space, recovered, then the scheduler. One space that cannot open (a broken
  // plugin's host part, a recovery that throws) is logged and kept degraded; the rest boot (H-03).
  const active = (await listSpaces()).map(spaceRefOf);
  for (const space of active) {
    try {
      await deps.spaces.open(space);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      degraded.set(space.id, { space, error, since: new Date().toISOString() });
      log.error({ space: space.slug, err: error }, "space failed to open at boot: degraded, retried on its next request");
    }
  }
  await pages.reconcile(active);
  automations.start();

  const app = await createApp(deps, { auth, ...(opts.sseHeartbeatMs ? { sseHeartbeatMs: opts.sseHeartbeatMs } : {}) });
  // A degraded space is retried when a request for it arrives (after the guard has set `req.space`).
  app.addHook("preHandler", async (req) => {
    const space = req.space;
    if (!space || !degraded.has(space.id)) return;
    try {
      await deps.spaces.open(space);
    } catch (err) {
      const d = degraded.get(space.id);
      if (d) d.error = err instanceof Error ? err.message : String(err);
      log.warn({ space: space.slug, err: d?.error }, "degraded space still does not open");
    }
  });

  // The pages listener accepts the owner's session cookie: same host, another port. Its live-link
  // key is derived from the auth secret, so links survive a restart without a second secret.
  const pagesServer: PagesServer = createPagesServer({
    service: pages,
    secret: createHmac("sha256", config.authSecret).update("polvo-pages-live-links").digest(),
    appUrl: config.publicUrl,
    allowedHosts: config.allowedHosts ?? [],
    async verifySession(req) {
      try {
        const s = await auth.api.getSession({ headers: toHeaders(req.headers) });
        return Boolean(s?.user);
      } catch {
        return false;
      }
    },
  });

  // `polvo verify` asks this process over a socket only the API's own user can open. Only where
  // the self-test applies (users isolation in the workspace container): elsewhere nothing changes.
  const opsSocket =
    engineConfig.isolation === "users" && engineConfig.workspaceContainer
      ? createOpsSocket({ socketPath: opsSocketPath(dataDir), isolation, log })
      : null;

  let stopped: Promise<void> | null = null;
  let listening = false;
  const composed: Composed = {
    app,
    deps,
    kernel,
    engine,
    automations,
    pages,
    auth,
    buildPath,
    async start() {
      const api = await app.listen({ host: config.host, port: config.port });
      const pagesPort = await pagesServer.listen(ports.pages, config.host);
      // Reported, not gating (W3): without the socket only `polvo verify` is lost.
      await opsSocket?.listen().catch((err: unknown) =>
        log.error({ err: err instanceof Error ? err.message : String(err) }, "the ops socket for `polvo verify` did not open"),
      );
      listening = true;
      autoInstallHarnesses(harnessInstaller, config.harnessAutoInstall ?? [], log);
      const host = config.host.includes(":") ? `[${config.host}]` : config.host;
      return { api, pages: `http://${host}:${pagesPort}`, mcp: mcpUrl };
    },
    stop() {
      stopped ??= (async () => {
        // Stop taking requests; long-lived streams are cut once the runs behind them have ended.
        const closing = listening ? app.close() : Promise.resolve();
        const pagesClosing = listening ? pagesServer.close() : Promise.resolve();
        const opsClosing = opsSocket ? opsSocket.close() : Promise.resolve();
        await automations.stop();
        // No report is delivered while the engine shuts down: the next start delivers it.
        orchestration.dispose();
        await work.stop();
        await engine.shutdown();
        push.dispose();
        await push.idle();
        app.server.closeAllConnections();
        await closing;
        await pagesClosing;
        await opsClosing;
        if (!listening) await app.close();
        await kernel.dispose();
        // A sign-in still running is ended: its child killed, its HOME removed, its grant ended.
        await harnessLogin.close();
        if (egress) await egress.close();
        await database.close();
      })();
      return stopped;
    },
  };
  return composed;
}
