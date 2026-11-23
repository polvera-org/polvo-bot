import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/**
 * Tenant schema: per-space tables. Defined with `pgTable` (no pgSchema), so the generated
 * SQL is unqualified; `search_path` picks the `space_<hex>` schema. drizzle-kit reads this
 * file (and `./research.ts`) through `drizzle-tenant.config.ts`.
 *
 * Must NOT import from `./landlord.ts`. References to users live as plain text columns
 * without a foreign key, since users are in `public`.
 *
 * Money is integer micro-USD (`bigint`, read as a JS number: safe up to $9 billion).
 */

// ── Closed value sets ──────────────────────────────────────────────────────
// Stored as `text` with a check constraint. One list feeds both the constraint and the
// TypeScript type the repositories use, so they cannot drift. (Kept in this file because
// drizzle-kit's loader cannot follow `.js` imports between schema files.)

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

export const SESSION_KINDS = ["chat", "routine"] as const;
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

export const SPEND_KINDS = ["router", "assist", "node"] as const;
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

/** `bytea`: credential ciphertext, IV, tag. Round-trips as a Node Buffer through pg. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const timestamps = () => ({
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
const microusd = (name: string) => bigint(name, { mode: "number" });

/** `col in ('a', 'b')`, from a closed value list. Values are compile-time constants. */
function oneOf(col: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${col} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`;
}

/** Bundled-content provenance (section 3.5): where the row came from and whether it changed. */
function sourceColumns() {
  return {
    sourcePlugin: text("source_plugin"),
    sourceKey: text("source_key"),
    sourceVersion: text("source_version"),
    sourceHash: text("source_hash"),
    contentHash: text("content_hash"),
  };
}

/**
 * Ordering of everything that appears in a transcript (messages and runs). One sequence per
 * space schema: strictly increasing in allocation order, so a thread is paged by
 * `(thread_id, seq)` across all its segments. Column defaults bind to this schema's
 * sequence by OID when the migration runs with `search_path` pinned.
 */
export const transcriptSeq = pgSequence("transcript_seq", { startWith: 1, increment: 1 });

const transcriptSeqColumn = () =>
  bigint("seq", { mode: "number" })
    .notNull()
    .default(sql`nextval('transcript_seq')`);

// ── Space settings ─────────────────────────────────────────────────────────

/** Singleton (id = 1), created with the schema. Caps are micro-USD. */
export const spaceSettings = pgTable(
  "space_settings",
  {
    id: smallint("id").primaryKey().default(1),
    defaultAgentId: uuid("default_agent_id").references((): AnyPgColumn => agents.id, {
      onDelete: "set null",
    }),
    weekCapMicrousd: microusd("week_cap_microusd").notNull().default(150_000_000),
    runCapMicrousd: microusd("run_cap_microusd").notNull().default(5_000_000),
    agentWeekCapMicrousd: microusd("agent_week_cap_microusd").notNull().default(60_000_000),
    perCallCapMicrousd: microusd("per_call_cap_microusd").notNull().default(500_000),
    automationDailyCapMicrousd: microusd("automation_daily_cap_microusd")
      .notNull()
      .default(30_000_000),
    staleAfterDays: integer("stale_after_days").notNull().default(14),
    chatApprovalMinutes: integer("chat_approval_minutes").notNull().default(15),
    // Orchestration limits: past these a child's merge goes to the owner's review queue.
    mergeMaxLines: integer("merge_max_lines").notNull().default(1000),
    mergeMaxFiles: integer("merge_max_files").notNull().default(25),
    mergeMaxConflictFiles: integer("merge_max_conflict_files").notNull().default(5),
    // Live children per lead chat. 0 turns spawning off.
    maxChildren: integer("max_children").notNull().default(5),
    ...timestamps(),
  },
  (t) => [
    check("space_settings_singleton_check", sql`${t.id} = 1`),
    check(
      "space_settings_caps_check",
      sql`${t.weekCapMicrousd} >= 0 and ${t.runCapMicrousd} >= 0 and ${t.agentWeekCapMicrousd} >= 0 and ${t.perCallCapMicrousd} >= 0 and ${t.automationDailyCapMicrousd} >= 0`,
    ),
    check(
      "space_settings_orchestration_check",
      sql`${t.mergeMaxLines} >= 0 and ${t.mergeMaxFiles} >= 0 and ${t.mergeMaxConflictFiles} >= 0 and ${t.maxChildren} >= 0`,
    ),
  ],
);

// ── Workspaces ─────────────────────────────────────────────────────────────

/** A git repository the app mirrors (section 6.1). WS-3: name, base branch, network policy. */
export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Unique among live folders only: a removed (archived) folder frees its name.
    name: text("name").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourcePath: text("source_path"),
    cloneUrl: text("clone_url"),
    // Push URL for PRs, user-info stripped.
    remoteUrl: text("remote_url"),
    // Null until the mirror reports the repository's default branch.
    baseBranch: text("base_branch"),
    network: text("network").notNull().default("off"),
    cloneCredentialId: uuid("clone_credential_id").references((): AnyPgColumn => credentials.id, {
      onDelete: "set null",
    }),
    pushCredentialId: uuid("push_credential_id").references((): AnyPgColumn => credentials.id, {
      onDelete: "set null",
    }),
    status: text("status").notNull().default("cloning"),
    statusDetail: text("status_detail"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // Set when a plugin owns the workspace (contract G3): one per (plugin, key), e.g. a GitHub repo.
    managedByPlugin: text("managed_by_plugin"),
    managedKey: text("managed_key"),
    // The command `run_checks` runs in a copy of this folder. Written by the owner only.
    checkCommand: text("check_command"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("workspaces_name_live_uq").on(t.name).where(sql`${t.archivedAt} is null`),
    uniqueIndex("workspaces_managed_uq")
      .on(t.managedByPlugin, t.managedKey)
      .where(sql`${t.managedByPlugin} is not null`),
    check("workspaces_source_kind_check", oneOf(t.sourceKind, WORKSPACE_SOURCE_KINDS)),
    check(
      "workspaces_source_check",
      sql`(${t.sourceKind} = 'path' and ${t.sourcePath} is not null) or (${t.sourceKind} = 'clone' and ${t.cloneUrl} is not null)`,
    ),
    check("workspaces_network_check", oneOf(t.network, NETWORK_POLICIES)),
    check("workspaces_status_check", oneOf(t.status, WORKSPACE_STATUSES)),
  ],
);

// ── Agents, skills, grants, delegation ─────────────────────────────────────

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    // One line, shown to the router and in the picker.
    description: text("description").notNull().default(""),
    instructions: text("instructions").notNull().default(""),
    // Default harness and model when the router is skipped. Null = let the router pick.
    harness: text("harness"),
    model: text("model"),
    // AGT-5: the app tools this agent may call. Credentials are in `agent_credentials`.
    allowedTools: text("allowed_tools")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    avatarSeed: text("avatar_seed"),
    // Offered in chat. False = reachable only by delegation.
    directChat: boolean("direct_chat").notNull().default(true),
    defaultWorkspaceId: uuid("default_workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    // Null = the space default.
    runCapMicrousd: microusd("run_cap_microusd"),
    weekCapMicrousd: microusd("week_cap_microusd"),
    // Paused by the owner: starts no new run (chat, automation step, delegation) until resumed.
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    // May start child chats (`spawn`). Set by setup and the owner only, never by a bundle.
    canLead: boolean("can_lead").notNull().default(false),
    // "Work without asking" (workspace container design 9.3): the harness may skip its own
    // permission prompts, behind the engine's fail-closed gate. Off on every install. Set by the
    // owner's routes only (audited), never by a bundle or setup.
    autonomy: boolean("autonomy").notNull().default(false),
    ...sourceColumns(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("agents_slug_check", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`),
    check(
      "agents_caps_check",
      sql`(${t.runCapMicrousd} is null or ${t.runCapMicrousd} >= 0) and (${t.weekCapMicrousd} is null or ${t.weekCapMicrousd} >= 0)`,
    ),
    uniqueIndex("agents_slug_live_uq")
      .on(t.slug)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex("agents_source_uq")
      .on(t.sourcePlugin, t.sourceKey)
      .where(sql`${t.sourcePlugin} is not null and ${t.deletedAt} is null`),
  ],
);

