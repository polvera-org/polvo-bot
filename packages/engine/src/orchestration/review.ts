// STUB of the `spawn` step. `merge-review` fills it (design 12.5): the owner's review queue.
import type { SpaceRef } from "@polvo/kernel";
import type { ChildKind, ChildState, ReviewKind, ReviewState } from "@polvo/db";

import { EngineError } from "../core/errors.js";
import type { MergeOutcome } from "./merge.js";
import type { Ctx } from "./service.js";

/** The fields of the shared `ReviewItemDto`, with `Date` where the DTO has an ISO string. */
export interface ReviewView {
  id: string;
  kind: ReviewKind;
  state: ReviewState;
  reasons: string[];
  files: number;
  lines: number;
  note: string | null;
  child: {
    id: string;
    threadId: string;
    title: string;
    agentId: string;
    agentName: string;
    kind: ChildKind;
    state: ChildState;
    branch: string | null;
  };
  lead: { threadId: string; agentId: string; agentName: string; title: string };
  workspaceName: string | null;
  prUrl: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

export interface ReviewService {
  /** State open or approved, oldest first. */
  list(space: SpaceRef): Promise<ReviewView[]>;
  count(space: SpaceRef): Promise<number>;
  decide(
    space: SpaceRef,
    itemId: string,
    o: {
      decision: "approve" | "reject" | "send_back" | "done";
      note?: string;
      by: { userId: string };
    },
  ): Promise<{ item: ReviewView; outcome: MergeOutcome | null }>;
}

const notYet = () =>
  Promise.reject(new EngineError("unavailable", "The review queue is not available yet."));

export function createReviewService(_ctx: Ctx): ReviewService {
  return { list: notYet, count: notYet, decide: notYet };
}
