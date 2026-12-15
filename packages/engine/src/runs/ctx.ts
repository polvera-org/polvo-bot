// The runs area's context (health design 6.1): what every module of the runner is built from.
// `createRunner` (runner.ts) builds one `RunCtx` and fills in `ops` before it returns; a module
// calls another module only through `c.ops`, never by importing it.
import type { Agent, Run, Session } from "@polvo/db";
import type {
  EndReason,
  Grants,
  Harness,
  HarnessBilling,
  HarnessEvent,
  HarnessModel,
  Logger,
  Origin,
  RunComputer,
  RunHandle,
  RunOutcome,
  RunProfile,
  RunRequest,
  RunState,
  SpaceRef,
  StartedRun,
} from "@polvo/kernel";
import type { RunWatchdog } from "@polvo/kernel/harness";
import type { Release } from "@polvo/workspaces";

import { createCostEstimator } from "../budget/index.js";
import type { CostEstimator, CostSnapshot, EngineLimits, RunMeter } from "../budget/index.js";
import type { EngineDeps, SpaceRuntime } from "../core/context.js";
import type { Deferred } from "../core/util.js";
import type { EgressLog } from "../computer/index.js";
import type { RunLog } from "../events/index.js";
import type { ExtensionRunPlan } from "../extension/index.js";
import type { PinnedWorkdir, Workdir } from "../sessions/workdir.js";
import type { RunScope } from "../tools/scope.js";
import type { AutonomyDecision, RunEnvGuard } from "./autonomy.js";
import type { CarriedCalls } from "./carried.js";
import type { ComputerOrigin, ComputerRuns } from "./computer.js";
import type { DiskWatermark } from "./limits.js";
import type { RunDirOps } from "./run-dir.js";
import type { QueueClass, Slots } from "./slots.js";
import type {
  EngineRuns,
  EnvProvider,
  FinishedRun,
  InternalStart,
  RunEnd,
  RunHooks,
  RunnerDeps,
  SlotInfo,
  ThreadStarter,
} from "./types.js";

/** A run this process is executing or queueing. */
export interface Active {
  space: SpaceRef;
  rt: SpaceRuntime;
  run: Run;
  session: Session;
  agent: Agent;
  threadId: string | null;
  prompt: string;
  origin: Origin;
  internal: InternalStart;
  firstOfSession: boolean;
  log: RunLog;
  done: Deferred<RunOutcome>;
  abort: AbortController;
  ending: RunEnd | null;
  started: boolean;
  startedAt: number;
  finalizing: boolean;
  // Set as the run is prepared.
  harness: Harness | null;
  handle: RunHandle | null;
  scope: RunScope | null;
  revoke: (() => void) | null;
  workdir: Workdir | null;
  lease: (() => void) | null;
  /** The release of the default copy alone, as `acquireRun` gave it (`leaseOf`). */
  mainLease: Release | null;
  /** Which queue it waits in. */
  queueClass: QueueClass;
  /** A helper run in its caller's folder (`shareParentWorkdir`): no slot of its own, its caller's environment. */
  helper: boolean;
  /** Its slot (a helper: its caller's), once it has one. */
  slot: number | null;
  /** The last `ahead` written to its log while queued. */
  ahead: number | null;
  /** The slot variables and the providers' variables (what a helper of this run inherits). */
  extraEnv: Record<string, string> | null;
  /** What the harness was given as environment. */
  env: Record<string, string> | null;
  /**
   * Resolves once no answer of the run's credential proxy grants is still read for its cost
   * (#394): every attempt's, so a fresh-chat retry's first grants count too. Absent: none issued.
   */
  credentialsSettled?: () => Promise<void>;
  /** Grants an extension's `planRun` chose (used when the caller passed none). */
  planGrants: Grants | null;
  runDir: string | null;
  watchdog: RunWatchdog | null;
  meter: RunMeter | null;
  estimator: CostEstimator | null;
  checkpoint: NodeJS.Timeout | null;
  // What the stream told us.
  turns: number;
  resultText: string | null;
  resultOk: boolean | null;
  fatal: string | null;
  lastText: string;
  openMessage: string | null;
  deltaSeen: Set<string>;
  contextTokens: number | null;
  /**
   * What the conversation held before the last report (`contextTokens`), for a `compacted` whose
   * last report is already its size after (Codex: `usage_update` inside the compaction).
   */
  contextTokensBefore?: number | null;
  contextLimit: number | null;
  /**
   * What the conversation held when this resumed run began (the last report of an earlier run of
   * the session), for a harness that compacts by itself: its first report may already be after a
   * compaction. Absent or null: unknown, or a fresh conversation (never a drop).
   */
  priorContextTokens?: number | null;
  /** A `compacted` event arrived, or a drop was taken for one: a drop is not reported twice. */
  sawCompacted?: boolean;
  /**
   * A drop was taken for a compaction in this run: the harness's own `compacted` for it, if one
   * still comes (an ACP `compaction_update` reported at turn end), is not a second divider.
   */
  dropReported?: boolean;
  /** `compacted` came without `postTokens`: the next `context` report is the size after it. */
  awaitingPostContext?: boolean;
  models: HarnessModel[];
  usageRequestN?: number;
  lastUsageAt: number;
  lastUsageKey: string;
  rolled: number;
  /** The run's network policy, once its request is built (S-05: host-side tools ask). */
  network: "on" | "off" | null;
  profile: RunProfile;
  /** A computer run's grants (design 2), once its request is built. Null: a standard run. */
  computer: RunComputer | null;
  /** This attempt continues the session's harness conversation (`harness.resume`). */
  resumed: boolean;
  /** A resumed attempt's fatal error, held back while a fresh start may still replace it. */
  heldFatal: string | null;
  /** The harness refused the run before it started (`retry: false`): never started over fresh. */
  refused: boolean;
  /** A fresh attempt after a failed resume: its chat id is stored only once it said or did something. */
  holdConversation: boolean;
  /** The session's earlier runs: how many (the chat bound). */
  chat: { runs: number };
  /** How the harness is paid for, read when the run starts (`Harness.billing`). */
  billing: HarnessBilling;
  /** The engine's limits, lowered by a subscription's own (`runLimitsFor`). */
  limits: EngineLimits;
}