export const skills = pgTable(
  "skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // SKILL.md frontmatter name. Space-unique: models address skills by name.
    name: text("name").notNull().unique(),
    description: text("description").notNull(),
    // SKILL.md body (markdown), frontmatter stripped.
    body: text("body").notNull().default(""),
    // Supporting files: [{ path, content }], bundled skills only in v1.
    files: jsonb("files")
      .notNull()
      .default(sql`'[]'::jsonb`),
    ...sourceColumns(),
    ...timestamps(),
  },
  (t) => [
    check("skills_name_check", sql`${t.name} ~ '^[a-z0-9][a-z0-9-]{0,63}$'`),
    uniqueIndex("skills_source_uq")
      .on(t.sourcePlugin, t.sourceKey)
      .where(sql`${t.sourcePlugin} is not null`),
  ],
);

export const agentSkills = pgTable(
  "agent_skills",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.skillId] }),
    index("agent_skills_skill_idx").on(t.skillId),
  ],
);

/** AGT-5: credentials an agent may cause host-side tools to use. */
export const agentCredentials = pgTable(
  "agent_credentials",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    credentialId: uuid("credential_id")
      .notNull()
      .references((): AnyPgColumn => credentials.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.credentialId] }),
    index("agent_credentials_credential_idx").on(t.credentialId),
  ],
);

/**
 * The agent's extra folders, in order. `agents.default_workspace_id` is the default (the run's
 * cwd) and is never listed here; these are reachable besides it.
 */
export const agentWorkspaces = pgTable(
  "agent_workspaces",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.workspaceId] }),
    index("agent_workspaces_workspace_idx").on(t.workspaceId),
  ],
);

/** DEL-1..3: who may delegate to whom. */
export const delegationEdges = pgTable(
  "delegation_edges",
  {
    fromAgentId: uuid("from_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    toAgentId: uuid("to_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.fromAgentId, t.toAgentId] }),
    check("delegation_edges_self_check", sql`${t.fromAgentId} <> ${t.toAgentId}`),
    index("delegation_edges_to_idx").on(t.toAgentId),
  ],
);

// ── Credentials and plugin state ───────────────────────────────────────────

/**
 * Encrypted secrets (SAFE-1), ported from dex. Plaintext is never stored: `ciphertext` /
 * `iv` / `auth_tag` are AES-256-GCM of a JSON bag of secret fields, keyed from the host env.
 * `secret_fields` names what the bag holds, never values; `hints` holds masked previews.
 * A plugin's secret settings field is a row with `plugin_id` + `slot` (PLG-9).
 */
