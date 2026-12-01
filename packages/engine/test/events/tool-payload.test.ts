// What a tool row keeps of a call's diff and output (tool-call-rows design 2.3): each cap, and the
// order that keeps a secret from being split by the output's tail cut.
import { describe, expect, it } from "vitest";

import { REDACTED, createSecretRedactor, isSensitivePath } from "../../src/index.js";
import {
  MAX_DIFF_FILES,
  MAX_OUTPUT_TAIL,
  boundDiff,
  boundOutput,
} from "../../src/events/tool-payload.js";

const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`).join("\n");

describe("boundDiff", () => {
  it("keeps a new file's text as it is, with no start line", () => {
    expect(boundDiff([{ path: "a.ts", newText: "export {};\n" }], isSensitivePath)).toEqual({
      diff: [{ path: "a.ts", newText: "export {};\n" }],
      kept: 11,
    });
  });

  it("a sensitive path keeps its path only; a NUL in either text is binary", () => {
    const { diff } = boundDiff(
      [
        { path: "/work/repo/.env", oldText: "A=1", newText: "A=2" },
        { path: "logo.png", newText: "PNG\u0000\u0001" },
        { path: "b.bin", oldText: "x\u0000", newText: "y" },
      ],
      isSensitivePath,
    );
    expect(diff).toEqual([
      { path: "/work/repo/.env", omitted: "sensitive" },
      { path: "logo.png", omitted: "binary" },
      { path: "b.bin", omitted: "binary" },
    ]);
  });

  it("trims an edit to the changed lines plus 3 lines of context, and says where it starts", () => {
    const old = lines(1, 40);
    const next = old.replace("line 20\nline 21", "line twenty\nline 21 changed");
    const { diff } = boundDiff([{ path: "a.ts", oldText: old, newText: next }], isSensitivePath);
    expect(diff).toEqual([
      {
        path: "a.ts",
        oldText: lines(17, 24),
        newText: [lines(17, 19), "line twenty", "line 21 changed", lines(22, 24)].join("\n"),
        startLine: 17,
      },
    ]);
  });

  it("a change at the top keeps the lines it has; equal texts keep their last lines", () => {
    const old = lines(1, 10);
    expect(boundDiff([{ path: "a", oldText: old, newText: `new\n${old}` }], isSensitivePath).diff).toEqual([
      { path: "a", oldText: lines(1, 3), newText: `new\n${lines(1, 3)}`, startLine: 1 },
    ]);
    expect(boundDiff([{ path: "a", oldText: old, newText: old }], isSensitivePath).diff).toEqual([
      { path: "a", oldText: lines(8, 10), newText: lines(8, 10), startLine: 8 },
    ]);
  });

  it("a side over 24 000 characters after trimming is too large", () => {
    const big = "x".repeat(24_001);
    expect(boundDiff([{ path: "a", newText: big }], isSensitivePath).diff).toEqual([
      { path: "a", omitted: "too_large" },
    ]);
    expect(boundDiff([{ path: "a", oldText: "a", newText: big }], isSensitivePath).diff).toEqual([
      { path: "a", omitted: "too_large" },
    ]);
    // A long file with a one-line change trims well under the cap and is kept.
    const long = Array.from({ length: 5000 }, (_, i) => `row ${i} ${"y".repeat(20)}`).join("\n");
    const kept = boundDiff(
      [{ path: "a", oldText: long, newText: long.replace("row 2500 ", "row two ") }],
      isSensitivePath,
    ).diff[0]!;
    expect(kept).toMatchObject({ path: "a", startLine: 2498 });
  });

  it("once a call has kept 64 000 characters, the next files are too large", () => {
    const side = "z".repeat(20_000);
    const raw = [1, 2, 3, 4].map((n) => ({ path: `f${n}`, newText: side }));
    const first = boundDiff(raw, isSensitivePath);
    expect(first.diff.map((d) => ("omitted" in d ? d.omitted : "kept"))).toEqual([
      "kept",
      "kept",
      "kept",
      "too_large",
    ]);
    expect(first.kept).toBe(60_000);
    // The total carries over to the call's next update.
    expect(boundDiff([{ path: "g", newText: "w".repeat(4_001) }], isSensitivePath, first.kept).diff).toEqual([
      { path: "g", omitted: "too_large" },
    ]);
    expect(boundDiff([{ path: "g", newText: "w".repeat(4_000) }], isSensitivePath, first.kept).kept).toBe(64_000);
  });

  it("keeps the first 50 files and drops the rest", () => {
    const raw = Array.from({ length: 60 }, (_, i) => ({ path: `f${i}.ts`, newText: "x" }));
    const { diff } = boundDiff(raw, isSensitivePath);
    expect(diff).toHaveLength(MAX_DIFF_FILES);
    expect(diff.at(-1)).toEqual({ path: "f49.ts", newText: "x" });
  });
});

describe("boundOutput", () => {
  const redactor = createSecretRedactor({ secrets: ["correct-horse-battery-staple-4417"] });
  const redact = (s: string) => redactor.redact(s);

  it("short output is kept whole, redacted, with its exit code", () => {
    expect(boundOutput("ok\ncorrect-horse-battery-staple-4417\n", redact, 2)).toEqual({
      text: `ok\n${REDACTED}\n`,
      truncated: false,
      exitCode: 2,
    });
    expect(boundOutput("", redact)).toEqual({ text: "", truncated: false });
    // A non-integer exit code is not one.
    expect(boundOutput("x", redact, 1.5)).toEqual({ text: "x", truncated: false });
  });

  it("keeps the last 4096 characters, cut forward to the next line when one starts near the cut", () => {
    const out = Array.from({ length: 1000 }, (_, i) => `out ${String(i).padStart(5, "0")}`).join("\n");
    const bounded = boundOutput(out, redact);
    expect(bounded.truncated).toBe(true);
    expect(bounded.text.length).toBeLessThanOrEqual(MAX_OUTPUT_TAIL);
    expect(bounded.text.length).toBeGreaterThanOrEqual(MAX_OUTPUT_TAIL - 10);
    expect(bounded.text.startsWith("out ")).toBe(true);
    expect(bounded.text.endsWith("out 00999")).toBe(true);
    // No newline in the first 200 characters of the tail: the cut stays where it is.
    const flat = "a".repeat(10_000);
    expect(boundOutput(flat, redact)).toEqual({ text: "a".repeat(MAX_OUTPUT_TAIL), truncated: true });
  });

  it("redacts before the tail cut, so a secret across the cut is never half kept", () => {
    const secret = "correct-horse-battery-staple-4417";
    const half = Math.floor(secret.length / 2);
    // Cut first, the tail would start in the middle of the secret: its second half would stay.
    const raw = "a".repeat(5_000) + secret + "b".repeat(MAX_OUTPUT_TAIL - (secret.length - half));
    expect(raw.slice(-MAX_OUTPUT_TAIL).startsWith(secret.slice(half))).toBe(true);
    const { text, truncated } = boundOutput(raw, redact);
    expect(truncated).toBe(true);
    expect(text).not.toContain(secret.slice(half));
    expect(text).toContain(REDACTED);
  });

  it("output over 64 KB is read from its last 64 KB only", () => {
    const raw = `${"x".repeat(70_000)}\nend`;
    expect(boundOutput(raw, redact)).toEqual({
      text: `${"x".repeat(MAX_OUTPUT_TAIL - 4)}\nend`,
      truncated: true,
    });
  });
});
