// followPointer: the pointer as a point in a drawing's 100 x 100 space, touch ignored, and let go
// on blur.
import { afterEach, describe, expect, it, vi } from "vitest";

import { followPointer, type PointerPoint } from "../src/index.js";

describe("followPointer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const setup = () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const el = document.createElement("div");
    el.getBoundingClientRect = () =>
      ({ left: 100, top: 200, width: 50, height: 50, right: 150, bottom: 250, x: 100, y: 200 }) as DOMRect;
    document.body.appendChild(el);
    const seen: (PointerPoint | null)[] = [];
    const moves = vi.fn();
    const follow = followPointer(el, (p) => seen.push(p), { onMove: moves });
    const flush = () => {
      while (frames.length) frames.shift()!(0);
    };
    const move = (x: number, y: number, pointerType = "mouse") => {
      const event = new Event("pointermove") as PointerEvent;
      Object.assign(event, { clientX: x, clientY: y, pointerType });
      window.dispatchEvent(event);
    };
    return { el, seen, moves, follow, flush, move };
  };

  it("sends the pointer in the element's 100 x 100 space, once per frame", () => {
    const { seen, flush, move, follow, el, moves } = setup();
    move(125, 225);
    move(150, 200);
    flush();
    expect(seen).toEqual([[100, 0]]);
    expect(moves).toHaveBeenCalledTimes(2);
    move(0, 300);
    flush();
    expect(seen.at(-1)).toEqual([-200, 200]);
    follow.dispose();
    el.remove();
  });

  it("ignores touch, and lets go on blur and on release", () => {
    const { seen, flush, move, follow, el } = setup();
    move(125, 225, "touch");
    flush();
    expect(seen).toEqual([]);
    move(125, 225);
    flush();
    window.dispatchEvent(new Event("blur"));
    expect(seen.at(-1)).toBeNull();
    move(125, 225);
    flush();
    follow.release();
    expect(seen.at(-1)).toBeNull();
    follow.dispose();
    const count = seen.length;
    move(130, 230);
    flush();
    expect(seen).toHaveLength(count);
    el.remove();
  });
});