/**
 * What the session's earlier runs cost on the harness's own count (it may report the
 * conversation's cumulative cost). A subscription run stores 0 as its cost, so its
 * API-equivalent figure stands in.
 */
export const priorCostOf = (runs: Pick<Run, "costMicrousd" | "apiEquivMicrousd">[]): number =>
  runs.reduce((sum, p) => sum + p.costMicrousd + (p.apiEquivMicrousd ?? 0), 0);

export const STATE_OF_REASON: Record<EndReason, RunState> = {
  user: "cancelled",
  shutdown: "cancelled",
  parent: "cancelled",
  timeout: "timed_out",
  idle: "timed_out",
  cap: "capped",
  turns: "capped",
  budget: "capped",
  restart: "failed",
  error: "failed",
};

export const MAX_SUMMARY = 8000;
/**
 * A compaction's or hand-over's note, at most, in characters (#554): sized to the conversation
 * (`summaryBudget`), the host's workspace state included. A run report's summary stays at
 * `MAX_SUMMARY`.
 */
export const MAX_COMPACTION_SUMMARY = 32_000;
/**
 * The final answer kept whole for a caller that parses it (`RunOutcome.answer`); only a bound on
 * the stored row. The report's `summary` is its first `MAX_SUMMARY` characters.
 */
export const MAX_ANSWER = 200_000;
/** A run's error as stored and shown, cut after it is redacted. */
export const MAX_ERROR = 1000;

/** A run's estimator: its models, with the harness's estimate factor (`Harness.billing`). */
export const estimatorOf = (
  a: Pick<Active, "models" | "billing">,
  model: string | null,
): CostEstimator =>
  createCostEstimator({
    models: a.models,
    model,
    ...(a.billing.estimateFactor !== undefined ? { estimateFactor: a.billing.estimateFactor } : {}),
  });

/** A second attempt's estimator on top of the first one's final snapshot: the run costs both. */
export function afterAttempt(first: CostSnapshot, next: CostEstimator): CostEstimator {
  return {
    seed: (text) => next.seed(text),
    observe: (ev) => next.observe(ev),
    priceUsage: (ev) => next.priceUsage(ev),
    snapshot() {
      const s = next.snapshot();
      return {
        ...s,
        costMicrousd: first.costMicrousd + s.costMicrousd,
        estimated: first.estimated || s.estimated,
        turns: first.turns + s.turns,
        inputTokens: first.inputTokens + s.inputTokens,
        outputTokens: first.outputTokens + s.outputTokens,
        cacheReadTokens: first.cacheReadTokens + s.cacheReadTokens,
        cacheWriteTokens: first.cacheWriteTokens + s.cacheWriteTokens,
      };
    },
  };
}

