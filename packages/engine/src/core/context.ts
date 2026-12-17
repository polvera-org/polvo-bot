// What every area of the engine is built from: configuration, injected dependencies, the data
// directory layout (architecture 14.3) and what the engine knows about an open space.
import { chown, mkdir } from "node:fs/promises";
import path from "node:path";

import { DEFAULT_RUN_LIMITS } from "@polvo/kernel";
import type {
  EventBus,
  Logger,
  Registry,
  RunAs,
  RunLimits,
  Services,
  SpaceRef,
} from "@polvo/kernel";
import { getSpace, getUser } from "@polvo/db";
import type { Launcher } from "@polvo/kernel/harness";
import type { Workspaces } from "@polvo/workspaces";

import type { EngineBudget } from "../budget/index.js";
import type { EgressProxy, TrustedHost } from "../egress/index.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";
import type { RouterHook } from "../routing/index.js";
import type { RunEnvGuard } from "../runs/autonomy.js";
import { EngineError } from "./errors.js";

export interface EngineConfig {
  /** `POLVO_DATA_DIR`. Mirrors, checkouts, scratch, memory, harness HOMEs and run directories live under it. */
  dataDir: string;
  /** `users`: one OS user per space (Linux). `none`: the harness runs as the API's own user (development). */
  isolation: "none" | "users";
  /**
   * True when runs with a run user start in Sandcrab. The engine sets `trustedSandbox` only then.
   * Absent: the shell checks stay, including on `users`.
   */
  sandcrab?: boolean;
  /**
   * `POLVO_PROTECTED_BRANCHES`: extra production branch names. Added to the builtin list. Read by
   * the broker on the host, never from the run. Absent: none.
   */
  protectedBranches?: string[];
  /**
   * `POLVO_WORKSPACE=container` (the API's `isWorkspaceContainer`): the workspace entrypoint started
   * this process after the firewall loaded. A marker, not a proof: the boot self-test is the proof
   * (`isolation/`), and the gates read it as the launcher's capabilities. Absent: false.
   */
  workspaceContainer?: boolean;
  /**
   * `POLVO_MAX_RUNS` (1 to 64, default 4): run slots, so harness processes at once. Extra runs wait
   * in `queued`. Background runs (children) hold at most `maxRuns - 1` of them (design 8.1).
   */
  maxRuns: number;
  mcpHost: string;
  /** 4421 in production; 0 picks a free port (tests). */
  mcpPort: number;
  limits: Omit<RunLimits, "maxCostMicrousd">;
  /** Share of the context window at which a segment is compacted (direction 2). */
  compactAt: number;
  /**
   * How long a harness or model switch waits for the old agent's hand-over note before it falls
   * back to the record of its turns. Default `HANDOVER_ASK_TIMEOUT_MS` (tests shorten it).
   */
  handOverAskMs?: number;
  /** `usage` events are emitted at most this often. */
  usageEveryMs: number;
  /** Cost is checkpointed to the run row at least this often. */
  checkpointEveryMs: number;
  /** Consecutive text deltas of one message are merged for this long before they get a seq. */
  coalesceMs: number;
  approvalSweepMs: number;
  shutdownWaitMs: number;
  /** One tool's `execute`. */
  toolTimeoutMs: number;
  /** Overrides every harness's `toolCallHoldMs` (tests). */
  holdMs: number | null;
  /** `POLVO_EGRESS_ALLOW`, already split. */
  egressAllow: string[];
  /** `POLVO_EGRESS_TRUSTED_HOSTS`, already parsed: exact `host:port` every run may reach (#761). */
  egressTrusted: TrustedHost[];
  /** USER and LOGNAME of the child in development. */
  harnessUser: string | null;
  /** PATH of the child. Default: `buildHarnessEnv`'s. */
  harnessPath: string | null;
  /** Network for sessions with no workspace. */
  scratchNetwork: boolean;
  /** Messages a channel may deliver per minute before the rest are dropped. */
  intakePerMinute: number;
  /**
   * `POLVO_GITHUB_GIT_BASE` (fake GitHub in tests): the only loopback git base a managed workspace
   * may clone from. Host env only, never a plugin setting.
   */
  githubGitBase?: string | null;
  /** `POLVO_GITHUB_API_BASE`: where `publishFix` opens pull requests. Default api.github.com. */
  githubApiBase?: string | null;
  /** `POLVO_UNTRUSTED_POOL` (`first-last` uids): slots for untrusted runs and sandboxed checks. */
  untrustedPool?: { first: number; last: number } | null;
  /**
   * `POLVO_AGENT_POOL` (`first-last` uids, from the API's config): the spaces' run users. Only a
   * uid inside it is ever swept when a space's last run ends (review N2). Absent: no run user is
   * ever swept, so the guard cannot confirm one is clean and fails closed.
   */
  agentPool?: { first: number; last: number } | null;
  /** `POLVO_SANDBOX_REGISTRY`: hosts a sandboxed install may reach. Default registry.npmjs.org. */
  sandboxRegistry?: string[];
  /** The model proxy's port on 127.0.0.1 (S-01). Default 4423. 0: any free port (tests). */
  modelProxyPort?: number;
  /** `POLVO_MODEL_PROXY=off`: the escape hatch; harness credentials go in the run's env again. */
  modelProxyOff?: boolean;
  /**
   * `POLVO_TEST_PG_URL`: a superuser of a SEPARATE Postgres for the runs' test databases (design
   * 10.1). Null: the feature is off and no run gets `POLVO_TEST_DATABASE_URL`.
   */
  testPgUrl: string | null;
  /**
   * `POLVO_AUTONOMY`: the instance-wide switch for "Work without asking" (design 9.3). Unset or
   * `on`: each agent's own setting decides, behind the gate. Anything else (`off`, a typo) is off.
   */
  autonomyOff?: boolean;
  /**
   * `POLVO_COMPUTER`: the instance switch for computer runs (agent's computer design, section 2).
   * Only `on` turns it on; unset, empty, `off` or a typo leave it off. Absent: off.
   */
  computerOn?: boolean;
  /**
   * `POLVO_MIN_FREE_GB` (default 5; 0 turns it off): a run is refused while `dataDir` has less
   * free space than this (design 9.2, W12, `runs/limits.ts`). Absent: the default.
   */
  minFreeGb?: number;
  /**
   * `POLVO_CHECK_TIMEOUT_MS`: how long a folder check command may run. Absent: 20 minutes
   * (`DEFAULT_CHECK_TIMEOUT_MS`, `checks/`).
   */
  checkTimeoutMs?: number;
  /**
   * `POLVO_SANDBOX_CONCURRENCY`: sandbox batches at once, across spaces. Absent: one per 2.5 GiB of
   * the memory limit (`sandboxConcurrency`, `sandbox/`).
   */
  sandboxConcurrency?: number;
}

