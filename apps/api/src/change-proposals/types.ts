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
    by: { userId: string },
  ): Promise<{ targetId: string; appliedVersion: string }>;
  tools: HostTool[];
}
