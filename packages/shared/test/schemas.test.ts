import { describe, expect, it } from "vitest";

import {
  accountDeleteInput,
  deletePhrase,
  matchesDeletePhrase,
  spaceDeleteInput,
  agentInputSchema,
  agentPatchSchema,
  credentialCreateInput,
  delegationEdgeInput,
  isRoutine,
  budgetPatch,
  isRunEvent,
  isTerminalRunState,
  isThreadBusy,
  sessionCreateInput,
  setupInput,
  threadResetInput,
  threadSchema,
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
    expect(isTerminalRunState("capped")).toBe(true);
    expect(isTerminalRunState("running")).toBe(false);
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

describe("threads", () => {
  const now = "2026-01-01T10:00:00.000Z";
  const thread = {
    id: A,
    kind: "agent",
    agentId: B,
    automationId: null,
    title: "Scout",
    lastMessage: { text: "On it.", at: now, from: "agent" },
    unreadCount: 2,
    state: "working",
    segment: {
      index: 0,
      sessionId: null,
      harness: null,
      model: null,
      pickedBy: null,
      workspaceId: null,
      workspaceName: null,
      branch: null,
    },
    clearedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  it("accepts a thread with nothing picked yet and one nobody wrote in", () => {
    expect(threadSchema.parse(thread)).toMatchObject({ kind: "agent", unreadCount: 2 });
    expect(threadSchema.parse({ ...thread, lastMessage: null, state: "idle" }).lastMessage).toBe(
      null,
    );
    expect(() => threadSchema.parse({ ...thread, state: "sleeping" })).toThrow();
  });

  it("reset is /new or /clear, nothing else", () => {
    expect(threadResetInput.parse({ mode: "new" })).toEqual({ mode: "new" });
    expect(threadResetInput.parse({ mode: "clear" })).toEqual({ mode: "clear" });
    expect(() => threadResetInput.parse({ mode: "wipe" })).toThrow();
  });

  it("working and waiting for approval both count as busy", () => {
    expect(isThreadBusy("working")).toBe(true);
    expect(isThreadBusy("waiting_approval")).toBe(true);
    expect(isThreadBusy("idle")).toBe(false);
    expect(isThreadBusy("error")).toBe(false);
  });
});

describe("setup and settings", () => {
  it("setup needs an owner, a password of 8+ and a first space", () => {
    const ok = { name: "Sam", email: "sam@example.com", password: "12345678", spaceName: "Home" };
    expect(setupInput.parse(ok)).toMatchObject({ spaceName: "Home" });
    expect(() => setupInput.parse({ ...ok, password: "short" })).toThrow();
    expect(() => setupInput.parse({ ...ok, email: "nope" })).toThrow();
  });

  it("setup can make a main agent with a personality of editor traits, and its team", () => {
    const ok = { name: "Sam", email: "sam@example.com", password: "12345678", spaceName: "Home" };
    const lead = { name: " Mara ", avatarSeed: "mara-1", traits: ["warm", "steady", "keeps-posted"] };
    expect(setupInput.parse({ ...ok, lead, team: ["core/pixel"] })).toMatchObject({
      lead: { name: "Mara", avatarSeed: "mara-1", traits: ["warm", "steady", "keeps-posted"] },
      team: ["core/pixel"],
    });
    expect(setupInput.parse({ ...ok, lead: { name: "Mara", avatarSeed: "x" } }).lead?.traits).toEqual([]);
    expect(() => setupInput.parse({ ...ok, lead: { ...lead, traits: ["grumpy"] } })).toThrow();
    expect(() => setupInput.parse({ ...ok, lead: { ...lead, name: " " } })).toThrow();
  });

  it("a budget limit can be lifted with null", () => {
    expect(budgetPatch.parse({ monthlyLimitUsd: null })).toEqual({ monthlyLimitUsd: null });
    expect(() => budgetPatch.parse({ monthlyLimitUsd: -1 })).toThrow();
  });
});

describe("hard delete", () => {
  it("the phrase is `sudo delete <space name>`, exact and case-sensitive, ends trimmed", () => {
    expect(deletePhrase("Acme")).toBe("sudo delete Acme");
    expect(matchesDeletePhrase("sudo delete Acme", "Acme")).toBe(true);
    expect(matchesDeletePhrase("  sudo delete Acme \n", "Acme")).toBe(true);
    expect(matchesDeletePhrase("sudo delete acme", "Acme")).toBe(false);
    expect(matchesDeletePhrase("Sudo delete Acme", "Acme")).toBe(false);
    expect(matchesDeletePhrase("sudo  delete Acme", "Acme")).toBe(false);
    expect(matchesDeletePhrase("delete Acme", "Acme")).toBe(false);
    expect(matchesDeletePhrase("sudo delete Acme Inc", "Acme")).toBe(false);
    expect(matchesDeletePhrase("", "Acme")).toBe(false);
    expect(matchesDeletePhrase("sudo delete My Shop", "My Shop")).toBe(true);
  });

  it("a delete needs the phrase and a password; the account one names a space", () => {
    expect(spaceDeleteInput.safeParse({ confirm: "sudo delete A", password: "x" }).success).toBe(true);
    expect(spaceDeleteInput.safeParse({ confirm: "sudo delete A", password: "" }).success).toBe(false);
    expect(spaceDeleteInput.safeParse({ confirm: "sudo delete A" }).success).toBe(false);
    expect(accountDeleteInput.safeParse({ confirm: "sudo delete A", password: "x" }).success).toBe(false);
    expect(accountDeleteInput.safeParse({ confirm: "sudo delete A", password: "x", spaceId: A }).success).toBe(true);
  });
});
