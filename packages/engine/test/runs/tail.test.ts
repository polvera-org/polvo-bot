// The verbatim tail's bounds (#554): whole turns, the newest ones, a size taken from the window.
import { describe, expect, it } from "vitest";

import {
  TAIL_MAX_TURNS,
  TAIL_RECENT_ITEM_MAX,
  boundTailTurns,
  tailMaxChars,
  tailTurns,
} from "../../src/runs/record.js";
import type { RecordMessage, RecordRun, TailTurn } from "../../src/runs/record.js";

const turn = (n: number, ask: string, answer: string): TailTurn => ({
  seq: n * 10,
  lines: [
    { seq: n * 10, text: `Owner: ${ask}` },
    { seq: n * 10 + 1, text: `You: ${answer}` },
  ],
});

describe("tailMaxChars", () => {
  it("is a tenth of the window in tokens, held between 8k and 20k, at four characters each", () => {
    expect(tailMaxChars(200_000)).toBe(80_000);
    expect(tailMaxChars(128_000)).toBe(51_200);
    expect(tailMaxChars(null)).toBe(51_200);
    expect(tailMaxChars(20_000)).toBe(32_000);
    expect(tailMaxChars(1_048_576)).toBe(80_000);
  });
});

describe("boundTailTurns", () => {
  it("keeps at most six turns, the newest, and says how many it left out", () => {
    const turns = Array.from({ length: 9 }, (_, i) => turn(i + 1, `q${i + 1}`, `a${i + 1}`));
    const { lines, dropped } = boundTailTurns(turns, { maxChars: 50_000 });
    expect(lines).toHaveLength(TAIL_MAX_TURNS * 2);
    expect(lines[0]).toBe("Owner: q4");
    expect(lines.at(-1)).toBe("You: a9");
    expect(dropped).toBe(3);
  });

  it("never splits a turn: one that does not fit ends the walk, and its neighbours stay out with it", () => {
    const turns = [turn(1, "q1", "a".repeat(100)), turn(2, "q2", "b".repeat(5_000)), turn(3, "q3", "c".repeat(100))];
    const { lines } = boundTailTurns(turns, { maxChars: 1_000 });
    expect(lines.map((l) => l.slice(0, 8))).toEqual(["Owner: q", "You: ccc"]);
    expect(lines[0]).toBe("Owner: q3");
  });

  it("keeps the newest turn alone, cut to fit, when it is over the whole budget", () => {
    const { lines } = boundTailTurns([turn(1, "q1", "x"), turn(2, "ask", "y".repeat(5_000))], { maxChars: 600 });
    expect(lines[0]).toBe("Owner: ask");
    expect(lines).toHaveLength(2);
    expect(lines.join("\n").length).toBeLessThanOrEqual(600);
    expect(lines[1]!.endsWith("…")).toBe(true);
  });

  it("cuts an item at 12 000 characters in the newest two turns and at 3 000 in the others", () => {
    const big = "z".repeat(20_000);
    const { lines } = boundTailTurns(
      [turn(1, "q1", big), turn(2, "q2", big), turn(3, "q3", big)],
      { maxChars: 80_000 },
    );
    const answers = lines.filter((l) => l.startsWith("You:"));
    expect(answers.map((l) => l.length)).toEqual([3_000, TAIL_RECENT_ITEM_MAX, TAIL_RECENT_ITEM_MAX]);
  });

  it("redacts an item whole before it is cut", () => {
    const secret = "sk-secret-0123456789";
    const text = `${"n".repeat(11_990)}${secret}`;
    const { lines } = boundTailTurns([turn(1, "q", text)], {
      maxChars: 80_000,
      redact: (s) => s.replaceAll(secret, "[redacted]"),
    });
    expect(lines[1]).not.toContain("sk-secret");
    expect(lines[1]).not.toContain("sk-s");
  });
});

describe("tailTurns", () => {
  const message = (seq: number, authorKind: RecordMessage["authorKind"], text: string, runId: string | null = null): RecordMessage => ({
    seq, authorKind, text, status: "sent", runId,
  });
  const run = (seq: number, summary: string, answer?: string): RecordRun => ({
    id: `r${seq}`, seq, status: "succeeded", endReason: null, turns: 1,
    report: { summary, ...(answer ? { answer } : {}) },
  });

  it("groups by what the owner said, reads the whole answer, and leaves the app's own notes out", () => {
    const turns = tailTurns({
      messages: [
        message(1, "owner", "first"),
        message(3, "owner", "second"),
        message(4, "agent", "a helper's report"),
        message(5, "system", "an app notice"),
      ],
      runs: [run(2, "short", "the whole long answer"), run(6, "again")],
    });
    expect(turns.map((t) => t.lines.map((l) => l.text))).toEqual([
      ["Owner: first", "You: the whole long answer"],
      ["Owner: second", "Agent: a helper's report", "You: again"],
    ]);
  });
});