export function outcomeOf(
  run: Run,
  session: Pick<Session, "threadId" | "segmentIndex">,
): RunOutcome {
  const report = run.report as { summary?: unknown; answer?: unknown } | null;
  const summary = typeof report?.summary === "string" ? report.summary : "";
  return {
    runId: run.id,
    sessionId: run.sessionId,
    threadId: session.threadId,
    segmentIndex: session.segmentIndex,
    state: run.status as RunState,
    endReason: (run.endReason as EndReason | null) ?? null,
    summary,
    // Stored only when the summary is clipped from it.
    answer: typeof report?.answer === "string" ? report.answer : summary,
    costMicrousd: run.costMicrousd + run.toolCostMicrousd + run.delegatedCostMicrousd,
    estimated: run.costEstimated,
  };
}

export const authorOf = (
  origin: Origin,
): { kind: "owner" | "automation" | "system" | "channel"; ref: string } => {
  switch (origin.kind) {
    case "owner":
      return { kind: "owner", ref: origin.userId };
    case "channel":
      return { kind: "channel", ref: origin.channelId };
    case "automation":
      return { kind: "automation", ref: origin.automationId };
    case "delegation":
      return { kind: "system", ref: origin.parentRunId };
  }
};

/** The callers' agents for a run's scope: known only when the calling run's scope is at hand. */
export function callerAgentIdsOf(
  parentRunId: string | null,
  parent: RunScope | undefined,
): { callerAgentIds?: string[] } {
  if (parentRunId === null) return { callerAgentIds: [] };
  if (!parent || parent.runId !== parentRunId || !parent.callerAgentIds) return {};
  return { callerAgentIds: [...parent.callerAgentIds, parent.agentId] };
}

/** What a run is built from (`buildRequest`). */
export interface RequestInput {
  /** The skills already dispatched for this run, supplied on retry. */
  pinnedSkills?: RunRequest["skills"];
  runId: string;
  harness: Harness;
  workdir: Workdir;
  prompt: string;
  attachments: { path: string; mime: string }[];
  model: string | null;
  capMicrousd: number;
  mcp: RunRequest["mcp"];
  priorCostMicrousd: number;
  /** The run's limits (`runLimitsFor`). Default: the engine's. */
  limits?: EngineLimits;
  /** Subscription: the harness gets no dollar cap of its own (`harnessCostCap`). */
  billing?: HarnessBilling;
  /** Profile "untrusted" (design §6.1): set for a run in a pinned checkout. */
  untrusted?: PinnedWorkdir | null;
  /** The run's slot and providers' variables (design 8.4). */
  extraEnv?: Record<string, string> | null;
  /** Extensions' `guide` texts, appended to the instructions (not for untrusted runs). */
  guides?: string[];
  /** A short ask (`summaryRequest`): it never works without asking. */
  summary?: boolean;
  /**
   * Who started the run, for the computer decision (`computer.ts`). Absent or null: never a
   * computer run (a short ask, or the switch is off).
   */
  computerOrigin?: ComputerOrigin | null;
  /** A helper in its caller's folder: the folder's remote is its caller's to set. */
  sharedWorkdir?: boolean;
  /**
   * Voice calls of the chat not carried to the agent yet (`carried.ts`): their summaries (else
   * their capped transcripts) go in front of the prompt, in what the harness receives only.
   */
  carried?: CarriedCalls | null;
  /**
   * Called once the run is a computer run, before its instructions are written: the scope
   * learns its grants, and the extensions' guides are asked again for it.
   */
  onComputer?: (computer: RunComputer) => Promise<string[]>;
  /**
   * The run's granted keys for the credential proxy (#394): its own grant, its meter, and where
   * the chat is told a cost could not be read. Absent or null: none (a short ask, an untrusted run).
   */
  credentials?: {
    granted: Grants["credentials"];
    meter: RunMeter;
    notice: (message: string) => void;
  } | null;
}