export const credentials = pgTable(
  "credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    label: text("label").notNull().unique(),
    type: text("type").notNull().default("custom"),
    config: jsonb("config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    hints: jsonb("hints")
      .notNull()
      .default(sql`'{}'::jsonb`),
    notes: text("notes").notNull().default(""),
    secretFields: text("secret_fields")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    allowedHosts: text("allowed_hosts").array(),
    ciphertext: bytea("ciphertext").notNull(),
    iv: bytea("iv").notNull(),
    authTag: bytea("auth_tag").notNull(),
    keyVersion: integer("key_version").notNull().default(1),
    metadata: jsonb("metadata")
      .notNull()
      .default(sql`'{}'::jsonb`),
    pluginId: text("plugin_id"),
    slot: text("slot"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("credentials_type_check", oneOf(t.type, CREDENTIAL_TYPES)),
    check("credentials_slot_check", sql`(${t.pluginId} is null) = (${t.slot} is null)`),
    uniqueIndex("credentials_plugin_slot_uq")
      .on(t.pluginId, t.slot)
      .where(sql`${t.pluginId} is not null`),
  ],
);

export const pluginState = pgTable("plugin_state", {
  pluginId: text("plugin_id").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  config: jsonb("config")
    .notNull()
    .default(sql`'{}'::jsonb`),
  error: text("error"),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  /**
   * What the plugin keeps for itself (`SpaceContext.data`), such as the Cursor plugin's last
   * "Check continue" result. Not a setting: a settings save never writes it.
   */
  data: jsonb("data")
    .notNull()
    .default(sql`'{}'::jsonb`),
  ...timestamps(),
});

// ── Threads, sessions, messages, runs ──────────────────────────────────────

/**
 * The product's unit of conversation (a chat). An agent has one default chat (`is_default`)
 * and any number of others: opened by the owner, made by a channel conversation
 * (`origin_key`), or started by a lead's `spawn` (`parent_thread_id`). A routine has one.
 * A thread is an ordered list of segments; each segment is one session
 * (`sessions.thread_id`, `segment_index`). `cleared_before` is a transcript `seq`: items
 * with a lower seq are hidden after `/clear` (they stay in the database).
 */
export const threads = pgTable(
  "threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "restrict" }),
    automationId: uuid("automation_id")
      .unique("threads_automation_uq")
      .references((): AnyPgColumn => automations.id, { onDelete: "restrict" }),
    title: text("title").notNull().default(""),
    lastMessagePreview: text("last_message_preview").notNull().default(""),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    // Sort key of the chat list: bumped by any activity, starts at creation.
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    unreadCount: integer("unread_count").notNull().default(0),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    state: text("state").notNull().default("idle"),
    clearedBefore: bigint("cleared_before", { mode: "number" }),
    // The open segment. Null until the first message.
    currentSessionId: uuid("current_session_id").references((): AnyPgColumn => sessions.id, {
      onDelete: "set null",
    }),
    // Next segment_index to allocate (under the thread row lock).
    segmentCount: integer("segment_count").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // True for an agent's first chat. It never ends and is not archived by hand.
    isDefault: boolean("is_default").notNull().default(false),
    // The lead's chat, for a chat started with `spawn`.
    parentThreadId: uuid("parent_thread_id").references((): AnyPgColumn => threads.id, {
      onDelete: "set null",
    }),
    origin: text("origin").notNull().default("owner"),
    // `<channelId>:<conversationKey>` for a chat a channel made. Null otherwise.
    originKey: text("origin_key"),
    ...timestamps(),
  },
  (t) => [
    check("threads_kind_check", oneOf(t.kind, THREAD_KINDS)),
    check(
      "threads_ref_check",
      sql`(${t.kind} = 'agent' and ${t.agentId} is not null and ${t.automationId} is null) or (${t.kind} = 'routine' and ${t.automationId} is not null and ${t.agentId} is null)`,
    ),
    check("threads_state_check", oneOf(t.state, THREAD_STATES)),
    check("threads_unread_check", sql`${t.unreadCount} >= 0`),
    index("threads_activity_idx")
      .on(t.lastActivityAt.desc(), t.id.desc())
      .where(sql`${t.archivedAt} is null`),
    check("threads_origin_check", oneOf(t.origin, THREAD_ORIGINS)),
    check(
      "threads_default_check",
      sql`not ${t.isDefault} or (${t.kind} = 'agent' and ${t.parentThreadId} is null)`,
    ),
    check("threads_child_check", sql`(${t.origin} = 'child') = (${t.parentThreadId} is not null)`),
    check(
      "threads_origin_key_check",
      sql`(${t.origin} = 'channel') = (${t.originKey} is not null)`,
    ),
    uniqueIndex("threads_default_uq").on(t.agentId).where(sql`${t.isDefault}`),
    uniqueIndex("threads_origin_key_uq").on(t.originKey).where(sql`${t.origin} = 'channel'`),
    index("threads_agent_activity_idx").on(t.agentId, t.lastActivityAt.desc(), t.id.desc()),
    index("threads_parent_idx").on(t.parentThreadId),
  ],
);

// ── Orchestration: children and the review queue ──────────────────────────

/**
 * A child chat a lead started with `spawn`: its kind, task, state and the latest news for the
 * lead (`report`, delivered when `delivered_at` is set). `closed_at`: its copy is removed and its
 * chat archived; it never runs again.
 */
