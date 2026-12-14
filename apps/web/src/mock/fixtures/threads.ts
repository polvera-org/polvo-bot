import type { CompactionNumbers } from "@polvo/shared";

import { fid } from "../ids";
import type { SessionRowX } from "../domains/chat";
import type { AgentRow, AutomationRow, SessionRow, ThreadRow } from "../types";
import { AGENT, ago, AUTOMATION, K, routineThread, threadOf } from "./ids";

/**
 * When the owner last opened a thread. Anything that finished later counts as unread, so these
 * decide the badges in the chat list. Threads not listed were read a minute ago.
 */
const READ_AT: Record<string, string> = {
  // answered two hours ago, not opened since: one unread
  [threadOf(AGENT.polZine)]: ago(0, 6),
  // this morning's digest has not been looked at: one unread run card
  [routineThread(AUTOMATION.digest)]: ago(0, 12),
  // answered three hours ago: one unread
  [threadOf(AGENT.cobuCopy)]: ago(0, 5),
};

/**
 * Compactions with numbers, by thread and segment. The Builder's chat shows both kinds: the engine
 * summed it up when the harness could not (with the note that says why), and
 * later the harness compacted itself, with exact counts. The Zine Editor's compact divider has no
 * entry: it is a legacy one, drawn with no numbers.
 */
const COMPACTIONS: Record<string, { at: string; segmentIndex: number; compaction: CompactionNumbers }[]> = {
  [threadOf(AGENT.mavuBuilder)]: [
    {
      at: ago(0, 0, 45),
      segmentIndex: 1,
      compaction: {
        tokensBefore: 96_412,
        // The engine's after is the next run's first report: a count, not an estimate.
        tokensAfter: 14_800,
        path: "engine",
        trigger: "manual",
        summarySource: "transcript_clip",
        fallbackNotice:
          "Cursor cannot compact its own conversation, so Builder summed it up itself and carries on from that summary.",
      },
    },
    {
      at: ago(0, 0, 38),
      segmentIndex: 1,
      compaction: { tokensBefore: 136_307, tokensAfter: 28_400, path: "native", trigger: "auto" },
    },
  ],
};

/**
 * One thread per agent and per routine that is switched on. Segments are the agent's fixture
 * sessions in order; the last one is current. Dividers come from the segments themselves.
 */
export function threads(
  agents: AgentRow[],
  automations: AutomationRow[],
  sessions: SessionRow[],
): ThreadRow[] {
  const rows: ThreadRow[] = [];
  for (const agent of agents) {
    const id = threadOf(agent.id);
    const segments = sessions
      .filter((s) => s.threadId === id)
      .sort((a, b) => a.segmentIndex - b.segmentIndex);
    const current = segments[segments.length - 1];
    const compactions = COMPACTIONS[id] ?? [];
    const marks: ThreadRow["marks"] = segments
      .filter((s) => s.segmentIndex > 0)
      .map((s: SessionRowX) => {
        const found = compactions.find((c) => c.segmentIndex === s.segmentIndex);
        return {
          id: fid(K.misc, 900_000 + rows.length * 10 + s.segmentIndex),
          at: found && s.segmentReason === "compact" ? found.at : s.createdAt,
          segmentIndex: s.segmentIndex,
          // The engine summarised a full conversation and carried on in a new one.
          reason: s.segmentReason === "compact" ? ("compact" as const) : ("new" as const),
          ...(found && s.segmentReason === "compact" ? { compaction: found.compaction } : {}),
        };
      });
    // The harness's own compactions: the segment goes on, only the line is drawn.
    compactions.slice(1).forEach((c, i) =>
      marks.push({
        id: fid(K.misc, 950_000 + rows.length * 10 + i),
        at: c.at,
        segmentIndex: c.segmentIndex,
        reason: "compact",
        compaction: c.compaction,
      }),
    );
    rows.push({
      id,
      spaceId: agent.spaceId,
      kind: "agent",
      agentId: agent.id,
      automationId: null,
      currentSessionId: current?.id ?? null,
      segmentIndex: current?.segmentIndex ?? 0,
      visibleFrom: 0,
      readAt: READ_AT[id] ?? ago(0, 0, 1),
      marks,
      createdAt: agent.createdAt,
    });
  }
  for (const automation of automations.filter((a) => a.enabled)) {
    const id = routineThread(automation.id);
    rows.push({
      id,
      spaceId: automation.spaceId,
      kind: "routine",
      agentId: null,
      automationId: automation.id,
      currentSessionId: null,
      segmentIndex: 0,
      visibleFrom: 0,
      readAt: READ_AT[id] ?? ago(0, 0, 1),
      marks: [],
      createdAt: automation.createdAt,
    });
  }
  return rows;
}
