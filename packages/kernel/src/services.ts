// Cross-package service keys (architecture 2.3). `engine` provides them at boot (`FastModel`: the
// API, beside it); `automations`, the plugins and `pages` consume them and never import `engine`.
// Fakes for all of them but `RunNetwork` and `RunPermissions` (each test writes its own) are in
// `@polvo/kernel/testing`.
import { serviceKey, type Disposable, type SpaceRef } from "./kernel.js";
import type { InboundMessage } from "./points/channel.js";
import type { EndReason, RunState } from "./points/harness.js";
import type { Card, SegmentReason } from "./points/run-events.js";
import type { Approval, ApprovalDraft, Author } from "./types.js";

export const Runs = serviceKey<RunService>("runs");
export const Tools = serviceKey<ToolInvoker>("tools");
export const Approvals = serviceKey<ApprovalService>("approvals");
export const Sessions = serviceKey<SessionService>("sessions");
export const Budget = serviceKey<BudgetService>("budget");
export const Intake = serviceKey<ChannelIntake>("channel-intake");
export const Audit = serviceKey<AuditLog>("audit");
export const Redact = serviceKey<Redactor>("redact");
export const BundledAgents = serviceKey<BundledAgentService>("bundled-agents");
export const ManagedWorkspaces = serviceKey<ManagedWorkspaceService>("managed-workspaces");
export const Sandbox = serviceKey<SandboxService>("sandbox");
export const RunNetwork = serviceKey<RunNetworkService>("run-network");
export const RunPermissions = serviceKey<RunPermissionsService>("run-permissions");
export const FastModel = serviceKey<FastModelService>("fast-model");
export const AgentFiles = serviceKey<AgentFilesService>("agent-files");

/** Where a run, a tool call or an approval came from. */
export type Origin =
  | { kind: "owner"; userId: string }
  /**
   * `senderId`: the inbound message's `sender.externalId`, for the channel's sender allowlist.
   * Absent (a queued message after a restart): not on any list.
   */
  | { kind: "channel"; channelId: string; conversationKey: string; senderId?: string }
  | { kind: "automation"; automationId: string; automationRunId: string; nodeId: string }
  | { kind: "delegation"; parentRunId: string };

// --- threads ---------------------------------------------------------------------------------
//
// The product's unit is a thread: one per (space, agent) and one per routine. A thread is an
// ordered list of segments. A segment is one engine session (one harness conversation, one
// checkout, one pinned harness and model). `segmentIndex` is 0-based and has no gaps.

/** A thread and its current (latest) segment. */
export interface ThreadRef {
  threadId: string;
  /** The session of the current segment. */
  sessionId: string;
  segmentIndex: number;
}

/** What a routine step checks before it posts in a chat the owner picked. */
export interface ThreadFacts {
  threadId: string;
  /** `agent`: a chat with one agent. `routine`: a routine's own thread. */
  kind: "agent" | "routine";
  /** The chat's agent; null for a routine's thread. */
  agentId: string | null;
  archived: boolean;
  /** A chat opened under another one for delegated work (a child chat). */
  child: boolean;
}

// --- runs ------------------------------------------------------------------------------------

