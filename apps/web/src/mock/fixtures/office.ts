import type { OfficeRow } from "../domains/office";
import { AGENT, SPACE } from "./ids";

const owner = { kind: "owner" as const, agentId: null };
const agent = (agentId: string) => ({ kind: "agent" as const, agentId });

/**
 * Who is running right now, per space, for `/office` (plan "office", step office-proto). Names
 * are looked up when the office is read, so a renamed agent reads right.
 *
 * polvera, the space the demo opens on:
 * - Reviewer runs three at once, for Lesson Writer and Researcher (both lines glow).
 * - Researcher runs once, for Lesson Writer.
 * - Lesson Writer runs once, for you.
 * - Zine Editor has one run waiting for a free place.
 *
 * Five running and one waiting here; the machine's other waiting run is the queued child in the
 * orchestration fixture (`capacity`: six slots, five busy, two waiting).
 */
export const office = (): OfficeRow[] => [
  {
    id: SPACE.polvera,
    spaceId: SPACE.polvera,
    agents: [
      {
        agentId: AGENT.polReview,
        running: 3,
        waiting: 0,
        workingFor: [agent(AGENT.polLesson), agent(AGENT.polResearch)],
      },
      {
        agentId: AGENT.polResearch,
        running: 1,
        waiting: 0,
        workingFor: [agent(AGENT.polLesson)],
      },
      { agentId: AGENT.polLesson, running: 1, waiting: 0, workingFor: [owner] },
      { agentId: AGENT.polZine, running: 0, waiting: 1, workingFor: [owner] },
    ],
  },
];
