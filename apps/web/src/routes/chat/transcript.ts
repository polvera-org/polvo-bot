import type { AutomationRun, SessionDetail, ThreadItem, ThreadTranscript } from "../../api";
import { replayRun, type LiveRun } from "./liveRun";

/** One thing in the scroll, oldest first. */
export type TranscriptItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; run: LiveRun }
  | {
      kind: "divider";
      id: string;
      reason: Extract<ThreadItem, { kind: "divider" }>["reason"];
      at: string;
    }
  | { kind: "routine_run"; id: string; run: AutomationRun; summary: string | null; at: string };

/**
 * A session's history: each owner message, then the run it started rebuilt from its events. The
 * live run (streamed separately) is left out so it isn't drawn twice.
 */
export function buildTranscript(
  detail: Pick<SessionDetail, "messages" | "events">,
  liveRunId: string | null,
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const messages = [...detail.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const m of messages) {
    items.push({ kind: "user", id: m.id, text: m.text });
    if (m.runId && m.runId !== liveRunId) {
      const run = replayRun(m.runId, detail.events);
      if (run.lastSeq > 0) items.push({ kind: "assistant", id: `run-${m.runId}`, run });
    }
  }
  return items;
}

/** A thread's scroll: the same, across every segment, with dividers and routine run cards. */
export function buildThreadScroll(
  transcript: Pick<ThreadTranscript, "items" | "events">,
  liveRunId: string | null,
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  for (const it of transcript.items) {
    if (it.kind === "divider") {
      items.push({ kind: "divider", id: it.id, reason: it.reason, at: it.at });
    } else if (it.kind === "routine_run") {
      items.push({ kind: "routine_run", id: it.id, run: it.run, summary: it.summary, at: it.at });
    } else {
      const m = it.message;
      items.push({ kind: "user", id: m.id, text: m.text });
      if (m.runId && m.runId !== liveRunId) {
        const run = replayRun(m.runId, transcript.events);
        if (run.lastSeq > 0) items.push({ kind: "assistant", id: `run-${m.runId}`, run });
      }
    }
  }
  return items;
}
