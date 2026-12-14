import type { CompactionNumbers, RunEvent } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { applyRunEvent, newRunView } from "../src/routes/chat/run";
import { compactionNumbers } from "../src/routes/chat/words";

const nums = (c: Partial<CompactionNumbers>): CompactionNumbers => ({
  tokensBefore: null,
  tokensAfter: null,
  ...c,
});

describe("the divider's numbers", () => {
  it("draws both sides as the same quantity", () => {
    expect(compactionNumbers(nums({ tokensBefore: 136307, tokensAfter: 28400 }))).toBe("136,307 → 28,400 tokens");
  });

  it("marks an estimate as one", () => {
    expect(compactionNumbers(nums({ tokensBefore: 136307, tokensAfter: 28400, tokensAfterEstimated: true }))).toBe(
      "136,307 → ~28,400 tokens",
    );
  });

  it("draws only what is known, never a zero or a question mark", () => {
    expect(compactionNumbers(nums({ tokensBefore: 136307 }))).toBe("136,307 tokens before");
    expect(compactionNumbers(nums({ tokensAfter: 28400 }))).toBe("→ 28,400 tokens");
    expect(compactionNumbers(nums({ tokensAfter: 28400, tokensAfterEstimated: true }))).toBe("→ ~28,400 tokens");
    expect(compactionNumbers(nums({}))).toBeNull();
    expect(compactionNumbers(undefined)).toBeNull();
  });
});

const ev = (seq: number, body: Record<string, unknown>) =>
  ({ runId: "r", seq, at: "2026-01-01T10:00:00.000Z", ...body }) as RunEvent;
const reduce = (events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));
const usage = (seq: number, contextTokens?: number) =>
  ev(seq, { type: "usage", turns: 1, costMicrousd: 0, estimated: false, ...(contextTokens === undefined ? {} : { contextTokens }) });
const compacted = (view: ReturnType<typeof reduce>) => view.parts.find((p) => p.kind === "compacted");

describe("the live compaction part", () => {
  it("keeps both counts the harness reported", () => {
    const part = compacted(
      reduce([ev(1, { type: "context.compacted", trigger: "manual", preTokens: 90000, postTokens: 20000, postTokensEstimated: true })]),
    );
    expect(part).toMatchObject({ trigger: "manual", preTokens: 90000, postTokens: 20000, postTokensEstimated: true });
  });

  it("takes the before from the last usage reading when the event has none", () => {
    expect(compacted(reduce([usage(1, 120000), ev(2, { type: "context.compacted", trigger: "auto" })]))).toMatchObject({
      preTokens: 120000,
      postTokens: null,
    });
  });

  it("has no numbers when nobody reported any", () => {
    expect(compacted(reduce([ev(1, { type: "context.compacted", trigger: "auto" })]))).toMatchObject({
      preTokens: null,
      postTokens: null,
      postTokensEstimated: false,
    });
  });

  it("fills the after from the usage reading that follows, once", () => {
    const view = reduce([
      ev(1, { type: "context.compacted", trigger: "auto", preTokens: 90000 }),
      usage(2, 18000),
      usage(3, 25000),
    ]);
    expect(compacted(view)).toMatchObject({ preTokens: 90000, postTokens: 18000 });
  });

  it("does not fill the after from a usage reading with no context", () => {
    const view = reduce([ev(1, { type: "context.compacted", trigger: "auto", preTokens: 90000 }), usage(2)]);
    expect(compacted(view)).toMatchObject({ postTokens: null });
  });
});
