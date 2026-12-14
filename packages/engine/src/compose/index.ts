// The composition root of the engine: builds every area from the injected dependencies, wires
// them to each other, and returns one object. `apps/api` calls `createEngine` once; see
// "What the API must call" in the README for the order.
import { createTestDatabases, getSpaceSettings } from "@polvo/db";
import type { TestDatabases } from "@polvo/db";
import type { Disposable, Services, SpaceRef } from "@polvo/kernel";
import {
  AgentFiles,
  Approvals,
  Audit,
  Budget,
  Intake,
  ManagedWorkspaces,
  Redact,
  RunNetwork,
  RunPermissions,
  Runs,
  Sandbox,
  Sessions,
  Tools,
} from "@polvo/kernel";
import { currentLauncher, type Launcher } from "@polvo/kernel/harness";

import { createApprovals } from "../approvals/index.js";
import type { EngineApprovals } from "../approvals/index.js";
import { createAudit } from "../audit/index.js";
import type { EngineAudit } from "../audit/index.js";
import { createCredentialBroker } from "../computer/index.js";
import { runGhOnHost } from "../computer/gh-host.js";
import { Spaces, enginePaths } from "../core/context.js";
import type { EngineDeps } from "../core/context.js";
import { Tasks } from "../core/util.js";
import { EventHub } from "../events/index.js";
import { Extensions } from "../extension/index.js";
import type { EngineExtension } from "../extension/index.js";
import { createIntake } from "../intake/index.js";
import type { EngineIntake } from "../intake/index.js";
import { recoverSpace } from "../recovery/index.js";
import { createManagedWorkspaces } from "../workspaces-service.js";
import { createFixCheckout, createPublishFix } from "../publish.js";
import { createSandbox } from "../sandbox/index.js";
import { DEFAULT_MODEL_PROXY_PORT, createModelProxy } from "../egress/model-proxy.js";
import type { RecoveryReport } from "../recovery/index.js";
import { senderOnAllowlist } from "../runs/computer.js";
import { createRunMemory, createRunner } from "../runs/index.js";
import { startTestDatabases, testDatabaseEnv } from "../testdb/index.js";
import type { TestDatabasesStarter } from "../testdb/index.js";
import type { EngineMemory, EngineRuns } from "../runs/index.js";
import { createSpaceFiles } from "../runs/space-files.js";
import type { EngineSpaceFiles } from "../runs/space-files.js";
import { createSessionActions, createSessions, createWorkdirs } from "../sessions/index.js";
import type { EngineSessions, SessionActions, Workdirs } from "../sessions/index.js";
import { createPresence, createThreads } from "../threads/index.js";
import type { EngineThreads } from "../threads/index.js";
import {
  ScopeRegistry,
  createDbRuleStore,
  createPermissionTool,
  createRunPermissions,
  createToolPipeline,
  createToolProxy,
} from "../tools/index.js";
import type { EngineTools, PermissionRuleStore, ToolProxy } from "../tools/index.js";

export interface EngineOptions extends EngineDeps {
  /**
   * Where "always allow" rules are kept. Default: the space's `permission_rules` table, after a
   * one-time import of the file an earlier version kept under the data directory.
   */
  rules?: PermissionRuleStore;
  /**
   * Tests only: the model proxy's credential routes send every request to this loopback fake
   * instead of the provider (`ModelProxyOptions.credentialUpstreamUrl`). Never in a deployment.
   */
  credentialUpstreamUrl?: string;
}

/** For extensions that are part of @polvo/engine (orchestration). Not for plugins. */
export interface EngineInternals {
  deps: EngineDeps;
  /** `deps.launcher`, resolved once: what starts the engine's own processes. */
  launcher: Launcher;
  spaces: Spaces;
  workdirs: Workdirs;
  actions: SessionActions;
}

