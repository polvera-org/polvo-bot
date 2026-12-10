import type { ChangeProposalDetail } from "@polvo/shared";
import type { Scoped } from "../types";
import { fid } from "../ids";
import { AGENT, SPACE } from "./ids";

export function changeProposals(): Scoped<ChangeProposalDetail>[] {
  const time = new Date().toISOString();
  return [
    {
      spaceId: SPACE.mavu,
      id: fid(14, 523),
      title: "Clarify review instructions",
      reason: "Ask for a test result with each review.",
      kind: "agent_prompt",
      state: "open",
      proposerAgentId: AGENT.mavuReviewer,
      targetId: AGENT.mavuReviewer,
      proposerRunId: null,
      sourceThreadId: null,
      supersedesId: null,
      baseHash: "initial",
      beforeSnapshot: "Review changes.",
      currentHash: "initial",
      current: "Review changes.",
      drifted: false,
      targetMissing: false,
      payload: { instructions: "Review changes and report the test result." },
      summaryLines: ["Ask for the test result."],
      createdAt: time,
      updatedAt: time,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      appliedVersion: null,
    },
  ];
}
