// The runs area's public types and constants. `runner.ts` re-exports them, so `runs/index.ts` and
// every importer stay as they are.
import type {
  Disposable,
  EndReason,
  Grants,
  Harness,
  Origin,
  RunNetworkService,
  RunOutcome,
  RunService,
  RunState,
  SpaceRef,
  StartRunInput,
  StartedRun,
  UpstreamAuth,
} from "@polvo/kernel";
import type { Launcher } from "@polvo/kernel/harness";
import type { Run, Session } from "@polvo/db";
import type { Release } from "@polvo/workspaces";

import type { EngineApprovals } from "../approvals/index.js";
import type { EngineAudit } from "../audit/index.js";
import type { EngineDeps, Spaces } from "../core/context.js";
import type { Tasks } from "../core/util.js";
import type { CredentialBroker } from "../computer/index.js";
import type { CredentialProxyGrant, EgressDecision, IssuedCredentialGrant } from "../egress/index.js";
import type { EventHub, RunLog } from "../events/index.js";
import type { Extensions } from "../extension/index.js";
import type { PinnedWorkdir, Workdirs } from "../sessions/workdir.js";
import type { AskFolderLeft } from "../sessions/writeup.js";
import type { Presence } from "../threads/presence.js";
import type { ToolProxy } from "../tools/proxy.js";
import type { RunScope, ScopeRegistry } from "../tools/scope.js";

/** How a run ends. `error` is shown to the owner; it is redacted before it is stored. */
export interface RunEnd {
  state: RunState;
  endReason: EndReason | null;
  error?: string;
}

/** Options the kernel's `StartRunInput` does not carry. For the threads service and for delegation. */
/**
 * A file attached to an owner's message, already in the working folder (`path`, relative to it).
 * An upload kept by the host (#718) also names its stored copy: `id`, `name`, `bytes`. A picture
 * from before has only `path` and `mime`. The harness gets `path` and `mime` only.
 */
export interface MessageAttachment {
  path: string;
  mime: string;
  id?: string;
  name?: string;
  bytes?: number;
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
  /** Files already saved in the working folder, as the message stores them. */
  attachments?: MessageAttachment[];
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

/** Why a native manual compaction (`EngineRuns.compactNative`) did not happen. */
export type NativeCompactionFailure =
  /** The harness cannot compact on request (`manualCompact`), or a scratch folder cannot be guarded. */
  | "unsupported"
  /** The session ended, or has no conversation or agent left to compact. */
  | "session_gone"
  /** No budget left for the run. */
  | "budget"
  /** A run in the space works without asking (review N1): this one may not start. */
  | "refused"
  /** The harness failed, timed out or ended without finishing. */
  | "harness_error"
  /** The run finished, and no compaction was seen (no `compacted` event, no drop). */
  | "not_observed"
  /** The guarded folder changed (put back) or could not be checked. */
  | "folder";

/** What `compactNative` did. */
export type NativeCompaction =
  /** The harness said there was nothing to compact: nothing is recorded. */
  | { ok: true; noop: true }
  /** Compacted and recorded as a silent `compaction` card message (`messageId`). */
  | {
      ok: true;
      noop: false;
      tokensBefore: number | null;
      /** Null: not reported yet (the next turn's first report is the size after). */
      tokensAfter: number | null;
      tokensAfterEstimated: boolean;
      messageId: string;
    }
  /** Nothing was compacted: the caller falls back to the engine's compaction, with `reason`. */
  | { ok: false; failure: NativeCompactionFailure; reason: string };

/**
 * Which rung of the engine's summary ladder gave the note (`EngineRuns.summarize`): the session's
 * own conversation, a fresh run of its harness in an empty folder, or the stored turns clipped.
 */
export type SummarySource = "harness" | "auxiliary" | "transcript_clip";

/** The engine's note of a session's conversation, and how it was had. */
export interface SessionSummary {
  /** Redacted, with the host's workspace state after it, at most `MAX_COMPACTION_SUMMARY`. */
  summary: string;
  source: SummarySource;
  /** A plain phrase for the owner when `source` is not `harness`; null when it is. */
  fallbackReason: string | null;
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
  /**
   * The hand-over note of a session's conversation, for engine-driven compaction (#554): sized to
   * the conversation (`tokensBefore`, else guessed from its turns), then the workspace's state as
   * the host reads it. Three rungs in order, named by `source`: the session's own conversation,
   * a fresh run of its harness in an empty folder, the newest whole turns clipped.
   */
  summarize(
    space: SpaceRef,
    sessionId: string,
    opts?: { tokensBefore?: number | null },
  ): Promise<SessionSummary>;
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
   * the spend row, e.g. `writeup:<sessionId>`. `fork: true`: on a copy of the conversation (null
   * when the harness cannot fork). `fork: "prefer"`: on a copy where the harness can fork, else in
   * the conversation itself under the folder's run lock (null while a run holds the folder).
   * `timeoutMs` caps the run. `guard: "folder-unchanged"`: the only way a harness that changes
   * files without asking (`capabilities.unaskedWrites`) is asked: with edit permission, every
   * request refused, the session checkout compared before and after; a changed folder gives null
   * and is put back, or, when that cannot be done or proven, gives `AskFolderLeft` and is left as
   * it is. Without it, such a harness is not asked (null).
   */
  ask(
    space: SpaceRef,
    sessionId: string,
    o: {
      prompt: string;
      ref: string;
      fork?: boolean | "prefer";
      timeoutMs?: number;
      guard?: "folder-unchanged";
    },
  ): Promise<string | null | AskFolderLeft>;
  /**
   * A native manual compaction (#554): the session's harness (`manualCompact`) compacts its live
   * conversation on `/compact` (`compactRequest`), and the compaction is recorded in the session
   * as a silent `compaction` card (`recordNativeCompaction`). The session and its segment stay.
   * Waits for the harness's `compacted` event, or for a drop of its context report
   * (`compactionDropDetect`). No run row, no owner message, no `onFinished`: it is no turn and
   * wakes nothing. Holds the folder's run lock as a run does. Each failure is reported apart.
   */
  compactNative(space: SpaceRef, sessionId: string): Promise<NativeCompaction>;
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
  /** `deps.launcher`, resolved: sweeps the space's run user (review N2). */
  launcher: Launcher;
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
    /** The harnesses' route (S-01): off with `POLVO_MODEL_PROXY=off`. */
    available(): boolean;
    /** The credential routes (#394): on whenever the proxy listens. */
    credentialProxyAvailable(): boolean;
    url(): string;
    grant(auth: UpstreamAuth, label?: string): string;
    revoke(token: string): void;
    /** A granted key for one run; the grant revokes itself (`IssuedCredentialGrant.revoke`). */
    grantCredential(grant: CredentialProxyGrant): IssuedCredentialGrant;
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

/** Starts a run in a thread (the threads service sets it: `setThreadStarter`). */
export type ThreadStarter = (
  space: SpaceRef,
  threadId: string,
  input: StartRunInput,
  internal: InternalStart,
) => Promise<StartedRun>;

export type Runner = EngineRuns & {
  setThreadStarter(fn: ThreadStarter): void;
};