export interface Engine {
  /** For extensions that are part of @polvo/engine (orchestration). Not for plugins. */
  internals: EngineInternals;
  runs: EngineRuns;
  threads: EngineThreads;
  sessions: EngineSessions;
  /** What runs changed in agents' memory: diffs, undo, folder listings (agent memory phase 2). */
  memory: EngineMemory;
  /** The space's own files root: shared knowledge and agent memory, read-only (folders tab). */
  spaceFiles: EngineSpaceFiles;
  tools: EngineTools;
  approvals: EngineApprovals;
  intake: EngineIntake;
  audit: EngineAudit;
  /** Live and stored run events: `hub.subscribe` is what an SSE route calls. */
  hub: EventHub;
  proxy: ToolProxy;
  rules: PermissionRuleStore;
  /**
   * Registers `Runs`, `Sessions`, `Tools`, `Approvals`, `Intake`, `Audit` and `AgentFiles` (a voice
   * call's read-only view of the agent's memory and shared folders) on the kernel's services, and `Budget` and `Redact` (the budget service and redactor it was given) unless the
   * host already provided those two: then they are left as they are.
   */
  provide(services?: Services): Disposable;
  /** Starts the MCP proxy and the approval sweeper. Call before any space is opened. */
  start(): Promise<{ mcpUrl: string }>;
  /** Loads the space's secrets into the redactor and recovers what a restart interrupted. */
  openSpace(space: SpaceRef): Promise<RecoveryReport>;
  closeSpace(spaceId: string): Promise<void>;
  /**
   * EXTENSION POINT: host tools, run hooks and pull request proposals from outside the core
   * (delegation, orchestration, proposals).
   */
  extend(extension: EngineExtension): void;
  /** Refuses new runs, ends active ones with `shutdown`, closes the proxy. */
  shutdown(): Promise<void>;
  /** Resolves when no run is active and nothing is in flight. For tests and for shutdown. */
  idle(): Promise<void>;
}

