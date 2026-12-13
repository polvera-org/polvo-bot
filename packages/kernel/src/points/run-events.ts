// The run-event vocabulary (architecture 5.2) with zod schemas, plus the thread dividers from the
// direction file. A run's transcript is an append-only log keyed (runId, seq); the same events are
// stored, streamed over SSE and replayed.
//
// Types are inferred from the schemas, so the two cannot drift.
import { z } from "zod";

import { END_REASONS, RUN_STATES, STEP_KINDS } from "./harness.js";

export const runStateSchema = z.enum(RUN_STATES);
export const endReasonSchema = z.enum(END_REASONS);

const count = z.number().int().nonnegative();
const detailSchema = z.strictObject({ label: z.string(), value: z.string() });

// --- tool rows -------------------------------------------------------------------------------

/** What kind of work a tool call is (`STEP_KINDS`), set on the server per transport. */
export const stepKindSchema = z.enum(STEP_KINDS);

/** One file of an edit. Text: the changed region plus 3 lines of context. */
export const toolDiffSchema = z.union([
  z.strictObject({
    path: z.string(),
    /** Absent: a new file, or the harness did not say (cli Write). */
    oldText: z.string().optional(),
    newText: z.string(),
    /**
     * 1-based line within the oldText the harness sent where this oldText starts; it is the file's
     * line only when the harness sent the whole file (an Edit sends a fragment). Absent: unknown or 1.
     */
    startLine: z.number().int().positive().optional(),
  }),
  /** Path only. sensitive: SAFE-5 path. binary: a NUL in either text. too_large: over a cap. */
  z.strictObject({ path: z.string(), omitted: z.enum(["sensitive", "binary", "too_large"]) }),
]);
export type ToolDiff = z.infer<typeof toolDiffSchema>;

/** What a terminal call printed: its redacted tail. */
export const toolOutputSchema = z.strictObject({
  /** The last ≤4096 characters, redacted. */
  text: z.string(),
  /** True when earlier output was cut. */
  truncated: z.boolean(),
  exitCode: z.number().int().optional(),
});
export type ToolOutput = z.infer<typeof toolOutputSchema>;

// --- cards -----------------------------------------------------------------------------------

/** The closed card set (architecture 2.4). Adding a kind is a change to `shared` and `apps/web`. */
export const cardSchema = z.discriminatedUnion("kind", [
  /** The general-purpose card: title, markdown body, labelled fields, links. */
  z.strictObject({
    kind: z.literal("document"),
    title: z.string(),
    body: z.string(),
    fields: z.array(detailSchema).optional(),
    links: z.array(z.strictObject({ label: z.string(), url: z.string() })).optional(),
  }),
  z.strictObject({ kind: z.literal("link"), title: z.string(), url: z.string() }),
  z.strictObject({
    kind: z.literal("page"),
    pageName: z.string(),
    version: z.number().int().positive(),
    previewUrl: z.string(),
    liveUrl: z.string().optional(),
  }),
  /** For approvals with no run (routine threads). */
  z.strictObject({ kind: z.literal("approval"), approvalId: z.string() }),
  z.strictObject({
    kind: z.literal("automation_run"),
    automationId: z.string(),
    automationRunId: z.string(),
  }),
  /**
   * A voice call that ended (voice design 7), posted in the agent's chat at hang-up: the call
   * session, when it started and how long it took, the work handed off in it, whether the engine
   * has carried it to the agent's next turn yet, and the voice model's summary of it when one was
   * written (optional: older cards have none).
   */
  z.strictObject({
    kind: z.literal("call"),
    callSessionId: z.string(),
    startedAt: z.string(),
    durationMs: count,
    tasks: z.array(
      z.strictObject({
        title: z.string(),
        state: z.enum(["running", "done", "failed", "stopped"]),
        sessionId: z.string(),
      }),
    ),
    carried: z.boolean(),
    summary: z.string().optional(),
  }),
]);
export type Card = z.infer<typeof cardSchema>;
export const CARD_KINDS = ["document", "link", "page", "approval", "automation_run", "call"] as const;
export type CardKind = Card["kind"];

// --- final report ----------------------------------------------------------------------------

/** CHAT-15. */
export const finalReportSchema = z.strictObject({
  state: runStateSchema,
  endReason: endReasonSchema.nullable(),
  summary: z.string(),
  files: z.array(
    z.strictObject({
      path: z.string(),
      status: z.enum(["added", "modified", "deleted", "renamed"]),
      additions: count,
      deletions: count,
      /** A sensitive file: counted, never shown (SAFE-5). */
      hidden: z.boolean(),
    }),
  ),
  additions: count,
  deletions: count,
  costMicrousd: count,
  estimated: z.boolean(),
  turns: count,
  durationMs: z.number().nonnegative(),
});
export type FinalReport = z.infer<typeof finalReportSchema>;

// --- threads ---------------------------------------------------------------------------------

