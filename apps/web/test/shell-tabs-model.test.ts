import { describe, expect, it } from "vitest";

import {
  afterClose,
  closeOthers,
  closeTab,
  MAX_TABS,
  migrateOld,
  moveTab,
  openTab,
  parseTabs,
  prune,
  readTabs,
  reorderTabs,
  type Tab,
} from "../src/layout/tabs";

const ids = (tabs: readonly Tab[]) => tabs.map((t) => t.id);
const set = (...names: string[]): Tab[] => names.map((id, at) => ({ id, at }));

describe("the open chats, as data", () => {
  it("openTab appends a chat once, at the end", () => {
    const one = openTab([], "a", 10);
    expect(one).toEqual([{ id: "a", at: 10 }]);
    const two = openTab(one, "b", 20);
    expect(ids(two)).toEqual(["a", "b"]);
    expect(ids(openTab(two, "a", 30))).toEqual(["a", "b"]);
  });

  it("openTab on an open chat refreshes its `at` and keeps its place", () => {
    const tabs = openTab(set("a", "b", "c"), "b", 99);
    expect(tabs).toEqual([
      { id: "a", at: 0 },
      { id: "b", at: 99 },
      { id: "c", at: 2 },
    ]);
  });

  it("the 13th closes the one looked at longest ago, never the new one", () => {
    // `at` out of order: "t5" was looked at longest ago.
    const full = Array.from({ length: MAX_TABS }, (_, i) => ({
      id: `t${i}`,
      at: i === 5 ? -1 : i,
    }));
    const next = openTab(full, "new", 100);
    expect(next).toHaveLength(MAX_TABS);
    expect(ids(next)).not.toContain("t5");
    expect(ids(next).at(-1)).toBe("new");
    expect(ids(next).slice(0, 5)).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  });

  it("the new tab stays even when its own `at` is the lowest", () => {
    const full = Array.from({ length: MAX_TABS }, (_, i) => ({ id: `t${i}`, at: 1000 + i }));
    const next = openTab(full, "new", 0);
    expect(ids(next)).toContain("new");
    expect(ids(next)).not.toContain("t0");
  });

  it("closeTab and closeOthers", () => {
    expect(ids(closeTab(set("a", "b", "c"), "b"))).toEqual(["a", "c"]);
    expect(ids(closeTab(set("a"), "x"))).toEqual(["a"]);
    expect(ids(closeOthers(set("a", "b", "c"), "b"))).toEqual(["b"]);
  });

  it("afterClose: the tab to the right, else the left, else none", () => {
    expect(afterClose(set("a", "b", "c"), "b")).toBe("c");
    expect(afterClose(set("a", "b", "c"), "c")).toBe("b");
    expect(afterClose(set("a"), "a")).toBeNull();
    expect(afterClose(set("a"), "x")).toBeNull();
  });

  it("prune drops gone chats, and returns the same array when none is", () => {
    const tabs = set("a", "b", "c");
    expect(ids(prune(tabs, ["b", "z"]))).toEqual(["a", "c"]);
    expect(prune(tabs, ["z"])).toBe(tabs);
    expect(prune(tabs, [])).toBe(tabs);
  });

  it("parseTabs survives junk, another version and missing fields", () => {
    expect(parseTabs(null)).toEqual([]);
    expect(parseTabs("")).toEqual([]);
    expect(parseTabs("not json")).toEqual([]);
    expect(parseTabs("[]")).toEqual([]);
    expect(parseTabs("null")).toEqual([]);
    expect(parseTabs(JSON.stringify({ v: 2, tabs: [{ id: "a", at: 1 }] }))).toEqual([]);
    expect(parseTabs(JSON.stringify({ v: 1, tabs: "a" }))).toEqual([]);
    expect(
      parseTabs(
        JSON.stringify({
          v: 1,
          tabs: [
            { id: "a", at: 5 },
            { id: "b" },
            { at: 3 },
            null,
            "c",
            { id: 7 },
            { id: "a", at: 9 },
          ],
        }),
      ),
    ).toEqual([
      { id: "a", at: 5 },
      { id: "b", at: 0 },
    ]);
  });
});

