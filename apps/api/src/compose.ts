// The composition root (step `assemble`): builds every package for real and wires them into one
// process, in the order the package READMEs require.
//
//   safety (redactor, credentials, budget, workspaces, egress) → kernel → engine (+ delegation)
//   → engine.provide() (+ Budget, Redact) → kernel.load(plugins) → engine.start()
//   → per space: kernel.openSpace → delegation.recoverSpace → engine.openSpace → automations.openSpace
//   → per space: the call sessions a restart cut off are ended → pages.reconcile → automations.start()
//
// Nothing here is a fake. Tests inject fakes through `ComposeOptions` (a harness plugin in place of
// Claude and Cursor, the Slack plugin pointed at its fake, a clock for the scheduler).
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

import { createAutomations } from "@polvo/automations";
import type { Automations, AutomationsDeps } from "@polvo/automations";
import { catalog } from "@polvo/bundles";
import { closeDatabase, describeDb, getMemberSpace, getSpace, implicitSqliteWarning, listSpaces, listWorkspaces, migrateAll, openDatabase } from "@polvo/db";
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
  isolationProof,
  createSecretRedactor,
  HARNESS_ROOT,
  isSensitivePath,
  workStatusHost,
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
} from "@polvo/engine";
import { Budget, BundledAgents, FastModel, PluginFailures, Redact, createKernel } from "@polvo/kernel";
import type { Kernel, Plugin, SpaceRef } from "@polvo/kernel";
import { bindLauncher, bindRunLauncher, createLocalLauncher } from "@polvo/kernel/harness";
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
import { createAssist, createRouter, createStreamChat } from "@polvo/router";
import { webToolsHost, type FetchLike } from "@polvo/web-tools";
import { prereleaseOf } from "@polvo/shared";
import { createWorkspaces, parseGithubRemote } from "@polvo/workspaces";
import type { DestinationStream, Logger } from "pino";

import { createApp, createVoiceApp } from "./app.js";
import type { App, CreateAppOptions } from "./app.js";
import { createAuth, toHeaders } from "./auth.js";
import type { Auth } from "./auth.js";
import { callsLeft, writeUpCalls, type LeftCall } from "./call-write-up.js";
import { createChangeProposals } from "./change-proposals/index.js";
import type { ChangeProposalService } from "./change-proposals/index.js";
import { registered } from "./change-proposals/types.js";
import { agentPromptHandler } from "./change-proposals/handlers/agent-prompt.js";
import { automationHandler } from "./change-proposals/handlers/automation.js";
import { skillHandler } from "./change-proposals/handlers/skill.js";
import { harnessBuildPath } from "./compose/build-path.js";
import { autoInstallHarnesses, createHarnessProbe, createHarnessServices } from "./compose/harness.js";
import { dbPluginStore } from "./compose/plugin-store.js";
import { routerHook } from "./compose/router-hook.js";
import { siteKitForSandcrab } from "./compose/site-kit-export.js";
import { createSpaceOpener } from "./compose/spaces.js";
import { ConfigError, createReader, engineConfigOf, harnessBins, pluginHostEnv, sidePortsFrom } from "./config.js";
import type { ApiConfig, SidePorts } from "./config.js";
import type { ApiDeps } from "./deps.js";
import { createLogStore } from "./diagnostics/log-store.js";
import { createUpdateHistory } from "./diagnostics/update-history.js";
import { createScorecard } from "./scorecard/index.js";
import { createDiagnosticsExtension } from "./diagnostics/index.js";
import { createFastModel } from "./fast-model.js";
import { createApiLogger } from "./logger.js";
import { MARKET_PLUGIN, createBundledAgents, createMarket, installPluginBundleDeps } from "./market/service.js";
import { checkIsolationAtBoot, createOpsSocket, opsSocketPath } from "./ops/isolation.js";
import { GitHubWork, firstPartyPlugins } from "./plugins/registry.js";
import { createHostNotifier } from "./push/index.js";
import type { PushSender } from "./push/index.js";
import { startSandcrab } from "./sandcrab.js";
import type { SandcrabRuns, StartSandcrabOptions } from "./sandcrab.js";
import { bareStatic, blamedLines, githubStatic, mirrorGit } from "./quality/bare-static.js";
import { createQuality } from "./quality/service.js";
import { spaceRefOf } from "./spaces.js";
import { readStatus, STATUS_DIR } from "./updates.js";
import { webKeys } from "./web-keys.js";