export interface RunService {
  start(space: SpaceRef, input: StartRunInput): Promise<StartedRun>;
  /** Null: still running when `timeoutMs` passed. */
  wait(
    space: SpaceRef,
    runId: string,
    opts: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<RunOutcome | null>;
  cancel(space: SpaceRef, runId: string, reason: EndReason): Promise<void>;
}

export interface StartRunInput {
  agentId: string;
  prompt: string;
  origin: Origin;
  /**
   * The thread to continue. The run goes to the thread's current segment; the engine opens the
   * first segment, or a new one after compaction, as needed. Set this or `sessionId`, not both.
   * With neither, the engine creates a session outside any thread (a node's or a child's).
   */
  threadId?: string;
  /** Follow-up in exactly this session (segment) when set. */
  sessionId?: string;
  /**
   * A new session under this one (outside any thread), as work handed off from a voice call:
   * the new session's parent, its root taken from it, one level deeper, in a folder of its own.
   * The session must be the same agent's call session, not yet ended; it need not have a live
   * run. Exclusive with `threadId`, `sessionId` and `checkout`.
   */
  parentSessionId?: string;
  /** Null = scratch. Ignored on a follow-up. */
  workspaceId?: string | null;
  harness?: string;
  model?: string;
  title?: string;
  /** Unique per space; a repeat returns the first result. */
  idempotencyKey?: string;
  /** Exclusive with threadId, sessionId, workspaceId. Requires profile "untrusted". */
  checkout?: PinnedCheckout;
  /** "untrusted": design §6.1 (no exec, no app tools). Requires a harness with capabilities.untrusted. */
  profile?: RunProfile;
}

/** `untrusted`: the run reads content nobody vetted (a PR). Default `standard`. */
export type RunProfile = "standard" | "untrusted";

/** A checkout pinned to an exact commit of a fetched ref (contract G3(b)). */
export interface PinnedCheckout {
  workspaceId: string;
  /** Fetched host-side into the mirror as refs/polvo/pin/<n>. e.g. "refs/pull/42/head". */
  fetchRef: string;
  /** Must equal the fetched tip, else EngineError("conflict", "stale"). */
  sha: string;
  mode: "read" | "edit";
  /** edit only; must match AGENT_BRANCH_RE. */
  branch?: string;
  /**
   * The branch the change targets, e.g. a pull request's base ref. The checkout's diff and
   * `.polvo/pr/meta.json` are against it. Absent: the workspace's base branch. The diff holds the
   * change's own commits: commits merged into it that the base lacks and that another branch of
   * the repository holds (not the base, the change's own branch or `agent/*`) are left out and
   * listed in `meta.json` as `mergedIn` (`scope: "own"`); where they cannot be (a conflict, more
   * than 8), the diff includes them and `meta.json` says `scope: "all"` with a `scopeNote`. Work
   * merged in that no other branch holds, or that holds the change's own commits, stays in.
   */
  baseRef?: string;
  /**
   * The other open pull requests of the repository that were reviewed at their current head: number
   * and head commit. A branch that holds one of those heads (stacked on it with plain commits) has
   * its diff taken from there; meta.json lists the commits as `mergedIn` and the pull requests as
   * `stackedOn`.
   */
  stackedOn?: { pr: number; sha: string }[];
  /**
   * edit only, with `baseRef` (github-loop design §4.3): `baseRef` on the remote must be at `sha`
   * (else "stale"); it is merged into the checkout without a commit, conflicts left as markers.
   * `commitFix` then makes the two-parent merge commit, and refuses while a marker is left in a
   * conflicted file. A conflict in agent configuration is refused before the run.
   */
  merge?: { sha: string };
}

export interface StartedRun {
  sessionId: string;
  runId: string;
  /** Null for a session outside any thread. */
  threadId: string | null;
  segmentIndex: number | null;
}

export interface RunOutcome {
  runId: string;
  sessionId: string;
  threadId: string | null;
  segmentIndex: number | null;
  state: RunState;
  endReason: EndReason | null;
  /** The final report text, redacted, clipped to 8000 characters for display. */
  summary: string;
  /**
   * The final report text whole (up to 200 000 characters), redacted: what a caller parses a
   * structured block out of. The engine always sets it; an outcome made elsewhere (a fake) may
   * leave it out, so read `answer ?? summary`.
   */
  answer?: string;
  costMicrousd: number;
  estimated: boolean;
}

// --- tools -----------------------------------------------------------------------------------

/** What a caller may use. Architecture 7.1. */
export interface Grants {
  /** Tool names. */
  tools: string[];
  /**
   * Credential ids. `plugin_slots` is for a tool node in an automation, where no agent is
   * involved and the node itself is the grant (architecture 9.2): the invoker allows exactly the
   * credential slots of the plugin that owns the tool.
   */
  credentials: string[] | "plugin_slots";
}

export interface ToolInvoker {
  /** The only way a tool runs (architecture 7.2). Never throws for a tool failure. */
  invoke(space: SpaceRef, call: ToolCall): Promise<ToolOutcome>;
  /**
   * The tools a voice call's talker may be offered (voice calls plan §5): those the agent's own
   * run would be granted, on the agent surface, with effect `read`, in grant order. Read only.
   */
  readToolsFor(space: SpaceRef, agentId: string): Promise<FastModelTool[]>;
  /**
   * One tool call from a voice call's talker, through the same pipeline as any other. Only a tool
   * whose registered effect is `read` runs; the grants are the agent's own, resolved by the host,
   * never the caller's. The origin is the owner on the call. A call cannot ask for approval: a
   * call that would need one is refused. Never throws for a tool failure.
   */
  invokeForCall(space: SpaceRef, call: CallToolCall): Promise<ToolOutcome>;
}

/** A voice call's tool call (`ToolInvoker.invokeForCall`). It names who and where, not what is allowed. */
export interface CallToolCall {
  tool: string;
  input: unknown;
  /** The owner on the call: the invocation's origin is `{ kind: "owner", userId }`. */
  userId: string;
  /** The agent called. Its grants decide what may run. */
  agentId: string;
  /** The call session (`kind = 'call'`, not ended, the same agent's), for the audit trail. */
  callSessionId: string;
  /** A repeat with the same key returns the first successful result without running again. */
  idempotencyKey?: string;
}

export interface ToolCall {
  tool: string;
  input: unknown;
  origin: Origin;
  grants: Grants;
  idempotencyKey?: string;
  /** Set on the second call, after approval. */
  approvalId?: string;
}

export const REFUSAL_REASONS = [
  /** The tool or a credential it needs is not granted. */
  "grant",
  "budget",
  "denied",
  "expired",
  /** `confirm()` answered `{ blocked }`. */
  "blocked",
  /** No such tool in the space, or its plugin is disabled. */
  "unavailable",
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

export type ToolOutcome =
  | { status: "ok"; output: unknown; text: string; costMicrousd: number }
  | { status: "needs_approval"; approvalId: string }
  | { status: "refused"; reason: RefusalReason; message: string }
  /** `costMicrousd`: what the call spent before it failed (paid calls already made), when known. */
  | { status: "error"; message: string; costMicrousd?: number };

// --- approvals -------------------------------------------------------------------------------

export interface ApprovalService {
  request(space: SpaceRef, draft: ApprovalDraft): Promise<{ approvalId: string }>;
  get(space: SpaceRef, approvalId: string): Promise<Approval>;
  /** Compare-and-set: the first decision wins and a late call returns the earlier result. */
  decide(
    space: SpaceRef,
    approvalId: string,
    decision: "approve" | "deny",
    by: { userId: string; via: "app" | "channel" },
  ): Promise<Approval>;
  /** Null: still pending when `timeoutMs` passed. */
  wait(
    space: SpaceRef,
    approvalId: string,
    opts: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<Approval | null>;
}

// --- sessions and threads --------------------------------------------------------------------

export interface PostMessage {
  author: Author;
  text: string;
  card?: Card;
  /** Unique per space; a repeat returns the first result. */
  idempotencyKey?: string;
}

export interface StartSegmentInput {
  reason: SegmentReason;
  /** `workspace-changed`: the new workspace. Otherwise the previous segment's workspace is kept. */
  workspaceId?: string | null;
  /** `compact`: the summary to seed the new segment with. */
  summary?: string;
}

/** The harness label of a call session. Not a registered harness, so no run starts in one. */
export const CALL_HARNESS = "polvo-voice";

/** Who a voice call is with, and who placed it. */
export interface CallStart {
  agentId: string;
  /** The signed-in owner who placed the call: the session's origin. */
  userId: string;
  /**
   * The chat the call was placed from, kept in the session's origin with the owner, so the
   * hang-up's write-up finds it after a restart too. Absent or null: the agent's main chat.
   */
  threadId?: string | null;
}

export interface SessionService {
  /**
   * Adds a message to any session (a thread's segment, or a call's transcript). With an
   * `idempotencyKey` a repeat writes nothing and returns the first message.
   */
  post(space: SpaceRef, sessionId: string, msg: PostMessage): Promise<{ messageId: string }>;
  /**
   * A voice call's session (voice design 7): kind `call`, harness label `polvo-voice`, outside
   * any thread, with the owner as its origin. No run ever starts in it: `polvo-voice` is not a
   * registered harness. Work handed off from the call is a run with `parentSessionId` set to it.
   */
  createCall(space: SpaceRef, input: CallStart): Promise<{ sessionId: string }>;
  /** Hang-up: sets the call session's end time. A second call changes nothing. */
  endCall(space: SpaceRef, sessionId: string): Promise<void>;
  /** The routine's own thread, created on first use (AUTO-14). */
  routineThread(space: SpaceRef, automationId: string): Promise<ThreadRef>;
  /** The one thread the owner has with this agent in the space, created on first use. */
  agentThread(space: SpaceRef, agentId: string): Promise<ThreadRef>;
  /** A thread of this space, or null when there is none (deleted, or never made). */
  thread(space: SpaceRef, threadId: string): Promise<ThreadFacts | null>;
  /**
   * The space's main agent now (the one a step holding `MAIN_AGENT_REF` asks), or null when the
   * space has none. Read on every call: making another agent the main agent shows at once.
   */
  mainAgent(space: SpaceRef): Promise<{ id: string } | null>;
  /**
   * Ends the thread's current segment and opens the next one (`/new`, `/clear`, engine
   * compaction, a workspace change). Rejects while the current segment has a run in progress.
   */
  startSegment(space: SpaceRef, threadId: string, input: StartSegmentInput): Promise<ThreadRef>;
}

// --- budget, intake, audit, redaction --------------------------------------------------------

export type BudgetCap = "run" | "agent_week" | "space_week" | "call";

export interface BudgetService {
  check(
    space: SpaceRef,
    q: { agentId?: string; estimateMicrousd: number },
  ): Promise<{ ok: true } | { ok: false; cap: BudgetCap; resetsAt?: string }>;
  /** Spend that is not a harness run's own cost. */
  record(
    space: SpaceRef,
    entry: {
      /** `voice`: a voice call's fast model, and the read tools it runs. */
      kind: "router" | "assist" | "node" | "voice";
      microusd: number;
      estimated: boolean;
      ref?: string;
      /** The agent it was spent for, when there is one (counts toward that agent's week). */
      agentId?: string;
    },
  ): Promise<void>;
}

export interface ChannelIntake {
  /** A channel plugin calls this for every inbound message. The host gates, dedups and routes. */
  receive(space: SpaceRef, msg: InboundMessage): Promise<void>;
  /**
   * For triggers. The listener sees messages of one channel after the owner gate and dedup. If it
   * resolves true it claimed the message, which then does not also start a chat (SLK-7).
   */
  listen(
    space: SpaceRef,
    channelId: string,
    fn: (msg: InboundMessage) => Promise<boolean>,
  ): Disposable;
}

export interface AuditLog {
  write(
    space: SpaceRef,
    row: { actor: Author; action: string; target?: string; detail?: Record<string, unknown> },
  ): Promise<void>;
}

export interface Redactor {
  redact(text: string): string;
  /** Redacts every string in a JSON value, keys included. Returns a copy. */
  redactJson<T>(value: T): T;
  /** True for files that are hidden from diffs and skipped by commits (SAFE-5). */
  isSensitivePath(path: string): boolean;
}

// --- bundled agents, managed workspaces, sandbox (contract G2, G3, G8; design §5.1) ---------

export interface BundledAgentService {
  /**
   * Installs the plugin's bundled agent if missing; returns its id. Idempotent (agents_source_uq).
   * One the owner deleted is not installed again: it throws, saying so (#100).
   */
  ensure(space: SpaceRef, q: { pluginId: string; key: string }): Promise<{ agentId: string }>;
}

export interface ManagedWorkspaceService {
  /** One workspace per (pluginId, key). Clone and push credentials = the credential row of the plugin's slot. Network off. */
  ensure(
    space: SpaceRef,
    q: { pluginId: string; key: string; name: string; cloneUrl: string; credentialSlot: string },
  ): Promise<{ workspaceId: string }>;
  remove(space: SpaceRef, q: { pluginId: string; key: string }): Promise<void>;
  /**
   * Contract G8. Refuses (EngineError "refused") on: non-agent/* branch, 0 commits, a change under
   * .github/**, CI or package-manager hook files, sensitive paths, agent instructions or settings
   * (reason `agent_config`); or head moved (expectHeadSha).
   * `stacked` (default): pushes the local agent/<slug> branch as polvo/<slug> (the local name when
   * that is too long) and opens a PR into `base`. A polvo/<slug> name Polvo did not push before is
   * created only: when the remote has it already, refused (reason `branch_taken`). `land`
   * (github-autofix design §2.2): pushes the fix commit onto `base` itself, opens no PR. Only when
   * `base` is an `agent/*` or `polvo/*` branch other than `defaultBranch`, the fix is exactly one
   * commit on `expectHeadSha`, changes no dependency or lockfile (reason `dependencies`; publish
   * it stacked instead), and `base` is still there when the push lands (reason `not_own_branch`,
   * `not_one_commit` or `head_moved`). Never forced.
   */
  publishFix(
    space: SpaceRef,
    q: {
      sessionId: string;
      base: string;
      title: string;
      body: string;
      expectHeadSha: string;
      draft?: boolean;
      mode?: "stacked" | "land";
      /** `land`: the repository's default branch, which is never landed on. Required there. */
      defaultBranch?: string;
      /**
       * `land` only (`landFixes: "same_repo"`): `base` may be any branch but `defaultBranch`, not
       * just agent/* or polvo/*. The one-commit, head and dependency rules still hold.
       */
      anyBranch?: boolean;
      /**
       * `land` only (github-loop design §4.4): the commit is the merge of `expectHeadSha` and
       * `baseSha` (a base sync), not one fix commit. Its parents must be exactly those two, in
       * that order; `baseSha` must be in `baseRef` on the remote now; and every path it changes
       * against the head that is CI, hooks, package-manager config, sensitive, agent
       * configuration, a dependency manifest or a lockfile must be as the base has it (reason
       * `merge_touches_guarded`). Never forced.
       */
      merge?: { baseSha: string; baseRef: string };
    },
  ): Promise<{ prUrl: string | null; prNumber: number | null; pushedSha: string }>;
  /**
   * The agent of an untrusted edit run cannot commit (it has no shell), so the host commits its
   * work: the working tree of the session's pinned edit checkout becomes ONE commit on its agent/*
   * branch (anything the agent committed is folded in), with `message`. Sensitive files are left
   * out. The session's workspace must be managed by `pluginId`. `sha: null`: nothing changed. A
   * repeat with nothing new answers the branch's existing fix commit. A checkout with a merge
   * brought in (`PinnedCheckout.merge`) gets the merge commit instead; refused (reason
   * `conflict`) while a conflict marker is left. `outside`: the files the commit changes that the
   * pull request's own diff does not touch (`PinnedCheckout.stackedOn` scopes it); the commit
   * message names them ("also changed outside this PR: ..."). Nothing is held back for them.
   */
  commitFix(
    space: SpaceRef,
    q: {
      pluginId: string;
      sessionId: string;
      message: string;
      /** Default: the space owner. */
      author?: { name: string; email: string };
    },
  ): Promise<{ sha: string | null; files: number; outside: string[] }>;
  /**
   * What the session's agent/* branch changes against the commit its checkout was pinned to, as
   * one patch with no context lines and moves shown as renames (`git diff -U0 -M`): the plugin's
   * guard on a fix commit reads it before anything is delivered. Cut at the host's diff cap;
   * `truncated` then says the patch is incomplete. The workspace must be managed by `pluginId`.
   */
  fixPatch(
    space: SpaceRef,
    q: { pluginId: string; sessionId: string },
  ): Promise<{ patch: string; truncated: boolean }>;
  /**
   * Removes the pinned edit checkout of the session, its pin ref and its local agent/* branch:
   * after `publishFix`, or to throw a fix away. Idempotent. The workspace must be managed by
   * `pluginId`.
   */
  discardFix(space: SpaceRef, q: { pluginId: string; sessionId: string }): Promise<void>;
}

/** One command of a `Sandbox.exec` batch. */
export interface SandboxStep {
  command: string;
  /** "registry": only the package registry hosts (POLVO_SANDBOX_REGISTRY, default registry.npmjs.org). */
  network: "off" | "registry";
  timeoutMs: number;
  /**
   * The batch goes on to the next step even when this one fails or times out (each check gets a
   * result of its own). Default false: a failure ends the batch, as an install's must.
   */
  continueOnFailure?: boolean;
}

export interface SandboxStepResult {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Redacted, the last 64 KiB. */
  output: string;
  /** Wall time of the step. */
  durationMs: number;
}

/**
 * Why the sandbox cannot run: `development` is `POLVO_ISOLATION=none` (no second uid exists, by
 * design); `not_configured` is an isolated install without slot users (POLVO_UNTRUSTED_POOL unset),
 * which is a setup fault, never "development mode".
 */
export type SandboxUnavailable = { ok: false; reason: string; kind: "development" | "not_configured" };

export interface SandboxService {
  /** ok:false: callers must not run repository code. */
  available(): { ok: true } | SandboxUnavailable;
  /**
   * Runs `steps` in order, each `/bin/sh -c command`, in a COPY of the committed tree (HEAD) of the
   * session's checkout, as one untrusted slot uid with a HOME and work folder of its own, no
   * secrets. The original checkout is never written or chowned. The copy, HOME and installed
   * dependencies carry from one step to the next and are wiped when the batch ends; nothing of
   * the slot uid outlives the batch. Stops after the first step that fails or times out, unless
   * that step says `continueOnFailure`; `steps` holds the results of the steps that ran. The
   * session's workspace must be managed by `pluginId`. `rev`: copy this commit of the checkout
   * instead of HEAD (a full hex sha, so a fix's checks run on exactly the commit they judge).
   *
   * The copy is a git repository of its own, made from objects only (no config, remote,
   * credential, hook or other ref of the checkout): HEAD detached at the copied commit, shallow.
   * `base` (a full hex sha, e.g. a pull request's base): the merge base of it and the copied
   * commit, and every commit between them, go in too, and each step gets `POLVO_CHECK_BASE=<merge
   * base>`, so "what changed against the base" can be answered. `baseRef` (the base's branch
   * name): `refs/remotes/origin/<baseRef>` points at that merge base.
   *
   * `cache.key` (opaque to the engine; the GitHub plugin passes `github:<repo>#<pr>`): the batch
   * gets this key's cache folder, kept by the host between batches of the same space, plugin and
   * key, and named to the steps as `TURBO_CACHE_DIR` and `npm_config_store_dir`. Repository code
   * writes it, so a key must never be shared by code of different trust (one pull request each).
   * Dropped when it grows past 2 GiB, after 7 days without a batch, or by `dropCache`. Without a
   * key the folder is empty and wiped with the batch. Steps also get `NO_COLOR=1`.
   */
  exec(
    space: SpaceRef,
    q: {
      pluginId: string;
      sessionId: string;
      steps: SandboxStep[];
      rev?: string;
      base?: string;
      baseRef?: string;
      cache?: { key: string };
      signal?: AbortSignal;
      /**
       * The batch's own time bound, counted from when it gets a slot, never while it waits for
       * one. Past it the batch stops as if `signal` aborted, and the answer says `boundHit`.
       */
      boundMs?: number;
      /** Called when the batch must wait for a slot; the function it returns, once it has one. */
      onQueued?: () => () => void;
    },
  ): Promise<{ steps: SandboxStepResult[]; boundHit?: boolean }>;
  /** Drops `key`'s cache (a pull request closed). Nothing when there is none. */
  dropCache(space: SpaceRef, q: { pluginId: string; key: string }): Promise<void>;
}

// --- run network, run permissions ------------------------------------------------------------

// What a host-side tool may ask about the run that called it (S-05). A tool that reaches the
// network from the API process (not from the run's sandbox) checks the run's own network setting
// here, so a run with network off cannot use the tool as a way out. Plugins read it with
// `services.maybe`.
export interface RunNetworkService {
  /**
   * The network policy of a live run: `off` when its workspace (or scratch folder) has network
   * off. Null: no such live run in this space (a tool called outside a run, or a finished one).
   */
  network(space: SpaceRef, runId: string): "on" | "off" | null;
  /** The run's profile; null like `network`. */
  profile(space: SpaceRef, runId: string): RunProfile | null;
}

// What a duplex harness asks the host when its agent wants to do something the owner may need to
// approve (ACP `session/request_permission`). The adapter answers the agent itself; this service
// is where the owner's answer, or a stored rule, comes from, and where an approval the host gave
// on its own (`Harness.approvals: "auto"`) is recorded on the run. Plugins read it with
// `services.maybe`; absent, an adapter refuses what it would have asked.
export interface RunPermissionRequest {
  toolCallId: string | null;
  /** Stable per agent; what an "always allow" rule is keyed on. */
  toolName: string;
  /** ACP tool kind: read | edit | delete | move | search | execute | fetch | think | other. */
  kind: string;
  title: string;
  /** Canonical keys when known: command, file_path, url, query, description. Else the raw input. */
  input: Record<string, unknown>;
  diff?: { path: string; text: string };
}

export interface RunPermissionsService {
  /** Asks the owner (or a stored rule). Resolves when decided, expired, or the run ends. Never rejects. */
  ask(
    space: SpaceRef,
    runId: string,
    request: RunPermissionRequest,
  ): Promise<{ allow: boolean; message: string }>;
  /** Records on the run that the host allowed this itself (approvals: auto). */
  allowed(space: SpaceRef, runId: string, request: RunPermissionRequest): void;
  refused?(
    space: SpaceRef,
    runId: string,
    refusal: {
      toolCallId?: string | null;
      toolName: string;
      reason: string;
      rule?: string;
      matchedText?: string;
    },
  ): void;
}

// --- fast model (voice plan section 5) --------------------------------------------------------
//
// The one place Polvo runs a model turn itself: a voice call's talker streams a short spoken reply
// here, and hands real work to the agent's harness. The host finds the OpenRouter key (one the
// owner saved, else the host's), checks the agent's budget before the turn and records what it
// cost as spend `voice` against the agent. The plugin never sees the key.

/** A tool call as the model made it. `arguments` is the JSON text the model wrote ("{}" when empty). */
export interface FastModelToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type FastModelMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; toolCalls?: FastModelToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

/** A function the model may call. `parameters` is a JSON Schema object. */
export interface FastModelTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface FastModelRequest {
  /** Whose turn it is: the key the agent may use, its week's budget, and the spend row. */
  agentId: string;
  /** An OpenRouter model id. */
  model: string;
  /** Tried once when `model` fails before it said anything. */
  fallbackModel?: string;
  /** False: reasoning off, for a fast first word. True: the model's own default. */
  reasoning: boolean;
  messages: FastModelMessage[];
  tools?: FastModelTool[];
  /** Aborted (the caller interrupted): the request stops and the stream ends with `aborted`. */
  signal?: AbortSignal;
  /** Kept on the spend row, e.g. the call's id and turn. */
  ref?: string;
}

/**
 * `no_key`: no OpenRouter key saved and none on the host. `budget`: the agent's or the space's
 * week is used up (`cap` says which). The rest are the model call's own outcomes.
 */
export type FastModelErrorCode =
  | "no_key"
  | "budget"
  | "invalid_input"
  | "timeout"
  | "aborted"
  | "http"
  | "network"
  | "provider"
  | "empty"
  | "unavailable";

/** One model call of a turn and how it ended. */
export interface FastModelAttempt {
  model: string;
  outcome: "ok" | FastModelErrorCode;
}

/**
 * In order: `text` deltas as they arrive, `usage` once per model call that reported it,
 * `tool_call` once each call is complete, then exactly one `done` or `error`. Never throws.
 */
export type FastModelEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: FastModelToolCall }
  | { type: "usage"; model: string; inputTokens: number; outputTokens: number; costMicrousd: number }
  | {
      type: "done";
      /** The model that answered: `model` or `fallbackModel`. */
      model: string;
      text: string;
      toolCalls: FastModelToolCall[];
      /** Every call's cost, failed ones included. */
      costMicrousd: number;
      /** False when no call reported usage. */
      usageKnown: boolean;
      attempts: FastModelAttempt[];
    }
  | {
      type: "error";
      code: FastModelErrorCode;
      /** For a person (the plugin may show it in health or on the call screen); never a secret. */
      message: string;
      /** Short, safe to log. */
      detail: string;
      costMicrousd: number;
      usageKnown: boolean;
      attempts: FastModelAttempt[];
      /** `budget` only. */
      cap?: BudgetCap;
      resetsAt?: string;
    };

export interface FastModelService {
  /**
   * Whether a key is there, without calling the model. With `agentId`: a key that agent's turn
   * would use (its own granted keys, then space-wide, then the env). Without: whether any agent
   * could talk (a plugin's health): a space-wide or env key, or a saved key granted to at least one
   * agent; `someAgentsOnly` when only the latter was found.
   */
  ready(
    space: SpaceRef,
    q: { agentId?: string },
  ): Promise<{ ok: true; someAgentsOnly?: boolean } | { ok: false; code: "no_key"; message: string }>;
  /** Streams one reply. Synchronous: the budget check and the key lookup run on the first read. */
  stream(space: SpaceRef, req: FastModelRequest): AsyncIterable<FastModelEvent>;
}

// --- agent files: what a voice call's talker may read ------------------------------------------
//
// Read-only access to the folders an agent's runs read as knowledge: its own memory folder
// (`memory/...`) and the space's shared folder (`shared/...`). The engine serves it from
// `@polvo/workspaces` (`memory-files.ts`, where every path rule lives): no `..`, no absolute path,
// no link followed, no dotfile or sensitive file, no other agent's or space's folder, text files
// only, read as the run user, capped. Text comes back redacted. Refusals are answers, not errors.

/**
 * The folders a call may read, by the name their paths start with. `merged`: an agent merge's draft
 * memory folder, the one root of `EngineMemory.draftFiles` (never one of a call's).
 */
export type AgentFileRoot = "memory" | "shared" | "merged";

export type AgentFileRefusal =
  | "not_found"
  /** `..`, absolute, a dot-name, a sensitive file, a link, a root that is not one of the agent's. */
  | "not_allowed"
  | "not_a_folder"
  | "not_a_file"
  | "binary"
  | "unreadable";

export interface AgentFileRefused {
  ok: false;
  reason: AgentFileRefusal;
  /** The path as asked, trimmed. */
  path: string;
}

export interface AgentFileEntry {
  /** `memory/notes.md`, `shared`: the root, then the names under it. */
  path: string;
  kind: "file" | "folder";
  /** A file's size; null for a folder. */
  bytes: number | null;
  /** ISO time. */
  modifiedAt: string;
}

export type AgentFileListing =
  | { ok: true; path: string; entries: AgentFileEntry[]; total: number; truncated: boolean }
  | AgentFileRefused;

export type AgentFileText =
  | {
      ok: true;
      path: string;
      /** Lines `fromLine` to `toLine` (1-based, inclusive), joined by `\n`; redacted. */
      text: string;
      fromLine: number;
      toLine: number;
      /** Lines in the whole file; null when it is longer than what may be read (256 KB). */
      totalLines: number | null;
      /** The file goes on past `toLine`. */
      more: boolean;
      bytes: number;
    }
  | AgentFileRefused;

export interface AgentFileHit {
  path: string;
  line: number;
  /** The line, redacted, cut at 300 characters. */
  text: string;
}

export type AgentFileHits = { ok: true; hits: AgentFileHit[]; truncated: boolean } | AgentFileRefused;

export interface AgentFilesService {
  /** The folders the agent's call may read that exist now. Empty: none (a deleted agent, nothing yet). */
  roots(space: SpaceRef, agentId: string): Promise<AgentFileRoot[]>;
  /** A folder's entries (empty path: the roots). */
  list(space: SpaceRef, agentId: string, path: string): Promise<AgentFileListing>;
  /** Some lines of a text file: from `fromLine` (default 1), at most `maxLines` (default 200, at most 500). */
  read(space: SpaceRef, agentId: string, path: string, o?: { fromLine?: number; maxLines?: number }): Promise<AgentFileText>;
  /** Lines containing `query` (plain text, any case) under `path` (default: every root). */
  search(
    space: SpaceRef,
    agentId: string,
    query: string,
    o?: { path?: string; maxHits?: number },
  ): Promise<AgentFileHits>;
}
