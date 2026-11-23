import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SpaceRef } from "@polvo/kernel";
import {
  addAutomationRunCost,
  checkpointRunUsage,
  createAgent,
  createAutomation,
  createRun,
  createSession,
  fireAutomation,
  spaceSpendSince,
  updateSpaceSettings,
  withSpaceDb,
} from "@polvo/db";

import { createBudgetService } from "../../src/index.js";
import type { EngineBudget } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/engine budget] ${SKIP_MESSAGE}\n`);

const ctx = (s: SpaceRef) => ({ spaceId: s.id, schemaName: s.schemaName });

describe.skipIf(!reachable)("budget service", () => {
  let db: TestDb;
  // A Wednesday, so "this week" started on Monday the 9th.
  const now = new Date("2026-11-11T12:00:00Z");
  let budget: EngineBudget;

  beforeAll(async () => {
    db = await openTestDb();
    budget = createBudgetService({ now: () => now });
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  async function agentWithRunCost(
    space: SpaceRef,
    microusd: number,
    caps: { runCapMicrousd?: number; weekCapMicrousd?: number } = {},
  ) {
    return withSpaceDb(ctx(space), async (d) => {
      const agent = await createAgent(d, {
        name: "A",
        slug: `a-${randomUUID().slice(0, 8)}`,
        ...caps,
      });
      if (microusd > 0) {
        const session = await createSession(d, { agentId: agent.id });
        const run = await createRun(d, {
          sessionId: session.id,
          agentId: agent.id,
          harness: "fake",
        });
        if (!run.ok) throw new Error("run not created");
        await checkpointRunUsage(d, run.run.id, { costMicrousd: microusd, costEstimated: true });
      }
      return agent;
    });
  }

  it("reads its defaults from space_settings", async () => {
    const space = await db.space();
    expect(await budget.caps(space)).toEqual({
      runMicrousd: 5_000_000,
      agentWeekMicrousd: 60_000_000,
      spaceWeekMicrousd: 150_000_000,
      perCallMicrousd: 500_000,
      automationDayMicrousd: 30_000_000,
    });
    await withSpaceDb(ctx(space), (d) => updateSpaceSettings(d, { runCapMicrousd: 123 }));
    expect((await budget.caps(space)).runMicrousd).toBe(123);
    const agent = await agentWithRunCost(space, 0, { runCapMicrousd: 77 });
    expect((await budget.caps(space, { agentId: agent.id })).runMicrousd).toBe(77);
  });

  it("check: refuses the space week, with the Monday it resets", async () => {
    const space = await db.space({ timezone: "Europe/Lisbon" });
    await withSpaceDb(ctx(space), (d) => updateSpaceSettings(d, { weekCapMicrousd: 1_000 }));
    expect(await budget.check(space, { estimateMicrousd: 500 })).toEqual({ ok: true });
    await budget.record(space, { kind: "router", microusd: 600, estimated: false, ref: "r1" });
    const refused = await budget.check(space, { estimateMicrousd: 500 });
    expect(refused).toMatchObject({
      ok: false,
      cap: "space_week",
      spentMicrousd: 600,
      capMicrousd: 1_000,
    });
    // Monday 16 Nov 2026, 00:00 in Lisbon (UTC+0 in November).
    expect(refused.ok === false && refused.resetsAt).toBe("2026-11-16T00:00:00.000Z");
    expect(await budget.check(space, { estimateMicrousd: 400 })).toEqual({ ok: true });
    expect(await withSpaceDb(ctx(space), (d) => spaceSpendSince(d, new Date(0)))).toBe(600);
  });

  it("check: refuses the agent week; estimated run cost counts", async () => {
    const space = await db.space();
    const agent = await agentWithRunCost(space, 900, { weekCapMicrousd: 1_000 });
    expect(await budget.check(space, { agentId: agent.id, estimateMicrousd: 50 })).toEqual({
      ok: true,
    });
    expect(await budget.check(space, { agentId: agent.id, estimateMicrousd: 200 })).toMatchObject({
      ok: false,
      cap: "agent_week",
      spentMicrousd: 900,
    });
    const usage = await budget.usage(space, { agentId: agent.id });
    expect(usage).toMatchObject({
      spaceWeekMicrousd: 900,
      agentWeekMicrousd: 900,
      weekStartsAt: "2026-11-09T00:00:00.000Z",
    });
  });

  it("planRun: the tightest of run cap, agent week, space week and parent remainder", async () => {
    const space = await db.space();
    await withSpaceDb(ctx(space), (d) =>
      updateSpaceSettings(d, {
        weekCapMicrousd: 5_000,
        runCapMicrousd: 3_000,
        agentWeekCapMicrousd: 10_000,
      }),
    );
    const agent = await agentWithRunCost(space, 0);
    expect(await budget.planRun(space, { agentId: agent.id })).toMatchObject({
      ok: true,
      capMicrousd: 3_000,
      binding: "run",
    });
    expect(
      await budget.planRun(space, { agentId: agent.id, parentRemainingMicrousd: 1_200.7 }),
    ).toMatchObject({
      ok: true,
      capMicrousd: 1_200,
      binding: "parent",
    });
    await budget.record(space, { kind: "assist", microusd: 4_000, estimated: true });
    expect(await budget.planRun(space, { agentId: agent.id })).toMatchObject({
      ok: true,
      capMicrousd: 1_000,
      binding: "space_week",
    });
    await budget.record(space, { kind: "assist", microusd: 1_000, estimated: true });
    expect(await budget.planRun(space, { agentId: agent.id })).toMatchObject({
      ok: false,
      cap: "space_week",
    });

    const space2 = await db.space();
    const spent = await agentWithRunCost(space2, 10_000_000);
    expect(await budget.planRun(space2, { agentId: spent.id })).toMatchObject({
      ok: false,
      cap: "agent_week",
    });
    expect(
      await budget.planRun(space2, { agentId: spent.id, parentRemainingMicrousd: 5 }),
    ).toMatchObject({ ok: false });
    const fresh = await agentWithRunCost(space2, 0);
    expect(
      await budget.planRun(space2, { agentId: fresh.id, parentRemainingMicrousd: 0 }),
    ).toMatchObject({ ok: false, cap: "run" });
  });

  it("planRun: a subscription run is never refused by a week; its cap bounds real money only", async () => {
    const space = await db.space();
    await withSpaceDb(ctx(space), (d) =>
      updateSpaceSettings(d, { weekCapMicrousd: 5_000, runCapMicrousd: 3_000 }),
    );
    const agent = await agentWithRunCost(space, 0);
    // With room left, subscription and metered get the same cap.
    expect(
      await budget.planRun(space, { agentId: agent.id, billing: "subscription" }),
    ).toMatchObject({ ok: true, capMicrousd: 3_000, binding: "run" });
    // The space week used up: the metered run is refused, the subscription run starts with 0.
    await budget.record(space, { kind: "assist", microusd: 5_000, estimated: false });
    expect(await budget.planRun(space, { agentId: agent.id })).toMatchObject({
      ok: false,
      cap: "space_week",
    });
    expect(await budget.planRun(space, { agentId: agent.id, billing: "metered" })).toMatchObject({
      ok: false,
      cap: "space_week",
    });
    expect(
      await budget.planRun(space, { agentId: agent.id, billing: "subscription" }),
    ).toMatchObject({ ok: true, capMicrousd: 0, binding: "space_week" });

    // The agent's week used up, and a parent with nothing left: still not refused.
    const space2 = await db.space();
    const spent = await agentWithRunCost(space2, 10_000_000);
    expect(
      await budget.planRun(space2, {
        agentId: spent.id,
        billing: "subscription",
        parentRemainingMicrousd: 0,
      }),
    ).toMatchObject({ ok: true, capMicrousd: 0 });
  });

  it("checkAutomation: the automation's daily cap, resetting at midnight in the space's zone", async () => {
    // Rows are stamped with the real clock, so this one uses it too.
    const live = createBudgetService();
    const space = await db.space({ timezone: "America/Sao_Paulo" });
    const automation = await withSpaceDb(ctx(space), async (d) => {
      const a = await createAutomation(d, { name: "Daily", dailyCapMicrousd: 1_000 });
      const fired = await fireAutomation(d, {
        automationId: a.id,
        triggerType: "manual",
        triggerKey: randomUUID(),
      });
      await addAutomationRunCost(d, fired!.run.id, 900);
      return a;
    });
    expect(
      await live.checkAutomation(space, { automationId: automation.id, estimateMicrousd: 100 }),
    ).toEqual({ ok: true });
    const refused = await live.checkAutomation(space, {
      automationId: automation.id,
      estimateMicrousd: 101,
    });
    expect(refused).toMatchObject({ ok: false, cap: "automation_day", spentMicrousd: 900 });
    // Next midnight in São Paulo (UTC-3, no DST since 2019): 03:00 UTC, within a day.
    const resets = new Date(refused.ok === false ? refused.resetsAt! : 0);
    expect(resets.getUTCHours()).toBe(3);
    expect(resets.getTime() - Date.now()).toBeGreaterThan(0);
    expect(resets.getTime() - Date.now()).toBeLessThanOrEqual(86_400_000);
  });

  it("per-call: above the cap needs approval, not a refusal", async () => {
    const space = await db.space();
    expect(await budget.needsCallApproval(space, 500_000)).toBe(false);
    expect(await budget.needsCallApproval(space, 500_001)).toBe(true);
    expect(await budget.check(space, { estimateMicrousd: 500_001 })).toEqual({ ok: true });
  });
});
