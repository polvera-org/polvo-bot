import type { ChangeProposal, ChangeProposalKind } from "@polvo/db";
import type { HostTool } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import type { ChangeProposalDetail } from "@polvo/shared";

export type ProposalPayload<K extends ChangeProposalKind> = Extract<
  ChangeProposalDetail,
  { kind: K }
>["payload"];
export interface Target {
  hash: string | null;
  snapshot: ChangeProposalDetail["current"];
}
export interface ChangeProposalHandler<K extends ChangeProposalKind> {
  kind: K;
  validate(space: SpaceRef, targetId: string | null, payload: ProposalPayload<K>): Promise<void>;
  readTarget(space: SpaceRef, targetId: string | null): Promise<Target | null>;
  describe(
    space: SpaceRef,
    proposal: ChangeProposal,
    current: Target | null,
  ): Promise<{ summaryLines: string[] }>;
  apply(
    space: SpaceRef,
    targetId: string | null,
    payload: ProposalPayload<K>,
    by: { userId: string; proposerAgentId: string | null },
    /**
     * The proposal being approved: its id and reason, and the target hash the owner reviewed
     * (what the service checked the target against), for a handler that re-checks in its own
     * transaction.
     */
    proposal: { id: string; reason: string; expectedHash: string | null },
  ): Promise<{ targetId: string; appliedVersion: string }>;
  /** The queue entry's question, when it depends on what is proposed. Default: "Apply this change?". */
  asks?: (
    space: SpaceRef,
    proposal: { targetId: string | null; payload: ProposalPayload<K> },
  ) => Promise<string>;
  tools: HostTool[];
}

/**
 * A handler of one kind, as the service holds it (a list over every kind). Sound because the
 * service parses a payload with its own kind's schema before it hands it to that kind's handler.
 */
export function registered<K extends ChangeProposalKind>(
  handler: ChangeProposalHandler<K>,
): ChangeProposalHandler<ChangeProposalKind> {
  return handler as unknown as ChangeProposalHandler<ChangeProposalKind>;
}
