/**
 * PROVISIONAL (frozen at `contract-freeze`). The run-event vocabulary, as the engine speaks it.
 *
 * A run is one turn of a conversation: the agent works on a prompt and the host records what it
 * reports as an append-only log keyed `(runId, seq)`. The same events are stored, streamed
 * (`GET /runs/:id/events?after=<seq>`) and replayed on reload, so what the owner saw live is
 * exactly what the transcript shows later.
 *
 * Names and fields follow `packages/kernel` ("Run events" in its README, architecture 5.2), which
 * is the authority. This file is the browser-safe mirror the web app and the mock are typed
 * against. One addition the kernel does not have yet: the `image` card (see `Card`).
 *
 * Sent over SSE as `event: <type>`, `data: <JSON>`, `id: <seq>`.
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

export const TERMINAL_RUN_STATES: readonly RunState[] = [
  "succeeded",
  "failed",
  "cancelled",
  "capped",
  "timed_out",
];
export const isTerminalRunState = (s: string): boolean =>
  (TERMINAL_RUN_STATES as readonly string[]).includes(s);

/** Why a run ended, when it did not simply succeed. */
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

/** One labelled line on an approval card (command, path, target address). */
export interface ApprovalDetail {
  label: string;
  value: string;
}

export const APPROVAL_STATUSES = ["pending", "approved", "denied", "expired", "cancelled"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
/** How an approval ended. */
export type ApprovalOutcome = Exclude<ApprovalStatus, "pending">;

/** Why a thread segment began (the divider drawn above it). */
export const SEGMENT_REASONS = ["new", "clear", "compact", "workspace-changed"] as const;
export type SegmentReason = (typeof SEGMENT_REASONS)[number];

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
export type NoticeCode = (typeof NOTICE_CODES)[number];

/**
 * Notices the engine records for itself and the API leaves out of what it sends to the screen.
 * `router_skipped` is written on every new segment while no router key is set; the pick line
 * ("Using Claude Code · Sonnet") already says what was chosen.
 */
export const INTERNAL_NOTICE_CODES: readonly NoticeCode[] = ["router_skipped", "guard_refused"];
export const INTERNAL_EVENT_TYPES = ["usage.request"] as const;

/** A changed file, as the final report lists it. `hidden`: a sensitive file, counted, never shown. */
export interface ReportFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  hidden: boolean;
}

/** What a run amounted to. Sent immediately before the terminal `run.status`. */
export interface FinalReport {
  state: RunState;
  endReason: EndReason | null;
  summary: string;
  files: ReportFile[];
  additions: number;
  deletions: number;
  costMicrousd: number;
  estimated: boolean;
  turns: number;
  durationMs: number;
}

/** One piece of work handed off in a voice call, as its `call` card lists it. */
export interface CallCardTask {
  title: string;
  /** As it was when the card was posted; the app reads the live state when it draws the card. */
  state: "running" | "done" | "failed" | "stopped";
  /** The child session of the call the work runs in. */
  sessionId: string;
}

/**
 * A voice call that ended (voice calls plan §7, "Hang-up"), posted by the host in the agent's
 * chat with the agent as author. The message's text is "Call transcript: ..." for clients that
 * draw no cards; the transcript's lines are read from the call (`GET /api/calls/:id`).
 * `carried`: the engine has put the call (its summary, else its transcript) in front of the owner's
 * next message in that chat (once); until then it is false.
 */
export interface CallCard {
  kind: "call";
  callSessionId: string;
  /** ISO time the call started. */
  startedAt: string;
  durationMs: number;
  tasks: CallCardTask[];
  carried: boolean;
  /**
   * The summary the voice model wrote of the call at hang-up, for the agent. Absent: none was
   * written (a short call, no key, a model failure), and on cards posted before summaries.
   */
  summary?: string;
}

/**
 * The closed card set: things a run puts in the conversation that are more than text. Adding a
 * kind is a change here and in `apps/web`.
 */