/**
 * Why a thread segment began. `new`: `/new` (earlier messages stay above the divider). `clear`:
 * `/clear` (earlier messages are hidden). `compact`: the engine summarised a full segment and
 * carried the summary over. `workspace-changed`: the owner picked another workspace.
 */
export const SEGMENT_REASONS = ["new", "clear", "compact", "workspace-changed"] as const;
export const segmentReasonSchema = z.enum(SEGMENT_REASONS);
export type SegmentReason = (typeof SEGMENT_REASONS)[number];

// --- notices ---------------------------------------------------------------------------------

export const NOTICE_CODES = [
  "workspace",
  "router_skipped",
  "guard_refused",
  "commits_folded",
  "restart",
  "budget_warning",
  "harness_note",
  /** Delegation: a helper was refused, stopped with its caller, or its end was written after a restart. */
  "delegation_refused",
  "delegation_stopped",
  "delegation_interrupted",
  /** A run's own test database could not be made; it runs without one. */
  "test_db_unavailable",
  /** The run works without asking (design 9.3), or the agent's setting is on and the gate said no, and why. */
  "autonomy",
  /** The host allowed an agent's permission request itself (`Harness.approvals: "auto"`), and what. */
  "auto_approved",
] as const;
export const noticeCodeSchema = z.enum(NOTICE_CODES);
export type NoticeCode = (typeof NOTICE_CODES)[number];

// --- events ----------------------------------------------------------------------------------

export const runEventBodySchema = z.discriminatedUnion("type", [
  /** Lifecycle. The first event is `queued`; the last is a terminal status and nothing follows it. */
  z.strictObject({
    type: z.literal("run.status"),
    status: runStateSchema,
    endReason: endReasonSchema.optional(),
    error: z.string().optional(),
  }),
  /**
   * A divider: this run is the first of a new segment of its thread. Second event of that run,
   * right after `queued`. Not emitted for a thread's first segment (index 0).
   */
  z.strictObject({
    type: z.literal("segment.started"),
    threadId: z.string(),
    segmentIndex: z.number().int().positive(),
    reason: segmentReasonSchema,
    /** The session of the segment this one follows. */
    previousSessionId: z.string().nullable(),
    /**
     * The note carried into this segment: a compaction's summary (`compact`), or the hand-over
     * note of a harness or model switch (`new`). Never for `clear`.
     */
    summary: z.string().optional(),
  }),
  /** The pick for a segment, in its first run (CHAT-3, CHAT-4). A quiet line in the thread. */
  z.strictObject({
    type: z.literal("router.picked"),
    harness: z.string(),
    model: z.string(),
    source: z.enum(["owner", "router", "fallback", "agent_default"]),
    reason: z.string(),
  }),
  /** Streamed assistant text; `messageId` groups the deltas of one message. */
  z.strictObject({ type: z.literal("text.delta"), messageId: z.string(), text: z.string() }),
  z.strictObject({ type: z.literal("text.done"), messageId: z.string() }),
  z.strictObject({
    type: z.literal("tool.started"),
    toolCallId: z.string(),
    name: z.string(),
    origin: z.enum(["harness", "app"]),
    summary: z.string(),
    input: z.unknown().optional(),
    kind: stepKindSchema.optional(),
    diff: z.array(toolDiffSchema).optional(),
  }),
  /**
   * What an open call learned after it started. Each field it carries replaces that field on the
   * step; a field it leaves out stays as it was. Never after the call's `tool.finished`.
   */
  z.strictObject({
    type: z.literal("tool.updated"),
    toolCallId: z.string(),
    summary: z.string().optional(),
    kind: stepKindSchema.optional(),
    input: z.unknown().optional(),
    diff: z.array(toolDiffSchema).optional(),
  }),
  z.strictObject({
    type: z.literal("tool.progress"),
    toolCallId: z.string(),
    message: z.string(),
  }),
  z.strictObject({
    type: z.literal("tool.finished"),
    toolCallId: z.string(),
    name: z.string(),
    ok: z.boolean(),
    summary: z.string().optional(),
    error: z.string().optional(),
    durationMs: z.number().nonnegative().optional(),
    /** A terminal call's output only. */
    output: toolOutputSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("approval.requested"),
    approvalId: z.string(),
    toolCallId: z.string().optional(),
    action: z.string(),
    summary: z.string(),
    details: z.array(detailSchema).optional(),
    expiresAt: z.string(),
  }),
  z.strictObject({
    type: z.literal("approval.resolved"),
    approvalId: z.string(),
    status: z.enum(["approved", "denied", "expired", "cancelled"]),
    via: z.enum(["app", "channel"]).optional(),
  }),
  /** In the parent's log. The child is its own session and run with its own log. */
  z.strictObject({
    type: z.literal("delegation.started"),
    delegationId: z.string(),
    toAgentId: z.string(),
    childSessionId: z.string(),
    childRunId: z.string(),
    task: z.string(),
  }),
  z.strictObject({
    type: z.literal("delegation.finished"),
    delegationId: z.string(),
    state: runStateSchema,
    summary: z.string(),
    costMicrousd: count,
  }),
  /** In a queued run's own log: how many queued runs start before it. 0 means it is next. */
  z.strictObject({ type: z.literal("run.queue"), ahead: count }),
  /** In the lead's log, written by `spawn`. */
  z.strictObject({
    type: z.literal("child.started"),
    childId: z.string(),
    childThreadId: z.string(),
    agentId: z.string(),
    title: z.string(),
    kind: z.enum(["stacked", "independent", "scratch"]),
    branch: z.string().nullable(),
    /** At most 2000 characters. */
    task: z.string(),
  }),
  /** In the lead's log, written by `merge_child` when the merge happened inside the call. */
  z.strictObject({
    type: z.literal("child.merged"),
    childId: z.string(),
    childThreadId: z.string(),
    title: z.string(),
    sha: z.string(),
    files: count,
    additions: count,
    deletions: count,
  }),
  /** In the lead's log, written by `merge_child` when it made a review item. */
  z.strictObject({
    type: z.literal("review.requested"),
    reviewItemId: z.string(),
    childId: z.string(),
    childThreadId: z.string(),
    title: z.string(),
    kind: z.enum(["child_merge", "pull_request"]),
    reasons: z.array(z.string()),
    files: count,
    lines: count,
  }),
  z.strictObject({
    type: z.literal("card"),
    toolCallId: z.string().optional(),
    card: cardSchema,
  }),
  /** Cumulative for the run. At most once a second and once at the end. */
  z.strictObject({
    type: z.literal("usage"),
    turns: count,
    costMicrousd: count,
    estimated: z.boolean(),
    /** A subscription run: what its own tokens would cost on the API. Not in `costMicrousd`. */
    apiEquivalentMicrousd: count.optional(),
    inputTokens: count.optional(),
    outputTokens: count.optional(),
    cacheReadTokens: count.optional(),
    cacheWriteTokens: count.optional(),
    /** Tokens the conversation holds now, when the harness reports context usage. */
    contextTokens: count.optional(),
    contextLimitTokens: z.number().int().positive().optional(),
  }),
  z.strictObject({
    type: z.literal("usage.request"),
    requestIndex: z.number().int().positive(),
    mode: z.enum(["delta", "total"]),
    inputTokens: count,
    outputTokens: count,
    cacheReadTokens: count.optional(),
    cacheWriteTokens: count.optional(),
    costMicrousd: count,
    estimated: z.boolean(),
    contextTokens: count.optional(),
  }),
  /** A divider: the harness compacted its own context and the segment continues. */
  z.strictObject({
    type: z.literal("context.compacted"),
    trigger: z.enum(["auto", "manual"]),
    preTokens: count.optional(),
    /** Tokens after compacting, when the harness says; `postTokensEstimated` when it guessed. */
    postTokens: count.optional(),
    postTokensEstimated: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal("notice"),
    code: noticeCodeSchema,
    message: z.string(),
    toolCallId: z.string().optional(),
    toolName: z.string().optional(),
    rule: z.string().optional(),
    matchedText: z.string().optional(),
  }),
  /** Immediately before the terminal `run.status`. */
  z.strictObject({ type: z.literal("report"), report: finalReportSchema }),
  z.strictObject({ type: z.literal("error"), message: z.string() }),
]);
export type RunEventBody = z.infer<typeof runEventBodySchema>;