/** What `buildRequest` gives back. */
export interface BuiltRequest {
  req: RunRequest;
  closeNetwork: () => void;
  autonomy: AutonomyDecision;
  /** Set when the run may not start (review N1): why, for the chat. Its network is closed. */
  refused: string | null;
  /** Why the run is not a computer run though it works without asking; null otherwise. */
  computerReason: string | null;
  /** Said when the agent's setting could not be re-read and the queued one was used (#522); null otherwise. */
  settingNote: string | null;
  /** Resolves once its credential proxy grants have nothing in flight (after `closeNetwork`). */
  credentialsSettled: () => Promise<void>;
}

/** The runner's mutable state: one object, so every module sees the same values. */
export interface RunnerState {
  active: Map<string, Active>;
  bySession: Map<string, string>;
  /** Design 8.2: two FIFO lists. `first` goes ahead; `background` starts only when `first` is empty. */
  queues: Record<QueueClass, Active[]>;
  slots: Slots;
  envProviders: EnvProvider[];
  slotListeners: Set<(info: SlotInfo) => void>;
  finished: Set<(run: FinishedRun) => void | Promise<void>>;
  hooks: RunHooks;
  threadStarter: ThreadStarter | null;
  shuttingDown: boolean;
  warnedDevUntrusted: boolean;
}

/**
 * The stages' entry points, filled in by `createRunner` before it returns. A module calls another
 * module's function only through these.
 */
export interface RunOps {
  // start.ts
  started(space: SpaceRef, run: Run): Promise<StartedRun>;
  start: EngineRuns["start"];
  computerOriginOf(a: Pick<Active, "space" | "rt" | "origin">): Promise<ComputerOrigin>;
  planOf(
    space: SpaceRef,
    input: { session: Session; agent: Agent; origin: Origin },
  ): Promise<ExtensionRunPlan | null>;
  // start-session.ts
  startInSession: EngineRuns["startInSession"];
  // scheduling.ts
  pump(): void;
  launch(a: Active, slot: number | null): void;
  end(a: Active, e: RunEnd): void;
  // request.ts
  extraEnvOf(a: Active): Promise<Record<string, string> | null>;
  guidesOf(scope: RunScope): Promise<string[]>;
  removeUntrustedHome(runId: string, runAs: SpaceRuntime["runAs"]): Promise<void>;
  runDirOps(runId: string): Pick<RunDirOps, "removeDirectory" | "left">;
  buildRequest(
    a: Pick<Active, "space" | "rt" | "session" | "agent">,
    x: RequestInput,
  ): Promise<BuiltRequest>;
  // remote-setup.ts
  issueBrokerToken(o: {
    a: Pick<Active, "space" | "rt" | "agent">;
    runId: string;
    runDir: string;
    workdir: Workdir;
    extras: Workdir["extras"];
    computer: RunComputer;
    threadId?: string | null;
    ownBranches?: readonly string[];
  }): Promise<{ env: { url: string; tokenFile: string }; close: () => void } | null>;
  gitUserOf(
    space: SpaceRef,
    agent: Pick<Agent, "name" | "slug">,
  ): Promise<{ name: string; email: string }>;
  configureRemotes(runId: string, workdir: Workdir, extras: Workdir["extras"]): Promise<void>;
  noteComputer(a: Active, req: RunRequest): void;
  // execute.ts
  execute(a: Active): Promise<void>;
  forgetConversation(a: Active): Promise<void>;
  chatBoundReached(a: Active): boolean;
  // stream.ts
  onEvent(a: Active, ev: HarnessEvent): void;
  closeMessage(a: Active): void;
  emitUsage(a: Active, force: boolean): void;
  checkpoint(a: Active): Promise<void>;
  // finalize.ts
  finalize(a: Active): Promise<void>;
  // summaries.ts
  conversationRecord(
    space: SpaceRef,
    sessionId: string,
    currentRunId: string | null,
  ): Promise<string | null>;
  summarize: EngineRuns["summarize"];
  handOver: EngineRuns["handOver"];
  askSession: EngineRuns["ask"];
  // compact.ts
  compactNative: EngineRuns["compactNative"];
}

/** What every module of the runner is built from. */
export interface RunCtx {
  r: RunnerDeps;
  deps: EngineDeps;
  /** The area's logger (`area: "runs"`). */
  log: Logger;
  now: () => Date;
  state: RunnerState;
  disk: DiskWatermark;
  envGuard: RunEnvGuard;
  computerRuns: ComputerRuns;
  egressLog: EgressLog;
  ops: RunOps;
}
