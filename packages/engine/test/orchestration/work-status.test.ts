// `work_status` (daily loop design 2.1): the `go` truth table and its first reason, the space's
// wall clock, the hours window, the input contract, and both doors: the kernel tool an
// automation's `core.call_tool` reaches, and the lead's host tool in its own chat. The goals gate
// (work loop first run design 2.3): `requireGoals` and the `goals` it always reports. The lead
// gate: `requireLead`, and the agent the routine asks (or the calling agent) with Can lead off.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import type { Origin } from "@polvo/kernel";
import { MAIN_AGENT_REF } from "@polvo/base";
import {
  createAutomation,
  createProposal,
  fireAutomation,
  getMainAgent,
  listAgents,
  setChildState,
  setProposalState,
  updateAgent,
  updateSpaceSettings,
} from "@polvo/db";
import { closeGhPrsExcept, saveGhIdentity, seeGhPr, upsertGhRepo } from "@polvo/db/github";
import type { WorkCounts } from "@polvo/db";

import {
  WORK_STATUS_TOOL,
  decideWorkStatus,
  inHours,
  localClock,
  workStatusInput,
  workStatusKernelTool,
  workStatusOutput,
} from "../../src/index.js";
import type {
  SharedNote,
  WorkGoalState,
  WorkLead,
  WorkStatus,
  WorkStatusDeps,
  WorkStatusInput,
} from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import { family, outputOf, reply, startCrew, toolStep } from "./support.js";
import type { Crew } from "./support.js";

const IDLE: WorkCounts = {
  runsActive: 0,
  runsQueued: 0,
  childrenWorking: 0,
  childrenStuck: 0,
  childrenStartedToday: 0,
  awaitingOwner: 0,
};
const DEFAULTS: WorkStatusInput = workStatusInput.parse({});
const NOON = { localDate: "2026-12-02", localHour: 12 };

const NO_NOTE = { state: "missing" as WorkGoalState, count: 0 };
const decide = (
  counts: Partial<WorkCounts> = {},
  input: Partial<WorkStatusInput> = {},
  clock = NOON,
  goals: { state: WorkGoalState; count: number } = NO_NOTE,
  lead: WorkLead = { state: "unchecked", name: null },
) => decideWorkStatus({ ...DEFAULTS, ...input }, { ...IDLE, ...counts }, clock, goals, lead);
/** A reader that never finds the note: the gate off, as every space had it before goals. */
const NO_READER: WorkStatusDeps = { readNote: () => Promise.resolve({ ok: false, reason: "not_found" }) };