export const children = pgTable(
  "children",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    parentThreadId: uuid("parent_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    childThreadId: uuid("child_thread_id")
      .notNull()
      .unique("children_child_thread_uq")
      .references(() => threads.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    title: text("title").notNull().default(""),
    task: text("task").notNull(),
    state: text("state").notNull().default("queued"),
    // Stacked: the lead's tip when the child was cut. Independent: the base branch's tip.
    baseSha: text("base_sha"),
    // What the child may use: the lead's grants at spawn, intersected with the child agent's own.
    // The kernel's `Grants` shape, stored as it is:
    // { tools: string[]; credentials: string[] | "plugin_slots" }.
    grants: jsonb("grants")
      .$type<{ tools: string[]; credentials: string[] | "plugin_slots" }>()
      .notNull(),
    // The lead's run that called `spawn`. No foreign key: runs are pruned.
    spawnedByRunId: uuid("spawned_by_run_id"),
    // The child chat's latest run. No foreign key.
    lastRunId: uuid("last_run_id"),
    // The latest news for the lead: the child's last answer, or a host note. Redacted.
    report: text("report"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    checks: text("checks").notNull().default("not_run"),
    checksSha: text("checks_sha"),
    mergedSha: text("merged_sha"),
    prUrl: text("pr_url"),
    // Set when the child's copy is removed and its chat archived. A closed child never runs again.
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("children_kind_check", oneOf(t.kind, CHILD_KINDS)),
    check("children_state_check", oneOf(t.state, CHILD_STATES)),
    check("children_checks_check", oneOf(t.checks, CHECK_RESULTS)),
    check("children_self_check", sql`${t.parentThreadId} <> ${t.childThreadId}`),
    index("children_parent_idx").on(t.parentThreadId, t.createdAt),
    index("children_undelivered_idx")
      .on(t.parentThreadId)
      .where(sql`${t.reportedAt} is not null and ${t.deliveredAt} is null`),
  ],
);

/** An item in the owner's review queue: a child's merge past the limits, or an open pull request. */
export const reviewItems = pgTable(
  "review_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    childId: uuid("child_id")
      .notNull()
      .references(() => children.id, { onDelete: "cascade" }),
    // Reason codes, in the order they were found.
    reasons: text("reasons")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    files: integer("files").notNull().default(0),
    // Additions plus deletions.
    lines: integer("lines").notNull().default(0),
    // The tips the numbers were measured on. An approval is valid only for `child_sha`.
    childSha: text("child_sha"),
    leadSha: text("lead_sha"),
    state: text("state").notNull().default("open"),
    note: text("note"),
    // A user id from `public`. Plain text, no foreign key.
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("review_items_kind_check", oneOf(t.kind, REVIEW_KINDS)),
    check("review_items_state_check", oneOf(t.state, REVIEW_STATES)),
    check("review_items_counts_check", sql`${t.files} >= 0 and ${t.lines} >= 0`),
    index("review_items_state_idx").on(t.state, t.createdAt),
    uniqueIndex("review_items_live_uq")
      .on(t.childId, t.kind)
      .where(sql`${t.state} in ('open', 'approved')`),
  ],
);

// ── Pull request proposals ─────────────────────────────────────────────────

/**
 * A pull request proposal: this chat's branch, at `tip_sha`, should become a pull request into
 * `base_branch`. It shows on the lead chat (`lead_thread_id`; the chat itself when it is not a
 * child). Nothing is pushed until the owner approves it, and an approval holds for `tip_sha` only.
 * A `stack` proposal sits on `parent_id`: its base is the parent's remote branch.
 */
export const prProposals = pgTable(
  "pr_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadThreadId: uuid("lead_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    // The chat whose branch goes out.
    sourceThreadId: uuid("source_thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    // The segment the branch was read from.
    sessionId: uuid("session_id").references((): AnyPgColumn => sessions.id, {
      onDelete: "set null",
    }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    // Set when the source chat is a child.
    childId: uuid("child_id").references(() => children.id, { onDelete: "set null" }),
    // A stacked proposal: the one it sits on.
    parentId: uuid("parent_id").references((): AnyPgColumn => prProposals.id, {
      onDelete: "set null",
    }),
    // The local `agent/*` branch.
    branch: text("branch").notNull(),
    // `polvo/*` on the remote: chosen when proposed, fixed when published.
    remoteBranch: text("remote_branch"),
    baseKind: text("base_kind").notNull().default("folder"),
    // Resolved: the folder's base branch, or the parent's `remote_branch`.
    baseBranch: text("base_branch").notNull(),
    // What the owner approves. Any other tip makes the approval stale.
    tipSha: text("tip_sha").notNull(),
    // The merge base the numbers and the CI guard were measured from.
    baseSha: text("base_sha").notNull(),
    // The commit last pushed. An `open` row whose `tip_sha` differs has commits to send.
    pushedSha: text("pushed_sha"),
    // Already defused and redacted.
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    files: integer("files").notNull().default(0),
    // Additions plus deletions.
    lines: integer("lines").notNull().default(0),
    // Merge reason codes, shown as warnings.
    reasons: text("reasons")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    draft: boolean("draft").notNull().default(false),
    state: text("state").notNull().default("proposed"),
    proposedBy: text("proposed_by").notNull(),
    // Who wrote the title and body now on it: an agent (its writeup, or text it gave), or the
    // owner (typed or edited). The card labels agent text "Unverified".
    textBy: text("text_by").notNull().default("agent"),
    // The agent's run that proposed it. No foreign key: runs are pruned.
    runId: uuid("run_id"),
    prUrl: text("pr_url"),
    prNumber: integer("pr_number"),
    // The last failure, redacted.
    error: text("error"),
    // The owner's note, or the host's (for example why it went back to `proposed`).
    note: text("note"),
    // A user id from `public`. Plain text, no foreign key.
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // The last read of the pull request on GitHub.
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("pr_proposals_state_check", oneOf(t.state, PROPOSAL_STATES)),
    check("pr_proposals_base_kind_check", oneOf(t.baseKind, PROPOSAL_BASE_KINDS)),
    check("pr_proposals_proposed_by_check", oneOf(t.proposedBy, PROPOSERS)),
    check("pr_proposals_text_by_check", oneOf(t.textBy, PROPOSERS)),
    check("pr_proposals_counts_check", sql`${t.files} >= 0 and ${t.lines} >= 0`),
    check("pr_proposals_branch_check", sql`${t.branch} ~ '^agent/[a-z0-9-]+$'`),
    check(
      "pr_proposals_remote_branch_check",
      sql`${t.remoteBranch} is null or ${t.remoteBranch} ~ '^(agent|polvo)/'`,
    ),
    check("pr_proposals_pr_number_check", sql`${t.prNumber} is null or ${t.prNumber} > 0`),
    check("pr_proposals_self_check", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    index("pr_proposals_lead_idx").on(t.leadThreadId, t.createdAt),
    index("pr_proposals_parent_idx").on(t.parentId),
    index("pr_proposals_open_idx")
      .on(t.checkedAt)
      .where(sql`${t.state} = 'open'`),
    uniqueIndex("pr_proposals_live_uq")
      .on(t.sourceThreadId, t.workspaceId)
      .where(oneOf(t.state, LIVE_PROPOSAL_STATES)),
  ],
);

/**
 * One engine session (dex `chats`): one harness conversation id, one checkout, one pinned
 * harness and model. In a thread it is a segment. Delegated children have no thread.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull().default(""),
    kind: text("kind").notNull().default("chat"),
    // Null only for routine-thread sessions, which carry run cards, not harness runs.
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "restrict" }),
    // Null = scratch.
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    harness: text("harness"),
    model: text("model"),
    pickedBy: text("picked_by"),
    pickReason: text("pick_reason"),
    conversationId: text("conversation_id"),
    slug: text("slug"),
    branch: text("branch"),
    baseSha: text("base_sha"),
    tipSha: text("tip_sha"),
    checkoutPath: text("checkout_path"),
    changes: text("changes").notNull().default("none"),
    prUrl: text("pr_url"),
    parentSessionId: uuid("parent_session_id").references((): AnyPgColumn => sessions.id, {
      onDelete: "set null",
    }),
    rootSessionId: uuid("root_session_id").references((): AnyPgColumn => sessions.id, {
      onDelete: "set null",
    }),
    depth: integer("depth").notNull().default(0),
    originKind: text("origin_kind").notNull().default("owner"),
    originRef: jsonb("origin_ref"),
    automationId: uuid("automation_id").references((): AnyPgColumn => automations.id, {
      onDelete: "set null",
    }),
    threadId: uuid("thread_id").references(() => threads.id, { onDelete: "cascade" }),
    segmentIndex: integer("segment_index"),
    startedReason: text("started_reason"),
    // Carried into the segment: the compaction summary that seeded it.
    summary: text("summary"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    check("sessions_kind_check", oneOf(t.kind, SESSION_KINDS)),
    check("sessions_agent_check", sql`${t.kind} = 'routine' or ${t.agentId} is not null`),
    check(
      "sessions_picked_by_check",
      sql`${t.pickedBy} is null or ${oneOf(t.pickedBy, PICKED_BY)}`,
    ),
    check("sessions_changes_check", oneOf(t.changes, SESSION_CHANGES)),
    check("sessions_origin_kind_check", oneOf(t.originKind, ORIGIN_KINDS)),
    check("sessions_branch_check", sql`${t.branch} is null or ${t.branch} ~ '^agent/[a-z0-9-]+$'`),
    check("sessions_depth_check", sql`${t.depth} >= 0`),
    check(
      "sessions_segment_check",
      sql`(${t.threadId} is null) = (${t.segmentIndex} is null) and (${t.threadId} is null) = (${t.startedReason} is null)`,
    ),
    check(
      "sessions_started_reason_check",
      sql`${t.startedReason} is null or ${oneOf(t.startedReason, SEGMENT_REASONS)}`,
    ),
    index("sessions_activity_idx")
      .on(t.lastActivityAt.desc())
      .where(sql`${t.parentSessionId} is null`),
    uniqueIndex("sessions_thread_segment_uq").on(t.threadId, t.segmentIndex),
    index("sessions_parent_idx").on(t.parentSessionId),
    index("sessions_agent_idx").on(t.agentId),
  ],
);

/**
 * A session's checkout of one of its agent's extra folders. The `sessions` row keeps describing
 * the default folder; each extra one has its own branch, checkout and state here.
 */
export const sessionWorkspaces = pgTable(
  "session_workspaces",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => sessions.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    branch: text("branch").notNull(),
    baseSha: text("base_sha").notNull(),
    tipSha: text("tip_sha"),
    // Null once discarded.
    checkoutPath: text("checkout_path"),
    changes: text("changes").notNull().default("none"),
    prUrl: text("pr_url"),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.workspaceId] }),
    check("session_workspaces_changes_check", oneOf(t.changes, SESSION_CHANGES)),
    check("session_workspaces_branch_check", sql`${t.branch} ~ '^agent/[a-z0-9-]+$'`),
    index("session_workspaces_workspace_idx").on(t.workspaceId),
  ],
);

