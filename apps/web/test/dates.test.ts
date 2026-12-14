import { describe, expect, it } from "vitest";

import { chatAgo } from "../src/lib/dates";

describe("chatAgo", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const at = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it("says Now, then minutes, hours and days in short units", () => {
    expect(chatAgo(at(10_000), now)).toBe(
      new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
        .format(0, "second")
        .replace(/^./, (c) => c.toLocaleUpperCase()),
    );
    const n = (v: number, unit: string) =>
      new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "narrow" }).format(v);
    expect(chatAgo(at(5 * 60_000), now)).toBe(n(5, "minute"));
    expect(chatAgo(at(2 * 3_600_000), now)).toBe(n(2, "hour"));
    expect(chatAgo(at(26 * 3_600_000), now)).toBe(n(1, "day"));
  });

  it("falls back to a date from a week on", () => {
    expect(chatAgo(at(20 * 86_400_000), now)).toMatch(/24/);
  });
});
