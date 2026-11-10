import type { ApiErrorBody } from "./errors.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). Adapted from dex `run-events.ts`.
 *
 * A run is one turn of a session: the harness works on a prompt and the host records what it
 * reports as an append-only, sequenced event stream. The same stream feeds the live SSE view
 * (`GET /runs/:id/events?after=<seq>`) and the transcript on reload, so replay is free.
 *
 * Sent over SSE as `event: <type>`, `data: <JSON>`, `id: <seq>`.
 */

export type RunState =
  | "queued"
  | "running"
  | "awaiting_approval" // paused on an approval request
  | "succeeded" // terminal
  | "failed" // terminal
  | "canceled"; // terminal

export const RUN_STATES: readonly RunState[] = [
  "queued",
  "running",
  "awaiting_approval",
  "succeeded",
  "failed",
  "canceled",
];
export const TERMINAL_RUN_STATES: readonly RunState[] = ["succeeded", "failed", "canceled"];
export const isTerminalRunState = (s: RunState): boolean => TERMINAL_RUN_STATES.includes(s);

/** One labelled line on an approval card (command, path, target branch). */
export interface ApprovalDetail {
  label: string;
  value: string;
}

export type ApprovalDecision = "approve" | "deny" | "expired";

/** A changed file in a session's worktree, as summarised after a run. */
export interface DiffFileSummary {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
}

/** Every event type, in the order a client should register SSE listeners. */
export const RUN_EVENT_TYPES = [
  "run.status",
  "text.delta",
  "text.done",
  "tool.started",
  "tool.progress",
  "tool.finished",
  "diff.summary",
  "approval.requested",
  "approval.resolved",
  "delegation.started",
  "delegation.finished",
  "usage",
  "error",
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

export type RunEventBody =
  /** Lifecycle. A terminal status (succeeded / failed / canceled) is the run finished / failed. */
  | { type: "run.status"; status: RunState; error?: ApiErrorBody["error"] }
  /** Streamed assistant text; `messageId` groups the deltas of one message. */
  | { type: "text.delta"; messageId: string; text: string }
  | { type: "text.done"; messageId: string }
  /** The harness called a tool (its own, or one of ours through the MCP proxy). */
  | { type: "tool.started"; toolCallId: string; name: string; input: unknown }
  /** Plain-language progress from a running tool (redacted). */
  | { type: "tool.progress"; toolCallId: string; message: string }
  | {
      type: "tool.finished";
      toolCallId: string;
      name: string;
      ok: boolean;
      output?: unknown;
      error?: { code: string; message: string };
      durationMs?: number;
    }
  /** What the run changed in the session worktree (uncommitted). */
  | {
      type: "diff.summary";
      files: DiffFileSummary[];
      additions: number;
      deletions: number;
    }
  /** The run is paused until the owner decides (`POST /runs/:id/approvals/:approvalId`). */
  | {
      type: "approval.requested";
      approvalId: string;
      action: string;
      summary: string;
      details?: ApprovalDetail[];
    }
  | { type: "approval.resolved"; approvalId: string; decision: ApprovalDecision }
  /** Host-mediated delegation to another agent (allowed by a delegation edge). */
  | {
      type: "delegation.started";
      delegationId: string;
      toAgentId: string;
      prompt: string;
      /** The child session the delegate works in, when it has one. */
      childSessionId: string | null;
    }
  | {
      type: "delegation.finished";
      delegationId: string;
      ok: boolean;
      summary: string;
    }
  /** Cost and usage, cumulative for the run. `estimated` when the harness reports none. */
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      costUsd?: number;
      estimated?: boolean;
    }
  | { type: "error"; error: ApiErrorBody["error"] };

export type RunEvent = { runId: string; seq: number } & RunEventBody;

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