/**
 * What GitHub has of a chat folder's work, as the host's work watcher last read it with the host's
 * token (agent's computer design 8.4): the branch, the pull request and its checks. One row per
 * chat and folder. The checkout's own config is only a hint; nothing here comes from the run.
 */
export const sessionWork = pgTable(
  "session_work",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => sessions.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    remoteBranch: text("remote_branch"),
    remoteSha: text("remote_sha"),
    // The mirror's tip, and how many of its commits GitHub does not have yet.
    tipSha: text("tip_sha"),
    unpushed: integer("unpushed").notNull().default(0),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    prState: text("pr_state"),
    prDraft: boolean("pr_draft").notNull().default(false),
    prTitle: text("pr_title"),
    prBase: text("pr_base"),
    checksState: text("checks_state").notNull().default("unknown"),
    checksUrl: text("checks_url"),
    // Set when an adopt saw the agent rewrite history.
    rewrittenAt: timestamp("rewritten_at", { withTimezone: true }),
    // The watcher's last read of GitHub.
    seenAt: timestamp("seen_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.workspaceId] }),
    check("session_work_unpushed_check", sql`${t.unpushed} >= 0`),
    check("session_work_pr_number_check", sql`${t.prNumber} is null or ${t.prNumber} > 0`),
    check(
      "session_work_pr_state_check",
      sql`${t.prState} is null or ${oneOf(t.prState, WORK_PR_STATES)}`,
    ),
    check("session_work_checks_state_check", oneOf(t.checksState, WORK_CHECKS_STATES)),
    index("session_work_workspace_idx").on(t.workspaceId),
  ],
);

