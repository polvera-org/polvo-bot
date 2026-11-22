// Runs: one harness execution each (architecture 5). Start, queue, execute, watch, end.
//
// A run ends exactly once, through `end()`: whoever calls first decides the state and reason
// (the owner's stop, a watchdog, the budget meter, the harness's own result). Everything after
// that is `finalize`, which always runs and always in the same order: stop the child, cancel
// what was waiting, fold the agent's commits under the checkout lease, write the report and the
// terminal status, store the cost, release everything. A computer run (agent's computer design,
// `computer.ts`) has its commits adopted into the mirror instead of folded.
//
// A run that resumes the session's conversation and fails before it said or did anything starts
// over once, as a fresh conversation that carries the record of the turns (`freshRetryAllowed`).
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, chown, mkdir, rmdir } from "node:fs/promises";
import path from "node:path";

import {
  SUMMARY_PROMPT,
  agentToolGrants,
  harnessEventSchema,
  isTerminalRunState,
  summaryRequest,
} from "@polvo/kernel";
import { addRunUserHold, buildHarnessEnv, createRunWatchdog } from "@polvo/kernel/harness";
import type { RunNetworkService, RunWatchdog } from "@polvo/kernel/harness";
import type {
  Disposable,
  EndReason,
  FinalReport,
  Grants,
  Harness,
  HarnessBilling,
  HarnessEvent,
  HarnessModel,
  Origin,
  RunComputer,
  RunHandle,
  RunOutcome,
  RunProfile,
  RunRequest,
  RunService,
  RunState,
  UpstreamAuth,
  SpaceRef,
  StartRunInput,
  StartedRun,
} from "@polvo/kernel";
import {
  addDelegatedCost,
  addRunEgress,
  appendMessage,
  appendRunEvents,
  checkpointRunUsage,
  createRun,
  createSession,
  finishRun,
  getActiveRun,
  getAgent,
  getAutomation,
  getAutomationRun,
  getCredentialBySlot,
  getRun,
  getRunByIdempotencyKey,
  getSession,
  getSessionWorkspace,
  getWorkspace,
  listAgentCredentialIds,
  listAgentSkills,
  listSessionMessages,
  listSessionRuns,
  listThreadSegments,
  markRunRunning,
  recordThreadActivity,
  setMessageRun,
  setRunProcess,
  settleQueuedMessage,
  touchSession,
  updateSession,
  updateSessionWorkspace,
  upsertSessionWork,
} from "@polvo/db";
import type { Agent, Run, Session, SessionChanges } from "@polvo/db";
// The GitHub plugin's identity row, for the computer run's commit author (design 3.4).
import { getGhIdentity } from "@polvo/db/github";
import { attachmentPromptLine, parseGithubRemote, strippedNotice } from "@polvo/workspaces";
import type { CheckoutRef, Release } from "@polvo/workspaces";

import type { EngineApprovals } from "../approvals/index.js";
import type { EngineAudit } from "../audit/index.js";
import {
  billingOf,
  createCostEstimator,
  createRunMeter,
  describeRefusal,
  formatMicrousd,
  harnessCostCap,
  isSubscription,
  runLimitsFor,
} from "../budget/index.js";
import type { CostEstimator, CostSnapshot, EngineLimits, RunMeter } from "../budget/index.js";
import { inSpace } from "../core/context.js";
import type { EngineDeps, SpaceRuntime, Spaces } from "../core/context.js";
import { EngineError, pausedError } from "../core/errors.js";
import { Tasks, clip, deferred, firstLine, raceTimeout } from "../core/util.js";
import type { Deferred } from "../core/util.js";
import { computerToolNames, createEgressLog } from "../computer/index.js";
import type { CredentialBroker } from "../computer/index.js";
import { egressPolicy } from "../egress/index.js";
import type { EgressDecision } from "../egress/index.js";
import { RunLog } from "../events/index.js";
import type { EventHub } from "../events/index.js";
import type { Extensions, ExtensionRunPlan } from "../extension/index.js";
import { computerSelfTestPassed } from "../isolation/index.js";
import { GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT } from "../sessions/actions.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import type { PinnedWorkdir, Workdir, Workdirs } from "../sessions/workdir.js";
import type { Presence } from "../threads/presence.js";
import { PERMISSION_TOOL } from "../tools/permission.js";
import type { ToolProxy } from "../tools/proxy.js";
import type { RunScope, ScopeRegistry } from "../tools/scope.js";
import { stopUidProcesses } from "../sandbox/index.js";
import { WorkWatcherService } from "../work/watcher.js";
import { createRunEnvGuard, decideRunAutonomy, hostAutonomy, refusedMessage } from "./autonomy.js";
import type { AutonomyDecision } from "./autonomy.js";
import {
  ComputerRuns,
  adoptAtRunEnd,
  brokerReposOf,
  commitsAtRunEnd,
  decideComputer,
  isOwnerRoutineRun,
  lendBrokerToken,
} from "./computer.js";
import type { ComputerOrigin } from "./computer.js";
import { createDiskWatermark, processLimitsFor } from "./limits.js";
import { runInstructions, untrustedInstructions } from "./instructions.js";
import { recordBody, recordItems } from "./record.js";
import { ensureHarnessState } from "./harness-state.js";
import { makeRunTmp, removeRunDir } from "./run-dir.js";
import { defaultHomeOps, freshUntrustedHome, untrustedHomeOf } from "./untrusted-home.js";
import { pickHarness } from "./routing.js";
import { createSlots, portBaseOf } from "./slots.js";
import type { QueueClass } from "./slots.js";

/** How a run ends. `error` is shown to the owner; it is redacted before it is stored. */
export interface RunEnd {
  state: RunState;
  endReason: EndReason | null;
  error?: string;
}

/** Options the kernel's `StartRunInput` does not carry. For the threads service and for delegation. */
/** The callers' agents for a run's scope: known only when the calling run's scope is at hand. */
function callerAgentIdsOf(
  parentRunId: string | null,
  parent: RunScope | undefined,
): { callerAgentIds?: string[] } {
  if (parentRunId === null) return { callerAgentIds: [] };
  if (!parent || parent.runId !== parentRunId || !parent.callerAgentIds) return {};
  return { callerAgentIds: [...parent.callerAgentIds, parent.agentId] };
}

export interface InternalStart {
  /** Delegation: the calling run. The child takes its root, depth + 1 and `parent_run_id` from it. */
  parent?: RunScope;
  /** Replaces the agent's own grants for this run. */
  grants?: Grants;
  /** Caps the run at what its parent has left (DEL-5). */
  parentRemainingMicrousd?: number;
  /** Run in the parent's folder under the parent's lease instead of a folder of its own. */
  shareParentWorkdir?: boolean;
  /** A queued message this run takes, instead of a new message row. */
  queuedMessageId?: string;
  /** Image paths relative to the working folder, already saved there. */
  attachments?: { path: string; mime: string }[];
  /** The message row already exists (the threads service wrote it). */
  messageId?: string;
  /** The agent, for a session that has none of its own (a segment of a routine's thread). */
  agentId?: string;
  /** Profile "untrusted" (design §6.1): the pinned checkout `start` made for this run. */
  untrusted?: { pinned: PinnedWorkdir };
}

export interface FinishedRun {
  space: SpaceRef;
  run: Run;
  session: Session;
  threadId: string | null;
  origin: Origin;
  outcome: RunOutcome;
  harness: Harness | null;
  /** Tokens the conversation held when the run ended, when the harness reports it. */
  contextTokens: number | null;
  contextLimitTokens: number | null;
  /**
   * The harness cannot report how full its resumed chat is, and the session passed the engine's
   * bound for one (`CHAT_RUNS_BOUND`): treat the context as nearly full.
   */
  chatBound: boolean;
}

export interface RunHooks {
  /** Before the terminal event is written. Synchronous: it may only flip in-memory flags. */
  beforeEnd?(info: Omit<FinishedRun, "run" | "outcome"> & { end: RunEnd }): void;
}

export interface EngineRuns extends RunService {
  start(space: SpaceRef, input: StartRunInput, internal?: InternalStart): Promise<StartedRun>;
  /** A run in exactly this session. Throws `busy` when the session has an active run. */
  startInSession(
    space: SpaceRef,
    session: Session,
    p: {
      prompt: string;
      origin: Origin;
      harness?: string;
      model?: string;
      idempotencyKey?: string;
    },
    internal?: InternalStart,
  ): Promise<StartedRun & { messageId: string }>;
  /** The owner's Stop (CHAT-14): `cancelled` / `user`, audited. */
  stop(space: SpaceRef, runId: string, by: { userId: string }): Promise<void>;
  outcome(space: SpaceRef, runId: string): Promise<RunOutcome | null>;
  /** True while this process is executing or queueing a run of the session. */
  isActive(sessionId: string): boolean;
  /** What a host-side tool may ask about a live run (S-05), provided as `RunNetwork`. */
  runNetwork: RunNetworkService;
  activeRunIds(spaceId?: string): string[];
  /**
   * At boot, before any run of the space starts (review N2): stops whatever is left running as
   * the space's run user. True when it is confirmed empty. Nothing to do without a run user.
   */
  sweepSpaceUser(space: SpaceRef): Promise<boolean>;
  /** The hand-over note of a session's conversation, for engine-driven compaction. */
  summarize(space: SpaceRef, sessionId: string): Promise<{ summary: string; fromHarness: boolean }>;
  /**
   * The hand-over note of a session the owner leaves for another harness or model (CHAT-6),
   * redacted and bounded; null when it has nothing to hand over. With `askMs`, the session's own
   * agent is asked first, on a fork, and given at most that long; without it, or when the ask
   * gives nothing, the note is the record of the session's turns.
   */
  handOver(space: SpaceRef, sessionId: string, o: { askMs?: number }): Promise<string | null>;
  /**
   * A short answer from the session's own agent, in its own conversation (no tools, no edits):
   * the raw result text, not redacted. Null when it cannot be asked or the run failed. `ref` names
   * the spend row, e.g. `writeup:<sessionId>`. `fork`: on a copy of the conversation (null when the
   * harness cannot fork); `timeoutMs` caps the run.
   */
  ask(
    space: SpaceRef,
    sessionId: string,
    o: { prompt: string; ref: string; fork?: boolean; timeoutMs?: number },
  ): Promise<string | null>;
  onFinished(fn: (run: FinishedRun) => void | Promise<void>): Disposable;
  setHooks(hooks: RunHooks): void;
  /** Refuses new runs, ends the active ones with `shutdown`, waits up to `shutdownWaitMs`. */
  shutdown(): Promise<void>;
  /** Resolves when no run is active and no run's aftermath is in flight. */
  idle(): Promise<void>;

  /** More variables for every run. Called after the run has its slot and before the harness starts. */
  addEnvProvider(fn: EnvProvider): Disposable;
  /** Everything the harness of this active run was given as environment. Null when the run is not active. */
  envOf(runId: string): Record<string, string> | null;
  /**
   * The lease of the run's default copy: exactly the function `workspaces.acquireRun(path)`
   * returned for it, not a wrapper. Null when the run is not active, has not taken its lock yet, or
   * works in its caller's folder (a delegated helper).
   */
  leaseOf(runId: string): Release | null;
  /** Called when a queued run gets its slot. */
  onSlot(fn: (info: SlotInfo) => void): Disposable;
  /** Of the whole process, all spaces. */
  capacity(): { max: number; running: number; queued: number };
  /** `ahead` of a queued run, or null when the run is not queued. */
  queueAhead(runId: string): number | null;
  /**
   * Whether this server may let a run work without asking (design 9.3, the host's half of the
   * gate): null when it may, else why not, in a sentence. Each run still passes the whole gate.
   */
  autonomyHost(): string | null;
  /**
   * Whether the session's active run is a computer run (agent's computer design 2): host actions
   * that read the branch adopt the agent's commits first (`sessions/adopt.ts`).
   */
  isComputerRun(sessionId: string): boolean;
  /** One egress proxy decision (design 10): counted for its run, written to `run_egress`. */
  recordEgress(d: EgressDecision): void;
}

/** What an env provider is told about the run it adds variables to. */
export interface EnvProviderContext {
  space: SpaceRef;
  runId: string;
  sessionId: string;
  slot: number;
  log: RunLog;
}

export type EnvProvider = (
  ctx: EnvProviderContext,
) => Promise<Record<string, string>> | Record<string, string>;

export interface SlotInfo {
  space: SpaceRef;
  runId: string;
  sessionId: string;
  threadId: string | null;
  slot: number;
}

export interface RunnerDeps {
  deps: EngineDeps;
  spaces: Spaces;
  hub: EventHub;
  scopes: ScopeRegistry;
  proxy: ToolProxy;
  approvals: EngineApprovals;
  audit: EngineAudit;
  workdirs: Workdirs;
  presence: Presence;
  extensions: Extensions;
  tasks: Tasks;
  /** S-01: the model proxy. Absent (tests): credentials stay in the run's env. */
  modelProxy?: {
    available(): boolean;
    url(): string;
    grant(auth: UpstreamAuth, label?: string): string;
    revoke(token: string): void;
  };
  /**
   * The credential broker (agent's computer design 4.2), mounted on the tool proxy's listener.
   * Absent: no computer run gets the `credential` grant's token, so git and gh have no credential.
   */
  broker?: CredentialBroker | null;
  /**
   * Whether a channel message's sender is on the plugin's allowlist (design 19). Absent:
   * never, so no channel message starts a computer run.
   */
  channelSenderTrusted?: (
    space: SpaceRef,
    origin: Extract<Origin, { kind: "channel" }>,
  ) => Promise<boolean> | boolean;
}

