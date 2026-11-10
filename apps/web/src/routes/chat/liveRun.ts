import type {
  ApprovalDecision,
  ApprovalDetail,
  DiffFileSummary,
  RunEvent,
  RunState,
} from "@polvo/shared";

import { isTerminal } from "../../api/sse";

export interface ToolResultInfo {
  ok: boolean;
  output?: unknown;
  errorCode?: string;
  errorMessage?: string;
  durationMs?: number;
}

/** One thing drawn in an assistant turn, in arrival order. */
export type Block =
  | { kind: "text"; id: string; text: string; done: boolean }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: unknown;
      /** Latest plain-language progress line while the call runs. */
      progress?: string;
      result?: ToolResultInfo;
    }
  | {
      kind: "approval";
      id: string;
      approvalId: string;
      action: string;
      summary: string;
      details: ApprovalDetail[];
      decision?: ApprovalDecision;
    }
  | {
      kind: "delegation";
      id: string;
      toAgentId: string;
      prompt: string;
      childSessionId: string | null;
      result?: { ok: boolean; summary: string };
    }
  | { kind: "diff"; id: string; files: DiffFileSummary[]; additions: number; deletions: number };

export interface LiveRun {
  runId: string;
  lastSeq: number;
  status: RunState;
  blocks: Block[];
  error: { code: string; message: string } | null;
  costUsd: number | null;
}

export const newLiveRun = (runId: string, status: RunState = "queued"): LiveRun => ({
  runId,
  lastSeq: 0,
  status,
  blocks: [],
  error: null,
  costUsd: null,
});

export const isActiveStatus = (s: RunState): boolean => !isTerminal(s);

const mapBlock = (blocks: Block[], match: (b: Block) => boolean, fn: (b: Block) => Block) =>
  blocks.map((b) => (match(b) ? fn(b) : b));

/**
 * Pure, idempotent by seq: replaying events after a reconnect never duplicates blocks. The same
 * reducer draws the live run and rebuilds history on reload, so both always look the same.
 */
export function applyRunEvent(run: LiveRun, e: RunEvent): LiveRun {
  if (e.runId !== run.runId || e.seq <= run.lastSeq) return run;
  const next: LiveRun = { ...run, lastSeq: e.seq };
  switch (e.type) {
    case "run.status":
      next.status = e.status;
      if (e.error) next.error = e.error;
      return next;
    case "text.delta": {
      const exists = run.blocks.some((b) => b.kind === "text" && b.id === e.messageId);
      next.blocks = exists
        ? mapBlock(
            run.blocks,
            (b) => b.kind === "text" && b.id === e.messageId,
            (b) => (b.kind === "text" ? { ...b, text: b.text + e.text } : b),
          )
        : [...run.blocks, { kind: "text", id: e.messageId, text: e.text, done: false }];
      return next;
    }
    case "text.done":
      next.blocks = mapBlock(
        run.blocks,
        (b) => b.kind === "text" && b.id === e.messageId,
        (b) => (b.kind === "text" ? { ...b, done: true } : b),
      );
      return next;
    case "tool.started":
      next.blocks = [
        ...run.blocks,
        { kind: "tool", id: e.toolCallId, name: e.name, input: e.input },
      ];
      return next;
    case "tool.progress":
      next.blocks = mapBlock(
        run.blocks,
        (b) => b.kind === "tool" && b.id === e.toolCallId && !b.result,
        (b) => (b.kind === "tool" ? { ...b, progress: e.message } : b),
      );
      return next;
    case "tool.finished": {
      const result: ToolResultInfo = {
        ok: e.ok,
        ...(e.output !== undefined ? { output: e.output } : {}),
        ...(e.error ? { errorCode: e.error.code, errorMessage: e.error.message } : {}),
        ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
      };
      const exists = run.blocks.some((b) => b.kind === "tool" && b.id === e.toolCallId);
      next.blocks = exists
        ? mapBlock(
            run.blocks,
            (b) => b.kind === "tool" && b.id === e.toolCallId,
            (b) => (b.kind === "tool" ? { ...b, result } : b),
          )
        : [...run.blocks, { kind: "tool", id: e.toolCallId, name: e.name, input: null, result }];
      return next;
    }
    case "diff.summary":
      next.blocks = [
        ...run.blocks.filter((b) => b.kind !== "diff"),
        {
          kind: "diff",
          id: `diff-${run.runId}`,
          files: e.files,
          additions: e.additions,
          deletions: e.deletions,
        },
      ];
      return next;
    case "approval.requested":
      next.blocks = [
        ...run.blocks,
        {
          kind: "approval",
          id: `approval-${e.approvalId}`,
          approvalId: e.approvalId,
          action: e.action,
          summary: e.summary,
          details: e.details ?? [],
        },
      ];
      return next;
    case "approval.resolved":
      next.blocks = mapBlock(
        run.blocks,
        (b) => b.kind === "approval" && b.approvalId === e.approvalId,
        (b) => (b.kind === "approval" ? { ...b, decision: e.decision } : b),
      );
      return next;
    case "delegation.started":
      next.blocks = [
        ...run.blocks,
        {
          kind: "delegation",
          id: `delegation-${e.delegationId}`,
          toAgentId: e.toAgentId,
          prompt: e.prompt,
          childSessionId: e.childSessionId,
        },
      ];
      return next;
    case "delegation.finished":
      next.blocks = mapBlock(
        run.blocks,
        (b) => b.kind === "delegation" && b.id === `delegation-${e.delegationId}`,
        (b) => (b.kind === "delegation" ? { ...b, result: { ok: e.ok, summary: e.summary } } : b),
      );
      return next;
    case "usage":
      if (e.costUsd !== undefined) next.costUsd = e.costUsd;
      return next;
    case "error":
      next.error = e.error;
      return next;
  }
}

/** Folds a run's recorded events (any order) into its final state: history replay. */
export function replayRun(runId: string, events: readonly RunEvent[]): LiveRun {
  return events
    .filter((e) => e.runId === runId)
    .sort((a, b) => a.seq - b.seq)
    .reduce(applyRunEvent, newLiveRun(runId, "succeeded"));
}