/** `POLVO_MIN_FREE_GB` when unset (design 9.2). */
export const DEFAULT_MIN_FREE_GB = 5;

/**
 * What the host's configuration sets beyond the engine's own defaults. The API parses them from its
 * environment (`apps/api/src/config/engine.ts`); the engine never reads an environment.
 */
export type EngineHostSettings = Pick<
  EngineConfig,
  | "autonomyOff"
  | "computerOn"
  | "minFreeGb"
  | "modelProxyOff"
  | "modelProxyPort"
  | "sandboxRegistry"
  | "checkTimeoutMs"
  | "sandboxConcurrency"
  | "protectedBranches"
>;

export const DEFAULT_ENGINE_CONFIG: Omit<EngineConfig, "dataDir"> = {
  isolation: "users",
  maxRuns: 4,
  mcpHost: "127.0.0.1",
  mcpPort: 4421,
  limits: DEFAULT_RUN_LIMITS,
  compactAt: 0.8,
  usageEveryMs: 1000,
  checkpointEveryMs: 5000,
  coalesceMs: 50,
  approvalSweepMs: 30_000,
  shutdownWaitMs: 15_000,
  toolTimeoutMs: 120_000,
  holdMs: null,
  egressAllow: [],
  egressTrusted: [],
  harnessUser: null,
  harnessPath: null,
  scratchNetwork: false,
  intakePerMinute: 30,
  testPgUrl: null,
};

export interface EngineDeps {
  config: EngineConfig;
  log: Logger;
  /** `(id) => kernel.registry(id)`. Read at call time, so plugin toggles apply at once. */
  registry: (spaceId: string) => Registry;
  /** `kernel.events`. */
  events: EventBus;
  /** `kernel.services`: handed to tools as `ToolCallContext.services`. */
  services: Services;
  redactor: SecretRedactor;
  credentials: CredentialStore;
  budget: EngineBudget;
  workspaces: Workspaces;
  /** Absent in development (`POLVO_ISOLATION=none`): no proxy variables reach the child. */
  egress?: EgressProxy | null;
  /** Absent: every segment uses its agent's default harness and model. */
  router?: RouterHook | null;
  /**
   * What starts the engine's own processes: check commands, sandbox slots, sweeps of a run user,
   * recovery's stop of a leftover harness. Default: the process's bound one (`currentLauncher`),
   * resolved once by `createEngine`. Its `capabilities()` are what the autonomy and computer gates
   * read, at each decision: the host proves them (the boot self-test, `isolationProof`). Not
   * proven: no run works without asking and none gets a computer.
   */
  launcher?: Launcher;
  /** Free bytes on the filesystem of a folder (the disk watermark). Default: `statfs`. Tests fake it. */
  freeDisk?: (dir: string) => Promise<number>;
  /**
   * Who of a space's runs may start next to a run working without asking (review N1). Default: one
   * of the engine's own. Tests pass one to stand in for a run working without asking.
   */
  runEnvGuard?: RunEnvGuard;
  now?: () => Date;
}

