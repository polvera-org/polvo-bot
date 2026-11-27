/*
 * The team picture, as plain data and a pure function: who has work on each pass of the loop and
 * what travels on which line. OrgDiagram.tsx only draws what this says.
 */
import type { PolvoExpression } from "@polvo/ui";

import type { CastId } from "../cast";
import { ORG_STEPS, type OrgStepId } from "../content";
import { reached } from "../lib/script";

export type OrgAgentId = Exclude<CastId, "polvo">;

/** Who gets the work on each pass. Polvo picks the agents the job needs, not all of them. */
export const ORG_ROUNDS: readonly (readonly OrgAgentId[])[] = [
  ["scout", "pixel"],
  ["juno", "quill"],
  ["scout", "quill"],
];

export type OrgPacket = "none" | "down" | "up";

export interface OrgView {
  /** The agents this pass of the loop hands work to. */
  busy: readonly OrgAgentId[];
  /** What travels on the line between you and Polvo. */
  ownerLine: OrgPacket;
  /** What travels on the curves to the busy agents. */
  curves: OrgPacket;
  polvo: PolvoExpression;
  /** The state of an agent that has work this pass. Everyone else is idle. */
  agent: PolvoExpression;
}

export function orgView(step: OrgStepId, round: number): OrgView {
  const busy = ORG_ROUNDS[((round % ORG_ROUNDS.length) + ORG_ROUNDS.length) % ORG_ROUNDS.length]!;
  const at = (target: OrgStepId) => reached(ORG_STEPS, step, target);
  let polvo: PolvoExpression = "idle";
  if (step === "ask") polvo = "thinking";
  if (step === "handoff") polvo = "talking";
  if (step === "work" || step === "report") polvo = "working";
  if (step === "answer") polvo = "talking";
  if (step === "hold") polvo = "done";
  let agent: PolvoExpression = "idle";
  if (at("handoff")) agent = "working";
  if (at("report")) agent = "done";
  return {
    busy,
    ownerLine: step === "ask" ? "down" : step === "answer" ? "up" : "none",
    curves: step === "handoff" ? "down" : step === "report" ? "up" : "none",
    polvo,
    agent,
  };
}