/**
 * What someone other than a harness said: the owner, an automation, the system, a channel.
 * `thread_id` is copied from the session at insert so a thread pages by `(thread_id, seq)`.
 */
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id").references(() => threads.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references((): AnyPgColumn => runs.id, { onDelete: "set null" }),
    seq: transcriptSeqColumn(),
    authorKind: text("author_kind").notNull(),
    authorRef: text("author_ref"),
    text: text("text").notNull().default(""),
    attachments: jsonb("attachments")
      .notNull()
      .default(sql`'[]'::jsonb`),
    card: jsonb("card"),
    status: text("status").notNull().default("sent"),
    idempotencyKey: text("idempotency_key").unique("messages_idempotency_uq"),
    ...timestamps(),
  },
  (t) => [
    check("messages_author_kind_check", oneOf(t.authorKind, AUTHOR_KINDS)),
    check("messages_status_check", oneOf(t.status, MESSAGE_STATUSES)),
    index("messages_session_seq_idx").on(t.sessionId, t.seq),
    index("messages_thread_seq_idx").on(t.threadId, t.seq),
    index("messages_queued_idx")
      .on(t.sessionId, t.seq)
      .where(sql`${t.status} = 'queued'`),
  ],
);

/** One harness execution. Its transcript is `run_events`. */
export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id").references(() => threads.id, { onDelete: "cascade" }),
    seq: transcriptSeqColumn(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "restrict" }),
    harness: text("harness").notNull(),
    model: text("model"),
    parentRunId: uuid("parent_run_id").references((): AnyPgColumn => runs.id, {
      onDelete: "set null",
    }),
    rootRunId: uuid("root_run_id"),
    depth: integer("depth").notNull().default(0),
    status: text("status").notNull().default("queued"),
    endReason: text("end_reason"),
    errorMessage: text("error_message"),
    // Snapshot taken at run start: { tools: string[], credentials: string[] }.
    grants: jsonb("grants")
      .notNull()
      .default(sql`'{"tools":[],"credentials":[]}'::jsonb`),
    limits: jsonb("limits")
      .notNull()
      .default(sql`'{}'::jsonb`),
    permission: text("permission"),
    turns: integer("turns").notNull().default(0),
    costMicrousd: microusd("cost_microusd").notNull().default(0),
    toolCostMicrousd: microusd("tool_cost_microusd").notNull().default(0),
    delegatedCostMicrousd: microusd("delegated_cost_microusd").notNull().default(0),
    costEstimated: boolean("cost_estimated").notNull().default(false),
    // A run on a subscription harness: its own cost is 0 above (no bill per token), and this is
    // what the same tokens would cost on the API. Null on a metered run.
    apiEquivMicrousd: microusd("api_equiv_microusd"),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    lastSeq: integer("last_seq").notNull().default(0),
    report: jsonb("report"),
    // The harness process group leader while the run is active (recovery signals it after a crash).
    pid: integer("pid"),
    // The binary that was started as `pid`. Recovery signals the group only if it still runs this.
    harnessCommand: text("harness_command"),
    // Where the run came from (`ORIGIN_KINDS`), so a list needs no join. Null on rows from before.
    origin: text("origin"),
    idempotencyKey: text("idempotency_key").unique("runs_idempotency_uq"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("runs_status_check", oneOf(t.status, RUN_STATES)),
    check("runs_origin_check", sql`${t.origin} is null or ${oneOf(t.origin, ORIGIN_KINDS)}`),
    check(
      "runs_end_reason_check",
      sql`${t.endReason} is null or ${oneOf(t.endReason, END_REASONS)}`,
    ),
    check(
      "runs_cost_check",
      sql`${t.costMicrousd} >= 0 and ${t.toolCostMicrousd} >= 0 and ${t.delegatedCostMicrousd} >= 0`,
    ),
    // CHAT-13: one active run per session.
    uniqueIndex("runs_one_active_uq")
      .on(t.sessionId)
      .where(sql`${t.status} in ('queued', 'running')`),
    index("runs_agent_created_idx").on(t.agentId, t.createdAt),
    index("runs_parent_idx").on(t.parentRunId),
    index("runs_thread_seq_idx").on(t.threadId, t.seq),
    index("runs_session_seq_idx").on(t.sessionId, t.seq),
    index("runs_created_idx").on(t.createdAt),
  ],
);

/** Append-only event log of a run, keyed `(run_id, seq)`. Ported unchanged from dex. */
export const runEvents = pgTable(
  "run_events",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    data: jsonb("data").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.seq] }),
    check("run_events_seq_check", sql`${t.seq} > 0`),
  ],
);

/**
 * Where a run's network went (agent's computer design, section 10): the egress proxy's decisions,
 * counted per host, port and verdict. Host names only: the proxy sees no path, query or body.
 * `reason` is null exactly when the connection was allowed.
 */
export const runEgress = pgTable(
  "run_egress",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    host: text("host").notNull(),
    port: integer("port").notNull(),
    allowed: boolean("allowed").notNull(),
    reason: text("reason"),
    connects: integer("connects").notNull().default(0),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.host, t.port, t.allowed] }),
    check("run_egress_host_check", sql`${t.host} = lower(${t.host})`),
    check("run_egress_port_check", sql`${t.port} >= 0 and ${t.port} <= 65535`),
    check("run_egress_connects_check", sql`${t.connects} >= 0`),
    check(
      "run_egress_reason_check",
      // `reason is not null` first: `null in (...)` is null, which a check lets through.
      sql`(${t.allowed} and ${t.reason} is null) or (not ${t.allowed} and ${t.reason} is not null and ${oneOf(t.reason, EGRESS_REFUSALS)})`,
    ),
    index("run_egress_last_idx").on(t.lastAt),
  ],
);

// ── Approvals ──────────────────────────────────────────────────────────────

/**
 * An approval bound to the exact action (`binding`). The decision is a compare-and-set on
 * `status = 'pending'`; consumption is a compare-and-set on `consumed_at is null`.
 */
