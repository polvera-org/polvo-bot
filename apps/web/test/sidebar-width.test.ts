import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarHandle } from "../src/layout/SidebarHandle";
import {
  clampWidth,
  defaultWidth,
  FILES_DEFAULT,
  FILES_MAX,
  FILES_MIN,
  FILES_WIDTH_KEY,
  LEFT_SIDEBAR,
  maxWidthFor,
  readStoredWidth,
  resolveSidebarWidths,
  RIGHT_FILES_SIDEBAR,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_WIDTH_KEY,
  STAGE_MIN,
  storeWidth,
  STRIP_W,
  widthAfterKey,
  type SidebarWidth,
  useSidebarWidths,
} from "../src/layout/sidebarWidth";
import { FILES_OPEN_KEY, FilesPanelContext, useFilesPanel } from "../src/layout/filesPanel";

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

describe("sidebar width: the files sidebar's spec", () => {
  it("has its own limits, defaults and storage key", () => {
    expect(RIGHT_FILES_SIDEBAR).toEqual({
      key: "polvo.files.width",
      min: 220,
      max: 480,
      defaultDesktop: 280,
      defaultTablet: 280,
    });
    expect(defaultWidth("desktop", RIGHT_FILES_SIDEBAR)).toBe(FILES_DEFAULT);
    expect(defaultWidth("tablet", RIGHT_FILES_SIDEBAR)).toBe(FILES_DEFAULT);
    expect(clampWidth(10, 1440, RIGHT_FILES_SIDEBAR)).toBe(FILES_MIN);
    expect(clampWidth(9000, 1440, RIGHT_FILES_SIDEBAR)).toBe(FILES_MAX);
    expect(LEFT_SIDEBAR.key).toBe(SIDEBAR_WIDTH_KEY);
  });

  it("keeps the stage's room beside the other sidebar", () => {
    expect(STRIP_W + STAGE_MIN).toBe(416);
    // 1100 - 56 - 360 - 320 = 364 left for files; 40% of 1100 is 440
    expect(maxWidthFor(1100, RIGHT_FILES_SIDEBAR, 320)).toBe(364);
    expect(maxWidthFor(1100, LEFT_SIDEBAR, 0)).toBe(440);
    // never under the sidebar's own minimum
    expect(maxWidthFor(1100, RIGHT_FILES_SIDEBAR, 480)).toBe(FILES_MIN);
    expect(clampWidth(480, 1100, RIGHT_FILES_SIDEBAR, 320)).toBe(364);
  });

  it("stores each sidebar under its own key", () => {
    storeWidth(300, RIGHT_FILES_SIDEBAR);
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBe("300");
    expect(readStoredWidth()).toBeNull();
    expect(readStoredWidth(RIGHT_FILES_SIDEBAR)).toBe(300);
    localStorage.setItem(FILES_WIDTH_KEY, "9000");
    expect(readStoredWidth(RIGHT_FILES_SIDEBAR)).toBe(FILES_MAX);
    localStorage.setItem(FILES_WIDTH_KEY, "5");
    expect(readStoredWidth(RIGHT_FILES_SIDEBAR)).toBe(FILES_MIN);
    localStorage.setItem(FILES_WIDTH_KEY, "wide");
    expect(readStoredWidth(RIGHT_FILES_SIDEBAR)).toBeNull();
    storeWidth(null, RIGHT_FILES_SIDEBAR);
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBeNull();
  });

  it("on the right, ArrowLeft widens and ArrowRight narrows", () => {
    const right = { spec: RIGHT_FILES_SIDEBAR, side: "right" as const, otherWidth: 320 };
    expect(widthAfterKey(280, "ArrowLeft", false, 1440, right)).toBe(296);
    expect(widthAfterKey(280, "ArrowRight", false, 1440, right)).toBe(264);
    expect(widthAfterKey(280, "ArrowLeft", true, 1440, right)).toBe(344);
    expect(widthAfterKey(280, "Home", false, 1440, right)).toBe(FILES_MIN);
    expect(widthAfterKey(280, "End", false, 1440, right)).toBe(FILES_MAX);
    expect(widthAfterKey(280, "End", false, 1100, right)).toBe(364);
    expect(widthAfterKey(FILES_MIN, "ArrowRight", false, 1440, right)).toBe(FILES_MIN);
    expect(widthAfterKey(280, "ArrowUp", false, 1440, right)).toBeNull();
    // the left sidebar is as it was
    expect(widthAfterKey(320, "ArrowRight", false, 1440)).toBe(336);
  });
});