describe("work_status: the decision", () => {
  it("goes when idle, in hours, under today's cap and under the owner's cap", () => {
    const s = decide({ childrenStartedToday: 3, awaitingOwner: 5, childrenStuck: 2 });
    expect(s).toEqual({
      go: true,
      why: "Idle; 5 more children allowed today.",
      localDate: "2026-12-02",
      localHour: 12,
      idle: true,
      runsActive: 0,
      runsQueued: 0,
      childrenWorking: 0,
      childrenStuck: 2,
      childrenStartedToday: 3,
      childrenLeftToday: 5,
      awaitingOwner: 5,
      goals: "missing",
      goalCount: 0,
      lead: "unchecked",
    });
    expect(workStatusOutput.parse(s)).toEqual(s);
    expect(decide({ childrenStartedToday: 7 }).why).toBe("Idle; 1 more child allowed today.");
  });

  it("is not idle while a run is active or queued or a child works, and says which", () => {
    for (const busy of [{ runsActive: 1 }, { runsQueued: 1 }, { childrenWorking: 1 }]) {
      const s = decide(busy);
      expect(s).toMatchObject({ go: false, idle: false });
    }
    expect(decide({ runsActive: 1 }).why).toBe("Busy: 1 run active.");
    expect(decide({ runsActive: 2, runsQueued: 1, childrenWorking: 3 }).why).toBe(
      "Busy: 2 runs active, 1 run waiting for a slot, 3 children working.",
    );
    // Stuck children do not make the space busy: the lead tends them in the next batch.
    expect(decide({ childrenStuck: 4 }).go).toBe(true);
  });

  it("stops outside the hours: fromHour inclusive, toHour exclusive", () => {
    expect(decide({}, {}, { localDate: "2026-12-02", localHour: 5 })).toMatchObject({
      go: false,
      idle: true,
      why: "Outside the active hours (06:00 to 22:00); it is 05:00 here.",
    });
    expect(decide({}, {}, { localDate: "2026-12-02", localHour: 6 }).go).toBe(true);
    expect(decide({}, {}, { localDate: "2026-12-02", localHour: 21 }).go).toBe(true);
    expect(decide({}, {}, { localDate: "2026-12-02", localHour: 22 }).go).toBe(false);
  });

  it("stops at today's cap, and never counts below zero left", () => {
    expect(decide({ childrenStartedToday: 8 })).toMatchObject({
      go: false,
      childrenLeftToday: 0,
      why: "Today's cap is reached: 8 of 8 children started.",
    });
    expect(decide({ childrenStartedToday: 11 }).childrenLeftToday).toBe(0);
    expect(decide({}, { dailyChildCap: 0 })).toMatchObject({ go: false, childrenLeftToday: 0 });
  });

  it("stops when the owner's cap is reached", () => {
    expect(decide({ awaitingOwner: 6 })).toMatchObject({
      go: false,
      why: "6 things wait on the owner (cap 6).",
    });
    expect(decide({ awaitingOwner: 1 }, { awaitingOwnerCap: 1 }).why).toBe(
      "1 thing waits on the owner (cap 1).",
    );
    expect(decide({}, { awaitingOwnerCap: 0 }).go).toBe(false);
  });

  it("names the first failing reason in the order idle, hours, today's cap, owner's cap", () => {
    const late = { localDate: "2026-12-02", localHour: 23 };
    const all = { runsActive: 1, childrenStartedToday: 8, awaitingOwner: 9 };
    expect(decide(all, {}, late).why).toMatch(/^Busy:/);
    expect(decide({ ...all, runsActive: 0 }, {}, late).why).toMatch(/^Outside the active hours/);
    expect(decide({ ...all, runsActive: 0 }).why).toMatch(/^Today's cap is reached/);
    expect(decide({ awaitingOwner: 9 }).why).toMatch(/wait on the owner/);
  });

  it("reads hours that run past midnight when toHour is below fromHour", () => {
    expect([23, 0, 5].map((h) => inHours(h, 22, 6))).toEqual([true, true, true]);
    expect([6, 12, 21].map((h) => inHours(h, 22, 6))).toEqual([false, false, false]);
    expect([0, 12, 23].every((h) => inHours(h, 0, 24))).toBe(true);
  });

  it("tells the date and hour on the space's wall clock", () => {
    const at = new Date("2026-12-02T02:30:00Z");
    expect(localClock(at, "UTC")).toEqual({ localDate: "2026-12-02", localHour: 2 });
    expect(localClock(at, "America/Sao_Paulo")).toEqual({ localDate: "2026-12-01", localHour: 23 });
    expect(localClock(at, "Asia/Tokyo")).toEqual({ localDate: "2026-12-02", localHour: 11 });
    // Midnight is hour 0, not 24.
    expect(localClock(new Date("2026-12-02T00:00:00Z"), "UTC").localHour).toBe(0);
  });
});

describe("work_status: the goals gate", () => {
  const WHY = {
    missing: "No goals yet: work-loop.md is not in shared memory.",
    empty: "No goals yet: work-loop.md lists none.",
    placeholder: "No goals yet: work-loop.md still holds the template's placeholders.",
    unreadable: "Could not read work-loop.md in shared memory, so nothing starts.",
  } as const;

  it("with requireGoals, every state but set stops the hour and says so first, even when busy", () => {
    for (const [state, why] of Object.entries(WHY) as [Exclude<WorkGoalState, "set">, string][]) {
      const quiet = decide({}, { requireGoals: true }, NOON, { state, count: 0 });
      expect(quiet).toMatchObject({ go: false, why, goals: state, goalCount: 0, idle: true });
      expect(workStatusOutput.parse(quiet)).toEqual(quiet);
      const late = { localDate: "2026-12-02", localHour: 23 };
      expect(decide({ runsActive: 2, childrenStartedToday: 9 }, { requireGoals: true }, late, { state, count: 0 }).why).toBe(why);
    }
  });

  it("with requireGoals and goals set, the old truth table holds and the count is reported", () => {
    const set = { state: "set" as const, count: 2 };
    expect(decide({}, { requireGoals: true }, NOON, set)).toMatchObject({
      go: true,
      why: "Idle; 8 more children allowed today.",
      goals: "set",
      goalCount: 2,
    });
    expect(decide({ runsActive: 1 }, { requireGoals: true }, NOON, set)).toMatchObject({
      go: false,
      why: "Busy: 1 run active.",
    });
  });

  it("without requireGoals, go is unchanged whatever the goals, and they are still reported", () => {
    for (const state of ["missing", "empty", "placeholder", "unreadable"] as const) {
      expect(decide({}, {}, NOON, { state, count: 0 })).toMatchObject({
        go: true,
        why: "Idle; 8 more children allowed today.",
        goals: state,
        goalCount: 0,
      });
    }
    expect(decide({}, {}, NOON, { state: "set", count: 3 })).toMatchObject({ go: true, goals: "set", goalCount: 3 });
  });
});

describe("work_status: the lead gate", () => {
  const OFF: WorkLead = { state: "cannot_lead", name: "Ori" };
  const GONE: WorkLead = { state: "missing", name: null };
  const LEADS: WorkLead = { state: "can_lead", name: "Ori" };
  const SET = { state: "set" as const, count: 2 };
  const OFF_WHY = "Ori can't lead: Can lead is off in its settings, so nothing starts.";
  const GONE_WHY = "The agent this routine asks is gone, so nothing starts.";
  const NO_MAIN: WorkLead = { state: "missing", name: null, noMain: true };
  const NO_MAIN_WHY =
    "This space has no main agent, so nothing starts. Open an agent in Agents and choose Make main agent.";

  it("with requireLead, an agent that can't lead stops the hour and says so first, before goals and busy", () => {
    const quiet = decide({}, { requireLead: true }, NOON, SET, OFF);
    expect(quiet).toMatchObject({ go: false, why: OFF_WHY, lead: "cannot_lead", idle: true, goals: "set" });
    expect(workStatusOutput.parse(quiet)).toEqual(quiet);
    const late = { localDate: "2026-12-02", localHour: 23 };
    const worst = decide({ runsActive: 2, childrenStartedToday: 9 }, { requireLead: true, requireGoals: true }, late, NO_NOTE, OFF);
    expect(worst).toMatchObject({ go: false, why: OFF_WHY });
  });

  it("with requireLead, an agent that is gone stops the hour", () => {
    expect(decide({}, { requireLead: true }, NOON, SET, GONE)).toMatchObject({ go: false, why: GONE_WHY, lead: "missing" });
  });

  it("with requireLead, a space with no main agent stops the hour and says that, not that an agent is gone", () => {
    const quiet = decide({}, { requireLead: true }, NOON, SET, NO_MAIN);
    expect(quiet).toMatchObject({ go: false, why: NO_MAIN_WHY, lead: "missing" });
    expect(workStatusOutput.parse(quiet)).toEqual(quiet);
  });

  it("with requireLead and an agent that can lead, the goals gate and the old truth table hold", () => {
    expect(decide({}, { requireLead: true }, NOON, SET, LEADS)).toMatchObject({
      go: true,
      why: "Idle; 8 more children allowed today.",
      lead: "can_lead",
    });
    expect(decide({}, { requireLead: true, requireGoals: true }, NOON, NO_NOTE, LEADS)).toMatchObject({
      go: false,
      why: "No goals yet: work-loop.md is not in shared memory.",
    });
    expect(decide({ runsActive: 1 }, { requireLead: true }, NOON, SET, LEADS).why).toBe("Busy: 1 run active.");
  });

  it("without requireLead, go is unchanged whatever the lead says, and it is reported", () => {
    for (const lead of [OFF, GONE, LEADS]) {
      expect(decide({}, {}, NOON, SET, lead)).toMatchObject({
        go: true,
        why: "Idle; 8 more children allowed today.",
        lead: lead.state,
      });
    }
  });
});

describe("work_status: the input", () => {
  it("has the frozen defaults", () => {
    expect(DEFAULTS).toEqual({
      dailyChildCap: 8,
      awaitingOwnerCap: 6,
      fromHour: 6,
      toHour: 22,
      requireGoals: false,
      requireLead: false,
    });
    expect(workStatusInput.safeParse({ requireGoals: "yes" }).success).toBe(false);
    expect(workStatusInput.safeParse({ requireLead: "yes" }).success).toBe(false);
  });

  it("refuses unknown keys, values out of range, and an empty window", () => {
    expect(workStatusInput.safeParse({ agentId: "x" }).success).toBe(false);
    expect(workStatusInput.safeParse({ dailyChildCap: 51 }).success).toBe(false);
    expect(workStatusInput.safeParse({ awaitingOwnerCap: -1 }).success).toBe(false);
    expect(workStatusInput.safeParse({ fromHour: 24 }).success).toBe(false);
    expect(workStatusInput.safeParse({ toHour: 0 }).success).toBe(false);
    expect(workStatusInput.safeParse({ fromHour: 1.5 }).success).toBe(false);
    const same = workStatusInput.safeParse({ fromHour: 6, toHour: 6 });
    expect(same.success).toBe(false);
    expect(same.error?.issues[0]?.message).toMatch(/must differ/);
    expect(workStatusInput.safeParse({ fromHour: 0, toHour: 24 }).success).toBe(true);
  });

  it("is a free read on both surfaces, with no approval", () => {
    const tool = workStatusKernelTool(NO_READER);
    expect(tool).toMatchObject({ name: WORK_STATUS_TOOL, effect: "read" });
    expect(tool.surface).toEqual(["automation", "agent"]);
    expect(tool).not.toHaveProperty("estimateCost");
    expect(tool).not.toHaveProperty("confirm");
    expect(tool.everyAgent).toBeFalsy();
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("work_status: in a space", () => {
  let db: TestDb;
  let t: Crew;
  /** What the kernel tool's reader answers next; null: the engine's own reader. */
  let fakeNote: SharedNote | Error | null = null;

  beforeAll(async () => {
    db = await openTestDb();
    const deps: WorkStatusDeps = {
      readNote: async (space, name) => {
        if (fakeNote instanceof Error) throw fakeNote;
        return fakeNote ?? t.engine.memory.sharedNote(space, name);
      },
    };
    t = await startCrew({ space: await db.space(), tools: [workStatusKernelTool(deps)] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const automation: Origin = {
    kind: "automation",
    automationId: "auto-1",
    automationRunId: "arun-1",
    nodeId: "status",
  };
  /** What `core.call_tool` does: the node is the grant. */
  const callTool = (input: Record<string, unknown>) =>
    t.engine.tools.invoke(t.space, {
      tool: WORK_STATUS_TOOL,
      input,
      origin: automation,
      grants: { tools: [WORK_STATUS_TOOL], credentials: "plugin_slots" },
    });
  const statusOf = async (input: Record<string, unknown>) => {
    const r = await callTool(input);
    if (r.status !== "ok") throw new Error(`work_status: ${JSON.stringify(r)}`);
    return workStatusOutput.parse(r.output);
  };

  it("an automation reaches it with an empty input and gets the space's clock and the defaults", async () => {
    await t.settle();
    const before = localClock(new Date(), t.space.timezone);
    const s = await statusOf({});
    const after = localClock(new Date(), t.space.timezone);
    expect([before.localDate, after.localDate]).toContain(s.localDate);
    expect([before.localHour, after.localHour]).toContain(s.localHour);
    expect(s).toMatchObject({
      idle: true,
      runsActive: 0,
      runsQueued: 0,
      childrenWorking: 0,
      childrenStartedToday: 0,
      childrenLeftToday: 8,
      awaitingOwner: 0,
    });
    expect(await statusOf({ fromHour: 0, toHour: 24 })).toMatchObject({
      go: true,
      why: "Idle; 8 more children allowed today.",
    });
  });

  it("an automation with requireGoals gets go false and the reason for each note the reader gives", async () => {
    await t.settle();
    const open = { fromHour: 0, toHour: 24, requireGoals: true };
    try {
      fakeNote = { ok: false, reason: "not_found" };
      expect(await statusOf(open)).toMatchObject({ go: false, goals: "missing", goalCount: 0, why: "No goals yet: work-loop.md is not in shared memory." });
      fakeNote = { ok: false, reason: "unreadable" };
      expect(await statusOf(open)).toMatchObject({ go: false, goals: "unreadable" });
      fakeNote = new Error("EIO: the disk said no");
      expect(await statusOf(open)).toMatchObject({ go: false, goals: "unreadable" });
      fakeNote = { ok: true, text: "## Goals\n1. <goal>\n", modifiedAt: null };
      expect(await statusOf(open)).toMatchObject({ go: false, goals: "placeholder" });
      fakeNote = { ok: true, text: "## Goals\n1. Ship. Done when: #1 closed\n2. Then\n", modifiedAt: null };
      expect(await statusOf(open)).toMatchObject({ go: true, goals: "set", goalCount: 2 });
      // Without requireGoals the same missing note does not stop the hour.
      fakeNote = { ok: false, reason: "not_found" };
      expect(await statusOf({ fromHour: 0, toHour: 24 })).toMatchObject({ go: true, goals: "missing" });
    } finally {
      fakeNote = null;
    }
  });

  it("an automation with requireLead reads the agent its own run asks, and its Can lead switch", async () => {
    await t.settle();
    const ori = await t.member("Ori");
    const routine = async (agentId: string, key: string) => {
      const automation = await createAutomation(t.space, {
        name: "Work loop",
        graph: {
          nodes: [
            { id: "status", type: "core.call_tool", config: { tool: WORK_STATUS_TOOL } },
            { id: "loop", type: "core.prompt_agent", config: { agentId, thread: "agent", prompt: "Go" } },
          ],
          edges: [],
        },
      });
      const fired = await fireAutomation(t.space, { automationId: automation.id, triggerType: "manual", triggerKey: key });
      return { kind: "automation", automationId: automation.id, automationRunId: fired!.run.id, nodeId: "status" } as Origin;
    };
    const statusFrom = async (origin: Origin, input: Record<string, unknown>) => {
      const r = await t.engine.tools.invoke(t.space, {
        tool: WORK_STATUS_TOOL,
        input,
        origin,
        grants: { tools: [WORK_STATUS_TOOL], credentials: "plugin_slots" },
      });
      if (r.status !== "ok") throw new Error(`work_status: ${JSON.stringify(r)}`);
      return workStatusOutput.parse(r.output);
    };
    const open = { fromHour: 0, toHour: 24, requireLead: true };
    const asksOri = await routine(ori.id, "lead-1");
    expect(await statusFrom(asksOri, open)).toMatchObject({
      go: false,
      lead: "cannot_lead",
      why: `${ori.name} can't lead: Can lead is off in its settings, so nothing starts.`,
    });
    // Without requireLead the same routine starts, and the lead is not read.
    expect(await statusFrom(asksOri, { fromHour: 0, toHour: 24 })).toMatchObject({ go: true, lead: "unchecked" });
    await updateAgent(t.space, ori.id, { canLead: true });
    expect(await statusFrom(asksOri, open)).toMatchObject({ go: true, lead: "can_lead" });
    // An agent key with no agent installed for it, as an install with no main agent leaves it.
    const asksNoOne = await routine("core/lead", "lead-2");
    expect(await statusFrom(asksNoOne, open)).toMatchObject({
      go: false,
      lead: "missing",
      why: "The agent this routine asks is gone, so nothing starts.",
    });

    // A routine that asks the main agent by reference reads whoever is the main agent now.
    const asksMain = await routine(MAIN_AGENT_REF, "lead-3");
    const juno = await t.member("Juno");
    await updateSpaceSettings(t.space, { defaultAgentId: juno.id });
    expect(await statusFrom(asksMain, open)).toMatchObject({ go: false, lead: "cannot_lead" });
    await updateAgent(t.space, juno.id, { canLead: true });
    expect(await statusFrom(asksMain, open)).toMatchObject({ go: true, lead: "can_lead" });
    // With no main agent in the space (nothing stored, no agent with Can lead), it is missing.
    await updateSpaceSettings(t.space, { defaultAgentId: null });
    const leads = (await listAgents(t.space)).filter((a) => a.canLead);
    try {
      for (const a of leads) await updateAgent(t.space, a.id, { canLead: false });
      expect(await getMainAgent(t.space)).toBeNull();
      expect(await statusFrom(asksMain, open)).toMatchObject({
        go: false,
        lead: "missing",
        why: "This space has no main agent, so nothing starts. Open an agent in Agents and choose Make main agent.",
      });
    } finally {
      for (const a of leads) await updateAgent(t.space, a.id, { canLead: true });
    }
  });

  it("refuses an input outside the contract", async () => {
    const r = await callTool({ fromHour: 6, toHour: 6 });
    expect(r.status).not.toBe("ok");
  });

  it("says busy while a run is active, and idle again once it ended", async () => {
    const worker = await t.member("Worker");
    t.script(worker, fakeScripts.hang());
    const sent = await t.ask(worker);
    await until(async () => (await statusOf({ fromHour: 0, toHour: 24 })).runsActive === 1, "busy");
    expect(await statusOf({ fromHour: 0, toHour: 24 })).toMatchObject({
      go: false,
      idle: false,
      why: "Busy: 1 run active.",
    });
    await t.engine.runs.cancel(t.space, sent.runId, "user");
    await t.settle();
    expect(await statusOf({ fromHour: 0, toHour: 24 })).toMatchObject({ go: true, idle: true });
  });

  it("a lead gets it in its own chat without a grant, and its own run does not count", async () => {
    const lead = await t.lead();
    t.script(lead, [toolStep(WORK_STATUS_TOOL, { fromHour: 0, toHour: 24 }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const r = t.results(WORK_STATUS_TOOL).at(-1);
    expect(r?.ok).toBe(true);
    expect(outputOf<WorkStatus>(r)).toMatchObject({ go: true, idle: true, runsActive: 0 });
  });

  it("both doors read work-loop.md in the space's shared folder and report the same goals", async () => {
    const note = path.join(t.knowledgeDir(), "work-loop.md");
    mkdirSync(t.knowledgeDir(), { recursive: true });
    const open = { fromHour: 0, toHour: 24, requireGoals: true };
    const lead = await t.lead("Goal lead");
    const leadSays = async () => {
      t.script(lead, [toolStep(WORK_STATUS_TOOL, open), ...reply()]);
      const sent = await t.ask(lead);
      await t.done(sent.runId);
      return outputOf<WorkStatus>(t.results(WORK_STATUS_TOOL).at(-1));
    };
    try {
      rmSync(note, { force: true });
      await t.settle();
      expect(await statusOf(open)).toMatchObject({ go: false, goals: "missing" });
      expect(await leadSays()).toMatchObject({ go: false, goals: "missing", why: "No goals yet: work-loop.md is not in shared memory." });
      writeFileSync(note, "# Work loop\n- Short-term goals:\n  1. Ship v0.2.1. Done when: milestone v0.2.1 has no open issues\n");
      await t.settle();
      expect(await statusOf(open)).toMatchObject({ go: true, goals: "set", goalCount: 1 });
      expect(await leadSays()).toMatchObject({ go: true, goals: "set", goalCount: 1 });
    } finally {
      rmSync(note, { force: true });
    }
  });

  it("an agent granted it is asked about itself: with requireLead, Can lead off stops it", async () => {
    const helper = await t.member("Helper", { allowedTools: [WORK_STATUS_TOOL] });
    t.script(helper, [toolStep(WORK_STATUS_TOOL, { fromHour: 0, toHour: 24, requireLead: true }), ...reply()]);
    const sent = await t.ask(helper);
    await t.done(sent.runId);
    const r = t.results(WORK_STATUS_TOOL).at(-1);
    expect(r?.ok).toBe(true);
    expect(outputOf<WorkStatus>(r)).toMatchObject({
      go: false,
      lead: "cannot_lead",
      why: `${helper.name} can't lead: Can lead is off in its settings, so nothing starts.`,
    });
  });

  it("a lead asking in its own chat with requireLead passes the lead gate", async () => {
    const lead = await t.lead("Gate lead");
    t.script(lead, [toolStep(WORK_STATUS_TOOL, { fromHour: 0, toHour: 24, requireLead: true }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    expect(outputOf<WorkStatus>(t.results(WORK_STATUS_TOOL).at(-1))).toMatchObject({ go: true, lead: "can_lead" });
  });

  it("an agent that may not lead and was not granted it cannot call it", async () => {
    const plain = await t.member("Plain");
    t.script(plain, [toolStep(WORK_STATUS_TOOL, {}), ...reply()]);
    const before = t.results(WORK_STATUS_TOOL).length;
    const sent = await t.ask(plain);
    await t.done(sent.runId);
    const r = t.results(WORK_STATUS_TOOL)[before];
    expect(r?.ok).toBe(false);
  });

  it("counts a child's pull request proposal waiting on the owner, then its pull request until GitHub closes it, once (#221)", async () => {
    await saveGhIdentity(t.space, { userId: 7, login: "polvo-bot" });
    const f = await family(t, { title: "pr waits" });
    const open = { fromHour: 0, toHour: 24, awaitingOwnerCap: 1 };
    const before = (await statusOf(open)).awaitingOwner;
    const p = await createProposal(t.space, {
      leadThreadId: f.leadThreadId,
      sourceThreadId: f.child.childThreadId,
      sessionId: null,
      workspaceId: t.ws.id,
      childId: f.child.id,
      parentId: null,
      branch: f.childBranch,
      remoteBranch: null,
      baseKind: "folder",
      baseBranch: "dev",
      tipSha: "b".repeat(40),
      baseSha: "c".repeat(40),
      title: "pr waits",
      body: "",
      files: 1,
      lines: 1,
      reasons: [],
      proposedBy: "agent",
      runId: null,
    });
    expect(await statusOf(open)).toMatchObject({
      awaitingOwner: before + 1,
      go: false,
      why: `${before + 1} ${before === 0 ? "thing waits" : "things wait"} on the owner (cap 1).`,
    });
    // Approved and published: its pull request waits on the owner's merge, still one thing.
    const url = "https://github.com/acme/app/pull/21";
    await setProposalState(t.space, p.id, "open", { from: ["proposed"], patch: { prUrl: url, prNumber: 21 } });
    await setChildState(t.space, f.child.id, "pr_open", { patch: { prUrl: url } });
    const seen = (number: number, author = "polvo-bot") =>
      seeGhPr(
        t.space,
        {
          fullName: "acme/app",
          number,
          headSha: "a".repeat(40),
          headRef: `polvo/pr-${number}`,
          baseRef: "dev",
          fromFork: false,
          draft: false,
          title: `PR ${number}`,
          url: `https://github.com/acme/app/pull/${number}`,
          authorLogin: author,
          labels: [],
        },
        new Date(Date.now() - 60_000),
      );
    // The plugin polls the repository: its tracked pull requests are current.
    await upsertGhRepo(t.space, "acme/app", { lastPollAt: new Date(), lastPollOutcome: "ok" });
    await seen(21);
    expect((await statusOf(open)).awaitingOwner).toBe(before + 1);
    // A pull request an agent opened with gh pr create, its child already closed: GitHub's list
    // (the GitHub plugin's poll) is what still knows it. Someone else's does not count.
    await seen(22);
    await seen(23, "someone");
    expect((await statusOf(open)).awaitingOwner).toBe(before + 2);
    // Merged: the poll closes both, the proposal and the child follow, and nothing waits.
    await closeGhPrsExcept(t.space, "acme/app", [23], new Date());
    await setProposalState(t.space, p.id, "merged", { from: ["open"] });
    await setChildState(t.space, f.child.id, "pr_open", { patch: { closedAt: new Date() } });
    expect((await statusOf(open)).awaitingOwner).toBe(before);
  });
});
