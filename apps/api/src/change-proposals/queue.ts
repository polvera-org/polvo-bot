import type { QueueSource, QueueEntry } from "@polvo/engine";
import type { proposalDecisions } from "./service.js";

/**
 * Open change proposals as review queue entries. It reads the rows only: the card fetches each
 * proposal's detail itself (`GET /api/change-proposals/:id`), so one proposal whose kind has no
 * handler, or whose target cannot be read, never fails the whole queue.
 */
export function changeProposalSource(service: ReturnType<typeof proposalDecisions>): QueueSource {
  return {
    name: "change_proposals",
    async entries(space) {
      const rows = await service.list(space, { states: ["open"] });
      return rows.map(
        (row): QueueEntry => ({
          id: `change:${row.id}`,
          kind: "change",
          sourceId: row.id,
          title: row.title,
          from: {
            kind: "chat",
            threadId: row.sourceThreadId,
            agentId: row.proposerAgentId,
            label: "Proposed change",
          },
          asks: "Apply this change?",
          details: [
            { label: "Target", value: row.targetId ?? `New ${row.kind}` },
            { label: "Reason", value: row.reason },
            { label: "Proposed by", value: row.proposerAgentId ?? "Deleted agent" },
          ],
          actions: ["approve", "send_back", "reject", "open"],
          blocking: false,
          state: "waiting",
          problem: null,
          since: new Date(row.createdAt),
          expiresAt: null,
          link: row.sourceThreadId ? `/chat/${row.sourceThreadId}` : "/review",
        }),
      );
    },
  };
}