describe("sidebar width: resolving both sidebars", () => {
  const resolve = (win: number, l: number | null, r: number | null, docked = true) =>
    resolveSidebarWidths(win, l, r, "desktop", docked);

  it("without the files sidebar, the left one alone, as before", () => {
    expect(resolve(1440, null, 300, false)).toEqual({
      leftShown: 320,
      leftMax: 480,
      rightShown: 0,
      rightMax: 0,
    });
    expect(resolve(1100, 480, null, false).leftShown).toBe(440);
    expect(resolveSidebarWidths(1440, null, null, "tablet", false).leftShown).toBe(304);
  });

  it("gives both their defaults when there is room", () => {
    expect(resolve(1440, null, null)).toEqual({
      leftShown: 320,
      leftMax: maxWidthFor(1440, LEFT_SIDEBAR, 280),
      rightShown: 280,
      rightMax: maxWidthFor(1440, RIGHT_FILES_SIDEBAR, 320),
    });
  });

  it("makes the right sidebar yield first (design example at 1100)", () => {
    const r = resolve(1100, 480, null);
    expect(r.leftShown).toBe(440);
    expect(r.rightShown).toBe(244);
    expect(r.rightMax).toBe(244);
    // the left handle's limit leaves the right one its shown width
    expect(r.leftMax).toBe(440);
  });

  it("the left sidebar yields only once the right one is at its minimum", () => {
    // 1100: left 480 and right 480 stored
    const r = resolve(1100, 480, 480);
    expect(r.rightShown).toBeGreaterThanOrEqual(FILES_MIN);
    expect(r.leftShown).toBe(440);
    // a window where even left's 40% cap cannot hold: 56 + left + 220 + 360 <= win
    const narrow = resolve(1100, SIDEBAR_MAX, FILES_MAX);
    expect(STRIP_W + narrow.leftShown + narrow.rightShown + STAGE_MIN).toBeLessThanOrEqual(1100);
  });

  it("never overwrites what is stored (it is resolved in render)", () => {
    storeWidth(480);
    storeWidth(480, RIGHT_FILES_SIDEBAR);
    resolve(1100, readStoredWidth(), readStoredWidth(RIGHT_FILES_SIDEBAR));
    expect(readStoredWidth()).toBe(480);
    expect(readStoredWidth(RIGHT_FILES_SIDEBAR)).toBe(480);
  });

  it("holds the budget at every desktop width, for any stored widths", () => {
    const stored = [null, 100, 264, 320, 400, 480, 9000];
    for (let win = 1100; win <= 2200; win += 7) {
      for (const l of stored) {
        for (const r of stored) {
          const a = resolve(win, l, r);
          expect(STRIP_W + a.leftShown + a.rightShown + STAGE_MIN).toBeLessThanOrEqual(win);
          expect(a.leftShown).toBeGreaterThanOrEqual(SIDEBAR_MIN);
          expect(a.leftShown).toBeLessThanOrEqual(SIDEBAR_MAX);
          expect(a.rightShown).toBeGreaterThanOrEqual(FILES_MIN);
          expect(a.rightShown).toBeLessThanOrEqual(FILES_MAX);
          // each handle's limit keeps the other sidebar and the stage's room
          expect(STRIP_W + a.leftMax + a.rightShown + STAGE_MIN).toBeLessThanOrEqual(win);
          expect(STRIP_W + a.leftShown + a.rightMax + STAGE_MIN).toBeLessThanOrEqual(win);
          // right yields first: left only gives up room once right sits at its minimum
          const wanted = Math.min(
            Math.max(l ?? 320, SIDEBAR_MIN),
            SIDEBAR_MAX,
            Math.floor(win * 0.4),
          );
          if (a.leftShown < wanted) expect(a.rightShown).toBe(FILES_MIN);
        }
      }
    }
  });
});