export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    originKind: text("origin_kind").notNull(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    toolCallId: text("tool_call_id"),
    automationRunId: uuid("automation_run_id").references((): AnyPgColumn => automationRuns.id, {
      onDelete: "set null",
    }),
    nodeId: text("node_id"),
    sessionId: uuid("session_id").references(() => sessions.id, { onDelete: "set null" }),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    tool: text("tool"),
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    // [{ label, value }]
    details: jsonb("details")
      .notNull()
      .default(sql`'[]'::jsonb`),
    binding: jsonb("binding").notNull(),
    status: text("status").notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedVia: text("decided_via"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Where what asked came from (`ORIGIN_KINDS`): the run's origin, or `owner` for a session
    // action. Null on rows from before the column existed.
    origin: text("origin"),
    ...timestamps(),
  },
  (t) => [
    check("approvals_origin_kind_check", oneOf(t.originKind, APPROVAL_ORIGINS)),
    check("approvals_status_check", oneOf(t.status, APPROVAL_STATUSES)),
    check("approvals_origin_check", sql`${t.origin} is null or ${oneOf(t.origin, ORIGIN_KINDS)}`),
    check(
      "approvals_decided_via_check",
      sql`${t.decidedVia} is null or ${oneOf(t.decidedVia, DECIDED_VIA)}`,
    ),
    check("approvals_decided_check", sql`(${t.status} = 'pending') = (${t.decidedAt} is null)`),
    check("approvals_consumed_check", sql`${t.consumedAt} is null or ${t.status} = 'approved'`),
    index("approvals_status_expires_idx").on(t.status, t.expiresAt),
    index("approvals_run_idx").on(t.runId),
    index("approvals_automation_run_idx").on(t.automationRunId),
  ],
);

// ── Automations ────────────────────────────────────────────────────────────

/** A DAG stored as JSON (section 9). A routine is an automation with `enabled = true`. */
export const automations = pgTable(
  "automations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    enabled: boolean("enabled").notNull().default(false),
    graph: jsonb("graph")
      .notNull()
      .default(sql`'{"nodes":[],"edges":[]}'::jsonb`),
    version: integer("version").notNull().default(1),
    triggerType: text("trigger_type").notNull().default("core.manual"),
    requiresPlugins: text("requires_plugins")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    disabledReason: text("disabled_reason"),
    // Null = the space default.
    dailyCapMicrousd: microusd("daily_cap_microusd"),
    ...sourceColumns(),
    // A bundled automation installed once per instance (contract G10): the instance name (e.g.
    // a repo) and the params its `$param` slots were filled from. Null: the single copy.
    sourceInstance: text("source_instance"),
    sourceParams: jsonb("source_params"),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastRunStatus: text("last_run_status"),
    // Who last saved it and who last switched it on (landlord user ids). Null: the system or
    // nobody known. A routine gets the agent's computer only when both are the space's owner.
    updatedBy: text("updated_by"),
    enabledBy: text("enabled_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("automations_version_check", sql`${t.version} > 0`),
    check(
      "automations_last_run_status_check",
      sql`${t.lastRunStatus} is null or ${oneOf(t.lastRunStatus, AUTOMATION_RUN_STATES)}`,
    ),
    index("automations_enabled_idx")
      .on(t.enabled)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex("automations_source_uq")
      .on(t.sourcePlugin, t.sourceKey, sql`coalesce(${t.sourceInstance}, '')`)
      .where(sql`${t.sourcePlugin} is not null and ${t.deletedAt} is null`),
  ],
);

/** One firing. `(automation_id, trigger_key)` makes a firing happen exactly once (AUTO-6). */
export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    automationVersion: integer("automation_version").notNull(),
    // Snapshot at start: editing the automation never changes a run in flight.
    graph: jsonb("graph").notNull(),
    status: text("status").notNull().default("queued"),
    skipReason: text("skip_reason"),
    triggerType: text("trigger_type").notNull(),
    triggerKey: text("trigger_key").notNull(),
    triggerPayload: jsonb("trigger_payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    costMicrousd: microusd("cost_microusd").notNull().default(0),
    retryOf: uuid("retry_of").references((): AnyPgColumn => automationRuns.id, {
      onDelete: "set null",
    }),
    cardMessageId: uuid("card_message_id").references(() => messages.id, { onDelete: "set null" }),
    // Who pressed Run now or Retry (null: a trigger fired it). The agent's computer (design 2)
    // is lent to a hand-started run only when this is the space's owner (review N2).
    firedBy: text("fired_by"),
    // The routine's editors and content hash when this run snapshotted its graph (review N1):
    // the computer decision reads these, not the row as it is when the agent step starts.
    routineUpdatedBy: text("routine_updated_by"),
    routineEnabledBy: text("routine_enabled_by"),
    routineHash: text("routine_hash"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("automation_runs_status_check", oneOf(t.status, AUTOMATION_RUN_STATES)),
    check(
      "automation_runs_skip_check",
      sql`(${t.status} = 'skipped') = (${t.skipReason} is not null) and (${t.skipReason} is null or ${oneOf(t.skipReason, SKIP_REASONS)})`,
    ),
    uniqueIndex("automation_runs_trigger_uq").on(t.automationId, t.triggerKey),
    index("automation_runs_automation_created_idx").on(t.automationId, t.createdAt.desc()),
    index("automation_runs_active_idx")
      .on(t.status)
      .where(sql`${t.status} in ('queued', 'running')`),
  ],
);

