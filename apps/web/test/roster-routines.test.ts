import { describe, expect, it } from "vitest";

import type { Thread } from "../src/api";
import { routinesOn } from "../src/layout/Roster";

const thread = (id: string, kind: Thread["kind"], automationId: string | null) =>
  ({ id, kind, automationId }) as Thread;

describe("the routines in the chat list", () => {
  const threads = [
    thread("t1", "routine", "on"),
    thread("t2", "routine", "off"),
    thread("t3", "agent", null),
    thread("t4", "routine", "gone"),
  ];

  it("lists only the routines that are switched on", () => {
    const shown = routinesOn(threads, [
      { id: "on", enabled: true },
      { id: "off", enabled: false },
    ]);
    // "gone" is not among the automations: nothing says it is off, so it stays.
    expect(shown.map((t) => t.id)).toEqual(["t1", "t4"]);
  });

  it("lists every routine until the automations are known", () => {
    expect(routinesOn(threads, undefined).map((t) => t.id)).toEqual(["t1", "t2", "t4"]);
  });
});