type Env = Readonly<Record<string, string | undefined>>;

// What tests and other modules import from here.
export { harnessBuildPath, siteKitWrapper } from "./compose/build-path.js";
export { routerHook } from "./compose/router-hook.js";

export interface ComposeOptions {
  /**
   * The host environment, for the redactor only (it must know every secret value in it) and the
   * implicit-SQLite warning's `PG*` hints. Every setting comes from `config`. Required, so no
   * caller gets a redactor that knows none of the host's secrets: `main` passes its env.
   */
  env: Env;
  /** Replaces the harness plugins (Claude Code and Cursor). Tests pass the kernel's fake harness. */
  harnessPlugins?: Plugin[];
  /** Replaces the Slack plugin (tests: `createSlackPluginForFake`). */
  slackPlugin?: Plugin;
  /** Replaces the research plugin (tests: one over the plugin's fake clients). */
  researchPlugin?: Plugin;
  /** Replaces the Voice calls plugin (tests: one over its fake ElevenLabs). Null leaves it out. */
  voicePlugin?: Plugin | null;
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
  /** Overrides the update helper's files and discovery (tests). */
  updates?: ApiDeps["updates"];
  /** SSE comment interval (tests). */
  sseHeartbeatMs?: number;
  /** When the calls routes end a call the page lost (tests: short). */
  callReaper?: CreateAppOptions["callReaper"];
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
  /** Replaces the connection to the Sandcrab server with `POLVO_ISOLATION=sandcrab` (tests: a fake client). */
  sandcrabOpen?: StartSandcrabOptions["open"];
  /** Where the page toolchain is exported from and to with `POLVO_ISOLATION=sandcrab` (tests: temporary folders). */
  siteKitExport?: { source: string; harnessRoot: string };
}

export interface Listening {
  api: string;
  pages: string;
  mcp: string;
  /** The voice listener's bound URL. Null: POLVO_VOICE_URL is unset, so it did not start. */
  voice: string | null;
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
  /** Listens on the API port, the pages port and, with POLVO_VOICE_URL, the voice port. Resolves with the bound URLs. */
  start(): Promise<Listening>;
  /** Settles once the calls a restart cut off are written up: `start` begins it, in the background. */
  whenLeftCallsWrittenUp(): Promise<void>;
  /** Stops in reverse order. Safe to call twice. */
  stop(): Promise<void>;
}

/**
 * Ports beside the API's own, from an env (architecture 14.1). 0 picks a free one. `loadConfig`
 * reads them into `config.ports`; this stays for callers that hold only an env.
 */
export function sidePorts(env: Env): SidePorts {
  const problems: string[] = [];
  const ports = sidePortsFrom(createReader(env, problems, []));
  if (problems.length) throw new ConfigError(problems);
  return ports;
}

const API_VERSION = "0.5.1";

/**
 * The version /health and /api/about report: the one given (tests), else the one the image was
 * built as (`POLVO_IMAGE_VERSION`: a pre-release's image is not `API_VERSION`), else `API_VERSION`.
 */
export function runningVersion(config: Pick<ApiConfig, "imageVersion">, given?: string): string {
  return given ?? config.imageVersion ?? API_VERSION;
}

/**
 * Opens the configured database, migrated. Postgres: the landlord and every space schema first,
 * then the process pool. SQLite: opening migrates the landlord; each space file on first use.
 */
async function openMigrated(cfg: DbConfig, log: Logger): Promise<OpenDatabase> {
  if (cfg.kind === "postgres") {
    await migrateAll(cfg.url, { logger: log });
    // A database left open by an earlier composition in this process (tests) gives way.
    await closeDatabase();
  }
  // The pool's idle-client errors are logged (they never carry query text).
  return openDatabase(cfg, { logger: log });
}

// ── The composition ───────────────────────────────────────────────────────────────────────────