interface Active {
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
  /** A `delegate` helper in its caller's folder: no slot of its own, its caller's environment. */
  helper: boolean;
  /** Its slot (a helper: its caller's), once it has one. */
  slot: number | null;
  /** The last `ahead` written to its log while queued. */
  ahead: number | null;
  /** The slot variables and the providers' variables (what a helper of this run inherits). */
  extraEnv: Record<string, string> | null;
  /** What the harness was given as environment. */
  env: Record<string, string> | null;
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
  contextLimit: number | null;
  models: HarnessModel[];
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
const priorCostOf = (runs: Pick<Run, "costMicrousd" | "apiEquivMicrousd">[]): number =>
  runs.reduce((sum, p) => sum + p.costMicrousd + (p.apiEquivMicrousd ?? 0), 0);

const STATE_OF_REASON: Record<EndReason, RunState> = {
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

const MAX_SUMMARY = 8000;

/** The chat's line for a computer run. */
export const COMPUTER_NOTICE =
  "Working on its own computer: a shell, the internet over https, git and gh, without asking. It commits and pushes its own branch; it never merges. polvo's spending limits still apply.";

/**
 * The bound on a resumed chat whose harness cannot say how full it is (`contextUsage: false`):
 * after this many runs in a session the chat is treated as nearly full and the next run starts
 * from a summary (or the record) instead. Runs only: billed input tokens are the context summed
 * over every model call, not the chat's size, and nothing stores what a chat holds.
 */
export const CHAT_RUNS_BOUND = 12;

/** A run's estimator: its models, with the harness's estimate factor (`Harness.billing`). */
const estimatorOf = (
  a: Pick<Active, "models" | "billing">,
  model: string | null,
): CostEstimator =>
  createCostEstimator({
    models: a.models,
    model,
    ...(a.billing.estimateFactor !== undefined ? { estimateFactor: a.billing.estimateFactor } : {}),
  });

/** A second attempt's estimator on top of the first one's final snapshot: the run costs both. */
function afterAttempt(first: CostSnapshot, next: CostEstimator): CostEstimator {
  return {
    seed: (text) => next.seed(text),
    observe: (ev) => next.observe(ev),
    snapshot() {
      const s = next.snapshot();
      return {
        ...s,
        costMicrousd: first.costMicrousd + s.costMicrousd,
        estimated: first.estimated || s.estimated,
        turns: first.turns + s.turns,
        inputTokens: first.inputTokens + s.inputTokens,
        outputTokens: first.outputTokens + s.outputTokens,
      };
    },
  };
}

export function outcomeOf(
  run: Run,
  session: Pick<Session, "threadId" | "segmentIndex">,
): RunOutcome {
  const report = run.report as { summary?: unknown } | null;
  return {
    runId: run.id,
    sessionId: run.sessionId,
    threadId: session.threadId,
    segmentIndex: session.segmentIndex,
    state: run.status as RunState,
    endReason: (run.endReason as EndReason | null) ?? null,
    summary: typeof report?.summary === "string" ? report.summary : "",
    costMicrousd: run.costMicrousd + run.toolCostMicrousd + run.delegatedCostMicrousd,
    estimated: run.costEstimated,
  };
}

const authorOf = (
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

export function createRunner(r: RunnerDeps): EngineRuns {
  const { deps, spaces, hub, scopes, proxy, approvals, workdirs, presence, tasks } = r;
  const { config, redactor, budget, workspaces, events } = deps;
  const log = deps.log.child({ area: "runs" });
  const now = () => deps.now?.() ?? new Date();

  const active = new Map<string, Active>();
  const bySession = new Map<string, string>();
  // Design 8.2: two FIFO lists. `first` goes ahead; `background` starts only when `first` is empty.
  const queues: Record<QueueClass, Active[]> = { first: [], background: [] };
  const slots = createSlots(config.maxRuns);
  const envProviders: EnvProvider[] = [];
  const slotListeners = new Set<(info: SlotInfo) => void>();
  const finished = new Set<(run: FinishedRun) => void | Promise<void>>();
  let hooks: RunHooks = {};
  let shuttingDown = false;
  let warnedDevUntrusted = false;
  // Design 9.2 (W12): read before each run starts; under POLVO_MIN_FREE_GB the run is refused.
  const disk = createDiskWatermark({
    dataDir: config.dataDir,
    ...(config.minFreeGb !== undefined ? { minFreeGb: config.minFreeGb } : {}),
    log,
    ...(deps.freeDisk ? { read: deps.freeDisk } : {}),
  });
  // Review N1: a run with a credential in its env never runs next to one working without asking
  // in the same space. Claimed at the end of `buildRequest`, which every start path goes through.
  // Review N2: every run is counted from `enter` to `release`; when a space's last run ends, its
  // run user is swept. Only with a run user (users mode), and only a uid of the agent pool.
  const envGuard =
    deps.runEnvGuard ??
    createRunEnvGuard({
      sweep:
        config.isolation === "users"
          ? {
              stop: (uid) => stopUidProcesses(uid, { graceMs: config.limits.killGraceMs }),
              engineUid: process.getuid?.() ?? null,
              pool: config.agentPool ?? null,
            }
          : null,
      onUnswept: (spaceId, uid, err) =>
        log.error(
          { spaceId, uid, err: redactor.redactError(err) },
          "could not confirm that the space's run user has no process left: its runs ask as usual, and a run with a credential after one working without asking is refused",
        ),
    });
  // Review N2: every spawn as a run user (workspaces' git and file calls, checks, the copy into a
  // sandbox slot, the isolation probes) holds that user here, so a sweep never stops polvo's own
  // tasks. Only with run users; removed at shutdown.
  const dropRunUserHold =
    config.isolation === "users" ? addRunUserHold((runAs) => envGuard.hold(runAs)) : () => {};
  // The agent's computer (design 2): which runs are computer runs, so their children inherit.
  const computerRuns = new ComputerRuns();
  // Design 10: the egress proxy's decisions, counted per run and written to `run_egress`.
  const egressLog = createEgressLog({
    spaceOf: (runId) => active.get(runId)?.space ?? null,
    write: (space, counts) => inSpace(space, (db) => addRunEgress(db, counts)),
    log,
    ...(deps.now ? { now: deps.now } : {}),
  });
  egressLog.start();

  /** Who started the run, for the computer decision (design 2). Asked only with the switch on. */
  async function computerOriginOf(
    a: Pick<Active, "space" | "rt" | "origin">,
  ): Promise<ComputerOrigin> {
    const o = a.origin;
    switch (o.kind) {
      case "owner":
        return { kind: "owner", spaceOwner: o.userId === a.rt.owner.userId };
      case "delegation":
        // A child, a helper, a report wake-up: what the run it came from was.
        return { kind: "inherited", parent: computerRuns.of(o.parentRunId) };
      case "automation": {
        // Review N1, N2: the run's own record (who fired it, the editors of the copy it runs),
        // checked against the row. A run of another routine, or a missing one: no.
        const [row, run] = await inSpace(a.space, async (db) => [
          await getAutomation(db, o.automationId),
          await getAutomationRun(db, o.automationRunId),
        ] as const).catch(() => [null, null] as const);
        const own = run !== null && run.automationId === o.automationId ? run : null;
        return { kind: "routine", ownerRoutine: isOwnerRoutineRun(row, own, a.rt.owner.userId) };
      }
      case "channel": {
        // The channel plugin's sender allowlist (design 19). No answer or an error: no.
        let trusted = false;
        try {
          trusted = (await r.channelSenderTrusted?.(a.space, o)) === true;
        } catch (err) {
          log.warn({ err: redactor.redactError(err) }, "could not check a channel sender");
        }
        return { kind: "channel", senderTrusted: trusted };
      }
    }
  }

  // --- starting -----------------------------------------------------------------------------

  async function started(space: SpaceRef, run: Run): Promise<StartedRun> {
    const session = await inSpace(space, (db) => getSession(db, run.sessionId));
    return {
      sessionId: run.sessionId,
      runId: run.id,
      threadId: session?.threadId ?? null,
      segmentIndex: session?.segmentIndex ?? null,
    };
  }

  async function start(
    space: SpaceRef,
    input: StartRunInput,
    internal: InternalStart = {},
  ): Promise<StartedRun> {
    if (shuttingDown) throw new EngineError("shutting_down", "The app is shutting down.");
    if (input.threadId && input.sessionId)
      throw new EngineError("invalid", "Pass a thread or a session, not both.");
    if (input.idempotencyKey) {
      const key = input.idempotencyKey;
      const dup = await inSpace(space, (db) => getRunByIdempotencyKey(db, key));
      if (dup) return started(space, dup);
    }
    const p = {
      prompt: input.prompt,
      origin: input.origin,
      ...(input.harness ? { harness: input.harness } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    };
    if (input.checkout || (input.profile ?? "standard") !== "standard")
      return startUntrusted(space, input, internal, p);
    if (input.threadId) {
      if (!threadStarter)
        throw new EngineError("invalid", "Threads are not available in this engine.");
      return threadStarter(space, input.threadId, input, internal);
    }
    if (input.sessionId) {
      const id = input.sessionId;
      const session = await inSpace(space, (db) => getSession(db, id));
      if (!session) throw new EngineError("not_found", "That session does not exist.");
      if (session.agentId !== input.agentId)
        throw new EngineError("invalid", "That session belongs to another agent.");
      return startInSession(space, session, p, internal);
    }

    // A session outside any thread: a delegated child, or an automation node's own session.
    const agent = await inSpace(space, (db) => getAgent(db, input.agentId));
    if (!agent || agent.deletedAt)
      throw new EngineError("agent_unavailable", "That agent does not exist.");
    // Before its session is made: a refused start leaves nothing behind.
    if (agent.pausedAt) throw pausedError(agent.name);
    const parent = internal.parent;
    const parentSession = parent
      ? await inSpace(space, (db) => getSession(db, parent.sessionId))
      : null;
    const share = !!(parent && internal.shareParentWorkdir && parentSession);
    const session = await inSpace(space, async (db) => {
      const created = await createSession(db, {
        kind: input.origin.kind === "automation" ? "routine" : "chat",
        agentId: agent.id,
        title: input.title ?? firstLine(input.prompt, 80),
        workspaceId: share
          ? parentSession.workspaceId
          : input.workspaceId !== undefined
            ? input.workspaceId
            : agent.defaultWorkspaceId,
        parentSessionId: parent?.sessionId ?? null,
        rootSessionId: parentSession ? (parentSession.rootSessionId ?? parentSession.id) : null,
        depth: parent ? parent.depth + 1 : 0,
        originKind: input.origin.kind,
        originRef: input.origin,
        automationId: input.origin.kind === "automation" ? input.origin.automationId : null,
      });
      if (!share) return created;
      return (
        (await updateSession(db, created.id, {
          slug: parentSession.slug,
          branch: parentSession.branch,
          baseSha: parentSession.baseSha,
          tipSha: parentSession.tipSha,
          checkoutPath: parentSession.checkoutPath,
        })) ?? created
      );
    });
    return startInSession(space, session, p, internal);
  }

  /**
   * Profile "untrusted" (design §6.1, enforced here and in the harness, never by a prompt): a
   * harness that implements it, a fresh pinned checkout, a session of its own that takes no
   * second run. Refuses rather than degrades. A refused start leaves nothing behind.
   */
  async function startUntrusted(
    space: SpaceRef,
    input: StartRunInput,
    internal: InternalStart,
    p: Parameters<typeof startInSession>[2],
  ): Promise<StartedRun> {
    if (input.profile !== "untrusted")
      throw new EngineError("invalid", 'A pinned checkout needs the run profile "untrusted".');
    const pin = input.checkout;
    if (!pin)
      throw new EngineError("invalid", 'An "untrusted" run needs a pinned checkout to work in.');
    if (input.threadId || input.sessionId || input.workspaceId !== undefined)
      throw new EngineError(
        "invalid",
        "A pinned checkout cannot be combined with a thread, a session or a workspace.",
      );
    if (internal.parent || internal.shareParentWorkdir || internal.grants)
      throw new EngineError("unavailable", "An untrusted run cannot be delegated.");
    if (pin.mode !== "read" && pin.mode !== "edit")
      throw new EngineError("invalid", "A pinned checkout is read or edit.");
    const agent = await inSpace(space, (db) => getAgent(db, input.agentId));
    if (!agent || agent.deletedAt)
      throw new EngineError("agent_unavailable", "That agent does not exist.");
    if (agent.pausedAt) throw pausedError(agent.name);
    const harnessId = input.harness ?? agent.harness;
    const harness = harnessId ? deps.registry(space.id).harness(harnessId) : undefined;
    if (!harness || harness.capabilities.untrusted !== true)
      throw new EngineError(
        "unavailable",
        harness
          ? `${harness.name} cannot run on unvetted content safely yet. Pick Claude for this.`
          : "Pick a harness that can run on unvetted content (Claude) for this.",
        { reason: "harness_not_untrusted" },
      );
    const workspace = await inSpace(space, (db) => getWorkspace(db, pin.workspaceId));
    if (!workspace || workspace.archivedAt || workspace.status !== "ready")
      throw new EngineError("workspace_unavailable", "That workspace is not ready.");
    const rt = await spaces.resolve(space);
    if (config.isolation === "none" && !warnedDevUntrusted) {
      warnedDevUntrusted = true;
      log.warn(
        "development mode: untrusted runs share your user and HOME; they are confined by tool rules only",
      );
    }
    const pinned = await workdirs.createPinned(space, rt, workspace, pin);
    let session: Session | null = null;
    try {
      session = await inSpace(space, async (db) => {
        const created = await createSession(db, {
          kind: input.origin.kind === "automation" ? "routine" : "chat",
          agentId: agent.id,
          title: input.title ?? firstLine(input.prompt, 80),
          workspaceId: workspace.id,
          parentSessionId: null,
          rootSessionId: null,
          depth: 0,
          originKind: input.origin.kind,
          originRef: input.origin,
          automationId: input.origin.kind === "automation" ? input.origin.automationId : null,
        });
        return (
          (await updateSession(db, created.id, {
            slug: pinned.branch ? pinned.branch.slice("agent/".length) : null,
            branch: pinned.branch,
            baseSha: pinned.baseSha,
            tipSha: pinned.baseSha,
            checkoutPath: pinned.checkoutPath,
            changes: "none",
          })) ?? created
        );
      });
      return await startInSession(
        space,
        session,
        { ...p, harness: harness.id },
        { ...internal, untrusted: { pinned } },
      );
    } catch (err) {
      await workdirs.removePinned(rt, pinned, false).catch(() => undefined);
      if (session) {
        const id = session.id;
        await inSpace(space, (db) =>
          updateSession(db, id, { endedAt: new Date(), checkoutPath: null }),
        ).catch(() => undefined);
      }
      throw err;
    }
  }

  let threadStarter:
    | ((
        space: SpaceRef,
        threadId: string,
        input: StartRunInput,
        internal: InternalStart,
      ) => Promise<StartedRun>)
    | null = null;

  async function startInSession(
    space: SpaceRef,
    session: Session,
    p: {
      prompt: string;
      origin: Origin;
      harness?: string;
      model?: string;
      idempotencyKey?: string;
    },
    internal: InternalStart = {},
  ): Promise<StartedRun & { messageId: string }> {
    if (shuttingDown) throw new EngineError("shutting_down", "The app is shutting down.");
    const rt = await spaces.resolve(space);
    const { agent, prior, busy } = await inSpace(space, async (db) => ({
      agent:
        (session.agentId ?? internal.agentId)
          ? await getAgent(db, (session.agentId ?? internal.agentId)!)
          : null,
      prior: await listSessionRuns(db, session.id),
      busy: await getActiveRun(db, session.id),
    }));
    if (!agent || agent.deletedAt)
      throw new EngineError("agent_unavailable", "This chat's agent no longer exists.");
    // Paused by the owner: no new work of any kind (chat, automation step, delegation).
    if (agent.pausedAt) throw pausedError(agent.name);
    if (busy)
      throw new EngineError("busy", "A run is already active in this chat.", {
        activeRunId: busy.id,
      });
    if (session.endedAt)
      throw new EngineError(
        "invalid",
        "That part of the thread has ended. Send to the thread instead.",
      );

    // The pick for a segment is made once, before its first run, and pinned (CHAT-6).
    const registry = deps.registry(space.id);
    let pick: Awaited<ReturnType<typeof pickHarness>> | null = null;
    let harnessId = session.harness;
    let model = session.model;
    if (!harnessId) {
      pick = await pickHarness({
        space,
        registry,
        router: deps.router,
        redactor,
        log,
        agent,
        prompt: p.prompt,
        hasAttachments: (internal.attachments?.length ?? 0) > 0,
        manual: p.harness ? { harness: p.harness, model: p.model ?? null } : null,
        // A helper uses its agent's own harness when it has one set (architecture 8); with none
        // set, the router picks from the task, like any first prompt.
        route:
          p.origin.kind !== "delegation" || !(agent.harness && registry.harness(agent.harness)),
      });
      harnessId = pick.harness;
      model = pick.model;
      if (pick.costMicrousd > 0)
        await budget
          .record(space, {
            kind: "router",
            microusd: pick.costMicrousd,
            estimated: false,
            ref: `session:${session.id}`,
            agentId: agent.id,
          })
          .catch((err: unknown) =>
            log.error({ err: redactor.redactError(err) }, "could not record router spend"),
          );
    } else if (!registry.harness(harnessId)) {
      throw new EngineError(
        "harness_unavailable",
        `This chat uses the harness "${harnessId}", which is not enabled in this space. Enable it under Plugins, or start a new chat.`,
      );
    }

    const untrusted = internal.untrusted ?? null;
    if (untrusted && registry.harness(harnessId)?.capabilities.untrusted !== true)
      throw new EngineError("unavailable", "This harness cannot run on unvetted content safely.");

    const plan = await planOf(space, { session, agent, origin: p.origin });
    const grants: Grants =
      internal.grants ??
      plan?.grants ??
      (await inSpace(space, async (db) => ({
        tools: agentToolGrants(agent.allowedTools, registry),
        credentials: await listAgentCredentialIds(db, agent.id),
      })));

    const parent = internal.parent;
    const limits = { ...config.limits };
    const created = await inSpace(space, async (db) => {
      if (pick)
        await updateSession(db, session.id, {
          harness: pick.harness,
          model: pick.model,
          pickedBy: pick.source,
          pickReason: pick.reason,
        });
      // The message first: its transcript seq must come before its run's.
      let messageId = internal.messageId ?? internal.queuedMessageId ?? null;
      if (!messageId) {
        const { message } = await appendMessage(db, {
          sessionId: session.id,
          author: authorOf(p.origin),
          text: p.prompt,
          attachments: internal.attachments ?? [],
          idempotencyKey: p.idempotencyKey ? `run:${p.idempotencyKey}` : null,
        });
        messageId = message.id;
      }
      const result = await createRun(db, {
        sessionId: session.id,
        agentId: agent.id,
        harness: harnessId,
        model,
        parentRunId: parent?.runId ?? null,
        rootRunId: parent?.rootRunId ?? null,
        depth: parent ? parent.depth + 1 : 0,
        grants: {
          tools: grants.tools,
          credentials: grants.credentials === "plugin_slots" ? [] : grants.credentials,
        },
        limits,
        permission: untrusted ? untrusted.pinned.mode : "edit",
        idempotencyKey: p.idempotencyKey ?? null,
        origin: p.origin.kind,
      });
      if (result.ok) {
        if (internal.queuedMessageId)
          await settleQueuedMessage(db, internal.queuedMessageId, {
            status: "sent",
            runId: result.run.id,
          });
        else await setMessageRun(db, messageId, result.run.id);
      }
      const segments =
        result.ok && session.threadId && prior.length === 0 && (session.segmentIndex ?? 0) > 0
          ? await listThreadSegments(db, session.threadId)
          : [];
      return {
        result,
        messageId,
        segments,
        session: (await getSession(db, session.id)) ?? session,
      };
    });
    if (!created.result.ok) {
      if (created.result.reason === "duplicate")
        return { ...(await started(space, created.result.run)), messageId: created.messageId };
      throw new EngineError("busy", "A run is already active in this chat.", {
        activeRunId: created.result.activeRun.id,
      });
    }
    const run = created.result.run;

    const a: Active = {
      space,
      rt,
      run,
      session: created.session,
      agent,
      threadId: created.session.threadId,
      prompt: p.prompt,
      origin: p.origin,
      internal,
      firstOfSession: prior.length === 0,
      log: null as unknown as RunLog,
      done: deferred<RunOutcome>(),
      abort: new AbortController(),
      ending: null,
      started: false,
      startedAt: Date.now(),
      finalizing: false,
      harness: null,
      handle: null,
      scope: null,
      revoke: null,
      workdir: null,
      lease: null,
      mainLease: null,
      queueClass: plan?.queueClass ?? "first",
      helper: !!(internal.parent && internal.shareParentWorkdir),
      slot: null,
      ahead: null,
      extraEnv: null,
      env: null,
      planGrants: internal.grants ? null : (plan?.grants ?? null),
      runDir: null,
      watchdog: null,
      meter: null,
      estimator: null,
      checkpoint: null,
      turns: 0,
      resultText: null,
      resultOk: null,
      fatal: null,
      lastText: "",
      openMessage: null,
      deltaSeen: new Set(),
      contextTokens: null,
      contextLimit: null,
      models: [],
      lastUsageAt: 0,
      lastUsageKey: "",
      rolled: 0,
      network: null,
      profile: untrusted ? "untrusted" : "standard",
      computer: null,
      resumed: false,
      heldFatal: null,
      refused: false,
      holdConversation: false,
      chat: { runs: 0 },
      billing: { mode: "metered" },
      limits: { ...config.limits },
    };
    a.log = new RunLog({
      runId: run.id,
      redactor,
      coalesceMs: config.coalesceMs,
      store: (rows) => inSpace(space, (db) => appendRunEvents(db, run.id, rows)),
      publish: (batch) => hub.publish(run.id, batch),
      onStoreFailure: (err) => {
        log.error(
          { runId: run.id, err: redactor.redactError(err) },
          "run events could not be stored",
        );
        end(a, {
          state: "failed",
          endReason: "error",
          error: "The run's events could not be stored.",
        });
      },
      ...(deps.now ? { now: deps.now } : {}),
    });
    hub.open(run.id);
    active.set(run.id, a);
    bySession.set(session.id, run.id);

    a.log.append({ type: "run.status", status: "queued" });
    if (a.firstOfSession && created.session.threadId && (created.session.segmentIndex ?? 0) > 0) {
      const index = created.session.segmentIndex!;
      const previous = created.segments.find((s) => s.segmentIndex === index - 1);
      const reason = created.session.startedReason;
      a.log.append({
        type: "segment.started",
        threadId: created.session.threadId,
        segmentIndex: index,
        reason:
          reason === "workspace_changed"
            ? "workspace-changed"
            : reason === "clear" || reason === "compact"
              ? reason
              : "new",
        previousSessionId: previous?.id ?? null,
        // A compaction's summary, or a switch's hand-over note (CHAT-6). /clear carries none.
        ...((reason === "compact" || reason === "new") && created.session.summary
          ? { summary: created.session.summary }
          : {}),
      });
    }
    if (pick) {
      if (pick.skipped)
        a.log.append({
          type: "notice",
          code: "router_skipped",
          message: `The router was skipped (${pick.skipped.detail}). Using ${pick.source === "agent_default" ? "the agent's default" : "the first available harness"}.`,
        });
      a.log.append({
        type: "router.picked",
        harness: pick.harness,
        model: pick.model ?? "default",
        source: pick.source,
        reason: pick.reason,
      });
    }

    events.emit("run.started", {
      spaceId: space.id,
      sessionId: session.id,
      threadId: a.threadId,
      runId: run.id,
      agentId: agent.id,
    });
    events.emit("session.changed", {
      spaceId: space.id,
      sessionId: session.id,
      threadId: a.threadId,
    });
    tasks.spawn(
      () => presence.refresh(space, a.threadId),
      () => undefined,
    );

    if (a.helper) {
      // Design 8.2 (review M5): a delegated helper works in its caller's folder while the caller
      // waits in `delegate`; it takes no slot and starts at once in its caller's slot.
      a.slot = active.get(internal.parent!.runId)?.slot ?? null;
      launch(a, null);
    } else {
      queues[a.queueClass].push(a);
      pump();
    }
    return {
      sessionId: session.id,
      runId: run.id,
      threadId: a.threadId,
      segmentIndex: created.session.segmentIndex,
      messageId: created.messageId,
    };
  }

  /** What `extension.planRun` decided; the first plan wins, a throw counts as null. */
  async function planOf(
    space: SpaceRef,
    input: { session: Session; agent: Agent; origin: Origin },
  ): Promise<ExtensionRunPlan | null> {
    for (const ext of r.extensions.all()) {
      if (!ext.planRun) continue;
      try {
        const plan = await ext.planRun(space, input);
        if (plan) return plan;
      } catch (err) {
        log.error(
          { extension: ext.name, err: redactor.redactError(err) },
          "an extension could not plan a run",
        );
      }
    }
    return null;
  }

  /**
   * Starts every queued run a slot is free for (design 8.2), then tells each run still queued how
   * many start before it, when that number changed.
   */
  function pump(): void {
    for (;;) {
      if (queues.first.length > 0) {
        const slot = slots.take("first");
        if (slot === null) break;
        launch(queues.first.shift()!, slot);
        continue;
      }
      if (queues.background.length > 0) {
        const slot = slots.take("background");
        if (slot === null) break;
        launch(queues.background.shift()!, slot);
        continue;
      }
      break;
    }
    const waiting = [...queues.first, ...queues.background];
    waiting.forEach((a, ahead) => {
      if (a.ahead === ahead || a.ending) return;
      a.ahead = ahead;
      a.log.append({ type: "run.queue", ahead });
    });
  }

  /** Runs `a` in `slot` (null: a helper, which holds none) and frees the slot at its end. */
  function launch(a: Active, slot: number | null): void {
    a.started = true;
    a.ahead = null;
    if (slot !== null) {
      a.slot = slot;
      const info: SlotInfo = {
        space: a.space,
        runId: a.run.id,
        sessionId: a.session.id,
        threadId: a.threadId,
        slot,
      };
      for (const fn of [...slotListeners]) {
        try {
          fn(info);
        } catch (err) {
          log.error({ runId: a.run.id, err: redactor.redactError(err) }, "a slot listener failed");
        }
      }
    }
    tasks.spawn(
      async () => {
        try {
          await execute(a);
        } catch (err) {
          log.error({ runId: a.run.id, err: redactor.redactError(err) }, "run failed");
          end(a, { state: "failed", endReason: "error", error: redactor.redactError(err) });
        } finally {
          try {
            await finalize(a);
          } finally {
            if (slot !== null) {
              slots.free(slot);
              pump();
            }
          }
        }
      },
      (err) => log.error({ runId: a.run.id, err: redactor.redactError(err) }, "run crashed"),
    );
  }

  /**
   * The run's own variables (design 8.4): its slot and port base, then each provider's result in
   * the order they were added. A provider that throws is logged and adds nothing. A helper takes
   * exactly its caller's, and no provider is called for it.
   */
  async function extraEnvOf(a: Active): Promise<Record<string, string> | null> {
    if (a.helper) {
      const parent = active.get(a.internal.parent!.runId);
      return parent?.extraEnv ? { ...parent.extraEnv } : null;
    }
    const slot = a.slot!;
    const extra: Record<string, string> = {
      POLVO_RUN_SLOT: String(slot),
      POLVO_PORT_BASE: String(portBaseOf(slot)),
    };
    for (const fn of [...envProviders]) {
      try {
        Object.assign(
          extra,
          await fn({ space: a.space, runId: a.run.id, sessionId: a.session.id, slot, log: a.log }),
        );
      } catch (err) {
        log.error(
          { runId: a.run.id, err: redactor.redactError(err) },
          "an env provider failed; the run starts without its variables",
        );
      }
    }
    return extra;
  }

  /** The extensions' `guide` texts for this run, in order; empty ones and throws add nothing. */
  async function guidesOf(scope: RunScope): Promise<string[]> {
    const out: string[] = [];
    for (const ext of r.extensions.all()) {
      if (!ext.guide) continue;
      try {
        const text = await ext.guide(scope);
        if (text && text.trim()) out.push(text);
      } catch (err) {
        log.error(
          { runId: scope.runId, extension: ext.name, err: redactor.redactError(err) },
          "an extension's guide failed",
        );
      }
    }
    return out;
  }

  // --- ending -------------------------------------------------------------------------------

  /** First caller wins. Stops the child; `finalize` does the rest. */
  function end(a: Active, e: RunEnd): void {
    if (a.ending) return;
    a.ending = e;
    a.abort.abort();
    a.watchdog?.stop();
    if (a.handle) void a.handle.cancel(config.limits.killGraceMs).catch(() => undefined);
    if (!a.started) {
      // Still waiting for a slot: it never gets a harness.
      const list = queues[a.queueClass];
      const i = list.indexOf(a);
      if (i >= 0) list.splice(i, 1);
      a.started = true;
      a.ahead = null;
      tasks.spawn(
        () => finalize(a),
        (err) => log.error({ runId: a.run.id, err: redactor.redactError(err) }, "run crashed"),
      );
      // The runs behind it moved up.
      pump();
    }
  }

  // --- executing ----------------------------------------------------------------------------

  const untrustedHome = (runId: string) => untrustedHomeOf(config.dataDir, runId);

  /**
   * An untrusted run's HOME, emptied as the run user (`removeDirectory`: never a recursive delete
   * by the host, review N1), then its folder, the host's alone, with `rmdir`.
   */
  async function removeUntrustedHome(runId: string, runAs: SpaceRuntime["runAs"]): Promise<void> {
    const home = untrustedHome(runId);
    await workspaces.removeDirectory({ path: home, runAs });
    await rmdir(path.dirname(home)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
  }

  // R-02: <runId>/ carries the space's group too, else the pool user cannot reach its HOME. One
  // an earlier attempt left goes as the run user first.
  const freshHome = (rt: SpaceRuntime, runId: string): Promise<string> =>
    freshUntrustedHome(config.dataDir, runId, rt.gid, {
      ...defaultHomeOps(),
      rm: () => removeUntrustedHome(runId, rt.runAs),
    });

  /** `removeRunDir`'s removal as the run user; what stays is logged. */
  const runDirOps = (runId: string) => ({
    removeDirectory: (o: { path: string; runAs: SpaceRuntime["runAs"] }) =>
      workspaces.removeDirectory(o),
    left: (name: string, code: string) =>
      log.warn({ runId, name, code }, "a run folder entry could not be removed"),
  });

  async function buildRequest(
    a: Pick<Active, "space" | "rt" | "session" | "agent">,
    x: {
      runId: string;
      harness: Harness;
      workdir: Workdir;
      prompt: string;
      attachments: { path: string; mime: string }[];
      model: string | null;
      capMicrousd: number;
      mcp: RunRequest["mcp"];
      token: string;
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
       * Called once the run is a computer run, before its instructions are written: the scope
       * learns its grants, and the extensions' guides are asked again for it.
       */
      onComputer?: (computer: RunComputer) => Promise<string[]>;
    },
  ): Promise<{
    req: RunRequest;
    closeNetwork: () => void;
    autonomy: AutonomyDecision;
    /** Set when the run may not start (review N1): why, for the chat. Its network is closed. */
    refused: string | null;
    /** Why the run is not a computer run though it works without asking; null otherwise. */
    computerReason: string | null;
  }> {
    const { space, rt } = a;
    const untrusted = x.untrusted ?? null;
    // S-03: an untrusted run (users mode) gets a HOME of its own, empty, removed at its end: no
    // tool cache, login or history of the space's other runs. In development the CLI's login
    // lives in the real HOME, so isolation rests on the profile alone (§6.4).
    const home =
      untrusted && config.isolation === "users"
        ? await freshHome(rt, x.runId)
        : await spaces.ensureHome(rt);
    const runDir = spaces.paths(rt).runDir(x.runId);
    // S-03: the harness group may enter the run folder but not list it; the files in it are the
    // run user's alone (the harness writes them 0600).
    await mkdir(runDir, { recursive: true, mode: 0o710 });
    await chmod(runDir, 0o710);
    if (rt.gid !== null)
      await chown(runDir, process.getuid?.() ?? 0, rt.gid).catch(() => undefined);
    // Users isolation: a TMPDIR of the run's own, never the /tmp every space and polvo share.
    const tmpdir =
      config.isolation === "users" && rt.runAs ? await makeRunTmp(runDir, rt.runAs) : null;
    // What a harness keeps across runs (a chat store): never for an untrusted run. A folder that
    // cannot be made leaves the field out; the harness then keeps no state, or its old place.
    const stateDir = untrusted
      ? null
      : await ensureHarnessState(spaces.paths(rt).harnessState, rt.gid).catch((err: unknown) => {
          log.warn(
            { runId: x.runId, err: redactor.redactError(err) },
            "the space's harness state folder could not be made",
          );
          return null;
        });

    // Extra folders (the session's checkouts of the agent's other workspaces): only for a harness
    // that can be given them, never for an untrusted run.
    const extras = !untrusted && x.harness.capabilities.extraDirs === true ? x.workdir.extras : [];
    // Untrusted: network off whatever the workspace says (§6.1.4). One process reaches every
    // folder it is given, so the network is on only when each of them allows it. A computer run
    // has it on whatever the folders say (design 3.6); decided below.
    const folderNetwork: "on" | "off" = untrusted
      ? "off"
      : extras.some((e) => e.workspace.network !== "on")
        ? "off"
        : x.workdir.workspace
          ? x.workdir.workspace.network === "on"
            ? "on"
            : "off"
          : config.scratchNetwork
            ? "on"
            : "off";
    // S-01: the harness's credential stays host-side when it can be proxied; the child gets a
    // per-run token for the local model proxy instead, revoked with the run's network.
    let modelProxy: RunRequest["modelProxy"] = null;
    let closeModel = () => {};
    const mp = r.modelProxy;
    if (mp?.available() && x.harness.withUpstreamAuth) {
      // The harness lends its credential to the grant: only the per-run token comes back.
      const token = await x.harness
        .withUpstreamAuth((upstream) => mp.grant(upstream, x.runId))
        .catch((err: unknown) => {
          log.warn({ runId: x.runId, err: redactor.redactError(err) }, "no upstream credential");
          return null;
        });
      if (token) {
        modelProxy = { url: mp.url(), token };
        closeModel = () => mp.revoke(token);
      }
    }
    // Untrusted: nothing carried in (no skills, memory or earlier conversation) and no app tools.
    const skills = untrusted ? [] : await inSpace(space, (db) => listAgentSkills(db, a.agent.id));
    const mcp = untrusted ? null : x.mcp;
    const memoryDir = untrusted ? null : x.workdir.memoryDir;
    const conversationId =
      !untrusted && x.harness.capabilities.resume ? a.session.conversationId : null;
    // A fresh harness conversation in a session with earlier turns: they come along as a record.
    // (A summary ask resumes the conversation, so it never gets here with a null id.)
    const record =
      !untrusted && conversationId === null
        ? await conversationRecord(space, a.session.id, x.runId)
        : null;
    const prompt =
      x.attachments.length > 0
        ? `${x.prompt}\n\n${attachmentPromptLine(x.attachments.map((f) => f.path))}`
        : x.prompt;
    // The instructions, the network and the env are filled in once the gate and the computer
    // decision are known: neither reads them.
    const req: RunRequest = {
      runId: x.runId,
      prompt,
      attachments: x.attachments,
      workdir: x.workdir.path,
      home,
      memoryDir,
      ...(extras.length > 0 ? { extraDirs: extras.map((e) => e.path) } : {}),
      runDir,
      ...(stateDir ? { stateDir } : {}),
      conversationId,
      model: x.model,
      instructions: "",
      skills: skills.map((s) => ({
        name: s.name,
        description: s.description,
        body: s.body,
        ...(Array.isArray(s.files) && s.files.length > 0
          ? { files: s.files as { path: string; content: string }[] }
          : {}),
      })),
      mcp,
      permission: untrusted ? untrusted.mode : "edit",
      ...(untrusted ? { profile: "untrusted" as const } : {}),
      ...(modelProxy ? { modelProxy } : {}),
      network: false,
      env: {},
      limits: {
        ...(x.limits ?? config.limits),
        maxCostMicrousd: harnessCostCap(x.billing ?? { mode: "metered" }, x.capMicrousd),
      },
      priorCostMicrousd: x.priorCostMicrousd,
      runAs: rt.runAs,
    };
    // W12: prlimit caps on every run with a run user (design 9.1), autonomous or not.
    const processLimits = processLimitsFor(config, rt.runAs);
    if (processLimits) req.processLimits = processLimits;
    // Work without asking (design 9.3): the engine's gate, never the plugin's. Fails closed, and
    // never without the model proxy's grant or the limits. The setting is read now, not from the
    // row loaded when the run was queued: turning it off reaches every run that has not started
    // yet, and the fresh-chat retry. A run already working keeps it until it ends.
    const agentSetting = x.summary
      ? false
      : await inSpace(space, (db) => getAgent(db, a.agent.id)).then(
          (row) => row?.autonomy === true && !row.deletedAt,
          (err: unknown) => {
            log.warn(
              { runId: x.runId, err: redactor.redactError(err) },
              "could not read the agent's work-without-asking setting; it asks as usual",
            );
            return false;
          },
        );
    const gate = await decideRunAutonomy({
      config,
      selfTest: deps.isolation,
      agentSetting,
      harness: x.harness,
      engineUid: process.getuid?.() ?? null,
      req,
    });
    // Review N1: checked against the space's other runs and recorded in one synchronous call, with
    // no await between the check and the record, so two runs starting together cannot both pass.
    // Released in `finalize`, or by `askSession`, once the process has ended. N2: the run entered
    // the guard before its folders were made, so what earlier runs left is already swept or known
    // unswept. A computer run is an autonomous run here (G5): it is decided from this claim's
    // answer, never around it.
    const claimed = envGuard.claim(space.id, x.runId, req, gate);
    if (!claimed.ok) {
      closeModel();
      return {
        req,
        closeNetwork: () => {},
        autonomy: gate,
        refused: refusedMessage(claimed.why, x.harness.name),
        computerReason: null,
      };
    }
    const autonomy = claimed.autonomy;
    if (autonomy.on) req.autonomy = true;

    let closeNetwork = closeModel;
    try {
      // The agent's computer (design 2): on top of the gate's yes, never in its place.
      const decided = decideComputer({
        computerOn: config.computerOn === true,
        isolation: config.isolation,
        profile: req.profile ?? "standard",
        summary: x.summary === true,
        autonomyOn: autonomy.on,
        selfTestPassed:
          config.computerOn === true && computerSelfTestPassed(config, deps.isolation).passed,
        origin: x.computerOrigin ?? null,
      });
      let computer = decided.computer;
      let computerReason = decided.reason;
      // Its network goes through the egress proxy; without one there is no computer.
      if (computer && !deps.egress) {
        computer = null;
        computerReason = "No computer for this run: the egress proxy is not running.";
      }
      let tools = mcp?.tools ?? [];
      let guides = untrusted ? [] : (x.guides ?? []);
      if (computer) {
        req.computer = computer;
        // Design 7: the proposal and GitHub chat tools are not offered; git and gh do that work.
        tools = computerToolNames(computer, tools);
        if (mcp) req.mcp = { ...mcp, tools };
        if (x.onComputer) guides = await x.onComputer(computer);
        if (!x.sharedWorkdir) await configureRemotes(x.runId, x.workdir, extras);
      }
      const network: "on" | "off" = computer ? "on" : folderNetwork;

      let proxyUrl: string | undefined;
      if (deps.egress && config.isolation !== "none") {
        const egress = deps.egress;
        egress.grant(
          x.token,
          egressPolicy({
            runId: x.runId,
            network,
            // Through the model proxy, a network-off run needs no model host: a key of the
            // agent's own then has no route out.
            modelHosts: modelProxy && network === "off" ? [] : x.harness.modelHosts,
            extraAllow: config.egressAllow,
          }),
        );
        proxyUrl = egress.proxyUrl(x.token);
        closeNetwork = () => {
          egress.revoke(x.token);
          closeModel();
        };
      }

      // The broker's token (design 4.2): only with the `credential` grant, in a 0600 file of the
      // run user's in the run folder. The env names the file, never a GitHub token.
      let broker: { url: string; tokenFile: string } | null = null;
      if (computer?.credential && r.broker) {
        const lent = await issueBrokerToken({
          a,
          runId: x.runId,
          runDir,
          workdir: x.workdir,
          extras,
          computer,
        });
        if (lent) {
          broker = lent.env;
          const before = closeNetwork;
          closeNetwork = () => {
            lent.close();
            before();
          };
        }
      }

      req.network = network === "on";
      req.env = buildHarnessEnv({
        home,
        ...(tmpdir ? { tmpdir } : {}),
        ...(config.harnessPath ? { path: config.harnessPath } : {}),
        ...(config.harnessUser ? { user: config.harnessUser } : {}),
        ...(proxyUrl ? { proxyUrl } : {}),
        ...(computer
          ? { computer: { gitUser: await gitUserOf(space, a.agent), broker } }
          : {}),
        ...(x.extraEnv ? { extra: x.extraEnv } : {}),
      });
      req.instructions =
        (untrusted
          ? untrustedInstructions({
              agent: a.agent,
              ownerName: rt.owner.name,
              timezone: space.timezone,
              now: now(),
              mode: untrusted.mode,
              hiddenLine: strippedNotice(untrusted.stripped),
            })
          : null) ??
        [
          runInstructions({
            agent: a.agent,
            ownerName: rt.owner.name,
            session: a.session,
            workspace: x.workdir.workspace,
            workdir: x.workdir.path,
            extras: extras.map((e) => ({ name: e.workspace.name, path: e.path, branch: e.branch })),
            timezone: space.timezone,
            now: now(),
            hasTools: mcp !== null,
            memoryDir,
            tools,
            carrySummary: conversationId === null,
            record,
            ...(computer ? { computer: true } : {}),
          }),
          ...guides,
        ].join("\n\n");
      return { req, closeNetwork, autonomy, refused: null, computerReason };
    } catch (err) {
      closeNetwork();
      throw err;
    }
  }

  /** The broker's endpoint, on the tool proxy's listener (design 4.2). */
  const brokerUrl = (): string => new URL(proxy.url()).origin;

  /** The run's broker token (design 4.2), for its folders' GitHub repositories. */
  async function issueBrokerToken(o: {
    a: Pick<Active, "space" | "rt" | "agent">;
    runId: string;
    runDir: string;
    workdir: Workdir;
    extras: Workdir["extras"];
    computer: RunComputer;
  }): Promise<{ env: { url: string; tokenFile: string }; close: () => void } | null> {
    const { a, runId, runDir, workdir, extras, computer } = o;
    const broker = r.broker;
    if (!broker) return null;
    const slot = await inSpace(a.space, (db) =>
      getCredentialBySlot(db, GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT),
    ).then(
      (c) => c?.id ?? null,
      () => null,
    );
    return lendBrokerToken({
      broker,
      grant: {
        space: a.space,
        runId,
        agentId: a.agent.id,
        computer,
        untrusted: false,
        repos: brokerReposOf([workdir.workspace, ...extras.map((e) => e.workspace)], slot),
        // gh names no repository (the shim asks for the host only): the space's GitHub token.
        defaultCredentialId: slot,
      },
      runDir,
      runAs: a.rt.runAs,
      url: brokerUrl(),
    });
  }

  /**
   * Commits as the bot account when one is connected (design 3.4), else as the agent. The email
   * of the agent's fallback is in a reserved domain, so it never reaches anyone.
   */
  async function gitUserOf(
    space: SpaceRef,
    agent: Pick<Agent, "name" | "slug">,
  ): Promise<{ name: string; email: string }> {
    const id = await inSpace(space, (db) => getGhIdentity(db)).catch(() => null);
    if (id?.login && id.userId)
      return { name: id.login, email: `${id.userId}+${id.login}@users.noreply.github.com` };
    return { name: agent.name, email: `${agent.slug}@agents.polvo.invalid` };
  }

  /**
   * Points each checkout's `origin` at its folder's real remote, as the run user (design 3.4). A
   * folder with no remote is left alone; one that cannot be set is logged, and the run goes on
   * without a working push there.
   */
  async function configureRemotes(
    runId: string,
    workdir: Workdir,
    extras: Workdir["extras"],
  ): Promise<void> {
    const folders: { checkout: CheckoutRef | null; remoteUrl: string | null }[] = [
      { checkout: workdir.checkout, remoteUrl: workdir.workspace?.remoteUrl ?? null },
      ...extras.map((e) => ({ checkout: e.checkout, remoteUrl: e.workspace.remoteUrl })),
    ];
    for (const f of folders) {
      if (!f.checkout || !f.remoteUrl) continue;
      // An ssh remote on GitHub becomes https: only https leaves a computer run.
      const gh = parseGithubRemote(f.remoteUrl);
      const remoteUrl = gh ? `https://github.com/${gh.owner}/${gh.repo}.git` : f.remoteUrl;
      try {
        await workspaces.configureRemote(f.checkout, { remoteUrl });
      } catch (err) {
        log.warn(
          { runId, err: redactor.redactError(err) },
          "could not point a computer run's checkout at its remote",
        );
      }
    }
  }

  /** The run's computer grants, from its built request: kept on the run and for its children. */
  function noteComputer(a: Active, req: RunRequest): void {
    a.computer = req.computer?.box ? { ...req.computer } : null;
    if (a.scope) a.scope.computer = a.computer;
    if (a.computer) computerRuns.remember(a.run.id, a.computer);
    else computerRuns.forget(a.run.id);
  }

  /** The chat's line for the gate's answer: on, or why not; null when the agent did not ask. */
  const autonomyNotice = (d: AutonomyDecision): string | null =>
    d.on
      ? "Working without asking. It stays inside this space's files and its folders' network setting, and polvo's approvals and spending limits still apply. Its deny list now stops only its file tools, not shell commands."
      : d.reason
        ? `Asks as usual: ${d.reason}`
        : null;

  /** " Also reaches api and web.", or nothing without extra folders. */
  const alsoIn = (w: Workdir): string =>
    w.extras.length > 0 ? ` Also reaches ${w.extras.map((x) => x.workspace.name).join(", ")}.` : "";

  async function execute(a: Active): Promise<void> {
    const { space, rt, run } = a;
    if (a.ending) return;
    const harness = deps.registry(space.id).harness(run.harness);
    if (!harness)
      return end(a, {
        state: "failed",
        endReason: "error",
        error: `The harness "${run.harness}" is not enabled in this space.`,
      });
    a.harness = harness;
    a.billing = billingOf(harness);
    a.limits = runLimitsFor(config.limits, a.billing);

    // Design 9.2 (W12): no run starts on a nearly full disk. Before the checkout is made.
    const diskLow = await disk.check();
    if (diskLow) return end(a, { state: "failed", endReason: "error", error: diskLow });

    const parent = a.internal.parent;
    const plan = await budget.planRun(space, {
      agentId: a.agent.id,
      billing: a.billing.mode,
      ...(a.internal.parentRemainingMicrousd !== undefined
        ? { parentRemainingMicrousd: a.internal.parentRemainingMicrousd }
        : parent
          ? { parentRemainingMicrousd: parent.meter.state().remainingMicrousd }
          : {}),
    });
    if (!plan.ok)
      return end(a, {
        state: "capped",
        endReason: "budget",
        error: describeRefusal(plan, space.timezone),
      });

    const untrusted = a.internal.untrusted?.pinned ?? null;
    if (untrusted && harness.capabilities.untrusted !== true)
      return end(a, {
        state: "failed",
        endReason: "error",
        error: "This harness cannot run on unvetted content safely.",
      });
    // Review N2: counted in its space from before its folders are made, as the space's run user,
    // so a sweep for an earlier run never stops them. Released in `finalize`.
    await envGuard.enter(space.id, run.id, rt.runAs);
    if (a.ending) return;
    try {
      if (untrusted) {
        // The pinned folder `start` made: no memory link, no workdir reuse (§6.1.3).
        const workspace = await inSpace(space, (db) => getWorkspace(db, a.session.workspaceId!));
        a.workdir = {
          path: untrusted.checkoutPath,
          checkout: checkoutRefOf(spaces, rt, a.session),
          workspace,
          session: a.session,
          memoryDir: null,
          created: true,
          extras: [],
          skipped: [],
        };
      } else {
        // Extra folders only for a harness that can be given them (Claude `--add-dir`).
        a.workdir = await workdirs.ensure(space, rt, a.session, a.agent, {
          extras: harness.capabilities.extraDirs === true,
        });
      }
      a.session = a.workdir.session;
    } catch (err) {
      return end(a, { state: "failed", endReason: "error", error: redactor.redactError(err) });
    }
    if (a.ending) return;
    const workdir = a.workdir;
    const shared = !!(parent && a.internal.shareParentWorkdir);
    if (!shared) {
      a.mainLease = await workspaces.acquireRun(workdir.path);
      a.lease = a.mainLease;
    }
    // Every extra checkout is held like the default: commit and discard on it wait for the run.
    for (const x of workdir.extras) {
      const release = await workspaces.acquireRun(x.path);
      const previous = a.lease;
      a.lease = () => {
        release();
        previous?.();
      };
    }
    if (a.ending) return;
    await redactor.refreshDotenv(workdir.path).catch(() => undefined);
    for (const x of workdir.extras)
      await redactor.refreshDotenv(x.path).catch(() => undefined);
    for (const message of workdir.skipped) a.log.append({ type: "notice", code: "workspace", message });

    a.models = await harness.models().catch(() => []);
    a.contextLimit = a.models.find((m) => m.id === run.model)?.contextWindowTokens ?? null;
    a.estimator = estimatorOf(a, run.model);
    a.meter = createRunMeter({
      capMicrousd: plan.capMicrousd,
      onCap: (_s, e) =>
        end(a, {
          state: e.state,
          endReason: e.endReason,
          error: `This run reached its budget of ${formatMicrousd(plan.capMicrousd)}.`,
        }),
      onWarn: (s) =>
        a.log.append({
          type: "notice",
          code: "budget_warning",
          message: `This run has used ${formatMicrousd(s.spentMicrousd)} of its ${formatMicrousd(s.capMicrousd)} budget.`,
        }),
    });
    a.watchdog = createRunWatchdog(
      { timeoutMs: a.limits.timeoutMs, idleTimeoutMs: a.limits.idleTimeoutMs },
      (reason) =>
        end(a, {
          state: "timed_out",
          endReason: reason,
          error:
            reason === "idle"
              ? "The run was stopped because nothing happened for too long."
              : "The run was stopped because it took too long.",
        }),
    );
    const watchdog = a.watchdog;

    const grants = run.grants as Grants;
    const scope: RunScope = {
      space,
      rt,
      runId: run.id,
      sessionId: a.session.id,
      threadId: a.threadId,
      agentId: a.agent.id,
      agentName: a.agent.name,
      rootRunId: run.rootRunId ?? run.id,
      parentRunId: run.parentRunId,
      ...callerAgentIdsOf(run.parentRunId, a.internal.parent),
      depth: run.depth,
      origin: a.origin,
      grants: a.internal.grants ?? a.planGrants ?? grants,
      workdir: workdir.path,
      checkoutPath: workdir.checkout ? workdir.path : null,
      workspaceId: a.session.workspaceId,
      harnessId: harness.id,
      holdMs: config.holdMs ?? harness.capabilities.toolCallHoldMs,
      // The harness says; one that does not is inferred from the configuration.
      permissionTool:
        harness.capabilities.permissionPrompt ?? config.permissionHarnesses.includes(harness.id),
      ...(untrusted ? { untrusted: true } : {}),
      log: a.log,
      meter: a.meter,
      watchdog: { pause: () => watchdog.pause(), resume: () => watchdog.resume() },
      signal: a.abort.signal,
    };
    const issued = scopes.issue(scope);
    a.scope = scope;
    a.revoke = () => issued.revoke();

    const toolNames =
      harness.capabilities.tools && !untrusted
        ? (await proxy.toolNames(scope)).filter((n) => n !== PERMISSION_TOOL)
        : [];
    const prior = await inSpace(space, (db) => listSessionRuns(db, a.session.id));
    const extraEnv = await extraEnvOf(a);
    // A helper whose caller ended meanwhile has no environment to take (design 8.2).
    if (extraEnv === null) return end(a, { state: "cancelled", endReason: "parent" });
    a.extraEnv = extraEnv;
    if (a.ending) return;
    const guides = untrusted ? [] : await guidesOf(scope);
    // The agent's computer (design 2): who started the run, asked only with the switch on.
    const computerOrigin =
      config.computerOn === true && !untrusted ? await computerOriginOf(a) : null;
    const requestOf = () => {
      // Each attempt is decided again; until then the scope is a standard run's.
      scope.computer = null;
      return buildRequest(a, {
        extraEnv,
        guides,
        computerOrigin,
        sharedWorkdir: shared,
        onComputer: (computer) => {
          scope.computer = computer;
          return guidesOf(scope);
        },
        runId: run.id,
        harness,
        workdir,
        prompt: a.prompt,
        attachments: a.internal.attachments ?? [],
        model: run.model,
        capMicrousd: plan.capMicrousd,
        limits: a.limits,
        billing: a.billing,
        mcp:
          harness.capabilities.tools && !untrusted
            ? { name: "polvo", url: proxy.url(), token: issued.token, tools: toolNames }
            : null,
        untrusted,
        token: issued.token,
        priorCostMicrousd: priorCostOf(prior.filter((p) => p.id !== run.id)),
      });
    };
    a.chat = { runs: prior.filter((p) => p.id !== run.id).length };
    // Resume is off (a restart or a CLI update in between): this run starts fresh and carries
    // the record, and its own chat is not reported. The stored chat ends before these turns, so
    // it is forgotten; resuming it later would skip them, instructions and record both.
    if (!untrusted && !harness.capabilities.resume && a.session.conversationId !== null)
      await forgetConversation(a);
    const built = await requestOf();
    let { req, closeNetwork, autonomy, computerReason } = built;
    a.runDir = req.runDir;
    // Review N1: never started next to a run working without asking; its harness never ran.
    if (built.refused) return end(a, { state: "failed", endReason: "error", error: built.refused });
    // Before the harness starts: an autonomous run is never served the `permission` tool.
    scope.autonomous = autonomy.on;
    noteComputer(a, req);
    a.env = req.env;
    a.network = req.network ? "on" : "off";
    const revokeScope = a.revoke;
    a.revoke = () => {
      revokeScope();
      closeNetwork();
    };
    a.estimator.seed(req.prompt);
    a.estimator.seed(req.instructions);
    for (const s of req.skills) a.estimator.seed(s.body);
    if (a.ending) return;

    await inSpace(space, (db) => markRunRunning(db, run.id));
    a.log.append({ type: "run.status", status: "running" });
    // Said on every run the agent asked it for: on, or why not. A computer run says what it has.
    const said = a.computer ? COMPUTER_NOTICE : autonomyNotice(autonomy);
    if (said) a.log.append({ type: "notice", code: "autonomy", message: said });
    if (computerReason) a.log.append({ type: "notice", code: "autonomy", message: computerReason });
    if (a.firstOfSession)
      a.log.append({
        type: "notice",
        code: "workspace",
        message:
          workdir.workspace && a.session.branch
            ? `Working in ${workdir.workspace.name} on branch ${a.session.branch}.${alsoIn(workdir)}`
            : `Working in a scratch folder, with no workspace.${alsoIn(workdir)}`,
      });
    a.checkpoint = setInterval(() => {
      checkpoint(a).catch((err: unknown) =>
        log.error({ runId: run.id, err: redactor.redactError(err) }, "cost checkpoint failed"),
      );
    }, config.checkpointEveryMs);
    a.checkpoint.unref();

    a.resumed = req.conversationId !== null;
    let played = await play(a, harness, req);
    if (freshRetryAllowed(a)) {
      // The chat could not be continued and nothing was said or done yet: once, a fresh
      // conversation that carries the record of the turns (A1's path) instead.
      log.warn(
        {
          runId: run.id,
          harness: harness.id,
          err:
            "thrown" in played
              ? redactor.redactError(played.thrown)
              : redactor.redact(a.heldFatal ?? a.resultText ?? ""),
        },
        "a resumed run failed before any output; starting a fresh conversation",
      );
      a.heldFatal = null;
      a.log.append({
        type: "notice",
        code: "harness_note",
        message: `${harness.name} could not continue the earlier chat; started a fresh one with the conversation so far.`,
      });
      // The stored chat is kept until the fresh attempt said or did something: if that fails too,
      // the cause was likely not the chat (network, sign-in, a crash at start), and it may still
      // work. Only this attempt starts without it.
      const earlier = a.session.conversationId;
      a.session = { ...a.session, conversationId: null };
      a.holdConversation = true;
      closeNetwork();
      const first = autonomy;
      const again = await requestOf();
      // Review N1: the retry is claimed again; refused, it does not start, and the stored chat stays.
      if (again.refused) {
        a.holdConversation = false;
        a.session = { ...a.session, conversationId: earlier };
        return end(a, { state: "failed", endReason: "error", error: again.refused });
      }
      const wasComputer = a.computer !== null;
      ({ req, closeNetwork, autonomy, computerReason } = again);
      scope.autonomous = autonomy.on;
      noteComputer(a, req);
      if (wasComputer !== (a.computer !== null))
        a.log.append({
          type: "notice",
          code: "autonomy",
          message: a.computer ? COMPUTER_NOTICE : (computerReason ?? "This attempt asks as usual."),
        });
      // The retry is gated again, with the setting as it is now: when the answer changed, the chat
      // says what this attempt does.
      if (autonomy.on !== first.on || autonomy.reason !== first.reason)
        a.log.append({
          type: "notice",
          code: "autonomy",
          message:
            autonomyNotice(autonomy) ??
            "Asks as usual: work without asking was turned off for this agent.",
        });
      a.env = req.env;
      // The run costs both attempts: a harness that reports totals restarts them.
      a.estimator = afterAttempt(a.estimator.snapshot(), estimatorOf(a, run.model));
      a.estimator.seed(req.prompt);
      a.estimator.seed(req.instructions);
      for (const s of req.skills) a.estimator.seed(s.body);
      a.resultOk = null;
      a.resultText = null;
      a.fatal = null;
      a.handle = null;
      a.resumed = false;
      const ended = a.ending;
      if (!ended) played = await play(a, harness, req);
      a.holdConversation = false;
      if (!a.log.hasOutput && a.resultOk !== true)
        a.session = { ...a.session, conversationId: earlier };
      // The fresh chat went on; without an id of its own, the stored one ends before it.
      else if (a.session.conversationId === null) await forgetConversation(a);
      else await storeConversation(a, a.session.conversationId);
      if (ended) return;
    }
    if ("thrown" in played) throw played.thrown;
    if (a.heldFatal !== null) a.log.append({ type: "error", message: a.heldFatal });
    const exit = played.exit;
    if (a.ending) return;
    if (a.resultOk === true) return end(a, { state: "succeeded", endReason: null });
    if (a.resultOk === false)
      return end(a, {
        state: "failed",
        endReason: "error",
        error: clip(a.resultText || "The harness reported a failure.", 1000),
      });
    const tail = exit.stderrTail.trim().split("\n").slice(-3).join(" ");
    end(a, {
      state: "failed",
      endReason: "error",
      error: clip(
        a.fatal ??
          `The harness ended without a result (exit ${exit.code ?? exit.signal ?? "unknown"}).${tail ? ` ${tail}` : ""}`,
        1000,
      ),
    });
  }

  /** Starts or resumes the harness on `req` and feeds its events to `onEvent` until it exits. */
  async function play(
    a: Active,
    harness: Harness,
    req: RunRequest,
  ): Promise<{ exit: Awaited<RunHandle["exit"]> } | { thrown: unknown }> {
    let handle: RunHandle;
    try {
      handle = req.conversationId ? await harness.resume(req) : await harness.start(req);
    } catch (err) {
      return { thrown: err };
    }
    a.handle = handle;
    // Recorded so that recovery can stop this process group if the host dies before it does.
    if (handle.pid !== undefined) {
      const proc = { pid: handle.pid, command: handle.command ?? null };
      await inSpace(a.space, (db) => setRunProcess(db, a.run.id, proc)).catch((err: unknown) =>
        log.warn(
          { runId: a.run.id, err: redactor.redactError(err) },
          "could not record the harness pid",
        ),
      );
    }
    if (a.ending) void handle.cancel(config.limits.killGraceMs).catch(() => undefined);

    for await (const raw of handle.events) {
      const parsed = harnessEventSchema.safeParse(raw);
      if (!parsed.success) {
        log.warn({ runId: a.run.id, harness: harness.id }, "dropped a malformed harness event");
        continue;
      }
      a.watchdog?.touch();
      onEvent(a, parsed.data);
    }
    return { exit: await handle.exit };
  }

  /**
   * A resumed run that failed before it said or did anything may start over once as a fresh
   * conversation. Never after a reply or a tool call (it could repeat them), never once the run's
   * end is decided (the owner's stop, the budget, a cap, a timeout), never for an untrusted run,
   * never after the harness refused the run (`retry: false`: a fresh attempt is refused too).
   */
  function freshRetryAllowed(a: Active): boolean {
    return (
      a.resumed &&
      !a.ending &&
      !a.refused &&
      a.resultOk !== true &&
      !a.log.hasOutput &&
      a.profile !== "untrusted" &&
      !a.internal.untrusted
    );
  }

  /** The session forgets its harness conversation: its next run starts fresh, with the record. */
  async function forgetConversation(a: Active): Promise<void> {
    await storeConversation(a, null);
  }

  async function storeConversation(a: Active, conversationId: string | null): Promise<void> {
    const sessionId = a.session.id;
    a.session = { ...a.session, conversationId };
    await inSpace(a.space, (db) => updateSession(db, sessionId, { conversationId }));
  }

  /**
   * A harness that cannot report how full a resumed chat is (`contextUsage: false`): the chat is
   * treated as nearly full once the session's runs reach `CHAT_RUNS_BOUND`. The current run counts.
   */
  function chatBoundReached(a: Active): boolean {
    const h = a.harness;
    if (!h || h.capabilities.contextUsage || !h.capabilities.resume) return false;
    if (a.profile === "untrusted" || a.session.conversationId === null) return false;
    return a.chat.runs + 1 >= CHAT_RUNS_BOUND;
  }

  function closeMessage(a: Active): void {
    if (a.openMessage === null) return;
    a.log.append({ type: "text.done", messageId: a.openMessage });
    a.openMessage = null;
  }

  function onEvent(a: Active, ev: HarnessEvent): void {
    a.estimator?.observe(ev);
    // Once the end is decided only cost still matters: the child is being stopped.
    const live = !a.ending;
    switch (ev.kind) {
      case "conversation":
        if (a.session.conversationId !== ev.id) {
          a.session = { ...a.session, conversationId: ev.id };
          if (a.holdConversation) break;
          const sessionId = a.session.id;
          tasks.spawn(
            () => inSpace(a.space, (db) => updateSession(db, sessionId, { conversationId: ev.id })),
            (err) =>
              log.error({ err: redactor.redactError(err) }, "could not store the conversation id"),
          );
        }
        break;
      case "text": {
        if (!live) break;
        if (a.openMessage !== null && a.openMessage !== ev.messageId) closeMessage(a);
        if (ev.delta) {
          if (a.openMessage !== ev.messageId) a.lastText = "";
          a.deltaSeen.add(ev.messageId);
          a.openMessage = ev.messageId;
          a.lastText = clip(a.lastText + ev.text, MAX_SUMMARY);
          a.log.append({ type: "text.delta", messageId: ev.messageId, text: ev.text });
        } else {
          // The whole message. If its deltas were already streamed, this only closes it.
          if (!a.deltaSeen.has(ev.messageId)) {
            a.lastText = clip(ev.text, MAX_SUMMARY);
            a.log.append({ type: "text.delta", messageId: ev.messageId, text: ev.text });
          }
          a.openMessage = ev.messageId;
          closeMessage(a);
        }
        break;
      }
      case "tool":
        // The harness's echo of an app tool call: the proxy already wrote that call (5.3).
        if (!live || ev.origin === "app") break;
        closeMessage(a);
        if (ev.phase === "start")
          a.log.append({
            type: "tool.started",
            toolCallId: ev.callId,
            name: ev.name,
            origin: "harness",
            summary: ev.summary,
            ...(ev.input !== undefined ? { input: ev.input } : {}),
          });
        else
          a.log.append({
            type: "tool.finished",
            toolCallId: ev.callId,
            name: ev.name,
            ok: ev.ok ?? true,
            summary: ev.summary,
          });
        break;
      case "turn":
        a.turns = Math.max(a.turns, ev.n);
        if (live && ev.n > a.limits.maxTurns)
          end(a, {
            state: "capped",
            endReason: "turns",
            error: `This run reached its limit of ${a.limits.maxTurns} turns.`,
          });
        break;
      case "context":
        a.contextTokens = ev.usedTokens;
        if (ev.limitTokens !== null) a.contextLimit = ev.limitTokens;
        break;
      case "compacted":
        if (live)
          a.log.append({
            type: "context.compacted",
            trigger: ev.trigger,
            ...(ev.preTokens !== undefined ? { preTokens: ev.preTokens } : {}),
          });
        break;
      case "result":
        a.resultOk = ev.ok;
        a.resultText = ev.text;
        if (ev.numTurns !== undefined) a.turns = Math.max(a.turns, ev.numTurns);
        break;
      case "error":
        if (ev.fatal) {
          a.fatal = ev.message;
          // A refusal would refuse a fresh attempt too: it is final, and shown as it is.
          if (ev.retry === false) a.refused = true;
          // A resumed run with nothing said yet may start over fresh: its error waits until then.
          if (live && a.resumed && !a.log.hasOutput && !a.refused) a.heldFatal = ev.message;
          else if (live) a.log.append({ type: "error", message: ev.message });
        } else if (live) {
          a.log.append({ type: "notice", code: "harness_note", message: ev.message });
        }
        break;
      case "usage":
      case "cost":
        break;
    }
    if (a.estimator && a.meter) {
      const snap = a.estimator.snapshot();
      a.turns = Math.max(a.turns, snap.turns);
      // A subscription run's own tokens are not billed: only real money reaches its meter.
      a.meter.setOwn(isSubscription(a.billing) ? 0 : snap.costMicrousd, snap.estimated);
    }
    emitUsage(a, false);
  }

  function emitUsage(a: Active, force: boolean): void {
    if (!a.estimator || !a.meter || a.log.ended) return;
    const at = Date.now();
    if (!force && at - a.lastUsageAt < config.usageEveryMs) return;
    const snap = a.estimator.snapshot();
    const state = a.meter.state();
    const body = {
      type: "usage" as const,
      turns: a.turns,
      costMicrousd: state.spentMicrousd,
      estimated: snap.estimated,
      ...(isSubscription(a.billing) ? { apiEquivalentMicrousd: snap.costMicrousd } : {}),
      ...(snap.inputTokens > 0 || snap.outputTokens > 0
        ? { inputTokens: snap.inputTokens, outputTokens: snap.outputTokens }
        : {}),
      ...(a.contextTokens !== null ? { contextTokens: a.contextTokens } : {}),
      ...(a.contextTokens !== null && a.contextLimit ? { contextLimitTokens: a.contextLimit } : {}),
    };
    const key = JSON.stringify(body);
    if (key === a.lastUsageKey) return;
    if (!force && state.spentMicrousd === 0 && a.turns === 0 && a.contextTokens === null) return;
    a.lastUsageKey = key;
    a.lastUsageAt = at;
    a.log.append(body);
  }

  /** Stores the cost so far and rolls what is new up to every ancestor (DEL-5). */
  async function checkpoint(a: Active): Promise<void> {
    if (!a.estimator || !a.meter) return;
    const snap = a.estimator.snapshot();
    const state = a.meter.state();
    const mine = state.ownMicrousd + state.toolMicrousd;
    const delta = mine - a.rolled;
    a.rolled = mine;
    await inSpace(a.space, async (db) => {
      await checkpointRunUsage(db, a.run.id, {
        turns: a.turns,
        costMicrousd: state.ownMicrousd,
        costEstimated: snap.estimated,
        ...(isSubscription(a.billing) ? { apiEquivMicrousd: snap.costMicrousd } : {}),
        inputTokens: snap.inputTokens,
        outputTokens: snap.outputTokens,
      });
      if (delta > 0 && a.run.parentRunId) await addDelegatedCost(db, a.run.id, delta);
    });
    if (delta > 0) {
      let up = a.run.parentRunId;
      while (up) {
        const ancestor = active.get(up);
        if (!ancestor) break;
        ancestor.meter?.addDelegated(delta);
        up = ancestor.run.parentRunId;
      }
    }
  }

  // --- finalize -----------------------------------------------------------------------------

  /**
   * Ends a run once. Whatever goes wrong on the way (the database down, a folder that will not
   * go), the run stops counting for its space: a run left counted would hold off the sweep and
   * keep autonomy off until a restart, with nothing saying why (re-check 3 m1).
   */
  async function finalize(a: Active): Promise<void> {
    if (a.finalizing) return;
    a.finalizing = true;
    try {
      await finalizeRun(a);
    } finally {
      // Its process has ended: the space's other runs no longer wait on it (review N1).
      envGuard.release(a.space.id, a.run.id);
    }
  }

  /** A computer run's commits into the mirror (design 8.2). `name`: an extra folder's. */
  async function adoptAtEnd(
    a: Active,
    ref: CheckoutRef,
    name: string | null,
    workspaceId: string | null,
  ): Promise<void> {
    const adopted = await adoptAtRunEnd(
      workspaces,
      ref,
      (message) =>
        a.log.append({
          type: "notice",
          code: "workspace",
          message: name ? `${name}: ${message}` : message,
        }),
      (err) =>
        log.error(
          { runId: a.run.id, err: redactor.redactError(err) },
          "could not adopt the agent's commits",
        ),
    );
    // A rewritten branch is shown on the Work strip until GitHub has the new tip (design 8.4).
    if (adopted?.rewritten && workspaceId)
      await inSpace(a.space, (db) =>
        upsertSessionWork(db, a.session.id, workspaceId, { rewrittenAt: now() }),
      ).catch((err: unknown) =>
        log.error(
          { runId: a.run.id, err: redactor.redactError(err) },
          "could not record the rewritten branch",
        ),
      );
  }

  async function finalizeRun(a: Active): Promise<void> {
    const { space, run } = a;
    const fail = (what: string) => (err: unknown) =>
      log.error({ runId: run.id, err: redactor.redactError(err) }, what);
    const e: RunEnd = a.ending ?? {
      state: "failed",
      endReason: "error",
      error: "The run ended unexpectedly.",
    };
    a.ending = e;
    a.watchdog?.stop();
    if (a.checkpoint) clearInterval(a.checkpoint);
    a.abort.abort();
    // A tool call past its own `ending()` check cannot start a leased action (a merge) from here
    // on, so nothing moves the copy's files while the fold below runs (orchestration review m1).
    if (a.mainLease && a.workdir) workspaces.revokeLease(a.workdir.path, a.mainLease);

    if (a.scope) {
      const scope = a.scope;
      for (const ext of r.extensions.all()) {
        if (!ext.onRunEnding) continue;
        await raceTimeout(
          ext.onRunEnding(scope, { state: e.state, endReason: e.endReason }),
          config.shutdownWaitMs,
          null,
        ).catch(fail(`extension ${ext.name} failed while a run was ending`));
      }
    }
    if (a.handle) {
      await a.handle.cancel(config.limits.killGraceMs).catch(() => undefined);
      await a.handle.exit.catch(() => undefined);
    }
    // No more tool calls: the token is gone before anything that was waiting is cancelled. The
    // run's network (egress, model proxy, broker) closes with it.
    a.revoke?.();
    r.broker?.revokeRun(run.id);
    proxy.holds.dropRun(run.id);
    await egressLog.flushRun(run.id);
    const cancelled = await approvals.cancelForRuns(space, [run.id]).catch((err: unknown) => {
      fail("could not cancel the run's approvals")(err);
      return [];
    });
    for (const approval of cancelled)
      a.log.append({ type: "approval.resolved", approvalId: approval.id, status: "cancelled" });

    // The checkout: fold what the agent committed, then read what changed (CHAT-25, CHAT-15). A
    // computer run's commits are adopted instead (design 8.2): they may be on GitHub already.
    const files: FinalReport["files"] = [];
    let additions = 0;
    let deletions = 0;
    let changes: SessionChanges | undefined;
    let tipSha: string | undefined;
    const checkout = a.workdir?.checkout ?? null;
    const shared = !!(a.internal.parent && a.internal.shareParentWorkdir);
    if (checkout) {
      if (!shared && commitsAtRunEnd(a.computer) === "adopt")
        await adoptAtEnd(a, checkout, null, a.workdir?.workspace?.id ?? null);
      else if (!shared) {
        try {
          const folded = await workspaces.foldAgentCommits(checkout);
          if (folded.folded)
            a.log.append({
              type: "notice",
              code: "commits_folded",
              message:
                folded.commits === 1
                  ? "The agent made a commit. It was turned back into uncommitted changes for you to review."
                  : `The agent made ${folded.commits} commits. They were turned back into uncommitted changes for you to review.`,
            });
        } catch (err) {
          fail("could not fold the agent's commits")(err);
        }
      }
      try {
        const status = await workspaces.status(checkout);
        for (const f of status.stat.files)
          files.push({
            path: f.path,
            status: f.status === "A" ? "added" : f.status === "D" ? "deleted" : "modified",
            additions: f.ins,
            deletions: f.del,
            hidden: f.hidden,
          });
        additions = status.stat.ins;
        deletions = status.stat.del;
        tipSha = status.tipSha;
        changes = !status.clean
          ? "uncommitted"
          : a.session.changes === "pr_open"
            ? "pr_open"
            : status.appCommits > 0
              ? "committed"
              : "none";
      } catch (err) {
        fail("could not read the checkout's status")(err);
      }
    }
    // The extra folders, under the same lease: fold the agent's commits, record what changed.
    for (const x of a.workdir?.extras ?? []) {
      try {
        if (commitsAtRunEnd(a.computer) === "adopt")
          await adoptAtEnd(a, x.checkout, x.workspace.name, x.workspace.id);
        else await workspaces.foldAgentCommits(x.checkout);
        const st = await workspaces.status(x.checkout);
        const row = await inSpace(space, (db) =>
          getSessionWorkspace(db, a.session.id, x.workspace.id),
        );
        await inSpace(space, (db) =>
          updateSessionWorkspace(db, a.session.id, x.workspace.id, {
            tipSha: st.tipSha,
            changes: !st.clean
              ? "uncommitted"
              : row?.changes === "pr_open"
                ? "pr_open"
                : st.appCommits > 0
                  ? "committed"
                  : "none",
          }),
        );
      } catch (err) {
        fail(`could not read the extra folder ${x.workspace.name}`)(err);
      }
    }
    if (a.workdir && a.workdir.memoryDir !== null) {
      await workspaces
        .commitMemory({
          root: spaces.paths(a.rt).memoryRoot,
          message: `Memory after run ${run.id}`,
        })
        .catch(fail("could not commit agent memory"));
    }

    closeMessage(a);
    emitUsage(a, true);
    const snap = a.estimator?.snapshot() ?? null;
    const meter = a.meter?.state() ?? null;
    const summary = redactor.redact(clip((a.resultText ?? a.lastText ?? "").trim(), MAX_SUMMARY));
    const error = e.error ? redactor.redact(e.error) : undefined;
    const report: FinalReport = redactor.redactJson({
      state: e.state,
      endReason: e.endReason,
      summary: e.state === "succeeded" || summary ? summary : (error ?? ""),
      files,
      additions,
      deletions,
      costMicrousd: meter?.spentMicrousd ?? 0,
      estimated: snap?.estimated ?? false,
      turns: a.turns,
      durationMs: Date.now() - a.startedAt,
    });
    const chatBound = chatBoundReached(a);
    // Without a thread to compact (or a harness the engine does not compact for), the session
    // forgets the chat: its next run starts fresh and carries the record of the turns.
    if (chatBound && (!a.threadId || a.harness?.capabilities.compaction !== "engine"))
      await forgetConversation(a).catch(fail("could not forget a full chat"));
    hooks.beforeEnd?.({
      space,
      session: a.session,
      threadId: a.threadId,
      origin: a.origin,
      harness: a.harness,
      contextTokens: a.contextTokens,
      contextLimitTokens: a.contextLimit,
      chatBound,
      end: e,
    });
    a.log.finish(report, {
      type: "run.status",
      status: e.state,
      ...(e.endReason ? { endReason: e.endReason } : {}),
      ...(error ? { error } : {}),
    });
    await a.log.flush().catch(fail("could not flush the run's events"));

    await checkpoint(a).catch(fail("cost checkpoint failed"));
    const finalRun = await inSpace(space, async (db) => {
      const row = await finishRun(db, run.id, {
        status: e.state as Exclude<RunState, "queued" | "running">,
        endReason: e.endReason,
        errorMessage: error ?? null,
        report,
      });
      if (changes !== undefined || tipSha !== undefined)
        await updateSession(db, a.session.id, {
          ...(changes !== undefined ? { changes } : {}),
          ...(tipSha !== undefined ? { tipSha } : {}),
        });
      await touchSession(db, a.session.id);
      if (a.threadId) {
        const preview = firstLine(report.summary || error || "");
        await recordThreadActivity(db, a.threadId, {
          ...(preview ? { preview } : {}),
          unread: true,
        });
      }
      return row ?? (await getRun(db, run.id)) ?? run;
    }).catch((err: unknown) => {
      fail("could not store the run's end")(err);
      return run;
    });
    // The work watcher reads the branch and its pull request now, not at the next round (design
    // 8.4), after the new tip is saved above so it reads the adopted commits (review m4). Not
    // awaited: GitHub's answer does not hold the run's end.
    if (checkout && !shared && commitsAtRunEnd(a.computer) === "adopt")
      deps.services
        .maybe(WorkWatcherService)
        ?.observe(space, a.session.id)
        .catch(fail("the work watcher could not read the chat's work"));
    // Untrusted: the session takes no second run, and a read checkout goes now. An edit checkout
    // stays for the caller's checks and `publishFix` (design §6.9); discarding it removes it.
    const pinned = a.internal.untrusted?.pinned ?? null;
    if (pinned)
      await inSpace(space, (db) =>
        updateSession(db, a.session.id, {
          endedAt: new Date(),
          ...(pinned.mode === "read" ? { checkoutPath: null, changes: "none" as const } : {}),
        }),
      ).catch(fail("could not close an untrusted run's session"));
    const session =
      (await inSpace(space, (db) => getSession(db, a.session.id)).catch(() => null)) ?? a.session;

    a.mainLease = null;
    a.lease?.();
    if (pinned?.mode === "read")
      await workdirs
        .removePinned(a.rt, pinned, false)
        .catch(fail("could not remove an untrusted run's checkout"));
    if (pinned && config.isolation === "users") {
      // What the run user wrote there goes as that user; then the host's own folder.
      await removeUntrustedHome(run.id, a.rt.runAs).catch(
        fail("could not remove an untrusted run's HOME"),
      );
    }
    if (a.workdir) await redactor.refreshDotenv(a.workdir.path).catch(() => undefined);
    if (a.runDir)
      await removeRunDir(a.runDir, a.rt.runAs, config.isolation === "users", runDirOps(run.id));
    hub.close(run.id);
    active.delete(run.id);
    if (bySession.get(a.session.id) === run.id) bySession.delete(a.session.id);

    const outcome: RunOutcome = {
      ...outcomeOf(finalRun, session),
      state: e.state,
      endReason: e.endReason,
      summary: report.summary,
    };
    await presence.refresh(space, a.threadId);
    events.emit("run.finished", {
      spaceId: space.id,
      sessionId: a.session.id,
      threadId: a.threadId,
      runId: run.id,
      state: e.state,
      endReason: e.endReason,
    });
    events.emit("session.changed", {
      spaceId: space.id,
      sessionId: a.session.id,
      threadId: a.threadId,
    });
    a.done.resolve(outcome);
    const info: FinishedRun = {
      space,
      run: finalRun,
      session,
      threadId: a.threadId,
      origin: a.origin,
      outcome,
      harness: a.harness,
      contextTokens: a.contextTokens,
      contextLimitTokens: a.contextLimit,
      chatBound,
    };
    for (const fn of [...finished])
      tasks.spawn(async () => {
        await fn(info);
      }, fail("a run-finished listener failed"));
  }

  // --- summaries ----------------------------------------------------------------------------

  async function transcriptSummary(space: SpaceRef, sessionId: string): Promise<string> {
    const { messages, runs } = await inSpace(space, async (db) => ({
      messages: await listSessionMessages(db, sessionId),
      runs: await listSessionRuns(db, sessionId),
    }));
    const asked = messages
      .filter((m) => m.authorKind === "owner" && m.text.trim())
      .slice(-6)
      .map((m) => `- ${clip(m.text.trim().replace(/\s+/g, " "), 400)}`);
    const reported = runs
      .map((x) => (x.report as { summary?: unknown } | null)?.summary)
      .filter((s): s is string => typeof s === "string" && s.trim() !== "")
      .slice(-3)
      .map((s) => `- ${clip(s.trim().replace(/\s+/g, " "), 800)}`);
    return redactor.redact(
      [
        "What the owner asked, most recent last:",
        ...(asked.length ? asked : ["- (nothing recorded)"]),
        "What was reported back, most recent last:",
        ...(reported.length ? reported : ["- (nothing recorded)"]),
      ].join("\n"),
    );
  }

  /**
   * The session's earlier turns as a record body (`recordBody`), redacted, for a run that starts a
   * fresh harness conversation. `currentRunId` and what came after it are left out. Null when the
   * session has nothing before it.
   */
  async function conversationRecord(
    space: SpaceRef,
    sessionId: string,
    currentRunId: string | null,
  ): Promise<string | null> {
    const { messages, runs, agentNames } = await inSpace(space, async (db) => {
      const messages = await listSessionMessages(db, sessionId);
      const runs = await listSessionRuns(db, sessionId);
      // Who posted the messages another agent wrote (a helper's report in its lead's chat).
      const agentNames = new Map<string, string>();
      for (const m of messages) {
        if (m.authorKind !== "agent" || !m.authorRef || agentNames.has(m.authorRef)) continue;
        const agent = await getAgent(db, m.authorRef);
        if (agent) agentNames.set(agent.id, agent.name);
      }
      return { messages, runs, agentNames };
    });
    if (!runs.some((x) => x.id !== currentRunId)) return null;
    return recordBody(
      recordItems({
        messages,
        runs,
        currentRunId,
        agentNames,
        redact: (s) => redactor.redact(s),
      }),
    );
  }

  async function summarize(
    space: SpaceRef,
    sessionId: string,
  ): Promise<{ summary: string; fromHarness: boolean }> {
    const text = await askSession(space, sessionId, {
      prompt: SUMMARY_PROMPT,
      ref: `summary:${sessionId}`,
    });
    // Redacted whole, then clipped: a clip could cut a secret into a piece the redactor misses.
    const summary = text ? clip(redactor.redact(text), MAX_SUMMARY) : "";
    return summary
      ? { summary, fromHarness: true }
      : { summary: await transcriptSummary(space, sessionId), fromHarness: false };
  }

  async function handOver(
    space: SpaceRef,
    sessionId: string,
    o: { askMs?: number },
  ): Promise<string | null> {
    if (o.askMs !== undefined) {
      // A fork, so the old conversation is left as it was. The ask caps its own run at `askMs`;
      // the race also covers what comes before the run (budget, folder) and a harness that does
      // not stop when told. A late answer is dropped.
      const ask = askSession(space, sessionId, {
        prompt: SUMMARY_PROMPT,
        ref: `handover:${sessionId}`,
        fork: true,
        timeoutMs: o.askMs,
      }).catch(() => null);
      const text = await raceTimeout(ask, o.askMs, null);
      const note = text ? clip(redactor.redact(text), MAX_SUMMARY) : "";
      if (note) return note;
    }
    // No answer (no resume, no fork, no budget, too slow, failed): the record of the turns, the
    // same one a harness without resume is given, after the note this session itself started from.
    const session = await inSpace(space, (db) => getSession(db, sessionId));
    const record = await conversationRecord(space, sessionId, null);
    // Redacted again: a credential added since the note was stored is masked too.
    const earlier = session?.summary?.trim()
      ? clip(redactor.redact(session.summary.trim()), MAX_SUMMARY)
      : "";
    if (!record) return earlier || null;
    return earlier
      ? `It started from this earlier note:\n${earlier}\n\nWhat was said after it, oldest first:\n${record}`
      : `What was said, oldest first:\n${record}`;
  }

  /**
   * One short resumed run of the session's own conversation that answers `prompt` (no tools, no
   * edits, read permission). Null when it cannot be asked (no resumable harness or conversation,
   * no budget, a run holds the folder) or the run failed; the caller has its own fallback.
   *
   * `fork` (a writeup, review M4): the run continues a copy of the conversation, so the ask and its
   * answer never show up in the agent's next real turn. A harness that cannot fork is not asked.
   * A fork with read permission changes nothing, so it does not take the folder's run lock: an
   * owner message sent meanwhile starts at once. `timeoutMs` caps the whole ask.
   */
  async function askSession(
    space: SpaceRef,
    sessionId: string,
    o: { prompt: string; ref: string; fork?: boolean; timeoutMs?: number },
  ): Promise<string | null> {
    const rt = await spaces.resolve(space);
    const session = await inSpace(space, (db) => getSession(db, sessionId));
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    const harness = session.harness ? deps.registry(space.id).harness(session.harness) : undefined;
    const agent = session.agentId
      ? await inSpace(space, (db) => getAgent(db, session.agentId!))
      : null;
    if (!harness || !agent || !harness.capabilities.resume || !session.conversationId) return null;
    if (o.fork && !harness.capabilities.fork) return null;

    const runId = randomUUID();
    const token = randomBytes(32).toString("hex");
    let lease: (() => void) | null = null;
    let closeNetwork = () => {};
    let runDir: string | null = null;
    // Review N1: the ask's claim on its space goes once its process has ended, not before.
    let exited: Promise<unknown> | null = null;
    try {
      const billing = billingOf(harness);
      const plan = await budget.planRun(space, { agentId: agent.id, billing: billing.mode });
      if (!plan.ok) return null;
      // Review N2: counted before its folder is touched as the run user; released in `finally`.
      await envGuard.enter(space.id, runId, rt.runAs);
      const workdir = await workdirs.ensure(space, rt, session, agent);
      if (!o.fork) lease = await workspaces.acquireRun(workdir.path);
      // The CLI reports the conversation's cumulative cost; what the session's runs cost is not
      // this ask's.
      const prior = await inSpace(space, (db) => listSessionRuns(db, session.id));
      const built = await buildRequest(
        { space, rt, session, agent },
        {
          runId,
          harness,
          workdir,
          prompt: "",
          attachments: [],
          model: session.model,
          capMicrousd: plan.capMicrousd,
          billing,
          mcp: null,
          token,
          priorCostMicrousd: priorCostOf(prior),
          summary: true,
        },
      );
      closeNetwork = built.closeNetwork;
      runDir = built.req.runDir;
      if (built.refused) {
        // The caller has its own fallback; there is no chat line to write for an ask.
        log.warn(
          { sessionId, ref: o.ref, refused: built.refused },
          "a short ask was not started: a run in this space works without asking, or did and was not swept",
        );
        return null;
      }
      const asked = summaryRequest(built.req);
      const cap = (ms: number) => (o.timeoutMs ? Math.min(ms, o.timeoutMs) : ms);
      const req: RunRequest = {
        ...asked,
        prompt: o.prompt,
        ...(o.fork ? { fork: true } : {}),
        limits: {
          ...asked.limits,
          timeoutMs: cap(asked.limits.timeoutMs),
          idleTimeoutMs: cap(asked.limits.idleTimeoutMs),
        },
      };
      const models = await harness.models().catch(() => []);
      const estimator = createCostEstimator({
        models,
        model: session.model,
        ...(billing.estimateFactor !== undefined ? { estimateFactor: billing.estimateFactor } : {}),
      });
      estimator.seed(req.prompt);
      const handle = await harness.resume(req);
      const watchdog = createRunWatchdog(
        { timeoutMs: req.limits.timeoutMs, idleTimeoutMs: req.limits.idleTimeoutMs },
        () => void handle.cancel(config.limits.killGraceMs).catch(() => undefined),
      );
      let text: string | null = null;
      const consume = (async () => {
        for await (const raw of handle.events) {
          const parsed = harnessEventSchema.safeParse(raw);
          if (!parsed.success) continue;
          watchdog.touch();
          const ev = parsed.data;
          estimator.observe(ev);
          if (ev.kind === "result" && ev.ok) text = ev.text;
        }
        await handle.exit;
        return true;
      })();
      exited = consume;
      try {
        // A capped ask also stops waiting for a harness that ignores its cancel, so the network
        // grant and the run folder are given up below and not held for as long as it hangs.
        const ended = o.timeoutMs
          ? await raceTimeout(consume, o.timeoutMs + config.limits.killGraceMs, false)
          : await consume;
        if (!ended) {
          log.warn({ sessionId, ref: o.ref }, "a short ask did not stop when told; left behind");
          return null;
        }
      } finally {
        watchdog.stop();
      }
      const snap = estimator.snapshot();
      // A subscription bills nothing per token: there is nothing to record.
      if (snap.costMicrousd > 0 && !isSubscription(billing))
        await budget.record(space, {
          kind: "assist",
          microusd: snap.costMicrousd,
          estimated: snap.estimated,
          ref: o.ref,
          agentId: agent.id,
        });
      return (text ?? "").trim() || null;
    } catch (err) {
      log.warn({ sessionId, ref: o.ref, err: redactor.redactError(err) }, "a short ask run failed");
      return null;
    } finally {
      closeNetwork();
      lease?.();
      try {
        if (runDir)
          await removeRunDir(runDir, rt.runAs, config.isolation === "users", runDirOps(runId));
      } finally {
        // After the run folder is gone (removed as the run user): the space's last run releasing
        // sweeps that user (review N2).
        const release = () => envGuard.release(space.id, runId);
        if (exited) void exited.then(release, release);
        else release();
      }
    }
  }

  // --- the service --------------------------------------------------------------------------

  async function outcome(space: SpaceRef, runId: string): Promise<RunOutcome | null> {
    const row = await inSpace(space, async (db) => {
      const run = await getRun(db, runId);
      if (!run) return null;
      return { run, session: await getSession(db, run.sessionId) };
    });
    if (!row) throw new EngineError("not_found", "That run does not exist.");
    if (!isTerminalRunState(row.run.status as RunState)) return null;
    return outcomeOf(row.run, row.session ?? { threadId: null, segmentIndex: null });
  }

  async function cancel(space: SpaceRef, runId: string, reason: EndReason): Promise<void> {
    const a = active.get(runId);
    if (!a || a.space.id !== space.id) return;
    end(a, { state: STATE_OF_REASON[reason], endReason: reason });
    await raceTimeout(a.done.promise, config.limits.killGraceMs + config.shutdownWaitMs, null);
  }

  const self: EngineRuns & {
    setThreadStarter(fn: NonNullable<typeof threadStarter>): void;
  } = {
    start,
    startInSession,
    async wait(space, runId, opts) {
      const a = active.get(runId);
      if (a && a.space.id === space.id)
        return raceTimeout(a.done.promise, opts.timeoutMs, null, opts.signal);
      return outcome(space, runId);
    },
    cancel,
    async stop(space, runId, by) {
      await cancel(space, runId, "user");
      await r.audit.record(space, {
        actor: { kind: "owner", ref: by.userId },
        action: "run.stop",
        target: runId,
      });
    },
    outcome,
    runNetwork: {
      network(space, runId) {
        const a = active.get(runId);
        return a && a.space.id === space.id ? (a.network ?? "off") : null;
      },
      profile(space, runId) {
        const a = active.get(runId);
        return a && a.space.id === space.id ? a.profile : null;
      },
    },
    isActive: (sessionId) => bySession.has(sessionId),
    activeRunIds: (spaceId) =>
      [...active.values()].filter((a) => !spaceId || a.space.id === spaceId).map((a) => a.run.id),
    async sweepSpaceUser(space) {
      const rt = await spaces.resolve(space);
      return envGuard.sweepIdle(space.id, rt.runAs);
    },
    summarize,
    handOver,
    ask: askSession,
    onFinished(fn) {
      finished.add(fn);
      return { dispose: () => void finished.delete(fn) };
    },
    setHooks(h) {
      hooks = h;
    },
    setThreadStarter(fn) {
      threadStarter = fn;
    },
    async shutdown() {
      shuttingDown = true;
      dropRunUserHold();
      const all = [...active.values()];
      for (const a of all) end(a, { state: "cancelled", endReason: "shutdown" });
      await raceTimeout(Promise.all(all.map((a) => a.done.promise)), config.shutdownWaitMs, null);
      await egressLog.stop();
    },
    async idle() {
      while (active.size > 0 || tasks.size > 0) {
        await Promise.all([...active.values()].map((a) => a.done.promise));
        await tasks.idle();
      }
    },
    addEnvProvider(fn) {
      envProviders.push(fn);
      return {
        dispose: () => {
          const i = envProviders.indexOf(fn);
          if (i >= 0) envProviders.splice(i, 1);
        },
      };
    },
    envOf: (runId) => active.get(runId)?.env ?? null,
    leaseOf: (runId) => active.get(runId)?.mainLease ?? null,
    onSlot(fn) {
      slotListeners.add(fn);
      return { dispose: () => void slotListeners.delete(fn) };
    },
    capacity: () => ({
      max: slots.max,
      running: slots.running(),
      queued: queues.first.length + queues.background.length,
    }),
    autonomyHost: () => hostAutonomy(config, deps.isolation),
    isComputerRun(sessionId) {
      const runId = bySession.get(sessionId);
      return !!(runId && active.get(runId)?.computer?.box);
    },
    recordEgress: (d) => egressLog.record(d),
    queueAhead(runId) {
      const a = active.get(runId);
      if (!a || a.started) return null;
      const i = queues.first.indexOf(a);
      if (i >= 0) return i;
      const j = queues.background.indexOf(a);
      return j >= 0 ? queues.first.length + j : null;
    },
  };
  return self;
}

export type Runner = ReturnType<typeof createRunner> & {
  setThreadStarter(
    fn: (
      space: SpaceRef,
      threadId: string,
      input: StartRunInput,
      internal: InternalStart,
    ) => Promise<StartedRun>,
  ): void;
};