describe("the order of the open chats", () => {
  it("moveTab(from, to) moves one tab and keeps the rest in order", () => {
    const tabs = set("a", "b", "c", "d");
    expect(ids(moveTab(tabs, 0, 2))).toEqual(["b", "c", "a", "d"]);
    expect(ids(moveTab(tabs, 3, 1))).toEqual(["a", "d", "b", "c"]);
    expect(moveTab(tabs, 1, 1)).toBe(tabs);
    expect(ids(moveTab(tabs, 0, 99))).toEqual(["b", "c", "d", "a"]);
    expect(moveTab([], 0, 1)).toEqual([]);
  });

  it("reorderTabs takes the order of the ids shown and leaves hidden tabs in their places", () => {
    const tabs = set("a", "b", "c", "d");
    expect(ids(reorderTabs(tabs, ["d", "c", "b", "a"]))).toEqual(["d", "c", "b", "a"]);
    // "b" is hidden: it keeps index 1 while the shown ones swap around it.
    expect(ids(reorderTabs(tabs, ["c", "a", "d"]))).toEqual(["c", "b", "a", "d"]);
    expect(reorderTabs(tabs, ["a", "b", "c", "d"])).toBe(tabs);
    expect(ids(reorderTabs(tabs, ["b", "zzz", "a"]))).toEqual(["b", "a", "c", "d"]);
  });

  it("a tab opened after a reorder goes to the end, and the stored shape is unchanged", () => {
    const moved = reorderTabs(set("a", "b", "c"), ["c", "b", "a"]);
    expect(ids(openTab(moved, "n", 50))).toEqual(["c", "b", "a", "n"]);
    expect(parseTabs(JSON.stringify({ v: 1, tabs: moved }))).toEqual(moved);
  });
});

describe("the move from the per-agent strip", () => {
  it("merges the old keys, caps at 12, writes the new set and removes them", () => {
    localStorage.setItem("polvo.chatTabs.agent-a", JSON.stringify(["a1", "a2"]));
    localStorage.setItem(
      "polvo.chatTabs.agent-b",
      JSON.stringify(Array.from({ length: 11 }, (_, i) => `b${i}`)),
    );
    localStorage.setItem("polvo.draft.x", "keep me");
    const moved = migrateOld(localStorage, "space-1");
    expect(moved).toHaveLength(MAX_TABS);
    expect(ids(moved!)[0]).toBe("a2");
    expect(ids(moved!).at(-1)).toBe("b10");
    expect(moved!.map((t) => t.at)).toEqual(Array.from({ length: MAX_TABS }, (_, i) => i));
    expect(localStorage.getItem("polvo.chatTabs.agent-a")).toBeNull();
    expect(localStorage.getItem("polvo.chatTabs.agent-b")).toBeNull();
    expect(localStorage.getItem("polvo.draft.x")).toBe("keep me");
    expect(parseTabs(localStorage.getItem("polvo.tabs.v1.space-1"))).toEqual(moved);
  });

  it("does nothing when the space already has a set", () => {
    localStorage.setItem("polvo.tabs.v1.space-1", JSON.stringify({ v: 1, tabs: [] }));
    localStorage.setItem("polvo.chatTabs.agent-a", JSON.stringify(["a1"]));
    expect(migrateOld(localStorage, "space-1")).toBeNull();
    expect(localStorage.getItem("polvo.chatTabs.agent-a")).not.toBeNull();
  });

  it("does nothing when there is nothing to move", () => {
    expect(migrateOld(localStorage, "space-1")).toBeNull();
    expect(localStorage.getItem("polvo.tabs.v1.space-1")).toBeNull();
  });

  it("the first read of a space moves them", () => {
    localStorage.setItem("polvo.chatTabs.agent-a", JSON.stringify(["a1"]));
    expect(ids(readTabs("space-2"))).toEqual(["a1"]);
    expect(localStorage.getItem("polvo.chatTabs.agent-a")).toBeNull();
  });
});

describe("the stored sets", () => {
  it("two spaces do not share a set", () => {
    localStorage.setItem("polvo.tabs.v1.one", JSON.stringify({ v: 1, tabs: [{ id: "a", at: 1 }] }));
    localStorage.setItem("polvo.tabs.v1.two", JSON.stringify({ v: 1, tabs: [{ id: "b", at: 1 }] }));
    expect(ids(readTabs("one"))).toEqual(["a"]);
    expect(ids(readTabs("two"))).toEqual(["b"]);
  });

  it("a read is the same array while storage holds the same set", () => {
    localStorage.setItem("polvo.tabs.v1.one", JSON.stringify({ v: 1, tabs: [{ id: "a", at: 1 }] }));
    const first = readTabs("one");
    expect(readTabs("one")).toBe(first);
    localStorage.setItem("polvo.tabs.v1.one", JSON.stringify({ v: 1, tabs: [{ id: "b", at: 1 }] }));
    expect(ids(readTabs("one"))).toEqual(["b"]);
  });
});
