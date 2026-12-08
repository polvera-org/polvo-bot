import { describe, expect, it } from "vitest";

import {
  clampWidth,
  defaultWidth,
  maxWidthFor,
  readStoredWidth,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_WIDTH_KEY,
  storeWidth,
  widthAfterKey,
} from "../src/layout/sidebarWidth";

describe("sidebar width: limits", () => {
  it("never goes under the compact width or over the widest", () => {
    expect(clampWidth(100, 1440)).toBe(SIDEBAR_MIN);
    expect(clampWidth(9000, 1440)).toBe(SIDEBAR_MAX);
    expect(clampWidth(333.6, 1440)).toBe(334);
  });

  it("leaves the stage most of a narrow window", () => {
    // 40% of 1024 is 409: a tablet keeps room for the page.
    expect(maxWidthFor(1024)).toBe(409);
    expect(clampWidth(480, 1024)).toBe(409);
    // A wide window stops at the widest, not at 40%.
    expect(maxWidthFor(1920)).toBe(SIDEBAR_MAX);
    // Never under the compact width, however narrow.
    expect(maxWidthFor(500)).toBe(SIDEBAR_MIN);
  });

  it("starts at the frame's own widths: 304 on a tablet, 320 on a desktop", () => {
    expect(defaultWidth("tablet")).toBe(304);
    expect(defaultWidth("desktop")).toBe(320);
  });
});

describe("sidebar width: keys", () => {
  it("arrows step by 16, with Shift by 64; Home and End jump to the ends", () => {
    expect(widthAfterKey(320, "ArrowRight", false, 1440)).toBe(336);
    expect(widthAfterKey(320, "ArrowLeft", false, 1440)).toBe(304);
    expect(widthAfterKey(320, "ArrowRight", true, 1440)).toBe(384);
    expect(widthAfterKey(320, "Home", false, 1440)).toBe(SIDEBAR_MIN);
    expect(widthAfterKey(320, "End", false, 1440)).toBe(SIDEBAR_MAX);
    expect(widthAfterKey(320, "End", false, 1024)).toBe(409);
  });

  it("stays inside the limits and ignores other keys", () => {
    expect(widthAfterKey(SIDEBAR_MIN, "ArrowLeft", false, 1440)).toBe(SIDEBAR_MIN);
    expect(widthAfterKey(SIDEBAR_MAX, "ArrowRight", true, 1440)).toBe(SIDEBAR_MAX);
    expect(widthAfterKey(320, "a", false, 1440)).toBeNull();
    expect(widthAfterKey(320, "ArrowUp", false, 1440)).toBeNull();
  });
});

describe("sidebar width: kept on this device", () => {
  it("stores a width and reads it back", () => {
    expect(readStoredWidth()).toBeNull();
    storeWidth(372);
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("372");
    expect(readStoredWidth()).toBe(372);
  });

  it("forgets it on reset", () => {
    storeWidth(372);
    storeWidth(null);
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();
    expect(readStoredWidth()).toBeNull();
  });

  it("treats a broken or out-of-range value as no choice, or brings it inside the limits", () => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "wide");
    expect(readStoredWidth()).toBeNull();
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "");
    expect(readStoredWidth()).toBeNull();
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "12");
    expect(readStoredWidth()).toBe(SIDEBAR_MIN);
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "5000");
    expect(readStoredWidth()).toBe(SIDEBAR_MAX);
  });
});
