// The composition root of the engine: builds every area from the injected dependencies, wires
// them to each other, and returns one object. `apps/api` calls `createEngine` once; see
// "What the API must call" in the README for the order.
import type { Disposable, Services, SpaceRef } from "@polvo/kernel";
import {
  Approvals,
  Audit,
  Budget,
  Intake,
  ManagedWorkspaces,
  Redact,
  Runs,
  Sessions,
  Tools,
} from "@polvo/kernel";
import { RunNetwork } from "@polvo/kernel/harness";

import { createApprovals } from "../approvals/index.js";
import type { EngineApprovals } from "../approvals/index.js";
import { createAudit } from "../audit/index.js";
import type { EngineAudit } from "../audit/index.js";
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
import type { RecoveryReport } from "../recovery/index.js";
import { createRunner } from "../runs/index.js";
import type { EngineRuns } from "../runs/index.js";
import { createSessionActions, createSessions, createWorkdirs } from "../sessions/index.js";
import type { EngineSessions } from "../sessions/index.js";
import { createPresence, createThreads } from "../threads/index.js";
import type { EngineThreads } from "../threads/index.js";
import {
  ScopeRegistry,
  createDbRuleStore,
  createPermissionTool,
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
}

export interface Engine {
  runs: EngineRuns;
  threads: EngineThreads;
  sessions: EngineSessions;
  tools: EngineTools;
  approvals: EngineApprovals;
  intake: EngineIntake;
  audit: EngineAudit;
  /** Live and stored run events: `hub.subscribe` is what an SSE route calls. */
  hub: EventHub;
  proxy: ToolProxy;
  rules: PermissionRuleStore;
  /**
   * Registers `Runs`, `Sessions`, `Tools`, `Approvals`, `Intake` and `Audit` on the kernel's
   * services, and `Budget` and `Redact` (the budget service and redactor it was given) unless the
   * host already provided those two: then they are left as they are.
   */
  provide(services?: Services): Disposable;
  /** Starts the MCP proxy and the approval sweeper. Call before any space is opened. */
  start(): Promise<{ mcpUrl: string }>;
  /** Loads the space's secrets into the redactor and recovers what a restart interrupted. */
  openSpace(space: SpaceRef): Promise<RecoveryReport>;
  closeSpace(spaceId: string): Promise<void>;
  /** EXTENSION POINT: host tools and run hooks from outside the core (delegation). */
  extend(extension: EngineExtension): void;
  /** Refuses new runs, ends active ones with `shutdown`, closes the proxy. */
  shutdown(): Promise<void>;
  /** Resolves when no run is active and nothing is in flight. For tests and for shutdown. */
  idle(): Promise<void>;
}

export function createEngine(o: EngineOptions): Engine {
  const deps: EngineDeps = o;
  const { config, log, redactor, events } = deps;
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
  const permission = createPermissionTool({ approvals, rules });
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
  });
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
  });
  const runner = createRunner({
    deps,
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
  }) as ReturnType<typeof createRunner> & {
    setThreadStarter(fn: EngineThreads["startRun"]): void;
  };
  const threads = createThreads({ deps, spaces, runs: runner, actions, presence });
  runner.setThreadStarter((space, threadId, input, internal) =>
    threads.startRun(space, threadId, input, internal),
  );
  const sessions = createSessions({ threads, actions, redactor, events });
  const intake = createIntake({ deps, spaces, threads, runs: runner, audit });
  const managed = createManagedWorkspaces({
    config,
    spaces,
    workspaces: deps.workspaces,
    actions,
    redactor,
    log,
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
        (err) => log.error({ err: redactor.redactError(err) }, "session action failed"),
      );
  });

  let started = false;
  return {
    runs: runner,
    threads,
    sessions,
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
        services.provide(ManagedWorkspaces, managed),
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
      const { url } = await proxy.listen();
      if (!started) approvals.startSweeper();
      started = true;
      return { mcpUrl: url };
    },
    async openSpace(space) {
      await spaces.resolve(space);
      if (deps.credentials.configured)
        await deps.credentials
          .loadSpace(space)
          .catch((err: unknown) =>
            log.error(
              { spaceId: space.id, err: redactor.redactError(err) },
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
              { spaceId: space.id, extension: ext.name, err: redactor.redactError(err) },
              "an extension could not recover the space",
            ),
          );
      }
      return recoverSpace(
        {
          spaces,
          approvals,
          workspaces: deps.workspaces,
          presence,
          redactor,
          events,
          log,
          isLive: (runId) => hub.isLive(runId),
          killGraceMs: config.limits.killGraceMs,
        },
        space,
      );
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
    },
    async idle() {
      await runner.idle();
      await tasks.idle();
    },
  };
}