export async function compose(config: ApiConfig, opts: ComposeOptions): Promise<Composed> {
  const startedAt = new Date();
  // The raw host env: only for the redactor's secrets and the implicit-SQLite warning's hints.
  const hostEnv: Env = opts.env;
  // The data folder by its real path, before anything reads it: the engine, workspaces, purge and
  // the harness users all see the same one.
  mkdirSync(config.dataDir, { recursive: true });
  config = { ...config, dataDir: realpathSync(config.dataDir) };
  const { dataDir, ports } = config;

  // Safety first: everything below logs through the redactor.
  const redactor = createSecretRedactor({ hostEnv });
  const logStore = createLogStore(dataDir);
  const log: Logger = createApiLogger({ level: config.logLevel, redactor, logStore }, opts.logDestination);
  const updateHistory = createUpdateHistory(dataDir, redactor);
  const version = runningVersion(config, opts.version);
  updateHistory.recordBoot({ version, build: prereleaseOf(version)?.sha ?? null, at: startedAt.toISOString() });
  updateHistory.recordStatus(readStatus(opts.updates?.statusDir ?? STATUS_DIR, (raw) => {
    log.warn({ bytes: raw.length }, "update: the helper's status.json is malformed");
  }));
  for (const warning of config.warnings) log.warn({ warning }, "configuration warning");
  if (config.isolation === "none")
    log.warn(
      "UNSAFE: no isolation (POLVO_ISOLATION=none with POLVO_UNSAFE_NO_ISOLATION=1). Agents run as this OS user with its own files, logins and network. Only the no-credentials wall applies; there is no separate user and no egress filter.",
    );

  // Migrations run before anything opens a space (architecture 11.4).
  const dbWarning = implicitSqliteWarning(hostEnv, config.database);
  if (dbWarning) log.warn({ database: describeDb(config.database) }, dbWarning);
  const database = await openMigrated(config.database, log.child({ area: "db" }));
  log.info({ database: describeDb(config.database) }, "database opened");

  const credentials = createCredentialStore({ masterKey: config.credentialsMasterKey, redactor });
  const budget = createBudgetService();
  // Plain http only to a loopback fake GitHub (POLVO_GITHUB_GIT_BASE), never in production.
  const loopbackGitBase = config.github.loopbackGitBase;
  const workspaces = createWorkspaces({
    dataDir,
    isSensitivePath,
    knownHostsFile: path.join(dataDir, "known_hosts"),
    log: log.child({ area: "workspaces" }),
    ...(loopbackGitBase ? { allowLoopbackHttp: { base: loopbackGitBase } } : {}),
  });
  // Every process the app starts goes through this launcher (@polvo/kernel/harness): bound for
  // the whole process before anything below can start one, put back when the app stops. The
  // isolation self-test below proves its capabilities, which the engine's gates read.
  const launcher = createLocalLauncher();
  const unbindLauncher = bindLauncher(launcher);
  // POLVO_ISOLATION=sandcrab: harness runs, and only they, start through the Sandcrab launcher
  // (src/sandcrab.ts). A server that cannot be used stops the start, with what to check; there
  // is no fallback to users. With users or none nothing of this runs: no client, no socket.
  let sandcrab: SandcrabRuns | null = null;
  let unbindRunLauncher = () => {};
  if (config.sandcrab) {
    try {
      sandcrab = await startSandcrab({
        settings: config.sandcrab,
        dataDir,
        local: launcher,
        agentPool: config.agentPool,
        log: log.child({ area: "sandcrab" }),
        startedAt,
        ...(opts.sandcrabOpen ? { open: opts.sandcrabOpen } : {}),
      });
    } catch (err) {
      await database.close();
      unbindLauncher();
      throw err;
    }
    // A sweep of a space's run user (the engine's guard, purge) also destroys its sandboxes.
    const unbindRuns = bindRunLauncher(sandcrab.launcher);
    const unbindSweeps = bindLauncher(sandcrab.local);
    unbindRunLauncher = () => {
      unbindSweeps();
      unbindRuns();
    };
  }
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

  const engineConfig = engineConfigOf(config, dataDir, opts.engine);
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
    probeOptions: { launcher },
    ...(opts.isolationProbes ? { probes: opts.isolationProbes } : {}),
  });
  try {
    await checkIsolationAtBoot(isolation, { requireIsolation: config.requireIsolation ?? false, log });
  } catch (err) {
    if (egress) await egress.close();
    unbindRunLauncher();
    await sandcrab?.close();
    await database.close();
    unbindLauncher();
    throw err;
  }
  // The gates read the self-test's latest report at each decision: `polvo verify` re-runs it, and
  // a failed re-run shuts "Work without asking" and the computer at once.
  launcher.prove(() => isolationProof(engineConfig, isolation));

  // POLVO_ISOLATION=sandcrab: a run's sandbox has neither the app tree nor the data folder's
  // tools/, so the page toolchain goes to the harness root, which every sandbox mounts, and
  // `polvo-site --help` is tried in a sandbox (issue #84). Reported (log, `polvo verify`), not gating.
  const sandcrabKit = sandcrab ? await siteKitForSandcrab({ harnessRoot: HARNESS_ROOT, ...opts.siteKitExport, log }) : undefined;
  const buildPath = harnessBuildPath(config, dataDir, sandcrabKit);
  if (sandcrab && sandcrabKit) await sandcrab.checkPolvoSite({ buildPath, problem: sandcrabKit.problem });

  let spaceStates: Engine["internals"]["spaces"] | null = null;
  const { harnessInstaller, managedBins, harnessLogin, loginRecipes } = createHarnessServices({
    config,
    dataDir,
    egress,
    log,
    // Where a file sign-in (Codex, Antigravity) is kept: the folder the engine hands that space's
    // runs as `stateDir`, and their user. Read when a sign-in asks, long after the engine exists.
    spaceState: async (spaceId) => {
      const open = spaceStates;
      if (!open) throw new Error("the engine is not built yet");
      let rt = open.get(spaceId);
      if (!rt) {
        const row = (await listSpaces()).find((s) => s.id === spaceId);
        if (!row) throw new Error("that space does not exist");
        rt = await open.resolve(spaceRefOf(row));
      }
      return { dir: open.paths(rt).harnessState, runAs: rt.runAs };
    },
    ...(opts.harnessInstaller ? { installer: opts.harnessInstaller } : {}),
    ...(opts.harnessLogin ? { login: opts.harnessLogin } : {}),
  });

  // Pages: the store, the service, the target. The listener starts in `start()`.
  const pagesBase = (config.pagesUrl ?? `http://127.0.0.1:${ports.pages}`).replace(/\/+$/, "");
  // The live-link key, derived from the auth secret so links survive a restart without a second
  // secret. The pages listener checks the tokens; the app's hand-off route mints them too.
  const pagesLiveSecret = createHmac("sha256", config.authSecret).update("polvo-pages-live-links").digest();
  const store = createDeployStore(path.join(dataDir, "pages"));
  const pagesLog = log.child({ area: "pages" });
  const pages = createPagesService({
    repo: createDbPagesRepo(),
    spaces: createDbSpaceResolver(),
    store,
    target: createLocalTarget(store, { baseUrl: pagesBase }),
    log: pagesLog,
  });
  await pages.init();

  // The kernel is built with `automations.host` in it; automations read the kernel lazily.
  // Saved OpenRouter and Tavily keys, else the env: the web tools and the fast model.
  const keys = webKeys(config, credentials, log);
  // eslint-disable-next-line prefer-const -- assigned below, read later by closures
  let kernel!: Kernel;
  // eslint-disable-next-line prefer-const -- same
  let market!: ReturnType<typeof createMarket>;
  const automations = createAutomations({
    kernel: () => kernel,
    log: log.child({ area: "automations" }),
    bundleDeps: async (space, req) => installPluginBundleDeps(kernel, space, req, await market.bundleDeps(space, req)),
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
      webToolsHost({ keys, ...(opts.webFetch ? { fetch: opts.webFetch } : {}) }),
      // `work_status`: the read an automation branches on before a batch of work (daily loop). It
      // reads the goals in shared memory through the engine, made below; the closure runs only
      // when the tool is called.
      workStatusHost({ readNote: (space, name) => engine.memory.sharedNote(space, name) }),
    ],
    env: pluginHostEnv(config, { buildPath, installer: managedBins }),
    // Plugin `uses` declarations are audited; POLVO_PLUGIN_STRICT=1 refuses undeclared services.
    strictPlugins: config.pluginStrict,
  });

  const routerCfg = {
    apiKey: config.openrouterApiKey,
    ...(config.routerModel ? { primary: config.routerModel } : {}),
    ...(config.routerFallback ? { fallback: config.routerFallback } : {}),
  };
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
    launcher: sandcrab?.local ?? launcher,
    router: routerHook(createRouter({ ...routerCfg, redact })),
  };
  const engine = createEngine(engineOptions);
  spaceStates = engine.internals.spaces;
  onEgressDecision = (d) => engine.runs.recordEgress(d);
  const delegation = createDelegation(engine, engineOptions);
  engine.extend(delegation);
  const changeProposals: ChangeProposalService = createChangeProposals({ engine, kernel, log, redactor }, [
    registered(agentPromptHandler({ redactor, propose: (...args) => changeProposals.propose(...args) })),
    registered(
      automationHandler({ automations, redactor, propose: (...args) => changeProposals.propose(...args) }),
    ),
    registered(
      skillHandler({ redactor, propose: (...args) => changeProposals.propose(...args) }),
    ),
  ]);
  engine.extend(changeProposals.extension);
  // Merging children uses `git merge-tree --write-tree`: below git 2.38 the API does not start.
  await workspaces.assertGit();
  const orchestration = createOrchestration(engine, opts.orchestration);
  engine.extend(orchestration.extension);
  kernel.services.provide(OrchestrationService, orchestration);
  // The Work strip's rows (agent-computer design 8.4): read from GitHub through the GitHub
  // plugin's connection after each computer run (the runner calls `observe`) and once a minute.
  // A pull request a child opened itself moves the child (issue 193).
  const work = createWorkWatcher({
    github: () => kernel.services.maybe(GitHubWork) ?? null,
    workspaces,
    spaces: engine.internals.spaces,
    redactor,
    log: log.child({ area: "work" }),
    onPull: (space, sessionId, change) => orchestration.linkPull(space, sessionId, change),
  });
  kernel.services.provide(WorkWatcherService, work);
  const runtimeSpaces = engine.internals.spaces;
  const findMirror = async (space: SpaceRef, repo: string) => {
    const runtime = runtimeSpaces.get(space.id);
    if (!runtime) return null;
    const folder = (await listWorkspaces(space)).find(({ remoteUrl, status }) => {
      const remote = remoteUrl ? parseGithubRemote(remoteUrl) : null;
      return status === "ready" && remote && `${remote.owner}/${remote.repo}`.toLowerCase() === repo;
    });
    return folder ? mirrorGit(runtimeSpaces.paths(runtime).mirror(folder.id)) : null;
  };
  const quality = createQuality({
    github: () => kernel.services.maybe(GitHubWork) ?? null,
    redactor,
    async staticDelta(space, merge) {
      try {
        const read = await findMirror(space, merge.fullName);
        if (read) {
          const measured = await bareStatic(read, merge);
          if (measured) return measured;
        }
      } catch {
        // ignore: The exact merge objects may be absent from the local mirror.
      }
      const remote = kernel.services.maybe(GitHubWork);
      return remote ? githubStatic(remote, space, merge).catch(() => {
        // ignore: Unreadable or incomplete snapshot data leaves static measurements unavailable.
        return null;
      }) : null;
    },
    async blame(space, merge, changedFiles) {
      const read = await findMirror(space, merge.fullName);
      return read ? blamedLines(read, merge, changedFiles) : null;
    },
  });
  const qualityClosing = new AbortController();
  const qualityEvents = kernel.events.on("github.pull.closed", async ({ spaceId, repo, prNumber }) => {
    const space = await getSpace(spaceId);
    if (space && !qualityClosing.signal.aborted)
      await quality.score(spaceRefOf(space), repo, prNumber, { automatic: true, signal: qualityClosing.signal });
  });
  engine.provide();
  // `engine.provide()` may or may not register these (a parallel step adds Budget): never twice.
  if (!kernel.services.maybe(Budget)) kernel.services.provide(Budget, budget);
  if (!kernel.services.maybe(Redact)) kernel.services.provide(Redact, redactor);
  // The kernel's failure ledger: the tool pipeline, the node runner and the intake report into the
  // same `PluginStatus` the plugins page shows (H-04).
  if (!kernel.services.maybe(PluginFailures)) kernel.services.provide(PluginFailures, kernel.failures);
  // A voice call's fast model (voice plan section 5): the key, the budget and the spend are the host's.
  kernel.services.provide(
    FastModel,
    createFastModel({
      keys,
      budget,
      client: createStreamChat({ redact }),
      log: log.child({ area: "fast-model" }),
    }),
  );
  // A plugin's tool asks for its bundled agent by key (contract G2); GitHub's are core agents.
  if (!kernel.services.maybe(BundledAgents))
    kernel.services.provide(
      BundledAgents,
      createBundledAgents(
        kernel,
        // Asked by a plugin's tool: a core agent it adds joins the team under the main agent.
        (space, key) => market.bundleDeps(space, { pluginId: MARKET_PLUGIN, key, agents: [key], skills: [] }, { forPlugin: true }),
      ),
    );

  await kernel.load([
    ...firstPartyPlugins({
      ...(opts.harnessPlugins ? { harnesses: opts.harnessPlugins } : {}),
      ...(opts.slackPlugin ? { slack: opts.slackPlugin } : {}),
      ...(opts.researchPlugin ? { research: opts.researchPlugin } : {}),
      ...(opts.voicePlugin !== undefined ? { voice: opts.voicePlugin } : {}),
    }),
    ...(opts.extraPlugins ?? []),
  ]);
  const auth = createAuth(config);
  const spaces = createSpaceOpener({ config, kernel, engine, automations, log });
  // Web Push listens to approvals and finished runs from here on; off without VAPID keys.
  const push = createHostNotifier({ vapid: config.vapid ?? null, events: kernel.events, engine, log, sender: opts.pushSender });
  const scorecard = createScorecard({
    evidence: (space, candidates, options) =>
      kernel.services.maybe(GitHubWork)?.scorecardEvidence?.(space, candidates, options) ??
      Promise.resolve({ reads: 0, results: candidates.map(() => ({ status: "unavailable" })) }),
  });
  const deps: ApiDeps = {
    scorecard,
    changeProposals,
    config,
    log,
    logStore,
    updateHistory,
    ...(opts.updates ? { updates: opts.updates } : {}),
    push,
    kernel,
    engine,
    credentials,
    workspaces,
    automations,
    pages: { service: pages, live: { secret: pagesLiveSecret, baseUrl: pagesBase } },
    catalog,
    quality,
    assist: createAssist({ ...routerCfg, redact }),
    redactor,
    spaces: { open: spaces.open, close: spaces.close, degraded: spaces.degraded },
    isolation,
    sandcrab,
    harnessProbe: opts.harnessProbe ?? createHarnessProbe(config, harnessBins(config, managedBins), buildPath),
    harnessInstaller,
    harnessLogin,
    harnessLoginSlots: Object.fromEntries(loginRecipes.map((r) => [r.recipe.id, r.slot])),
    version,
    hostLabel: opts.hostLabel ?? (config.isolation === "none" ? "This computer (no isolation, unsafe)" : "This computer"),
  };
  market = createMarket(deps);
  engine.extend(createDiagnosticsExtension({ ...deps, logStore }, startedAt));
  const { mcpUrl } = await engine.start();
  work.start();

  // Every active space, recovered, then the scheduler. One space that cannot open is kept degraded.
  const active = (await listSpaces()).map(spaceRefOf);
  await spaces.openAll(active);
  // No voice call outlives the process: a call session still open was cut off by the restart, and
  // ended now; any call the last process did not write up is listed now and written up once the
  // server listens (`start`), in the background: a summary can take a while (`call-write-up.ts`).
  const left: LeftCall[] = [];
  for (const space of active)
    left.push(
      ...(await callsLeft(deps, space).catch((err: unknown) => {
        log.warn({ err, spaceId: space.id }, "could not end or list the calls a restart cut off");
        return [];
      })),
    );
  let leftWrittenUp: Promise<void> = Promise.resolve();
  await pages.reconcile(active);
  automations.start();

  const app = await createApp(deps, {
    auth,
    ...(opts.sseHeartbeatMs ? { sseHeartbeatMs: opts.sseHeartbeatMs } : {}),
    ...(opts.callReaper ? { callReaper: opts.callReaper } : {}),
  });
  // A degraded space is retried when a request for it arrives (after the guard has set `req.space`).
  app.addHook("preHandler", (req) => spaces.retryHook(req));

  // The voice listener (POLVO_VOICE_URL): ElevenLabs' one route, on a port of its own, so a public
  // address for it exposes nothing else. Unset: it is not built and nothing listens.
  const voiceApp = config.voice ? createVoiceApp(deps) : null;

  // The pages listener reads the owner's session cookie only when it is on the app's host (another
  // port). On its own host (POLVO_PAGES_URL, e.g. pages.<app host>) the `__Host-` cookies never
  // arrive, so a live entry without a session hands off to `GET /api/pages/open/…` on the app.
  const pagesServer: PagesServer = createPagesServer({
    log: pagesLog,
    service: pages,
    secret: pagesLiveSecret,
    appUrl: config.publicUrl,
    pagesUrl: pagesBase,
    allowedHosts: config.allowedHosts ?? [],
    // A session, and with `spaceId` a member of that space: the page's space, not just any.
    async verifySession(req, spaceId) {
      let userId: string | null;
      try {
        const s = await auth.api.getSession({ headers: toHeaders(req.headers) });
        userId = s?.user.id ?? null;
      } catch {
        // ignore: no readable session is the same as none
        return false;
      }
      if (!userId) return false;
      return spaceId === undefined || (await getMemberSpace(spaceId, userId)) !== null;
    },
  });

  // `polvo verify` asks this process over a socket only the API's own user can open. Only where
  // the self-test applies (users isolation in the workspace container): elsewhere nothing changes.
  const opsSocket =
    engineConfig.isolation === "users" && engineConfig.workspaceContainer
      ? createOpsSocket({
          socketPath: opsSocketPath(dataDir),
          isolation,
          log,
          ...(sandcrab ? { sandcrab: sandcrab.status } : {}),
        })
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
    whenLeftCallsWrittenUp: () => leftWrittenUp,
    async start() {
      const api = await app.listen({ host: config.host, port: config.port });
      // Before pages: `stop` closes the voice app whether or not `start` got through.
      const voice = voiceApp && config.voice ? await voiceApp.listen({ host: config.host, port: config.voice.port }) : null;
      const pagesPort = await pagesServer.listen(ports.pages, config.host);
      // Reported, not gating (W3): without the socket only `polvo verify` is lost.
      await opsSocket?.listen().catch((err: unknown) => log.error({ err }, "the ops socket for `polvo verify` did not open"));
      listening = true;
      leftWrittenUp = writeUpCalls(deps, left.splice(0)).then(
        () => undefined,
        (err: unknown) => log.warn({ err }, "could not write up the calls a restart cut off"),
      );
      autoInstallHarnesses(harnessInstaller, config.harnessAutoInstall ?? [], log);
      const host = config.host.includes(":") ? `[${config.host}]` : config.host;
      return { api, pages: `http://${host}:${pagesPort}`, mcp: mcpUrl, voice };
    },
    stop() {
      stopped ??= (async () => {
        // Stop taking requests; long-lived streams are cut once the runs behind them have ended.
        const closing = listening ? app.close() : Promise.resolve();
        const pagesClosing = listening ? pagesServer.close() : Promise.resolve();
        // A call's stream is cut at once: the engine below is about to stop.
        const voiceClosing = voiceApp ? voiceApp.close() : Promise.resolve();
        voiceApp?.server.closeAllConnections();
        const opsClosing = opsSocket ? opsSocket.close() : Promise.resolve();
        qualityClosing.abort();
        await automations.stop();
        // No report is delivered while the engine shuts down: the next start delivers it.
        await qualityEvents.dispose();
        orchestration.dispose();
        await work.stop();
        await engine.shutdown();
        // The runs have ended; what is left of this owner's sandboxes goes, then the client.
        unbindRunLauncher();
        await sandcrab?.close();
        push.dispose();
        await push.idle();
        app.server.closeAllConnections();
        await closing;
        await pagesClosing;
        await voiceClosing;
        await opsClosing;
        if (!listening) await app.close();
        await kernel.dispose();
        // A sign-in still running is ended: its child killed, its HOME removed, its grant ended.
        await harnessLogin.close();
        if (egress) await egress.close();
        await database.close();
        unbindLauncher();
      })().finally(() => logStore.close());
      return stopped;
    },
  };
  return composed;
}
