/**
 * Closed value sets of the space tables: stored as text under a check constraint (in the
 * migrations), typed here for the repositories and their callers.
 */

export const RUN_STATES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "capped",
  "timed_out",
] as const;
export type RunState = (typeof RUN_STATES)[number];
export const ACTIVE_RUN_STATES = ["queued", "running"] as const satisfies readonly RunState[];

export const END_REASONS = [
  "user",
  "timeout",
  "idle",
  "cap",
  "turns",
  "budget",
  "restart",
  "shutdown",
  "parent",
  "error",
] as const;
export type EndReason = (typeof END_REASONS)[number];

/** `agent`: an agent posting on its own (a routine's digest, a helper's report), not a run's output. */
export const AUTHOR_KINDS = ["owner", "automation", "system", "channel", "agent"] as const;
export type AuthorKind = (typeof AUTHOR_KINDS)[number];

export const MESSAGE_STATUSES = ["sent", "queued", "cancelled"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** `call`: a voice call with an agent (`harness` `polvo-voice`, no thread); nothing runs in it. */
export const SESSION_KINDS = ["chat", "routine", "call"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const PICKED_BY = ["owner", "router", "fallback", "agent_default"] as const;
export type PickedBy = (typeof PICKED_BY)[number];

export const SESSION_CHANGES = [
  "none",
  "uncommitted",
  "committed",
  "pr_open",
  "discarded",
] as const;
export type SessionChanges = (typeof SESSION_CHANGES)[number];

export const ORIGIN_KINDS = ["owner", "channel", "automation", "delegation"] as const;
export type OriginKind = (typeof ORIGIN_KINDS)[number];

export const THREAD_KINDS = ["agent", "routine"] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];

/** Presence shown in the chat list: idle, a run is working, the conversation is being summed up, something waits on the owner, last run failed. */
export const THREAD_STATES = ["idle", "working", "compacting", "waiting", "error"] as const;
export type ThreadState = (typeof THREAD_STATES)[number];

/** Why a segment (one engine session) of a thread began. */
export const SEGMENT_REASONS = ["first", "new", "clear", "compact", "workspace_changed"] as const;
export type SegmentReason = (typeof SEGMENT_REASONS)[number];

export const WORKSPACE_SOURCE_KINDS = ["path", "clone"] as const;
export type WorkspaceSourceKind = (typeof WORKSPACE_SOURCE_KINDS)[number];

export const WORKSPACE_STATUSES = ["cloning", "ready", "error"] as const;
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];

export const NETWORK_POLICIES = ["off", "on"] as const;
export type NetworkPolicy = (typeof NETWORK_POLICIES)[number];

export const CREDENTIAL_TYPES = [
  "api_key",
  "bearer",
  "basic",
  "token",
  "ssh_key",
  "key_pair",
  "custom",
] as const;
export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

export const APPROVAL_ORIGINS = ["run", "automation", "session_action"] as const;
export type ApprovalOrigin = (typeof APPROVAL_ORIGINS)[number];

export const APPROVAL_STATUSES = ["pending", "approved", "denied", "expired", "cancelled"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const DECIDED_VIA = ["app", "channel"] as const;
export type DecidedVia = (typeof DECIDED_VIA)[number];

export const AUTOMATION_RUN_STATES = [
  "queued",
  "running",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
  "skipped",
] as const;
export type AutomationRunState = (typeof AUTOMATION_RUN_STATES)[number];

export const SKIP_REASONS = ["missed", "overlap", "budget"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export const NODE_STATES = [
  "pending",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "skipped",
] as const;
export type NodeState = (typeof NODE_STATES)[number];

/**
 * `deleted_chat`: the run cost of a chat the owner deleted, kept so the budget still counts it.
 * `voice`: the fast model of a voice call, counted toward the agent's week.
 */
export const SPEND_KINDS = ["router", "assist", "node", "deleted_chat", "voice"] as const;
export type SpendKind = (typeof SPEND_KINDS)[number];

export const PAGE_STATUSES = ["draft", "live", "unpublished"] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];

export const PAGE_TARGETS = ["local", "domain", "external"] as const;
export type PageTarget = (typeof PAGE_TARGETS)[number];

export const DEPLOYMENT_STATUSES = ["ready", "pruned"] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];

