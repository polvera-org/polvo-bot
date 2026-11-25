import { describe, expect, it } from "vitest";

import { clip, errorMessage, isRecord, slugify } from "../src/index.js";

describe("errorMessage", () => {
  it("gives an Error's message, a string itself, and JSON for the rest", () => {
    expect(errorMessage(new TypeError("bad input"))).toBe("bad input");
    expect(errorMessage("plain")).toBe("plain");
    expect(errorMessage({ code: 1 })).toBe('{"code":1}');
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage(null)).toBe("null");
  });

  it("falls back to String() when there is no JSON form", () => {
    expect(errorMessage(undefined)).toBe("undefined");
    expect(errorMessage(10n)).toBe("10");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(errorMessage(cyclic)).toBe("[object Object]");
  });
});

describe("clip", () => {
  it("keeps short text and cuts long text to max with one ellipsis", () => {
    expect(clip("hello", 5)).toBe("hello");
    expect(clip("hello world", 5)).toBe("hell…");
    expect(clip("hello world", 5)).toHaveLength(5);
    expect(clip("hello", 1)).toBe("…");
    expect(clip("hello", 0)).toBe("…");
    expect(clip("", 0)).toBe("");
  });
});

describe("isRecord", () => {
  it("accepts non-null objects that are not arrays", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(new Map())).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("x")).toBe(false);
    expect(isRecord(undefined)).toBe(false);
  });
});

describe("slugify", () => {
  it("lower-cases, drops accents and joins words with one dash", () => {
    expect(slugify("Fix the Login  Bug!")).toBe("fix-the-login-bug");
    expect(slugify("Café à la crème")).toBe("cafe-a-la-creme");
    expect(slugify("--leading and trailing--")).toBe("leading-and-trailing");
  });

  it("cuts to max without a trailing dash", () => {
    expect(slugify("a".repeat(60))).toHaveLength(40);
    expect(slugify("abcd efgh", 5)).toBe("abcd");
  });

  it("falls back when nothing is left", () => {
    expect(slugify("!!!")).toBe("task");
    expect(slugify("", 40, "chat")).toBe("chat");
  });
});