export type Card =
  | {
      kind: "document";
      title: string;
      body: string;
      fields?: ApprovalDetail[];
      links?: { label: string; url: string }[];
    }
  | { kind: "link"; title: string; url: string }
  | { kind: "page"; pageName: string; version: number; previewUrl: string; liveUrl?: string }
  /** An approval with no run behind it (a routine's thread). */
  | { kind: "approval"; approvalId: string }
  | { kind: "automation_run"; automationId: string; automationRunId: string }
  /** PROVISIONAL, not in the kernel yet: a picture the agent made or found. */
  | { kind: "image"; url: string; alt: string; width?: number; height?: number }
  | CallCard;
export type CardKind = Card["kind"];

/**
 * What kind of work a tool call is, set on the server by each transport. A stored run from before
 * kinds has none: the web app falls back to the tool's name.
 */
export const STEP_KINDS = [
  "terminal",
  "edit",
  "read",
  "search",
  "web",
  "skill",
  "app",
  "other",
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/**
 * Pictures a chat shows when an agent reads one, by extension, with the type the API serves them
 * as (`GET /runs/:id/image`). Only types every browser draws in an `<img>`; an SVG is only ever an
 * image there, never inlined as markup.
 */
export const RUN_IMAGE_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
} as const satisfies Record<string, `image/${string}`>;
export type RunImageType = (typeof RUN_IMAGE_TYPES)[keyof typeof RUN_IMAGE_TYPES];

/** The largest picture the API serves from a run's folders. */
export const MAX_RUN_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * The type of the picture a path names, from its extension; null when it is not one of
 * `RUN_IMAGE_TYPES`. A hidden file (`.png`) and a folder (`shots.png/`) are not pictures.
 */
export function runImageType(path: string): RunImageType | null {
  const name = path.split(/[/\\]/).at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(RUN_IMAGE_TYPES, ext) ? RUN_IMAGE_TYPES[ext as keyof typeof RUN_IMAGE_TYPES] : null;
}

/**
 * One file of an edit. Text: the changed region plus 3 lines of context. Or the path only, when its
 * text is not kept: `sensitive` (a sensitive file, never shown), `binary`, `too_large`.
 */
export type ToolDiff =
  | {
      path: string;
      /** Absent: a new file, or the harness did not say. */
      oldText?: string;
      newText: string;
      /**
       * 1-based line within the `oldText` the harness sent where this `oldText` starts; it is the
       * file's line only when the harness sent the whole file (an Edit sends a fragment). Absent:
       * unknown or 1.
       */
      startLine?: number;
    }
  | { path: string; omitted: "sensitive" | "binary" | "too_large" };

/** What a terminal call printed: the last 4096 characters at most, redacted. */
export interface ToolOutput {
  text: string;
  /** True when earlier output was cut. */
  truncated: boolean;
  exitCode?: number;
}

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
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

