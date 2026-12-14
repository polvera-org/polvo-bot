import { describe, expect, it } from "vitest";

import {
  AGENT_HIRE_MAX_OPEN,
  CHANGE_PROPOSAL_KINDS,
  changeProposalDetailSchema,
  changeProposalPayloads,
} from "../src/index.js";

const hire = changeProposalPayloads.agent_hire;
const draft = {
  name: "Lena",
  job: "Writes release notes",
  instructions: "You write short, plain release notes from merged pull requests.",
  harness: "claude",
  model: null,
  skills: ["0b3f6d9e-6a8c-4c1e-9a52-3f1f0c3c2a11"],
  perRunLimitUsd: 2,
  weeklyLimitUsd: null,
  gap: "Nobody on the team writes the changelog.",
};

describe("agent_hire proposals", () => {
  it("is a change proposal kind, capped at 3 open", () => {
    expect(CHANGE_PROPOSAL_KINDS).toContain("agent_hire");
    expect(AGENT_HIRE_MAX_OPEN).toBe(3);
  });

  it("accepts a full draft", () => {
    expect(hire.parse(draft)).toEqual(draft);
  });

  it("accepts null harness, model and limits", () => {
    const d = { ...draft, harness: null, model: null, perRunLimitUsd: null, weeklyLimitUsd: null };
    expect(hire.parse(d)).toEqual(d);
  });

  it.each([
    ["autonomy", true],
    ["canLead", true],
    ["credentialIds", ["0b3f6d9e-6a8c-4c1e-9a52-3f1f0c3c2a12"]],
    ["workspaceIds", ["0b3f6d9e-6a8c-4c1e-9a52-3f1f0c3c2a13"]],
    ["defaultWorkspaceId", "0b3f6d9e-6a8c-4c1e-9a52-3f1f0c3c2a13"],
    ["allowedTools", ["Bash"]],
    ["somethingElse", 1],
  ])("refuses the field %s", (key, value) => {
    expect(hire.safeParse({ ...draft, [key]: value }).success).toBe(false);
  });

  it.each(["name", "job", "instructions", "harness", "model", "skills", "gap"])(
    "needs %s",
    (key) => {
      const d: Record<string, unknown> = { ...draft };
      delete d[key];
      expect(hire.safeParse(d).success).toBe(false);
    },
  );

  it("refuses a blank gap, a non-uuid skill and a negative limit", () => {
    expect(hire.safeParse({ ...draft, gap: "  " }).success).toBe(false);
    expect(hire.safeParse({ ...draft, skills: ["writer"] }).success).toBe(false);
    expect(hire.safeParse({ ...draft, weeklyLimitUsd: -1 }).success).toBe(false);
  });

  it("is a detail the queue can carry", () => {
    const now = new Date().toISOString();
    const parsed = changeProposalDetailSchema.parse({
      id: "p1",
      kind: "agent_hire",
      state: "open",
      targetId: null,
      title: "Hire Lena",
      reason: "The changelog has no owner.",
      baseHash: null,
      proposerAgentId: "a1",
      proposerRunId: null,
      sourceThreadId: null,
      supersedesId: null,
      appliedVersion: null,
      decisionNote: null,
      decidedBy: null,
      decidedAt: null,
      createdAt: now,
      updatedAt: now,
      currentHash: null,
      current: null,
      beforeSnapshot: null,
      drifted: false,
      targetMissing: false,
      redacted: false,
      summaryLines: [],
      payload: draft,
    });
    expect(parsed.kind).toBe("agent_hire");
  });
});
