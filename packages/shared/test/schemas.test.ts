import { describe, expect, it } from "vitest";

import {
  agentInputSchema,
  agentPatchSchema,
  credentialCreateInput,
  delegationEdgeInput,
  isRoutine,
  isRunEvent,
  isTerminalRunState,
  sessionCreateInput,
  workspaceCreateInput,
} from "../src/index.js";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";

describe("agents", () => {
  it("fills create defaults", () => {
    const v = agentInputSchema.parse({ name: "Scout" });
    expect(v).toMatchObject({ job: "", harness: null, model: null, directChat: true, skills: [] });
  });

  it("patch does not reset omitted fields", () => {
    expect(agentPatchSchema.parse({ name: "x" })).toEqual({ name: "x" });
    expect(() => agentPatchSchema.parse({})).toThrow();
  });
});

describe("workspaces", () => {
  it("accepts a path or a clone url", () => {
    expect(
      workspaceCreateInput.parse({ name: "a", source: { kind: "path", path: "/r" } }),
    ).toMatchObject({ defaultBranch: "main" });
    expect(() =>
      workspaceCreateInput.parse({ name: "a", source: { kind: "ftp", path: "/r" } }),
    ).toThrow();
  });
});

describe("sessions and runs", () => {
  it("lets the router pick when harness is omitted", () => {
    expect(sessionCreateInput.parse({ agentId: A })).toEqual({ agentId: A });
  });

  it("recognises run events and terminal states", () => {
    expect(isRunEvent({ runId: "r", seq: 1, type: "text.delta", messageId: "m", text: "" })).toBe(
      true,
    );
    expect(isRunEvent({ runId: "r", seq: 1, type: "nope" })).toBe(false);
    expect(isTerminalRunState("succeeded")).toBe(true);
    expect(isTerminalRunState("awaiting_approval")).toBe(false);
  });
});

describe("team, automations, credentials", () => {
  it("refuses self-delegation", () => {
    expect(() => delegationEdgeInput.parse({ fromAgentId: A, toAgentId: A })).toThrow();
    expect(delegationEdgeInput.parse({ fromAgentId: A, toAgentId: B })).toBeTruthy();
  });

  it("a routine is installed and enabled", () => {
    expect(isRoutine({ installedBy: "research", enabled: true })).toBe(true);
    expect(isRoutine({ installedBy: null, enabled: true })).toBe(false);
    expect(isRoutine({ installedBy: "research", enabled: false })).toBe(false);
  });

  it("credentials need hosts", () => {
    expect(() =>
      credentialCreateInput.parse({ name: "x", type: "api_key", allowedHosts: [], secret: "s" }),
    ).toThrow();
  });
});
