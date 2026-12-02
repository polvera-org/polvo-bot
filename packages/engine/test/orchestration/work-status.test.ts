// `work_status` (daily loop design 2.1): the `go` truth table and its first reason, the space's
// wall clock, the hours window, the input contract, and both doors: the kernel tool an
// automation's `core.call_tool` reaches, and the lead's host tool in its own chat.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import type { Origin } from "@polvo/kernel";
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
import type { WorkStatus, WorkStatusInput } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import { outputOf, reply, startCrew, toolStep } from "./support.js";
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

const decide = (
  counts: Partial<WorkCounts> = {},
  input: Partial<WorkStatusInput> = {},
  clock = NOON,
) => decideWorkStatus({ ...DEFAULTS, ...input }, { ...IDLE, ...counts }, clock);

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

describe("work_status: the input", () => {
  it("has the frozen defaults", () => {
    expect(DEFAULTS).toEqual({ dailyChildCap: 8, awaitingOwnerCap: 6, fromHour: 6, toHour: 22 });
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
    const tool = workStatusKernelTool();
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

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), tools: [workStatusKernelTool()] });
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

  it("an agent that may not lead and was not granted it cannot call it", async () => {
    const plain = await t.member("Plain");
    t.script(plain, [toolStep(WORK_STATUS_TOOL, {}), ...reply()]);
    const before = t.results(WORK_STATUS_TOOL).length;
    const sent = await t.ask(plain);
    await t.done(sent.runId);
    const r = t.results(WORK_STATUS_TOOL)[before];
    expect(r?.ok).toBe(false);
  });
});