describe("the right handle", () => {
  // A 1440 px window (jsdom's own is 1024), and a PointerEvent that carries x and the button.
  const jsdomWidth = window.innerWidth;
  beforeEach(() => {
    window.innerWidth = 1440;
    if (typeof window.PointerEvent !== "function")
      vi.stubGlobal(
        "PointerEvent",
        class extends MouseEvent {
          pointerId: number;
          constructor(type: string, init: PointerEventInit = {}) {
            super(type, init);
            this.pointerId = init.pointerId ?? 0;
          }
        },
      );
  });
  afterEach(() => {
    window.innerWidth = jsdomWidth;
    vi.unstubAllGlobals();
  });
  const width = (over: Partial<SidebarWidth> = {}): SidebarWidth => ({
    picked: null,
    shown: 280,
    max: 480,
    set: vi.fn(),
    reset: vi.fn(),
    ...over,
  });
  const mount = (w: SidebarWidth, onPreview = vi.fn()) =>
    render(
      createElement(
        "aside",
        null,
        createElement(SidebarHandle, {
          width: w,
          onDragging: () => {},
          onPreview,
          side: "right",
          spec: RIGHT_FILES_SIDEBAR,
          otherWidth: 320,
          label: "Resize the files sidebar",
        }),
      ),
    );

  it("is a labelled separator on the aside's left edge with the files limits", () => {
    mount(width());
    const handle = screen.getByRole("separator", { name: "Resize the files sidebar" });
    expect(handle).toHaveClass("shell__resize", "shell__resize--right");
    expect(handle).toHaveAttribute("aria-valuemin", "220");
    expect(handle).toHaveAttribute("aria-valuemax", "480");
    expect(handle).toHaveAttribute("aria-valuenow", "280");
  });

  it("ArrowLeft widens, ArrowRight narrows, Enter resets", () => {
    const w = width();
    mount(w);
    const handle = screen.getByRole("separator");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(w.set).toHaveBeenLastCalledWith(296);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(w.set).toHaveBeenLastCalledWith(264);
    fireEvent.keyDown(handle, { key: "Enter" });
    expect(w.reset).toHaveBeenCalledTimes(1);
  });

  it("the left handle keeps its defaults: label, limits and ArrowRight widening", () => {
    const w = width({ shown: 320 });
    render(
      createElement(
        "aside",
        null,
        createElement(SidebarHandle, { width: w, onDragging: () => {}, onPreview: () => {} }),
      ),
    );
    const handle = screen.getByRole("separator", { name: "Resize the sidebar" });
    expect(handle).toHaveClass("shell__resize");
    expect(handle).not.toHaveClass("shell__resize--right");
    expect(handle).toHaveAttribute("aria-valuemin", String(SIDEBAR_MIN));
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(w.set).toHaveBeenLastCalledWith(336);
  });

  it("a drag measures from the aside's right edge: moving left widens", () => {
    const w = width();
    const onPreview = vi.fn();
    mount(w, onPreview);
    const handle = screen.getByRole("separator");
    const aside = handle.parentElement!;
    aside.getBoundingClientRect = () => ({
      left: 720,
      right: 1000,
      top: 0,
      bottom: 0,
      width: 280,
      height: 0,
      x: 720,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 720 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 680 });
    expect(onPreview).toHaveBeenLastCalledWith(320);
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 680 });
    expect(w.set).toHaveBeenLastCalledWith(320);
  });
});

describe("files panel context", () => {
  it("has a storage key and no control outside the shell", () => {
    expect(FILES_OPEN_KEY).toBe("polvo.files.open");
    const Probe = () => createElement("p", null, useFilesPanel() === null ? "none" : "some");
    render(createElement(Probe));
    expect(screen.getByText("none")).toBeInTheDocument();
    render(
      createElement(
        FilesPanelContext.Provider,
        {
          value: {
            isOpen: true,
            id: "f",
            open() {},
            openAndShow() {},
            close() {},
            toggle() {},
            revealWorkspaceId: null,
            clearReveal() {},
          },
        },
        createElement(Probe),
      ),
    );
    expect(screen.getByText("some")).toBeInTheDocument();
  });
});

describe("useSidebarWidths", () => {
  const jsdomWidth = window.innerWidth;
  afterEach(() => {
    window.innerWidth = jsdomWidth;
  });

  it("picked is null until a width is chosen, and a clamped width is never written back", () => {
    window.innerWidth = 1100;
    storeWidth(480);
    const { result } = renderHook(() => useSidebarWidths("desktop", true));
    expect(result.current.left.picked).toBe(440);
    expect(result.current.right.picked).toBeNull();
    expect(result.current.right.shown).toBe(244);
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("480");
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBeNull();
  });

  it("set clamps against the other sidebar, stores under its own key, reset forgets it", () => {
    window.innerWidth = 1100;
    const { result } = renderHook(() => useSidebarWidths("desktop", true));
    act(() => result.current.left.set(480));
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe(String(result.current.left.shown));
    // left may take what the files sidebar's shown width leaves
    expect(result.current.left.shown).toBe(1100 - 56 - 360 - 280);
    act(() => result.current.right.set(400));
    expect(result.current.right.shown).toBe(result.current.right.max);
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBe(String(result.current.right.shown));
    act(() => result.current.right.reset());
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBeNull();
    expect(result.current.right.picked).toBeNull();
  });

  it("without the files sidebar the right one shows nothing", () => {
    const { result } = renderHook(() => useSidebarWidths("desktop", false));
    expect(result.current.right.shown).toBe(0);
    expect(result.current.left.shown).toBe(320);
  });
});
