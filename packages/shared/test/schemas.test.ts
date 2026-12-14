import { describe, expect, expectTypeOf, it } from "vitest";

import {
  POLVO_AVATAR_SEED,
  randomAvatarSeed,
  AVATAR_SEED_MAX,
  avatarSeedOf,
  normalizeAvatarSeed,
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
  agentThreadsQuery,
  childNoteCardSchema,
  compactionCardSchema,
  reviewDecisionInput,
  spaceSettingsPatch,
  spaceSettingsSchema,
  workspacePatchInput,
  workspaceSchema,
  LIVE_PROPOSAL_STATES,
  PROPOSAL_BODY_MAX,
  PROPOSAL_STATES,
  PROPOSAL_TITLE_MAX,
  canMoveProposal,
  proposalCreateInput,
  proposalDecisionInput,
  proposalStackInput,
  proposalPatchInput,
  proposalSchema,
  runEgressSchema,
  sessionWorkSchema,
  spaceEgressQuery,
  RUN_EVENT_TYPES,
  STEP_KINDS,
  type RunEventOf,
  type StepKind,
  type ToolDiff,
  type ToolOutput,
  ORCHESTRATION_DEFAULTS,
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

  it("normalises an avatar seed, so Polvo and polvo are one agent", () => {
    expect(normalizeAvatarSeed("  Polvo ")).toBe("polvo");
    expect(normalizeAvatarSeed("Finance Bot!")).toBe("finance-bot");
    expect(normalizeAvatarSeed("João  Café")).toBe("joao-cafe");
    expect(normalizeAvatarSeed("a".repeat(100))).toHaveLength(AVATAR_SEED_MAX);
    expect(normalizeAvatarSeed("a".repeat(63) + "\u{20000}")).toBe("a".repeat(63) + "\u{20000}");
    expect(agentPatchSchema.parse({ avatarSeed: "  Night Owl " })).toEqual({
      avatarSeed: "night-owl",
    });
    expect(agentInputSchema.parse({ name: "Scout", avatarSeed: "POLVO" }).avatarSeed).toBe("polvo");
  });

  it("saves a blank avatar seed as null (the slug) and refuses one with no letter or digit", () => {
    expect(agentPatchSchema.parse({ avatarSeed: "   " })).toEqual({ avatarSeed: null });
    expect(agentPatchSchema.parse({ avatarSeed: null })).toEqual({ avatarSeed: null });
    expect(() => agentPatchSchema.parse({ avatarSeed: "!!!" })).toThrow(/letter or digit/);
    expect(() => agentPatchSchema.parse({ avatarSeed: "x".repeat(101) })).toThrow();
    expect(() => agentPatchSchema.parse({ avatarSeed: 7 })).toThrow();
  });

  it("makes random seeds already in the normalised form", () => {
    const seeds = Array.from({ length: 50 }, () => randomAvatarSeed());
    for (const seed of seeds) {
      expect(seed).toMatch(/^[a-z0-9]{8}$/);
      expect(normalizeAvatarSeed(seed)).toBe(seed);
    }
    expect(new Set(seeds).size).toBe(seeds.length);
    expect(POLVO_AVATAR_SEED).toBe("polvo");
  });

  it("draws an agent from its seed, else its slug, else its name", () => {
    expect(avatarSeedOf({ avatarSeed: "Night Owl", slug: "scout", name: "Scout" })).toBe(
      "night-owl",
    );
    expect(avatarSeedOf({ avatarSeed: null, slug: "scout", name: "Scout" })).toBe("scout");
    expect(avatarSeedOf({ avatarSeed: " ", name: "Finance Bot" })).toBe("finance-bot");
    expect(avatarSeedOf({})).toBe("");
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

  it("mirrors the kernel's tool row fields: step kinds, tool.updated, diff and output", () => {
    expect(STEP_KINDS).toEqual(["terminal", "edit", "read", "search", "web", "skill", "app", "other"]);
    expect(RUN_EVENT_TYPES.indexOf("tool.updated")).toBe(RUN_EVENT_TYPES.indexOf("tool.started") + 1);
    expect(isRunEvent({ runId: "r", seq: 2, type: "tool.updated", toolCallId: "c1" })).toBe(true);
    expectTypeOf<RunEventOf<"tool.updated">>().toEqualTypeOf<{
      type: "tool.updated";
      toolCallId: string;
      summary?: string;
      kind?: StepKind;
      input?: unknown;
      diff?: ToolDiff[];
    }>();
    expectTypeOf<RunEventOf<"tool.started">["kind"]>().toEqualTypeOf<StepKind | undefined>();
    expectTypeOf<RunEventOf<"tool.started">["diff"]>().toEqualTypeOf<ToolDiff[] | undefined>();
    expectTypeOf<RunEventOf<"tool.finished">["output"]>().toEqualTypeOf<ToolOutput | undefined>();
    expectTypeOf<RunEventOf<"usage.request">["mode"]>().toEqualTypeOf<"delta" | "total">();
    expectTypeOf<RunEventOf<"usage">["cacheReadTokens"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<RunEventOf<"notice">["matchedText"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<RunEventOf<"notice">["toolCallId"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<ToolOutput>().toEqualTypeOf<{ text: string; truncated: boolean; exitCode?: number }>();
    expectTypeOf<ToolDiff>().toEqualTypeOf<
      | { path: string; oldText?: string; newText: string; startLine?: number }
      | { path: string; omitted: "sensitive" | "binary" | "too_large" }
    >();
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

  it("reset is /clear or compact; /new is gone", () => {
    expect(threadResetInput.parse({ mode: "clear" })).toEqual({ mode: "clear" });
    expect(threadResetInput.parse({ mode: "compact" })).toEqual({ mode: "compact" });
    expect(() => threadResetInput.parse({ mode: "new" })).toThrow();
    expect(() => threadResetInput.parse({ mode: "wipe" })).toThrow();
  });

  it("fills the many-chats fields of a thread from before them", () => {
    expect(threadSchema.parse(thread)).toMatchObject({
      isDefault: true,
      origin: "owner",
      parentThreadId: null,
      archived: false,
      child: null,
      otherChats: 0,
      canDelete: false,
    });
    const child = threadSchema.parse({
      ...thread,
      isDefault: false,
      origin: "child",
      parentThreadId: B,
      child: { id: A, kind: "stacked", state: "running" },
    });
    expect(child.child).toEqual({ id: A, kind: "stacked", state: "running" });
    expect(() => threadSchema.parse({ ...thread, origin: "slack" })).toThrow();
  });

  it("the agent threads query reads 'false' as false", () => {
    expect(agentThreadsQuery.parse({})).toEqual({ archived: false, children: false, limit: 30 });
    expect(agentThreadsQuery.parse({ archived: "false", children: "true", limit: "5" })).toEqual({
      archived: false,
      children: true,
      limit: 5,
    });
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

describe("orchestration", () => {
  it("space settings fill the four limits; a patch never resets them", () => {
    expect(spaceSettingsSchema.parse({ timezone: "UTC", mainAgentId: null })).toEqual({
      timezone: "UTC",
      mainAgentId: null,
      mergeMaxLines: 1000,
      mergeMaxFiles: 25,
      mergeMaxConflictFiles: 5,
      maxChildren: 5,
      protectProduction: true,
    });
    // The main agent is read only: answered, never taken by a patch.
    expect(() => spaceSettingsSchema.parse({ timezone: "UTC" })).toThrow();
    expect(spaceSettingsPatch.parse({ mainAgentId: "00000000-0000-4000-8000-000000000000" })).toEqual({});
    expect(spaceSettingsPatch.parse({ maxChildren: 0 })).toEqual({ maxChildren: 0 });
    expect(() => spaceSettingsPatch.parse({ maxChildren: 21 })).toThrow();
    expect(() => spaceSettingsPatch.parse({ mergeMaxLines: -1 })).toThrow();
  });

  it("a workspace's check command can be set or cleared", () => {
    expect(workspacePatchInput.parse({ checkCommand: " pnpm test " })).toEqual({
      checkCommand: "pnpm test",
    });
    expect(workspacePatchInput.parse({ checkCommand: null })).toEqual({ checkCommand: null });
    expect(() => workspacePatchInput.parse({ checkCommand: "x".repeat(501) })).toThrow();
  });

  it("a workspace opens pull requests without asking only when switched on", () => {
    expect(workspacePatchInput.parse({ openPrsUnasked: true })).toEqual({ openPrsUnasked: true });
    expect(() => workspacePatchInput.parse({ openPrsUnasked: "yes" })).toThrow();
    const dto = workspaceSchema.parse({
      id: "00000000-0000-4000-8000-000000000001",
      name: "site",
      source: { kind: "path", path: "/x" },
      defaultBranch: "main",
      status: "ready",
      createdAt: "2026-11-26T00:00:00.000Z",
      updatedAt: "2026-11-26T00:00:00.000Z",
    });
    expect(dto.openPrsUnasked).toBe(false);
  });

  it("an agent can be made a lead on create and patch, and nothing else changes", () => {
    expect(agentInputSchema.parse({ name: "Lead", canLead: true }).canLead).toBe(true);
    expect(agentInputSchema.parse({ name: "Scout" }).canLead).toBeUndefined();
    expect(agentPatchSchema.parse({ canLead: false })).toEqual({ canLead: false });
  });

  it("a child note card has at least one entry", () => {
    const entry = { childId: A, childThreadId: B, agentId: A, title: "t", state: "reported", summary: "s" };
    expect(childNoteCardSchema.safeParse({ kind: "child_note", entries: [entry] }).success).toBe(true);
    expect(childNoteCardSchema.safeParse({ kind: "child_note", entries: [] }).success).toBe(false);
  });

  it("sending back needs a note", () => {
    expect(reviewDecisionInput.safeParse({ decision: "send_back" }).success).toBe(false);
    expect(reviewDecisionInput.safeParse({ decision: "send_back", note: "split it" }).success).toBe(true);
    expect(reviewDecisionInput.safeParse({ decision: "approve" }).success).toBe(true);
  });
});

describe("pull request proposals", () => {
  it("keeps the title to one short line and the body under its cap", () => {
    expect(proposalCreateInput.parse({})).toEqual({ stack: "auto" });
    expect(proposalCreateInput.parse({ title: "  Fix it  " }).title).toBe("Fix it");
    expect(proposalCreateInput.safeParse({ title: "a\nb" }).success).toBe(false);
    expect(
      proposalCreateInput.safeParse({ title: "x".repeat(PROPOSAL_TITLE_MAX + 1) }).success,
    ).toBe(false);
    expect(proposalCreateInput.safeParse({ body: "x".repeat(PROPOSAL_BODY_MAX + 1) }).success).toBe(
      false,
    );
    expect(proposalCreateInput.safeParse({ stack: "sideways" }).success).toBe(false);
  });

  it("a patch must change something", () => {
    expect(proposalPatchInput.safeParse({}).success).toBe(false);
    expect(proposalPatchInput.parse({ refresh: true })).toEqual({ refresh: true });
    expect(proposalPatchInput.safeParse({ refresh: false }).success).toBe(false);
  });

  it("decisions are approve, reject or retry; an approval names the commit and text it saw", () => {
    const seen = { tipSha: "c".repeat(40), textVersion: "0123abcd" };
    expect(proposalDecisionInput.safeParse({ decision: "approve", ...seen }).success).toBe(true);
    expect(proposalDecisionInput.safeParse({ decision: "retry", ...seen }).success).toBe(true);
    expect(proposalDecisionInput.safeParse({ decision: "reject" }).success).toBe(true);
    expect(proposalDecisionInput.safeParse({ decision: "approve" }).success).toBe(false);
    expect(proposalDecisionInput.safeParse({ decision: "retry", tipSha: seen.tipSha }).success).toBe(false);
    expect(
      proposalDecisionInput.safeParse({ decision: "approve", ...seen, tipSha: "main" }).success,
    ).toBe(false);
    expect(proposalDecisionInput.safeParse({ decision: "merge", ...seen }).success).toBe(false);
    expect(proposalStackInput.safeParse({ items: [] }).success).toBe(false);
    expect(proposalStackInput.safeParse({ items: [{ id: A, ...seen }] }).success).toBe(true);
    expect(proposalStackInput.safeParse({ items: [{ id: A, tipSha: seen.tipSha }] }).success).toBe(
      false,
    );
  });

  it("the state machine: closed states go nowhere, live states may update in place", () => {
    expect(canMoveProposal("proposed", "approved")).toBe(true);
    expect(canMoveProposal("approved", "publishing")).toBe(true);
    expect(canMoveProposal("publishing", "open")).toBe(true);
    expect(canMoveProposal("failed", "approved")).toBe(true);
    // A retry finds the branch moved: back to proposed, re-pinned.
    expect(canMoveProposal("failed", "proposed")).toBe(true);
    expect(canMoveProposal("proposed", "open")).toBe(false);
    expect(canMoveProposal("publishing", "publishing")).toBe(false);
    for (const s of ["merged", "closed", "rejected", "withdrawn"] as const) {
      for (const to of PROPOSAL_STATES) expect(canMoveProposal(s, to)).toBe(false);
    }
    for (const s of LIVE_PROPOSAL_STATES) {
      if (s !== "publishing") expect(canMoveProposal(s, s)).toBe(true);
    }
  });

  it("parses a proposal", () => {
    const p = proposalSchema.parse({
      id: A,
      leadThreadId: A,
      source: { threadId: B, title: "PR 2", agentId: null, agentName: null },
      childId: null,
      parentId: null,
      workspaceId: A,
      workspaceName: "api",
      branch: "agent/pr-2",
      remoteBranch: null,
      baseKind: "folder",
      baseBranch: "main",
      tipSha: "b".repeat(40),
      baseSha: "a".repeat(40),
      title: "Fix",
      body: "",
      textVersion: "0123abcd",
      files: 1,
      lines: 2,
      reasons: ["ci"],
      draft: false,
      state: "proposed",
      proposedBy: "agent",
      textBy: "agent",
      unpushed: false,
      remoteAhead: false,
      prUrl: null,
      prNumber: null,
      error: null,
      note: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      decidedAt: null,
    });
    expect(p.state).toBe("proposed");
  });
});

describe("the agent's computer: work and egress", () => {
  const now = "2026-11-22T12:00:00.000Z";

  it("reads a work row with and without a pull request", () => {
    const row = {
      sessionId: A,
      threadId: A,
      workspaceId: B,
      workspaceName: "api",
      remoteBranch: "polvo/login-timeout",
      remoteSha: "a".repeat(40),
      tipSha: "b".repeat(40),
      unpushed: 1,
      outsidePrefix: false,
      pr: null,
      checks: { state: "unknown", url: null },
      rewrittenAt: null,
      seenAt: now,
    };
    expect(sessionWorkSchema.safeParse(row).success).toBe(true);
    const pr = { number: 42, url: "https://github.com/o/r/pull/42", state: "open", draft: true, title: "Fix", base: "main" };
    expect(sessionWorkSchema.safeParse({ ...row, pr }).success).toBe(true);
    expect(sessionWorkSchema.safeParse({ ...row, pr: { ...pr, state: "draft" } }).success).toBe(false);
    expect(sessionWorkSchema.safeParse({ ...row, unpushed: -1 }).success).toBe(false);
    expect(sessionWorkSchema.safeParse({ ...row, checks: { state: "green", url: null } }).success).toBe(false);
  });

  it("takes only the proxy's refusal reasons", () => {
    const row = { host: "github.com", port: 443, allowed: false, reason: "private_address", connects: 2, firstAt: now, lastAt: now };
    expect(runEgressSchema.safeParse(row).success).toBe(true);
    expect(runEgressSchema.safeParse({ ...row, reason: "nope" }).success).toBe(false);
    expect(runEgressSchema.safeParse({ ...row, port: 70000 }).success).toBe(false);
  });

  it("defaults the space query to 7 days, all hosts, and caps it at 30", () => {
    expect(spaceEgressQuery.parse({})).toEqual({ days: 7, refused: false });
    expect(spaceEgressQuery.parse({ days: "3", refused: "true" })).toEqual({ days: 3, refused: true });
    expect(spaceEgressQuery.safeParse({ days: "31" }).success).toBe(false);
    expect(spaceEgressQuery.safeParse({ days: "0" }).success).toBe(false);
  });
});

describe("orchestration defaults, written once (settings-simplify §7.6)", () => {
  it("are the numbers the space settings default to", () => {
    expect(ORCHESTRATION_DEFAULTS).toEqual({
      maxChildren: 5,
      mergeMaxLines: 1000,
      mergeMaxFiles: 25,
      mergeMaxConflictFiles: 5,
    });
    expect(spaceSettingsSchema.parse({ timezone: "UTC", mainAgentId: null })).toEqual({
      timezone: "UTC",
      mainAgentId: null,
      ...ORCHESTRATION_DEFAULTS,
      protectProduction: true,
    });
  });
});

describe("compaction card", () => {
  it("parses a native card", () => {
    const card = { kind: "compaction", path: "native", trigger: "manual", tokensBefore: 136307, tokensAfter: 28400, tokensAfterEstimated: true };
    expect(compactionCardSchema.parse(card)).toEqual(card);
  });

  it("parses a fallback card with a reason", () => {
    const r = compactionCardSchema.parse({
      kind: "compaction",
      path: "engine",
      trigger: "auto",
      tokensBefore: 90000,
      tokensAfter: null,
      summarySource: "transcript_clip",
      fallbackNotice: "Compacted by Polvo (Cursor does not support native compaction).",
    });
    expect(r.fallbackNotice).toContain("Cursor");
    expect(r.tokensAfter).toBeNull();
  });

  it("reads a missing count as null and rejects a wrong kind", () => {
    const r = compactionCardSchema.parse({ kind: "compaction", path: "native", trigger: "manual", tokensBefore: 5 });
    expect(r.tokensAfter).toBeNull();
    expect(compactionCardSchema.safeParse({ kind: "other", path: "native", trigger: "auto" }).success).toBe(false);
  });
});