/** A space as the engine uses it: the kernel's reference plus what the landlord row adds. */
export interface SpaceRuntime {
  space: SpaceRef;
  /** The 32 hex characters of the space id: the directory name under every data root. */
  hex: string;
  /** Null when isolation is `none`. */
  runAs: RunAs | null;
  gid: number | null;
  owner: { userId: string; name: string; email: string };
}

export interface EnginePaths {
  mirror(workspaceId: string): string;
  checkout(sessionId: string): string;
  scratch(sessionId: string): string;
  memoryRoot: string;
  home: string;
  /** `RunRequest.stateDir`: what harnesses keep across runs (runs/harness-state.ts). */
  harnessState: string;
  runDir(runId: string): string;
  policyFile: string;
  checkoutsRoot: string;
  scratchRoot: string;
  /**
   * The host's copies of the files delivered to one chat (#717): host-owned, 0700, never mounted
   * into a run or given to a run user. Removed with the chat.
   */
  attachments(threadId: string): string;
  attachmentsRoot: string;
}

export function enginePaths(dataDir: string, hex: string): EnginePaths {
  const root = path.resolve(dataDir);
  return {
    mirror: (workspaceId) => path.join(root, "repos", hex, `${workspaceId}.git`),
    checkout: (sessionId) => path.join(root, "checkouts", hex, sessionId),
    scratch: (sessionId) => path.join(root, "scratch", hex, sessionId),
    memoryRoot: path.join(root, "memory", hex),
    home: path.join(root, "agent-home", hex),
    harnessState: path.join(root, "harness-state", hex),
    runDir: (runId) => path.join(root, "runs", runId),
    policyFile: path.join(root, "policy", hex, "permission-rules.json"),
    checkoutsRoot: path.join(root, "checkouts", hex),
    scratchRoot: path.join(root, "scratch", hex),
    attachments: (threadId) => path.join(root, "attachments", hex, threadId),
    attachmentsRoot: path.join(root, "attachments", hex),
  };
}

/** The spaces the engine has opened, with what it read from the landlord for each. */
export class Spaces {
  private readonly open = new Map<string, SpaceRuntime>();

  constructor(readonly config: EngineConfig) {}

  /** Reads the landlord row and the owner. Cached until `forget`. */
  async resolve(space: SpaceRef): Promise<SpaceRuntime> {
    const known = this.open.get(space.id);
    if (known) return known;
    const row = await getSpace(space.id);
    if (!row) throw new EngineError("not_found", "That space does not exist.");
    const user = await getUser(row.ownerUserId);
    const users = this.config.isolation === "users";
    if (users && (row.harnessUid === null || row.harnessGid === null))
      throw new EngineError(
        "invalid",
        "This space has no harness user. Assign one from the agent pool (POLVO_AGENT_POOL).",
      );
    const rt: SpaceRuntime = {
      space: { ...space },
      hex: space.schemaName.slice("space_".length),
      runAs: users ? { uid: row.harnessUid!, gid: row.harnessGid! } : null,
      gid: users ? row.harnessGid : null,
      owner: {
        userId: row.ownerUserId,
        name: user?.name ?? "Owner",
        email: user?.email ?? "owner@polvo.invalid",
      },
    };
    this.open.set(space.id, rt);
    return rt;
  }

  get(spaceId: string): SpaceRuntime | undefined {
    return this.open.get(spaceId);
  }

  all(): SpaceRuntime[] {
    return [...this.open.values()];
  }

  forget(spaceId: string): void {
    this.open.delete(spaceId);
  }

  paths(rt: SpaceRuntime): EnginePaths {
    return enginePaths(this.config.dataDir, rt.hex);
  }

  /** The space's harness HOME (architecture 6.5), created on first use and owned by the harness user. */
  async ensureHome(rt: SpaceRuntime): Promise<string> {
    const home = this.paths(rt).home;
    await mkdir(home, { recursive: true, mode: 0o700 });
    // ignore: a HOME made earlier keeps its owner; one the run user cannot use fails its run
    if (rt.runAs) await chown(home, rt.runAs.uid, rt.runAs.gid).catch(() => undefined);
    return home;
  }
}
