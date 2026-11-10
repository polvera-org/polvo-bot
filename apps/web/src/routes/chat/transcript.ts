import type { SessionDetail } from "../../api";
import { replayRun, type LiveRun } from "./liveRun";

export type TranscriptItem =
  { kind: "user"; id: string; text: string } | { kind: "assistant"; id: string; run: LiveRun };

/**
 * History, oldest first: each owner message, then the run it started rebuilt from its events.
 * The live run (streamed separately) is left out so it isn't drawn twice.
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
