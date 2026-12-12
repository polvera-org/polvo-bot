import type { PromptVersion } from "@polvo/shared";

import { fid } from "../ids";
import type { Scoped } from "../types";
import { AGENT, SPACE } from "./ids";

/** The Code Reviewer's prompt over time: a first line, an owner edit, a rollback, the saved one. */
export function promptVersions(): Scoped<PromptVersion>[] {
  const day = 86_400_000;
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString();
  const v = (
    n: number,
    daysAgo: number,
    source: PromptVersion["source"],
    instructions: string,
    note: string | null,
  ): Scoped<PromptVersion> => ({
    spaceId: SPACE.mavu,
    id: fid(14, 6000 + n),
    agentId: AGENT.mavuReviewer,
    version: n,
    instructions,
    contentHash: `reviewer-hash-${n}`,
    source,
    proposalId: null,
    note,
    createdBy: "owner",
    createdAt: at(daysAgo),
  });
  return [
    v(1, 12, "initial", "Review the diff.", null),
    v(2, 9, "owner", "Look for bugs first, style last.\nBe polite.", null),
    v(3, 4, "proposal", "Look for bugs first, style last.\nBe polite and short.", "Reviews ran too long."),
    v(4, 2, "rollback", "Look for bugs first, style last.", "Rolled back to v2"),
  ];
}
