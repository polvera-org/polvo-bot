import { act, renderHook } from "@testing-library/react";
import type { UIEvent } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { closeAllTabs, openContent } from "../src/layout/panes/ops";
import { useLayoutStore } from "../src/layout/panes/store";
import { forgetScroll, recallScroll, rememberScroll } from "../src/routes/chat/scrollMemory";
import { useThreadScroll } from "../src/routes/chat/useThreadScroll";
import { setActiveSpaceId } from "../src/state/activeSpace";

afterEach(() => {
  forgetScroll("a");
  forgetScroll("b");
  setActiveSpaceId(null);
});

describe("a chat's place, kept across a switch", () => {
  it("opens where it was left while the newest row is the same", () => {
    rememberScroll("a", { fromBottom: 640, lastId: "row-9" });
    expect(recallScroll("a", "row-9")).toBe(640);
  });

  it("opens at the end once something new arrived", () => {
    rememberScroll("a", { fromBottom: 640, lastId: "row-9" });
    expect(recallScroll("a", "row-10")).toBeNull();
    expect(recallScroll("a", null)).toBeNull();
  });

  it("forgets the place when the owner is back at the end", () => {
    rememberScroll("a", { fromBottom: 640, lastId: "row-9" });
    rememberScroll("a", null);
    expect(recallScroll("a", "row-9")).toBeNull();
    rememberScroll("a", { fromBottom: 0, lastId: "row-9" });
    expect(recallScroll("a", "row-9")).toBeNull();
  });

  it("keeps one place per chat", () => {
    rememberScroll("a", { fromBottom: 100, lastId: "x" });
    rememberScroll("b", { fromBottom: 200, lastId: "y" });
    expect(recallScroll("a", "x")).toBe(100);
    expect(recallScroll("b", "y")).toBe(200);
  });

  it("closing a chat's tab forgets its place; the others keep theirs", () => {
    setActiveSpaceId("space-1");
    rememberScroll("a", { fromBottom: 300, lastId: "r" });
    rememberScroll("b", { fromBottom: 300, lastId: "r" });
    const { result } = renderHook(() => useLayoutStore());
    const open = (c: string) => result.current.change((l) => openContent(l, c, "tab", 1).layout);
    act(() => open("a"));
    act(() => open("b"));
    act(() => result.current.closeContent("a"));
    expect(recallScroll("a", "r")).toBeNull();
    expect(recallScroll("b", "r")).toBe(300);
    act(() => result.current.change(closeAllTabs));
    expect(recallScroll("b", "r")).toBeNull();
  });
});

describe("a chat scroll replaced from elsewhere (a /clear on another device)", () => {
  function scrolled(ids: string[]) {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 600 });
    const hook = renderHook(
      ({ ids }: { ids: string[] }) =>
        useThreadScroll({ ids, revision: ids, onNearTop: null, memoryKey: "a" }),
      { initialProps: { ids } },
    );
    hook.result.current.ref.current = el;
    hook.rerender({ ids: [...ids] });
    // The owner scrolls well up.
    el.scrollTop = 1000;
    act(() =>
      hook.result.current.onScroll({ currentTarget: el } as unknown as UIEvent<HTMLDivElement>),
    );
    expect(hook.result.current.away).toBe(true);
    expect(recallScroll("a", ids.at(-1)!)).toBe(3400);
    return { el, hook };
  }

  it("opens the new scroll at its end, forgets the old place and offers no jump", () => {
    const { el, hook } = scrolled(["m1", "m2", "m3"]);
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: 900 });
    hook.rerender({ ids: ["m9"] });
    expect(el.scrollTop).toBe(300);
    expect(hook.result.current.away).toBe(false);
    expect(hook.result.current.unseen).toBe(false);
    expect(recallScroll("a", "m3")).toBeNull();
  });

  it("while scrolled up, rows added at the end leave the place alone and say something is new", () => {
    const { el, hook } = scrolled(["m1", "m2", "m3"]);
    hook.rerender({ ids: ["m1", "m2", "m3", "m4"] });
    expect(el.scrollTop).toBe(1000);
    expect(hook.result.current.unseen).toBe(true);
  });

  it("the owner sending something clears the jump and the kept place", () => {
    const { el, hook } = scrolled(["m1", "m2", "m3"]);
    act(() => hook.result.current.stick());
    expect(el.scrollTop).toBe(4400);
    expect(hook.result.current.away).toBe(false);
    expect(recallScroll("a", "m3")).toBeNull();
  });
});
