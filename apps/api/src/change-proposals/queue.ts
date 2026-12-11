import { listChangeProposals } from "@polvo/db";
import type { ChangeProposalKind } from "@polvo/db";
import { changeProposalPayloads } from "@polvo/shared";
import type { SpaceRef } from "@polvo/kernel";
import type { QueueSource, QueueEntry } from "@polvo/engine";
import type { proposalDecisions } from "./service.js";
import type { ChangeProposalHandler } from "./types.js";

/**
 * Open change proposals as review queue entries. It reads the rows only: the card fetches each
 * proposal's detail itself (`GET /api/change-proposals/:id`), so one proposal whose kind has no
 * handler, or whose target cannot be read, never fails the whole queue.
 */
export function changeProposalSource(
  service: ReturnType<typeof proposalDecisions>,
  handlers: ChangeProposalHandler<ChangeProposalKind>[] = [],
): QueueSource {
  return {
    name: "change_proposals",
    async entries(space) {
      const rows = await service.list(space, { states: ["open"] });
      // The summaries carry no payload: read it only for a kind whose question depends on it.
      const asking = new Map(handlers.filter((h) => h.asks).map((h) => [h.kind, h.asks as (space: SpaceRef, p: { targetId: string | null; payload: unknown }) => Promise<string>]));
      const payloads = new Map(
        asking.size
          ? (await listChangeProposals(space, { states: ["open"] })).map((r) => [r.id, r.payload])
          : [],
      );
      const asksOf = async (row: (typeof rows)[number]): Promise<string> => {
        const asks = asking.get(row.kind);
        try {
          const payload = changeProposalPayloads[row.kind].parse(payloads.get(row.id));
          return (await asks?.(space, { targetId: row.targetId, payload })) ?? "Apply this change?";
        } catch {
          // ignore: an unreadable payload only costs the specific question; the card shows why.
          return "Apply this change?";
        }
      };
      const questions = await Promise.all(rows.map(asksOf));
      return rows.map(
        (row, i): QueueEntry => ({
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
          asks: questions[i]!,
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