export function createEngine(o: EngineOptions): Engine {
  const deps: EngineDeps = o;
  const { config, log, redactor, events } = deps;
  const launcher = deps.launcher ?? currentLauncher();
  const spaces = new Spaces(config);
  const hub = new EventHub();
  const tasks = new Tasks();
  const scopes = new ScopeRegistry();
  const extensions = new Extensions();
  const rules =
    o.rules ??
    createDbRuleStore({
      legacyFile: (space) =>
        enginePaths(config.dataDir, space.schemaName.slice("space_".length)).policyFile,
      log,
    });

  const audit = createAudit({ redactor, log });
  const approvals = createApprovals({
    spaces,
    events,
    redactor,
    log,
    sweepMs: config.approvalSweepMs,
    tasks,
  });
  const presence = createPresence({ approvals, events, log });
  const tools = createToolPipeline({
    registry: deps.registry,
    services: deps.services,
    approvals,
    budget: deps.budget,
    credentials: deps.credentials,
    redactor,
    audit,
    log,
    toolTimeoutMs: config.toolTimeoutMs,
  });
  const permission = createPermissionTool({ approvals, rules, redactor });
  // What a duplex (ACP) harness asks about its agent's permission requests (design 4.1).
  const runPermissions = createRunPermissions({
    scopes,
    permission,
    redactor,
    log: log.child({ area: "permissions" }),
  });
  // The agent's computer (design 4.2): lends the space's GitHub token to a computer run's git and
  // gh, per command, on the tool proxy's listener. Lends only to a run the runner issued a token.
  const broker = createCredentialBroker({
    lend: (space, id, host, fn) => deps.credentials.lendToken(space, id, host, fn),
    audit,
    redactor,
    log: log.child({ area: "broker" }),
    protectProduction: async (space) => (await getSpaceSettings(space)).protectProduction,
    protectedBranches: config.protectedBranches ?? [],
    runGh: runGhOnHost,
  });
  const proxy = createToolProxy({
    host: config.mcpHost,
    port: config.mcpPort,
    scopes,
    tools,
    approvals,
    permission,
    extensions,
    redactor,
    log,
    broker,
  });
  const modelProxy = createModelProxy({
    host: "127.0.0.1",
    // Tests run many engines at once on port 0; a deployed engine uses the fixed port nft allows.
    port: config.modelProxyPort ?? (config.mcpPort === 0 ? 0 : DEFAULT_MODEL_PROXY_PORT),
    log: log.child({ area: "model-proxy" }),
    // Every credential request's decision is counted for its run in `run_egress` (#394).
    onEgressDecision: (d) => runner.recordEgress(d),
    ...(o.credentialUpstreamUrl ? { insecureUpstreams: true, credentialUpstreamUrl: o.credentialUpstreamUrl } : {}),
  });
  let modelProxyDown = false;
  const workdirs = createWorkdirs({
    spaces,
    workspaces: deps.workspaces,
    credentials: deps.credentials,
    redactor,
    log,
  });
  const actions = createSessionActions({
    spaces,
    workspaces: deps.workspaces,
    workdirs,
    credentials: deps.credentials,
    approvals,
    audit,
    redactor,
    events,
    log,
    githubGitBase: config.githubGitBase ?? null,
    // Writeups ask the chat's own agent (decision 11). The runner is made below; asked later.
    ask: (space, sessionId, o) => runner.ask(space, sessionId, o),
    // Design 8.2: a host read of a computer run's branch adopts its commits first.
    isComputerRun: (sessionId) => runner.isComputerRun(sessionId),
    // Pull request proposals, when an extension provides them (orchestration registers them
    // after this). Read at each call.
    pullRequests: () => extensions.pullRequests(),
  });
  const runner = createRunner({
    deps,
    launcher,
    spaces,
    hub,
    scopes,
    proxy,
    approvals,
    audit,
    workdirs,
    presence,
    extensions,
    tasks,
    modelProxy: {
      available: () => !config.modelProxyOff && !modelProxyDown && modelProxy.url() !== "",
      // Granted keys (#394) go through the proxy whatever `POLVO_MODEL_PROXY` says; never without it.
      credentialProxyAvailable: () => !modelProxyDown && modelProxy.url() !== "",
      url: () => modelProxy.url(),
      grant: (auth, label) => modelProxy.grant(auth, label),
      revoke: (token) => modelProxy.revoke(token),
      grantCredential: (g) => modelProxy.grantCredential(g),
    },
    broker,
    // Design 19: the channel plugin's owner-only sender allowlist. A channel not registered in
    // the space, or without a list: no.
    channelSenderTrusted: (space, origin) =>
      senderOnAllowlist(
        origin.senderId,
        deps
          .registry(space.id)
          .channels()
          .find((c) => c.value.id === origin.channelId)
          ?.value.trustedSenders?.(),
      ),
  }) as ReturnType<typeof createRunner> & {
    setThreadStarter(fn: EngineThreads["startRun"]): void;
  };
  const threads = createThreads({
    deps,
    spaces,
    runs: runner,
    actions,
    presence,
    audit,
    tasks,
    extensions: () => extensions.all(),
  });
  runner.setThreadStarter((space, threadId, input, internal) =>
    threads.startRun(space, threadId, input, internal),
  );
  const sessions = createSessions({ threads, actions, redactor, events });
  const memory = createRunMemory({ spaces, workspaces: deps.workspaces, redactor });
  const spaceFiles = createSpaceFiles({ spaces, workspaces: deps.workspaces, redactor });
  // Design 10.1: a test database per run slot, only with `POLVO_TEST_PG_URL`. Made at `start`,
  // where the live address is known; runs get nothing until it started.
  let testDatabases: TestDatabases | null = null;
  let testDatabasesReady = false;
  let testDbStarter: TestDatabasesStarter | null = null;
  if (config.testPgUrl)
    runner.addEnvProvider(
      testDatabaseEnv(
        { prepare: (slot) => testDatabases!.prepare(slot) },
        redactor,
        () => testDatabasesReady,
        () => testDbStarter?.unavailable() ?? null,
      ),
    );
  const intake = createIntake({ deps, spaces, threads, runs: runner, audit });
  const publishDeps = {
    config,
    spaces,
    workspaces: deps.workspaces,
    credentials: deps.credentials,
    redactor,
    log,
  };
  const managed = createManagedWorkspaces({
    config,
    spaces,
    workspaces: deps.workspaces,
    actions,
    redactor,
    log,
    publishFix: createPublishFix(publishDeps),
    fixCheckout: createFixCheckout(publishDeps),
  });
  const sandbox = createSandbox({
    config,
    spaces,
    launcher,
    workspaces: deps.workspaces,
    redactor,
    egress: deps.egress ?? null,
    log: log.child({ area: "sandbox" }),
  });

  // An approval is a row; these keep everything that shows one in step with it.
  approvals.setRememberer(
    (space, approval, choice) => permission.remember(space, approval, choice),
    (approval, choice) => permission.check(approval, choice),
  );
  approvals.onRequested((space, approval) => {
    void presence.refresh(space, approval.threadId);
  });
  approvals.onResolved((space, approval) => {
    // In the run's own log, while the run is alive. A run that is ending writes its own.
    const scope = approval.runId ? scopes.byRun(approval.runId) : undefined;
    if (scope && approval.status !== "pending")
      scope.log.append({
        type: "approval.resolved",
        approvalId: approval.id,
        status: approval.status,
        ...(approval.decidedVia ? { via: approval.decidedVia } : {}),
      });
    void presence.refresh(space, approval.threadId);
    if (approval.status === "approved" && approval.origin.kind === "session_action")
      tasks.spawn(
        () => actions.executeApproved(space, approval),
        (err) => log.error({ err }, "session action failed"),
      );
  });

  let started = false;
  return {
    internals: { deps, launcher, spaces, workdirs, actions },
    runs: runner,
    threads,
    sessions,
    memory,
    spaceFiles,
    tools,
    approvals,
    intake,
    audit,
    hub,
    proxy,
    rules,
    provide(services = deps.services) {
      const handles = [
        services.provide(Runs, runner),
        services.provide(Sessions, sessions),
        services.provide(Tools, tools),
        services.provide(Approvals, approvals),
        services.provide(Intake, intake),
        services.provide(Audit, audit),
        services.provide(RunNetwork, runner.runNetwork),
        services.provide(RunPermissions, runPermissions),
        services.provide(ManagedWorkspaces, managed),
        services.provide(Sandbox, sandbox),
        services.provide(AgentFiles, memory.files),
      ];
      // Hosts were told to provide these two themselves; one that did keeps its own.
      if (!services.maybe(Budget)) handles.push(services.provide(Budget, deps.budget));
      if (!services.maybe(Redact)) handles.push(services.provide(Redact, redactor));
      return {
        async dispose() {
          for (const h of handles) await h.dispose();
        },
      };
    },
    async start() {
      if (config.testPgUrl && !testDatabasesReady && !testDbStarter) {
        const dbs = (testDatabases ??= createTestDatabases({
          adminUrl: config.testPgUrl,
          // The live database is the open pool's (none on SQLite): never handed out as a test one.
          redactor,
          log: log.child({ area: "testdb" }),
        }));
        // Fails the start only when the test server is the live one (it must never be used). A test
        // server that does not answer leaves the engine running without test databases and retries
        // in the background.
        testDbStarter = await startTestDatabases(dbs, {
          log: log.child({ area: "testdb" }),
          redactor,
          onReady: () => {
            testDatabasesReady = true;
          },
        });
      }
      const { url } = await proxy.listen();
      // S-01. A port that cannot be bound leaves runs on the env credential, as before, loudly.
      // Started with POLVO_MODEL_PROXY=off too: that turns off only the harnesses' route, and
      // granted keys (#394) have no other way to a run. Down, runs get no granted key at all.
      await modelProxy.start().catch((err: unknown) => {
        modelProxyDown = true;
        log.error(
          { err },
          "the model proxy could not start: harness credentials stay in the run's env, and runs get none of their granted keys",
        );
      });
      if (!started) approvals.startSweeper();
      started = true;
      return { mcpUrl: url };
    },
    async openSpace(space) {
      await spaces.resolve(space);
      // Review N2: what outlived the last process (a `setsid` child, a crash) is stopped first,
      // before the extensions' recovery, the engine's own, or any run or task of the space can
      // start. A task already holding the run user is never stopped: the sweep then waits for it.
      // Unconfirmed, the space's runs fail closed (runs/autonomy.ts).
      const swept = await runner.sweepSpaceUser(space).catch((err: unknown) => {
        log.warn({ err, spaceId: space.id }, "could not sweep the space's run user at boot");
        return false;
      });
      if (!swept && config.isolation === "users")
        log.warn({ spaceId: space.id }, "the space's run user was not confirmed empty at boot");
      if (deps.credentials.configured)
        await deps.credentials
          .loadSpace(space)
          .catch((err: unknown) =>
            log.error(
              { spaceId: space.id, err },
              "could not load the space's secrets",
            ),
          );
      // Extensions first: once the engine has ended an interrupted run's log, nothing can be added.
      for (const ext of extensions.all()) {
        if (!ext.recoverSpace) continue;
        await ext
          .recoverSpace(space)
          .catch((err: unknown) =>
            log.error(
              { spaceId: space.id, extension: ext.name, err },
              "an extension could not recover the space",
            ),
          );
      }
      const report = await recoverSpace(
        {
          spaces,
          approvals,
          workspaces: deps.workspaces,
          presence,
          redactor,
          events,
          log,
          isLive: (runId) => hub.isLive(runId),
          launcher,
          killGraceMs: config.limits.killGraceMs,
        },
        space,
      );
      // After the engine's own recovery (design 8.3): extensions pick up what they left open.
      for (const ext of extensions.all()) {
        if (!ext.spaceOpened) continue;
        try {
          await ext.spaceOpened(space);
        } catch (err) {
          log.error(
            { spaceId: space.id, extension: ext.name, err },
            "an extension failed after the space opened",
          );
        }
      }
      return report;
    },
    async closeSpace(spaceId) {
      const rt = spaces.get(spaceId);
      if (!rt) return;
      await Promise.all(
        runner.activeRunIds(spaceId).map((id) => runner.cancel(rt.space, id, "shutdown")),
      );
      deps.credentials.unloadSpace(spaceId);
      spaces.forget(spaceId);
    },
    extend(extension) {
      extensions.register(extension);
    },
    async shutdown() {
      approvals.stopSweeper();
      await runner.shutdown();
      await tasks.idle();
      await proxy.close();
      await modelProxy.close();
      testDbStarter?.stop();
      testDatabasesReady = false;
      await testDatabases?.stop();
    },
    async idle() {
      await runner.idle();
      await tasks.idle();
    },
  };
}
