// Schedules and firing: exactly once, the missed-fire policy, overlap, budget, arming.
import { createMemoryLogger, testSpace } from "@polvo/kernel/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createScheduleHub, type FireEvent } from "../src/index.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { chain, node } from "./support/graphs.js";
import { createClock, createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

describe("schedule hub", () => {
  it("fires what is due, records what was missed (the latest five), and never replays", async () => {
    const clock = createClock("2031-03-10T08:10:00.000Z");
    const fired: FireEvent[] = [];
    const hub = createScheduleHub({
      now: clock.now,
      log: createMemoryLogger(),
      cursor: () => Promise.resolve(new Date("2031-03-01T08:00:00.000Z")), // down for nine days
    });
    const arm = await hub.add({
      space: testSpace(),
      automationId: "a",
      at: "daily 08:00",
      fire: (e) => Promise.resolve(void fired.push(e)),
    });
    // 2 to 9 March were missed (eight slots): five are recorded, the last one out loud.
    const missed = fired.filter((e) => e.skip === "missed");
    expect(missed.map((e) => e.key.slice(0, 10))).toEqual([
      "2031-03-05",
      "2031-03-06",
      "2031-03-07",
      "2031-03-08",
      "2031-03-09",
    ]);
    expect(missed.map((e) => e.quiet)).toEqual([true, true, true, true, false]);
    // Today's slot is ten minutes old: inside the grace, so it runs now.
    expect(fired.filter((e) => !e.skip)).toEqual([
      {
        key: "2031-03-10T08:00:00.000Z",
        payload: { scheduledFor: "2031-03-10T08:00:00.000Z", firedAt: "2031-03-10T08:10:00.000Z" },
      },
    ]);

    await hub.tick();
    await hub.tick();
    expect(fired).toHaveLength(6);
    clock.set("2031-03-11T08:00:00.000Z");
    await hub.tick();
    expect(fired.at(-1)!.key).toBe("2031-03-11T08:00:00.000Z");
    await arm.dispose();
    clock.set("2031-03-12T08:00:00.000Z");
    await hub.tick();
    expect(fired).toHaveLength(7);
  });

  it("a tick with nothing to serve does not block later ticks", async () => {
    const clock = createClock("2031-03-10T07:59:00.000Z");
    const fired: string[] = [];
    const hub = createScheduleHub({ now: clock.now, log: createMemoryLogger() });
    await hub.tick(); // nothing armed yet
    await hub.add({
      space: testSpace(),
      automationId: "a",
      at: "daily 08:00",
      fire: (e) => Promise.resolve(void fired.push(e.key)),
    });
    clock.set("2031-03-10T08:00:00.000Z");
    await hub.tick();
    expect(fired).toEqual(["2031-03-10T08:00:00.000Z"]);
  });

  it("a slot older than the grace is missed, not run", async () => {
    const clock = createClock("2031-03-10T08:31:00.000Z");
    const fired: FireEvent[] = [];
    const hub = createScheduleHub({
      now: clock.now,
      log: createMemoryLogger(),
      cursor: () => Promise.resolve(new Date("2031-03-10T07:00:00.000Z")),
    });
    await hub.add({
      space: testSpace(),
      automationId: "a",
      at: "daily 08:00",
      fire: (e) => Promise.resolve(void fired.push(e)),
    });
    expect(fired.map((e) => e.skip)).toEqual(["missed"]);
  });

  it("a firing that fails is tried again on the next tick", async () => {
    const clock = createClock("2031-03-10T07:59:00.000Z");
    let fail = true;
    const fired: string[] = [];
    const log = createMemoryLogger();
    const hub = createScheduleHub({ now: clock.now, log });
    await hub.add({
      space: testSpace(),
      automationId: "a",
      at: "daily 08:00",
      fire: (e) => {
        if (fail) return Promise.reject(new Error("database away"));
        fired.push(e.key);
        return Promise.resolve();
      },
    });
    clock.set("2031-03-10T08:00:01.000Z");
    await hub.tick();
    expect(fired).toEqual([]);
    expect(log.text()).toMatch(/retried on the next tick/);
    fail = false;
    clock.advance(30_000);
    await hub.tick();
    expect(fired).toEqual(["2031-03-10T08:00:00.000Z"]);
  });
});

describe.skipIf(!available)("scheduled automations", () => {
  let db: TestDb;
  let w: World;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async () => {
    await w.dispose();
  });

  const daily = (at = "daily 08:00") =>
    chain([
      node("when", "core.schedule", { at }),
      node("tell", "core.send_message", { text: "Good morning ({{trigger.scheduledFor}})" }),
    ]);
  const tick = async () => {
    await w.automations.tick();
    await w.automations.idle();
  };
  const runsOf = async (id: string) =>
    (await w.automations.listRuns(w.space, id)).map(
      (r) => `${r.triggerKey.slice(5, 16)} ${r.status}${r.skipReason ? `/${r.skipReason}` : ""}`,
    );
  const notes = () => w.fakes.sessions.messages.filter((m) => !m.msg.card).map((m) => m.msg.text);

  it("fires once per slot, however often it is looked at, and not again after a restart", async () => {
    w = await createWorld(db, { now: "2031-03-03T07:59:50.000Z" });
    const id = (
      await w.automations.create(w.space, { name: "Morning", graph: daily(), enabled: true })
    ).automation.id;
    await tick();
    expect(await runsOf(id)).toEqual([]);
    w.clock.set("2031-03-03T08:00:05.000Z");
    await Promise.all([w.automations.tick(), w.automations.tick(), w.automations.tick()]);
    await tick();
    expect(await runsOf(id)).toEqual(["03-03T08:00 succeeded"]);
    // The same slot reported again by hand: the key makes it one run.
    const again = await w.automations.triggers.fire(w.space, id, {
      triggerType: "core.schedule",
      key: "2031-03-03T08:00:00.000Z",
      payload: {},
    });
    expect(again?.created).toBe(false);

    await w.dispose();
    w.clock.advance(60_000);
    w = await createWorld(db, { from: w });
    await tick();
    expect(await runsOf(id)).toEqual(["03-03T08:00 succeeded"]);
    w.clock.set("2031-03-04T08:00:20.000Z");
    await tick();
    expect(await runsOf(id)).toEqual(["03-04T08:00 succeeded", "03-03T08:00 succeeded"]);
  });

  it("after downtime: a slot under 30 minutes late runs, older ones are recorded as missed, none in bulk", async () => {
    w = await createWorld(db, { now: "2031-03-03T07:59:50.000Z", timezone: "America/Sao_Paulo" });
    const id = (
      await w.automations.create(w.space, {
        name: "Morning",
        graph: daily("daily 05:00"),
        enabled: true,
      })
    ).automation.id;
    w.clock.set("2031-03-03T08:00:05.000Z"); // 05:00 in São Paulo
    await tick();
    expect(await runsOf(id)).toEqual(["03-03T08:00 succeeded"]);

    await w.dispose(); // down for three days, back ten minutes after a slot
    w.clock.set("2031-03-06T08:10:00.000Z");
    w = await createWorld(db, { from: w });
    await w.automations.idle();
    expect(await runsOf(id)).toEqual([
      "03-06T08:00 succeeded",
      "03-05T08:00 skipped/missed",
      "03-04T08:00 skipped/missed",
      "03-03T08:00 succeeded",
    ]);
    // One line about the outage, in the space's own time, and the morning message once.
    expect(notes()).toEqual([
      "Morning: Skipped the run planned for Wed 5 Mar, 05:00: the app was not running then. Missed runs are not caught up.",
      "Good morning (2031-03-06T08:00:00.000Z)",
    ]);
    await tick();
    expect(await runsOf(id)).toHaveLength(4);
  });

  it("a firing while the last run is still going is skipped as overlap, with a note", async () => {
    w = await createWorld(db, { now: "2031-03-03T07:59:50.000Z" });
    const id = (
      await w.automations.create(w.space, {
        name: "Slow",
        graph: chain([
          node("when", "core.schedule", { at: "every 6h" }),
          node("ok", "core.wait_approval", { summary: "Go?" }),
        ]),
        enabled: true,
      })
    ).automation.id;
    w.clock.set("2031-03-03T12:00:01.000Z");
    await tick();
    w.clock.set("2031-03-03T18:00:01.000Z");
    await tick();
    expect(await runsOf(id)).toEqual(["03-03T18:00 skipped/overlap", "03-03T12:00 running"]);
    expect(notes()).toEqual(["Slow: Skipped a run: the previous one was still going."]);
    expect(w.fakes.approvals.all()).toHaveLength(1);
  });

  it("over the weekly budget a firing is recorded as skipped and starts nothing", async () => {
    w = await createWorld(db, { now: "2031-03-03T07:59:50.000Z" });
    const id = (
      await w.automations.create(w.space, { name: "Morning", graph: daily(), enabled: true })
    ).automation.id;
    w.fakes.budget.refuse("space_week");
    w.clock.set("2031-03-03T08:00:05.000Z");
    await tick();
    expect(await runsOf(id)).toEqual(["03-03T08:00 skipped/budget"]);
    expect(notes()).toEqual([
      "Morning: Skipped a run: the budget is used up. Raise the limit in Settings, or wait for it to reset.",
    ]);
    w.fakes.budget.allow();
    w.clock.set("2031-03-04T08:00:05.000Z");
    await tick();
    expect((await runsOf(id))[0]).toBe("03-04T08:00 succeeded");
  });

  it("off means off; switching on does not replay the past; a new schedule takes over at once", async () => {
    w = await createWorld(db, { now: "2031-03-03T07:59:50.000Z" });
    const created = await w.automations.create(w.space, { name: "Morning", graph: daily() });
    const id = created.automation.id;
    expect(created).toMatchObject({
      armed: false,
      nextRunAt: null,
      triggerSummary: "Every day at 08:00",
    });
    w.clock.set("2031-03-03T08:00:05.000Z");
    await tick();
    expect(await runsOf(id)).toEqual([]);

    w.clock.set("2031-03-03T08:20:00.000Z"); // within the grace of 08:00, and still not replayed
    const on = await w.automations.update(w.space, id, { enabled: true });
    expect(on.armed).toBe(true);
    expect(on.nextRunAt?.toISOString()).toBe("2031-03-04T08:00:00.000Z");
    await tick();
    expect(await runsOf(id)).toEqual([]);

    const moved = await w.automations.update(w.space, id, { graph: daily("daily 09:30") });
    expect(moved.automation.version).toBe(2);
    expect(moved.nextRunAt?.toISOString()).toBe("2031-03-03T09:30:00.000Z");
    w.clock.set("2031-03-03T09:30:02.000Z");
    await tick();
    expect(await runsOf(id)).toEqual(["03-03T09:30 succeeded"]);

    const off = await w.automations.update(w.space, id, { enabled: false });
    expect(off.armed).toBe(false);
    w.clock.set("2031-03-04T09:30:02.000Z");
    await tick();
    expect(await runsOf(id)).toHaveLength(1);
    // Run now works whatever the trigger and while it is off; the schedule's fields are there.
    const byHand = await w.automations.runNow(w.space, id, { userId: "owner" });
    await w.automations.idle();
    expect(byHand).toMatchObject({ triggerType: "core.manual" });
    expect(notes().at(-1)).toBe("Good morning (2031-03-04T09:30:02.000Z)");
  });
});
