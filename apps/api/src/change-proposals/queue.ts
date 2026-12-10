import type { QueueSource, QueueEntry } from "@polvo/engine";
import type { proposalDecisions } from "./service.js";

export function changeProposalSource(service: ReturnType<typeof proposalDecisions>): QueueSource {
  return {
    name: "change_proposals",
    async entries(space) {
      const rows = await service.list(space, { states: ["open"] });
      return Promise.all(
        rows.map(async (row): Promise<QueueEntry> => {
          const detail = await service.get(space, row.id);
          return {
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
              ...detail.summaryLines.map((value) => ({ label: "Change", value })),
            ],
            actions: ["approve", "send_back", "reject", "open"],
            blocking: false,
            state: "waiting",
            problem: null,
            since: new Date(row.createdAt),
            expiresAt: null,
            link: row.sourceThreadId ? `/chat/${row.sourceThreadId}` : "/review",
          };
        }),
      );
    },
  };
}
