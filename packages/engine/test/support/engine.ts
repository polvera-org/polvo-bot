// A whole engine for tests: a real kernel with one plugin that registers the fake harness and
// the test's tools, the real safety layer, real Postgres (through ./safety-db) and real git
// repositories under a temp data directory. Nothing here is faked except the harness.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_RUN_LIMITS, createKernel, definePlugin } from "@polvo/kernel";
import type {
  Channel,
  Harness,
  Kernel,
  RunEvent,
  RunOutcome,
  SpaceRef,
  ToolDef,
} from "@polvo/kernel";
import { createMemoryLogger, createMemoryPluginStateStore } from "@polvo/kernel/testing";
import type { MemoryLogger } from "@polvo/kernel/testing";
import { createLocalLauncher } from "@polvo/kernel/harness";
import type { Launcher } from "@polvo/kernel/harness";
import { createAgent, createWorkspace, getSpace } from "@polvo/db";
import type { Agent, AgentCreate, Workspace } from "@polvo/db";
import { createWorkspaces } from "@polvo/workspaces";
import type { Workspaces } from "@polvo/workspaces";

import {
  DEFAULT_ENGINE_CONFIG,
  createBudgetService,
  createCredentialStore,
  createEngine,
  createSecretRedactor,
  isSensitivePath,
  isolationProof,
} from "../../src/index.js";
import type {
  CredentialStore,
  EgressProxy,
  Engine,
  EngineConfig,
  EngineOptions,
  RecoveryReport,
  SecretRedactor,
} from "../../src/index.js";
import type { RunEnvGuard } from "../../src/runs/autonomy.js";

export interface TestEngine {
  engine: Engine;
  kernel: Kernel;
  space: SpaceRef;
  ownerId: string;
  log: MemoryLogger;
  dataDir: string;
  redactor: SecretRedactor;
  credentials: CredentialStore;
  agent(over?: Partial<AgentCreate>): Promise<Agent>;
  /** Where an agent's memory folder is (`ensureMemory` makes it on the agent's first run). */
  memoryDir(agent: Pick<Agent, "slug">): string;
  /** The space's shared knowledge folder (`<memory root>/_shared`). */
  knowledgeDir(): string;
  /** A git repository with one commit, registered as a ready workspace. */
  workspace(name?: string): Promise<Workspace>;
  /** The run's stored events. */
  events(runId: string): Promise<RunEvent[]>;
  /** Waits for the run to end; throws if it does not within `ms`. */
  done(runId: string, ms?: number): Promise<RunOutcome>;
  /** What `openSpace` found left over from an earlier process. */
  recovered: RecoveryReport;
  /**
   * The process dies, as far as one process can play that: from here on this engine is left
   * exactly as it is. Nothing is ended, nothing more is decided, and its harness keeps hanging
   * on whatever it was waiting for. Use another `startEngine` over the same `dataDir` and space
   * as the restart. `dispose` it only after every assertion (it ends what it still holds).
   */
  crash(): void;
  dispose(): Promise<void>;
}

export interface TestEngineOptions {
  space: SpaceRef;
  harnesses: Harness[];
  tools?: ToolDef[];
  channels?: Channel[];
  config?: Partial<EngineConfig>;
  router?: EngineOptions["router"];
  /** Literals the redactor must mask. */
  secrets?: string[];
  /** Reuse a data directory (a second engine over the same files, as after a restart). */
  dataDir?: string;
  /** The disk watermark's reading (EngineDeps.freeDisk). */
  freeDisk?: (dir: string) => Promise<number>;
  /** The space's run guard (EngineDeps.runEnvGuard): a test claims a run working without asking. */
  runEnvGuard?: RunEnvGuard;
  /**
   * What starts the engine's own processes (EngineDeps.launcher), and whose capabilities its gates
   * read. Default: a local launcher whose proof is the test config's with no self-test
   * (`isolationProof(config, null)`), as a host that never ran one: never proven, with the reason
   * the config gives (POLVO_ISOLATION=none by default).
   */
  launcher?: Launcher;
  /** Wraps the engine's workspaces (EngineDeps.workspaces): a test makes one of its calls fail. */
  workspaces?: (w: Workspaces) => Workspaces;
  /** The credential proxy sends every request here, a loopback fake (EngineOptions.credentialUpstreamUrl). */
  credentialUpstreamUrl?: string;
  /** The egress proxy (EngineDeps.egress): with isolation on, each run's network goes through it. */
  egress?: EgressProxy;
}

/** A local launcher that proves what `config` and no self-test prove: nothing, with the config's reason. */
function configProven(config: EngineConfig): Launcher {
  const launcher = createLocalLauncher();
  launcher.prove(() => isolationProof(config, null));
  return launcher;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@test.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdio: "pipe" },
  );

