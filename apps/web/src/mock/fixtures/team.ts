import type { EdgeRow } from "../types";
import { fid } from "../ids";
import { AGENT, ago, K, SPACE } from "./ids";

const edge = (n: number, spaceId: string, fromAgentId: string, toAgentId: string): EdgeRow => ({
  id: fid(K.edge, n),
  spaceId,
  fromAgentId,
  toAgentId,
  createdAt: ago(10),
});

/** Who may delegate to whom. */
export const edges = (): EdgeRow[] => [
  edge(101, SPACE.caci, AGENT.caciShop, AGENT.caciStock),
  edge(102, SPACE.caci, AGENT.caciShop, AGENT.caciCopy),
  edge(201, SPACE.polvera, AGENT.polLesson, AGENT.polResearch),
  edge(202, SPACE.polvera, AGENT.polLesson, AGENT.polReview),
  edge(203, SPACE.polvera, AGENT.polResearch, AGENT.polReview),
  edge(301, SPACE.muse, AGENT.museBuilder, AGENT.museReviewer),
  edge(302, SPACE.muse, AGENT.museRelease, AGENT.museBuilder),
];
