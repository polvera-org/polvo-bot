// Slot maths, ported with its tests from cib:apps/agentd/test/scheduler.test.ts.
import { describe, expect, it } from "vitest";

import {
  dayStart,
  describeSchedule,
  isSchedule,
  nextSlot,
  parseAt,
  slotsBetween,
} from "../src/index.js";

const BRT = "America/Sao_Paulo"; // UTC-3, no daylight saving

describe("parseAt", () => {
  it("reads daily, weekday lists and every Nh", () => {
    expect(parseAt("daily 08:00")).toEqual({
      days: [0, 1, 2, 3, 4, 5, 6],
      times: [{ hour: 8, minute: 0 }],
    });
    expect(parseAt("mon,wed,fri 09:30")).toEqual({
      days: [1, 3, 5],
      times: [{ hour: 9, minute: 30 }],
    });
    expect(parseAt("  SUN 23:30 ")).toEqual({ days: [0], times: [{ hour: 23, minute: 30 }] });
    expect(parseAt("every 6h").times).toEqual([
      { hour: 0, minute: 0 },
      { hour: 6, minute: 0 },
      { hour: 12, minute: 0 },
      { hour: 18, minute: 0 },
    ]);
    expect(parseAt("every 24h").times).toEqual([{ hour: 0, minute: 0 }]);
    expect(parseAt("every 5h").times.map((t) => t.hour)).toEqual([0, 5, 10, 15, 20]);
  });

  it.each([
    "",
    "08:00",
    "daily",
    "daily 24:00",
    "daily 8:60",
    "funday 08:00",
    "mon,,tue 08:00",
    "every 0h",
    "every 25h",
    "*/5 * * * *",
    "every 2 hours",
  ])("refuses %j and says what a schedule looks like", (at) => {
    expect(isSchedule(at)).toBe(false);
    expect(() => parseAt(at)).toThrow(/is not a schedule\. .*daily 08:00/);
  });

  it("describes a schedule in words", () => {
    expect(describeSchedule("daily 08:00")).toBe("Every day at 08:00");
    expect(describeSchedule("mon,wed 09:30")).toMatch(/Mon.*Wed.*09:30/);
    expect(describeSchedule("every 6h")).toMatch(/6 hours/);
    expect(describeSchedule("nonsense")).toBe("Not scheduled yet");
  });
});

describe("slots in the space's time zone", () => {
  it("Monday 08:00 in São Paulo is 11:00 UTC", () => {
    const slots = slotsBetween(
      "mon 08:00",
      new Date("2026-11-08T00:00:00Z"),
      new Date("2026-11-10T00:00:00Z"),
      BRT,
    );
    expect(slots.map((s) => s.toISOString())).toEqual(["2026-11-09T11:00:00.000Z"]);
  });

  it("uses the local calendar's weekday: sun 23:30 local is Monday 02:30 UTC", () => {
    const slots = slotsBetween(
      "sun 23:30",
      new Date("2026-11-08T00:00:00Z"),
      new Date("2026-11-10T00:00:00Z"),
      BRT,
    );
    expect(slots.map((s) => s.toISOString())).toEqual(["2026-11-09T02:30:00.000Z"]);
  });

  it("the window includes both of its ends", () => {
    const at = new Date("2026-11-09T08:00:00Z");
    expect(slotsBetween("daily 08:00", new Date(at.getTime() - 1), at, "UTC")).toEqual([at]);
    expect(slotsBetween("daily 08:00", at, new Date(at.getTime() + 60_000), "UTC")).toEqual([at]);
    expect(
      slotsBetween(
        "daily 08:00",
        new Date(at.getTime() + 1),
        new Date(at.getTime() + 60_000),
        "UTC",
      ),
    ).toEqual([]);
    expect(slotsBetween("daily 08:00", new Date(at.getTime() + 1), at, "UTC")).toEqual([]);
  });

  it("every Nh is anchored at local midnight", () => {
    const slots = slotsBetween(
      "every 8h",
      new Date("2026-11-09T00:00:00Z"),
      new Date("2026-11-10T00:00:00Z"),
      BRT,
    );
    // local 00:00, 08:00, 16:00 are 03:00, 11:00, 19:00 UTC
    expect(slots.map((s) => s.toISOString().slice(11, 16))).toEqual(["03:00", "11:00", "19:00"]);
  });

  it("dayStart is local midnight", () => {
    expect(dayStart(new Date("2026-11-09T02:00:00Z"), BRT).toISOString()).toBe(
      "2026-11-08T03:00:00.000Z",
    );
    expect(dayStart(new Date("2026-11-09T12:00:00Z"), "UTC").toISOString()).toBe(
      "2026-11-09T00:00:00.000Z",
    );
  });

  it("nextSlot is the first slot after now", () => {
    expect(nextSlot("daily 08:00", new Date("2026-11-09T08:00:00Z"), "UTC")?.toISOString()).toBe(
      "2026-11-10T08:00:00.000Z",
    );
    expect(nextSlot("mon 08:00", new Date("2026-11-09T12:00:00Z"), BRT)?.toISOString()).toBe(
      "2026-11-16T11:00:00.000Z",
    );
  });

  it("a daylight-saving day still has each local time once", () => {
    // Berlin leaves summer time on 2026-10-25: 02:30 local happens twice on the clock.
    const slots = slotsBetween(
      "daily 02:30",
      new Date("2026-10-24T12:00:00Z"),
      new Date("2026-10-26T12:00:00Z"),
      "Europe/Berlin",
    );
    expect(slots).toHaveLength(2);
  });
});