export async function startEngine(o: TestEngineOptions): Promise<TestEngine> {
  const { space } = o;
  const dataDir = o.dataDir ?? realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-engine-")));
  const log = createMemoryLogger();
  const redactor = createSecretRedactor({ secrets: o.secrets ?? [] });
  const credentials = createCredentialStore({
    masterKey: randomBytes(32).toString("hex"),
    redactor,
  });
  const kernel = createKernel({
    store: createMemoryPluginStateStore(),
    log,
    secrets: (s, pluginId) => credentials.pluginSecrets(s, pluginId),
  });
  await kernel.load([
    definePlugin({
      manifest: {
        id: "testkit",
        name: "Test kit",
        version: "1.0.0",
        apiVersion: 1,
        summary: "The fake harness and test tools.",
        description: "Registers what a test needs.",
        provides: ["harness", "tool_provider", "channel"],
        defaultEnabled: true,
      },
      enable(ctx) {
        for (const h of o.harnesses) ctx.register.harness(h);
        for (const t of o.tools ?? []) ctx.register.tool(t);
        for (const c of o.channels ?? []) ctx.register.channel(c);
      },
    }),
  ]);
  await kernel.openSpace(space);

  const config: EngineConfig = {
    ...DEFAULT_ENGINE_CONFIG,
    dataDir,
    isolation: "none",
    mcpPort: 0,
    coalesceMs: 5,
    checkpointEveryMs: 100,
    shutdownWaitMs: 3000,
    approvalSweepMs: 60_000,
    limits: { ...DEFAULT_RUN_LIMITS, killGraceMs: 300 },
    // The watermark reads the test machine's disk only in the tests that set it (runs/limits).
    minFreeGb: 0,
    ...o.config,
  };
  const engine = createEngine({
    config,
    log,
    registry: (id) => kernel.registry(id),
    events: kernel.events,
    services: kernel.services,
    redactor,
    credentials,
    budget: createBudgetService(),
    workspaces: (o.workspaces ?? ((w) => w))(
      createWorkspaces({ dataDir, allowLocalRemotes: true, isSensitivePath }),
    ),
    ...(o.router ? { router: o.router } : {}),
    ...(o.freeDisk ? { freeDisk: o.freeDisk } : {}),
    ...(o.runEnvGuard ? { runEnvGuard: o.runEnvGuard } : {}),
    ...(o.credentialUpstreamUrl ? { credentialUpstreamUrl: o.credentialUpstreamUrl } : {}),
    ...(o.egress ? { egress: o.egress } : {}),
    launcher: o.launcher ?? configProven(config),
  });
  engine.provide();
  await engine.start();
  const recovered = await engine.openSpace(space);
  const landlord = await getSpace(space.id);
  let n = 0;

  return {
    engine,
    kernel,
    space,
    ownerId: landlord!.ownerUserId,
    log,
    dataDir,
    redactor,
    credentials,
    agent(over = {}) {
      n += 1;
      return createAgent(space, {
        name: `Agent ${n}`,
        slug: `agent-${n}-${randomBytes(3).toString("hex")}`,
        instructions: "You are a test agent.",
        harness: o.harnesses[0]!.id,
        ...over,
      });
    },
    memoryDir: (agent) =>
      path.join(dataDir, "memory", space.schemaName.slice("space_".length), agent.slug),
    knowledgeDir: () =>
      path.join(dataDir, "memory", space.schemaName.slice("space_".length), "_shared"),
    async workspace(name = `ws-${randomBytes(3).toString("hex")}`) {
      const repo = path.join(dataDir, "sources", name);
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(path.join(repo, "README.md"), "# test\n");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "init");
      const row = await createWorkspace(space, {
        name,
        sourceKind: "path",
        sourcePath: repo,
        baseBranch: "main",
      });
      const ready = await engine.sessions.prepareWorkspace(space, row.id);
      if (ready?.status !== "ready")
        throw new Error(`workspace not ready: ${ready?.statusDetail ?? "unknown"}`);
      return ready;
    },
    events: (runId) => engine.hub.read(space, runId),
    async done(runId, ms = 15_000) {
      const outcome = await engine.runs.wait(space, runId, { timeoutMs: ms });
      if (!outcome) throw new Error(`run ${runId} did not end within ${ms} ms`);
      // What follows a run (compaction, queued messages) is part of "done" for a test.
      await engine.idle();
      return outcome;
    },
    recovered,
    crash() {
      engine.approvals.stopSweeper();
    },
    async dispose() {
      await engine.shutdown();
      await kernel.dispose();
      if (!o.dataDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Polls until `fn` answers something truthy. */
export async function until<T>(
  fn: () => T | Promise<T>,
  what = "condition",
  ms = 10_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

export const types = (events: RunEvent[]): string[] => events.map((e) => e.type);
export const owner = (userId: string) => ({ kind: "owner" as const, userId });
