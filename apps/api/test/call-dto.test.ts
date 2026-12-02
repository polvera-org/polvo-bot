// The `call` card as the wire carries it (`dto/calls.ts` `callCardOf`): a card the hang-up posted
// with the voice model's summary carries it; a card from before summaries, or one written without a
// summary (a short call, no key), is still a call card, with no `summary` at all.
import { describe, expect, it } from "vitest";

import { callCardOf, callTaskStateOf } from "../src/dto/calls.js";

const stored = {
  kind: "call",
  callSessionId: "call-1",
  startedAt: "2026-11-27T10:00:00.000Z",
  durationMs: 65_000,
  tasks: [{ title: "Check open invoices", state: "done", sessionId: "s2" }],
  carried: false,
};

describe("callCardOf", () => {
  it("keeps the summary of a card that has one", () => {
    expect(callCardOf({ ...stored, summary: "The owner asked about the invoices." })).toEqual({
      ...stored,
      summary: "The owner asked about the invoices.",
    });
  });

  it("reads a card without a summary as before: no summary field", () => {
    const card = callCardOf(stored);
    expect(card).toEqual(stored);
    expect(card).not.toHaveProperty("summary");
  });

  it("keeps a stopped piece of work stopped; a state it does not know reads as running", () => {
    const tasks = [
      { title: "Draft the reply", state: "stopped", sessionId: "s3" },
      { title: "Odd", state: "paused", sessionId: "s4" },
    ];
    expect(callCardOf({ ...stored, tasks })!.tasks.map((t) => t.state)).toEqual(["stopped", "running"]);
  });

  it("drops a summary that is not text, or is blank", () => {
    expect(callCardOf({ ...stored, summary: 42 })).not.toHaveProperty("summary");
    expect(callCardOf({ ...stored, summary: "  " })).not.toHaveProperty("summary");
  });
});

describe("callTaskStateOf", () => {
  it("a run someone stopped is stopped; one that failed, ran out of time or hit a cap failed", () => {
    expect(callTaskStateOf("cancelled", "user")).toBe("stopped");
    expect(callTaskStateOf("cancelled", "parent")).toBe("stopped");
    expect(["failed", "timed_out", "capped"].map((s) => callTaskStateOf(s, null))).toEqual(["failed", "failed", "failed"]);
    expect([null, "queued", "running"].map((s) => callTaskStateOf(s, null))).toEqual(["running", "running", "running"]);
    expect(callTaskStateOf("succeeded", null)).toBe("done");
  });

  it("a run cancelled for another reason, such as a shutdown, failed: nobody asked for that stop", () => {
    expect(["shutdown", "timeout", "budget", "error", null].map((r) => callTaskStateOf("cancelled", r))).toEqual([
      "failed",
      "failed",
      "failed",
      "failed",
      "failed",
    ]);
  });
});
