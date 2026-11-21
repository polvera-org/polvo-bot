import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useOpenTabs } from "../src/layout/tabs";
import { forgetScroll, recallScroll, rememberScroll } from "../src/routes/chat/scrollMemory";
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
    const { result } = renderHook(() => useOpenTabs());
    act(() => result.current.open("a"));
    act(() => result.current.open("b"));
    act(() => result.current.close("a"));
    expect(recallScroll("a", "r")).toBeNull();
    expect(recallScroll("b", "r")).toBe(300);
    act(() => result.current.closeAll());
    expect(recallScroll("b", "r")).toBeNull();
  });
});
