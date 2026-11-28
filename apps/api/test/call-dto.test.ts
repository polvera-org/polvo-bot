// The `call` card as the wire carries it (`dto/calls.ts` `callCardOf`): a card the hang-up posted
// with the voice model's summary carries it; a card from before summaries, or one written without a
// summary (a short call, no key), is still a call card, with no `summary` at all.
import { describe, expect, it } from "vitest";

import { callCardOf } from "../src/dto/calls.js";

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

  it("drops a summary that is not text, or is blank", () => {
    expect(callCardOf({ ...stored, summary: 42 })).not.toHaveProperty("summary");
    expect(callCardOf({ ...stored, summary: "  " })).not.toHaveProperty("summary");
  });
});