const envelopeShape = {
  runId: z.string().min(1),
  /** Starts at 1, no gaps. */
  seq: z.number().int().positive(),
  /** ISO time the event was numbered. */
  at: z.string().min(1),
};

export type RunEvent = { runId: string; seq: number; at: string } & RunEventBody;

/** One stored event. Wire form over SSE: `id: <seq>`, `event: <type>`, `data: <this as JSON>`. */
export const runEventSchema = z.discriminatedUnion(
  "type",
  runEventBodySchema.options.map((o) => (o as z.ZodObject).extend(envelopeShape)) as unknown as [
    z.ZodObject,
    ...z.ZodObject[],
  ],
) as unknown as z.ZodType<RunEvent>;

/** Every event type, in the order a client should register SSE listeners. */
export const RUN_EVENT_TYPES = [
  "run.status",
  "segment.started",
  "router.picked",
  "text.delta",
  "text.done",
  "tool.started",
  "tool.updated",
  "tool.progress",
  "tool.finished",
  "approval.requested",
  "approval.resolved",
  "delegation.started",
  "delegation.finished",
  "run.queue",
  "child.started",
  "child.merged",
  "review.requested",
  "card",
  "usage",
  "usage.request",
  "context.compacted",
  "notice",
  "report",
  "error",
] as const satisfies readonly RunEventBody["type"][];
export type RunEventType = RunEventBody["type"];

/** The body of one event type: `RunEventOf<'tool.started'>`. */
export type RunEventOf<T extends RunEventType> = Extract<RunEventBody, { type: T }>;

/** Structural guard for events arriving over the wire. */
export const isRunEvent = (v: unknown): v is RunEvent => runEventSchema.safeParse(v).success;
