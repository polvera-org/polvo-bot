import { describe, expect, it } from "vitest";
import { z } from "zod";

import { pageCount, pageOf, paginate } from "../src/index.js";

const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

describe("paginate", () => {
  it("page 1 is the first page, with exactly size items", () => {
    expect(paginate(items, 1, 3)).toEqual([0, 1, 2]);
  });

  it("a middle page follows on without repeating an item", () => {
    expect(paginate(items, 2, 3)).toEqual([3, 4, 5]);
    expect(paginate(items, 3, 3)).toEqual([6, 7, 8]);
  });

  it("the last page holds the remainder", () => {
    expect(paginate(items, 4, 3)).toEqual([9]);
  });

  it("every item lands on exactly one page", () => {
    const pages = Array.from({ length: pageCount(items.length, 3) }, (_, i) => paginate(items, i + 1, 3));
    expect(pages.flat()).toEqual(items);
  });

  it("a page past the end is empty", () => {
    expect(paginate(items, 5, 3)).toEqual([]);
    expect(paginate(items, 100, 3)).toEqual([]);
  });

  it("an empty list has an empty first page", () => {
    expect(paginate([], 1, 3)).toEqual([]);
  });

  it("does not change the list it is given", () => {
    const list = [1, 2, 3];
    paginate(list, 1, 2);
    expect(list).toEqual([1, 2, 3]);
  });

  it("throws a RangeError for a page below 1 or not whole", () => {
    expect(() => paginate(items, 0, 3)).toThrow(RangeError);
    expect(() => paginate(items, -1, 3)).toThrow(RangeError);
    expect(() => paginate(items, 1.5, 3)).toThrow(RangeError);
  });

  it("throws a RangeError for a size below 1 or not whole", () => {
    expect(() => paginate(items, 1, 0)).toThrow(RangeError);
    expect(() => paginate(items, 1, -3)).toThrow(RangeError);
    expect(() => paginate(items, 1, 2.5)).toThrow(RangeError);
  });
});

describe("pageCount", () => {
  it("an exact multiple fills whole pages", () => {
    expect(pageCount(30, 10)).toBe(3);
  });

  it("a remainder adds a partial last page", () => {
    expect(pageCount(25, 10)).toBe(3);
    expect(pageCount(5, 10)).toBe(1);
  });

  it("no items is no pages", () => {
    expect(pageCount(0, 10)).toBe(0);
  });

  it("throws a RangeError for a size below 1 or not whole", () => {
    expect(() => pageCount(10, 0)).toThrow(RangeError);
    expect(() => pageCount(10, -1)).toThrow(RangeError);
    expect(() => pageCount(10, 2.5)).toThrow(RangeError);
  });

  it("throws a RangeError for a negative or fractional total", () => {
    expect(() => pageCount(-1, 10)).toThrow(RangeError);
    expect(() => pageCount(1.5, 10)).toThrow(RangeError);
  });
});

describe("pageOf from the package root", () => {
  it("is still the zod page schema of common.ts", () => {
    const schema = pageOf(z.number());
    expect(schema.parse({ items: [1, 2], nextCursor: null })).toEqual({ items: [1, 2], nextCursor: null });
  });
});
