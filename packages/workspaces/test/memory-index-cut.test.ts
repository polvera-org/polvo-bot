// memoryIndexCut: the cut readMemoryIndex makes, worked out from a head the caller already holds.
import { describe, expect, test } from "vitest";

import { MEMORY_INDEX_MAX_BYTES, MEMORY_INDEX_MAX_LINES, memoryIndexCut } from "../src/index.js";

const lines = (n: number, width = 10) =>
  Array.from({ length: n }, (_, i) => `${String(i).padStart(width - 1, "0")}\n`).join("");
const buf = (s: string) => Buffer.from(s, "utf8");

describe("memoryIndexCut", () => {
  test("null when the whole file loads, up to and at the line cap", () => {
    expect(memoryIndexCut(buf(""), 0)).toBeNull();
    expect(memoryIndexCut(buf("# Mem\nno newline at the end"), 27)).toBeNull();
    const at = buf(lines(MEMORY_INDEX_MAX_LINES));
    expect(memoryIndexCut(at, at.length)).toBeNull();
  });

  test("past the line cap: by lines, with the whole file's lines", () => {
    const b = buf(lines(501));
    expect(memoryIndexCut(b, b.length)).toEqual({
      loadedLines: 500,
      loadedBytes: 5000,
      by: "lines",
      totalLines: 501,
      totalBytes: 5010,
    });
    // A last line without its newline still counts.
    const c = buf(lines(500) + "tail");
    expect(memoryIndexCut(c, c.length)).toMatchObject({
      by: "lines",
      loadedLines: 500,
      totalLines: 501,
    });
  });

  test("past the byte cap first: by bytes, cut back to a whole line", () => {
    const b = buf(lines(100, 1000));
    expect(memoryIndexCut(b, b.length)).toEqual({
      loadedLines: Math.floor(MEMORY_INDEX_MAX_BYTES / 1000),
      loadedBytes: Math.floor(MEMORY_INDEX_MAX_BYTES / 1000) * 1000,
      by: "bytes",
      totalLines: 100,
      totalBytes: 100_000,
    });
  });

  test("a head shorter than the file: the cut, no line total, the file's size", () => {
    const head = buf(lines(1000));
    expect(memoryIndexCut(head, 1_000_000)).toMatchObject({
      by: "lines",
      loadedLines: 500,
      totalLines: null,
      totalBytes: 1_000_000,
    });
  });

  test("one line longer than the byte cap, no newline: no whole line loads", () => {
    const b = buf("x".repeat(MEMORY_INDEX_MAX_BYTES + 10));
    expect(memoryIndexCut(b, b.length)).toEqual({
      loadedLines: 0,
      loadedBytes: MEMORY_INDEX_MAX_BYTES,
      by: "bytes",
      totalLines: 1,
      totalBytes: MEMORY_INDEX_MAX_BYTES + 10,
    });
    // The same with a newline after it: still none.
    const c = buf(`${"x".repeat(MEMORY_INDEX_MAX_BYTES + 10)}\nmore\n`);
    expect(memoryIndexCut(c, c.length)).toMatchObject({ loadedLines: 0, by: "bytes", totalLines: 2 });
  });

  test("its own caps", () => {
    const b = buf(lines(5));
    expect(memoryIndexCut(b, b.length, 3)).toMatchObject({
      by: "lines",
      loadedLines: 3,
      totalLines: 5,
    });
    expect(memoryIndexCut(b, b.length, 10, 25)).toMatchObject({
      by: "bytes",
      loadedLines: 2,
      loadedBytes: 20,
    });
  });
});