export const automationNodeRuns = pgTable(
  "automation_node_runs",
  {
    automationRunId: uuid("automation_run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    status: text("status").notNull().default("pending"),
    attempt: integer("attempt").notNull().default(0),
    input: jsonb("input"),
    output: jsonb("output"),
    port: text("port"),
    error: text("error"),
    errorReason: text("error_reason"),
    waitKind: text("wait_kind"),
    waitRef: text("wait_ref"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    sessionId: uuid("session_id").references(() => sessions.id, { onDelete: "set null" }),
    agentRunId: uuid("agent_run_id").references(() => runs.id, { onDelete: "set null" }),
    costMicrousd: microusd("cost_microusd").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.automationRunId, t.nodeId] }),
    check("automation_node_runs_status_check", oneOf(t.status, NODE_STATES)),
    check(
      "automation_node_runs_wait_check",
      sql`${t.status} <> 'waiting' or (${t.waitKind} is not null and ${t.waitRef} is not null)`,
    ),
    index("automation_node_runs_wait_idx")
      .on(t.waitKind, t.waitRef)
      .where(sql`${t.status} = 'waiting'`),
    index("automation_node_runs_retry_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'pending' and ${t.nextAttemptAt} is not null`),
  ],
);

// ── Spend, channels ────────────────────────────────────────────────────────

/** Costs that belong to no run (router, AI help, tool nodes). */
export const spend = pgTable(
  "spend",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    ref: text("ref"),
    // The agent the cost was for (a router pick, a summary), when there is one.
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    microusd: microusd("microusd").notNull(),
    estimated: boolean("estimated").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    check("spend_kind_check", oneOf(t.kind, SPEND_KINDS)),
    check("spend_microusd_check", sql`${t.microusd} >= 0`),
    index("spend_created_idx").on(t.createdAt),
    index("spend_ref_idx").on(t.ref, t.createdAt),
    index("spend_agent_created_idx").on(t.agentId, t.createdAt),
  ],
);

/** A channel conversation (a Slack thread) ↔ a session. */
export const channelBindings = pgTable(
  "channel_bindings",
  {
    channelId: text("channel_id").notNull(),
    conversationKey: text("conversation_key").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    // Where replies go (a Slack channel id), next to the conversation key. Null until known.
    placeId: text("place_id"),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.conversationKey] })],
);

// ── Permission rules ───────────────────────────────────────────────────────

export const PERMISSION_RULE_SCOPES = ["agent", "workspace"] as const;
export type PermissionRuleScope = (typeof PERMISSION_RULE_SCOPES)[number];

/**
 * "Always allow" rules for the engine's `permission` tool: one harness tool and one subject (an
 * exact command, path or URL, or a prefix ending in `*`), for one agent or for one workspace.
 * Written only by the host from an approval card; an agent cannot grant itself one.
 */
export const permissionRules = pgTable(
  "permission_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scope: text("scope").notNull(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    pattern: text("pattern").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("permission_rules_scope_check", oneOf(t.scope, PERMISSION_RULE_SCOPES)),
    check(
      "permission_rules_target_check",
      sql`(${t.scope} = 'agent' and ${t.agentId} is not null) or (${t.scope} = 'workspace' and ${t.workspaceId} is not null)`,
    ),
    unique("permission_rules_uq")
      .on(t.scope, t.agentId, t.workspaceId, t.toolName, t.pattern)
      .nullsNotDistinct(),
  ],
);

/** Dedup of delivered inbound messages (SLK-5). */
export const channelInbound = pgTable(
  "channel_inbound",
  {
    channelId: text("channel_id").notNull(),
    externalId: text("external_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.externalId] })],
);

// ── Pages ──────────────────────────────────────────────────────────────────

/** dex `sites`. `live_deployment_id` is set exactly while live. */
export const pages = pgTable(
  "pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull().unique(),
    title: text("title").notNull(),
    status: text("status").notNull().default("draft"),
    liveDeploymentId: uuid("live_deployment_id").references((): AnyPgColumn => pageDeployments.id, {
      onDelete: "restrict",
    }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    sessionId: uuid("session_id").references(() => sessions.id, { onDelete: "set null" }),
    targetKind: text("target_kind").notNull().default("local"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("pages_name_check", sql`${t.name} ~ '^[a-z][a-z0-9-]{0,30}[a-z0-9]$'`),
    check("pages_status_check", oneOf(t.status, PAGE_STATUSES)),
    check("pages_target_check", oneOf(t.targetKind, PAGE_TARGETS)),
    check("pages_live_check", sql`(${t.status} = 'live') = (${t.liveDeploymentId} is not null)`),
  ],
);

/** dex `site_deployments`. Immutable once written; `version` is allocated per page. */
export const pageDeployments = pgTable(
  "page_deployments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    // sha256 over sorted `path:sha256`.
    checksum: text("checksum").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    fileCount: integer("file_count").notNull(),
    status: text("status").notNull().default("ready"),
    previewTokenHash: text("preview_token_hash").unique("page_deployments_preview_token_uq"),
    previewExpiresAt: timestamp("preview_expires_at", { withTimezone: true }),
    createdByRunId: uuid("created_by_run_id").references(() => runs.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("page_deployments_status_check", oneOf(t.status, DEPLOYMENT_STATUSES)),
    check("page_deployments_version_check", sql`${t.version} > 0`),
    check("page_deployments_size_check", sql`${t.sizeBytes} >= 0 and ${t.fileCount} >= 0`),
    uniqueIndex("page_deployments_page_version_uq").on(t.pageId, t.version),
  ],
);

// ── Audit ──────────────────────────────────────────────────────────────────

/** SAFE-11. Append-only: a trigger refuses UPDATE and DELETE (migration 0001). */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorKind: text("actor_kind").notNull(),
    actorRef: text("actor_ref"),
    action: text("action").notNull(),
    target: text("target"),
    detail: jsonb("detail")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    check("audit_log_actor_kind_check", oneOf(t.actorKind, ACTOR_KINDS)),
    index("audit_log_created_idx").on(t.createdAt.desc()),
    index("audit_log_target_idx").on(t.target, t.createdAt.desc()),
  ],
);