export type RunEventBody =
  /** Lifecycle. The first event is `queued`; the last is a terminal status. */
  | { type: "run.status"; status: RunState; endReason?: EndReason; error?: string }
  /**
   * This run is the first of a new segment of its thread: second event, right after `queued`.
   * Never sent for a thread's first segment.
   */
  | {
      type: "segment.started";
      threadId: string;
      segmentIndex: number;
      reason: SegmentReason;
      previousSessionId: string | null;
      /** A compaction's summary (`compact`), or a harness or model switch's hand-over note (`new`). */
      summary?: string;
    }
  /** What the conversation thinks with, decided in the first run of a segment. */
  | {
      type: "router.picked";
      harness: string;
      model: string;
      source: "owner" | "router" | "fallback" | "agent_default";
      reason: string;
    }
  /** Streamed assistant text; `messageId` groups the deltas of one message. */
  | { type: "text.delta"; messageId: string; text: string }
  | { type: "text.done"; messageId: string }
  /**
   * The agent used a tool: its own (`harness`) or one of ours (`app`). `summary` says what it is
   * doing in plain words ("Reading the brief"); `input` is the detail behind it.
   */
  | {
      type: "tool.started";
      toolCallId: string;
      name: string;
      origin: "harness" | "app";
      summary: string;
      input?: unknown;
      /** Absent on runs stored before kinds. */
      kind?: StepKind;
      /** Every file the call changes. */
      diff?: ToolDiff[];
    }
  /**
   * What an open call learned after it started (the command, once the agent sent it). Each field
   * it carries replaces that field on the step; a field it leaves out stays as it was.
   */
  | {
      type: "tool.updated";
      toolCallId: string;
      summary?: string;
      kind?: StepKind;
      input?: unknown;
      diff?: ToolDiff[];
    }
  /** Plain-language progress from a running tool. */
  | { type: "tool.progress"; toolCallId: string; message: string }
  | {
      type: "tool.finished";
      toolCallId: string;
      name: string;
      ok: boolean;
      /** What came of it, in plain words ("24 tests passed"). */
      summary?: string;
      error?: string;
      durationMs?: number;
      /** A terminal call's output only. */
      output?: ToolOutput;
    }
  /** The run waits until the owner decides (`POST /approvals/:id/decision`), or `expiresAt`. */
  | {
      type: "approval.requested";
      approvalId: string;
      toolCallId?: string;
      action: string;
      summary: string;
      details?: ApprovalDetail[];
      expiresAt: string;
    }
  | {
      type: "approval.resolved";
      approvalId: string;
      status: ApprovalOutcome;
      via?: "app" | "channel";
    }
  /** Work handed to another agent. The helper works in its own session with its own log. */
  | {
      type: "delegation.started";
      delegationId: string;
      toAgentId: string;
      childSessionId: string;
      childRunId: string;
      task: string;
    }
  | {
      type: "delegation.finished";
      delegationId: string;
      state: RunState;
      summary: string;
      costMicrousd: number;
    }
  /** In a queued run's own log: how many queued runs start before it. 0 means it is next. */
  | { type: "run.queue"; ahead: number }
  /** In the lead's log: a child chat was started (`spawn`). `task` is at most 2000 characters. */
  | {
      type: "child.started";
      childId: string;
      childThreadId: string;
      agentId: string;
      title: string;
      kind: "stacked" | "independent" | "scratch";
      branch: string | null;
      task: string;
    }
  /** In the lead's log: a child's work was merged inside the `merge_child` call. */
  | {
      type: "child.merged";
      childId: string;
      childThreadId: string;
      title: string;
      sha: string;
      files: number;
      additions: number;
      deletions: number;
    }
  /** In the lead's log: `merge_child` sent a child's merge to the owner's review queue. */
  | {
      type: "review.requested";
      reviewItemId: string;
      childId: string;
      childThreadId: string;
      title: string;
      kind: "child_merge" | "pull_request";
      reasons: string[];
      files: number;
      lines: number;
    }
  | { type: "card"; toolCallId?: string; card: Card }
  /** Cumulative for the run. Money is integer micro-USD. */
  | {
      type: "usage";
      turns: number;
      costMicrousd: number;
      estimated: boolean;
      /** A subscription run: what its own work would cost at API prices. Not money spent. */
      apiEquivalentMicrousd?: number;
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      /** How full the conversation is, when the program the agent thinks with reports it. */
      contextTokens?: number;
      contextLimitTokens?: number;
    }
  | {
      type: "usage.request";
      requestIndex: number;
      mode: "delta" | "total";
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      costMicrousd: number;
      estimated: boolean;
      contextTokens?: number;
    }
  /** The conversation was tidied up to make room, and carries on. */
  | {
      type: "context.compacted";
      trigger: "auto" | "manual";
      preTokens?: number;
      /** Whole-conversation tokens after, when the harness said. */
      postTokens?: number;
      /** True when `postTokens` is the harness's estimate, not a provider count. */
      postTokensEstimated?: boolean;
    }
  | {
      type: "notice";
      code: NoticeCode;
      message: string;
      toolCallId?: string;
      toolName?: string;
      rule?: string;
      matchedText?: string;
    }
  | { type: "report"; report: FinalReport }
  | { type: "error"; message: string };

/** The body of one event type: `RunEventOf<"tool.started">`. */
export type RunEventOf<T extends RunEventType> = Extract<RunEventBody, { type: T }>;

/** `at`: ISO time the event was numbered. Durations in the transcript come from it. */
export type RunEvent = { runId: string; seq: number; at: string } & RunEventBody;

/** Structural guard for events arriving over the wire. */
export function isRunEvent(v: unknown): v is RunEvent {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.type === "string" &&
    (RUN_EVENT_TYPES as readonly string[]).includes(o.type) &&
    typeof o.seq === "number" &&
    typeof o.runId === "string"
  );
}
