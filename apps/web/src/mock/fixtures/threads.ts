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
  [threadOf(AGENT.caciCopy)]: ago(0, 5),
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
    const marks: ThreadRow["marks"] = segments
      .filter((s) => s.segmentIndex > 0)
      .map((s: SessionRowX) => ({
        id: fid(K.misc, 900_000 + rows.length * 10 + s.segmentIndex),
        at: s.createdAt,
        segmentIndex: s.segmentIndex,
        // The engine summarised a full conversation and carried on in a new one.
        reason: s.segmentReason === "compact" ? ("compact" as const) : ("new" as const),
      }));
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