export const ACTOR_KINDS = ["owner", "automation", "channel", "system", "agent"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

// Orchestration. Mirrored in `@polvo/shared` (`orchestration.ts`); a db test compares the lists.

/** How a chat began: the owner opened it, a channel conversation made it, or a lead's `spawn`. */
export const THREAD_ORIGINS = ["owner", "channel", "child"] as const;
export type ThreadOrigin = (typeof THREAD_ORIGINS)[number];

// `scratch`: no copy, no branch, no merge; the child works in a scratch folder and its report is the result.
export const CHILD_KINDS = ["stacked", "independent", "scratch"] as const;
export type ChildKind = (typeof CHILD_KINDS)[number];

export const CHILD_STATES = [
  "queued",
  "running",
  "waiting",
  "reported",
  "conflicts",
  "in_review",
  "pr_open",
  "merged",
  "rejected",
  "stopped",
  "failed",
  "done",
] as const;
export type ChildState = (typeof CHILD_STATES)[number];
/** A run of the child chat exists. */
export const BUSY_CHILD_STATES = [
  "queued",
  "running",
  "waiting",
] as const satisfies readonly ChildState[];

export const CHECK_RESULTS = ["passed", "failed", "not_run"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export const REVIEW_KINDS = ["child_merge", "pull_request"] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

export const REVIEW_STATES = ["open", "approved", "rejected", "sent_back", "done"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

/**
 * A pull request proposal's life: `proposed` → `approved` → `publishing` → `open` → `merged` or
 * `closed`. Side exits: `failed` (the push or the open failed; retryable), `rejected` (owner),
 * `withdrawn` (whoever proposed it), `blocked` (a stacked one whose lower half will not land).
 */
export const PROPOSAL_STATES = [
  "proposed",
  "approved",
  "publishing",
  "open",
  "merged",
  "closed",
  "failed",
  "rejected",
  "withdrawn",
  "blocked",
] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];
/** At most one row in these states per chat and folder (`pr_proposals_live_uq`). */
export const LIVE_PROPOSAL_STATES = [
  "proposed",
  "approved",
  "publishing",
  "open",
  "blocked",
  "failed",
] as const satisfies readonly ProposalState[];
/** Wait on the owner. (An `open` row with commits not pushed yet waits too; the repo counts it.) */
export const WAITING_PROPOSAL_STATES = [
  "proposed",
  "failed",
  "blocked",
] as const satisfies readonly ProposalState[];

/** `folder`: into the folder's base branch. `stack`: into the parent proposal's remote branch. */
export const PROPOSAL_BASE_KINDS = ["folder", "stack"] as const;
export type ProposalBaseKind = (typeof PROPOSAL_BASE_KINDS)[number];

export const PROPOSERS = ["agent", "owner"] as const;
export type Proposer = (typeof PROPOSERS)[number];

/** A chat folder's pull request on GitHub (`session_work.pr_state`). Draft is its own column. */
export const WORK_PR_STATES = ["open", "merged", "closed"] as const;
export type WorkPrState = (typeof WORK_PR_STATES)[number];

/** The checks on a chat folder's head (`session_work.checks_state`). `unknown`: not readable. */
export const WORK_CHECKS_STATES = ["passing", "failing", "running", "none", "unknown"] as const;
export type WorkChecksState = (typeof WORK_CHECKS_STATES)[number];

/** Why the egress proxy refused a connection (`run_egress.reason`), as `egress/proxy.ts` says. */
export const EGRESS_REFUSALS = [
  "auth",
  "method",
  "bad_target",
  "port",
  "local_name",
  "not_allowlisted",
  "dns",
  "private_address",
  "limit",
  "connect",
] as const;
export type EgressRefusal = (typeof EGRESS_REFUSALS)[number];

export const PERMISSION_RULE_SCOPES = ["agent", "workspace"] as const;
export type PermissionRuleScope = (typeof PERMISSION_RULE_SCOPES)[number];

export const CHANGE_PROPOSAL_KINDS = ["skill", "agent_prompt", "automation", "agent_hire"] as const;
export const CHANGE_PROPOSAL_STATES = ["open", "approved", "changes_requested", "rejected", "withdrawn"] as const;
export type ChangeProposalKind = typeof CHANGE_PROPOSAL_KINDS[number];
export type ChangeProposalState = typeof CHANGE_PROPOSAL_STATES[number];

/** Where a saved system prompt came from: the first snapshot, an owner edit, an approved proposal or a rollback. */
export const PROMPT_VERSION_SOURCES = ["initial", "owner", "proposal", "rollback"] as const;
export type PromptVersionSource = (typeof PROMPT_VERSION_SOURCES)[number];
