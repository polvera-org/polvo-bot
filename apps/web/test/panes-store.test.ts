import { MAX_TABS, tabLayoutSchema } from "@polvo/shared";
import { describe, expect, it, vi } from "vitest";

import { closeTab, openContent } from "../src/layout/panes/ops";
import { createLayoutStore, migrateOld, parseV1, type DropNotice } from "../src/layout/panes/store";
import { leavesOf, type TabLayout } from "../src/layout/panes/tree";
import { recallScroll, rememberScroll } from "../src/routes/chat/scrollMemory";
import { counterIds } from "./panes-helpers";
import {
  memoryStorage,
  plainLayout,
  saveV1,
  saveV2,
  savedContents,
  storedV2,
  v1Key,
  v2Key,
} from "./tabs-storage";

/*
 * The open tabs on this device (layout/panes/store.ts): the v2 cache, the move from v1, and the
 * notice when a read had to drop something. The sync with the server is panes-sync.test.ts.
 */

const contents = (l: TabLayout) => l.tabs.map((t) => leavesOf(t.root)[0]!.c);

function setup(storage: Storage = memoryStorage()) {
  const notices: DropNotice[] = [];
  const store = createLayoutStore({ storage: () => storage, ids: counterIds(), events: null });
  store.onDropNotice((n) => notices.push(n));
  return { storage, store, notices };
}

/** Notices are delivered after the read that found them. */
const settle = () => new Promise<void>((r) => queueMicrotask(r));

describe("the v1 list, read", () => {
  it("parseV1 survives junk, another version and missing fields", () => {
    expect(parseV1(null)).toEqual([]);
    expect(parseV1("not json")).toEqual([]);
    expect(parseV1(JSON.stringify({ v: 2, tabs: [{ id: "a", at: 1 }] }))).toEqual([]);
    expect(parseV1(JSON.stringify({ v: 1, tabs: "x" }))).toEqual([]);
    expect(
      parseV1(
        JSON.stringify({
          v: 1,
          tabs: [{ id: "a", at: 5 }, { id: "a", at: 6 }, { id: "" }, null, { id: "b" }, { id: 3 }],
        }),
      ),
    ).toEqual([
      { id: "a", at: 5 },
      { id: "b", at: 0 },
    ]);
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, at: i }));
    expect(parseV1(JSON.stringify({ v: 1, tabs: many })).map((t) => t.id)[0]).toBe("c8");
  });
});

describe("the move from the per-agent strip", () => {
  it("merges the old keys, caps at 12, writes the v1 list and removes them", () => {
    const s = memoryStorage();
    s.setItem("polvo.chatTabs.agent-a", JSON.stringify(["a1", "a2"]));
    s.setItem(
      "polvo.chatTabs.agent-b",
      JSON.stringify(Array.from({ length: 11 }, (_, i) => `b${i}`)),
    );
    s.setItem("polvo.draft.x", "keep me");
    const moved = migrateOld(s, "space-1")!;
    expect(moved).toHaveLength(MAX_TABS);
    expect(moved[0]!.id).toBe("a2");
    expect(moved.at(-1)!.id).toBe("b10");
    expect(moved.map((t) => t.at)).toEqual(Array.from({ length: MAX_TABS }, (_, i) => i));
    expect(s.getItem("polvo.chatTabs.agent-a")).toBeNull();
    expect(s.getItem("polvo.draft.x")).toBe("keep me");
    expect(parseV1(s.getItem(v1Key("space-1")))).toEqual(moved);
  });

  it("does nothing when the space already has a v1 list, or there is nothing to move", () => {
    const s = memoryStorage();
    expect(migrateOld(s, "space-1")).toBeNull();
    expect(s.getItem(v1Key("space-1"))).toBeNull();
    s.setItem(v1Key("space-1"), JSON.stringify({ v: 1, tabs: [] }));
    s.setItem("polvo.chatTabs.agent-a", JSON.stringify(["a1"]));
    expect(migrateOld(s, "space-1")).toBeNull();
    expect(s.getItem("polvo.chatTabs.agent-a")).not.toBeNull();
  });

  it("the first read of a space takes the per-agent lists through v1 into v2", () => {
    const { storage, store } = setup();
    storage.setItem("polvo.chatTabs.agent-a", JSON.stringify(["a1"]));
    expect(contents(store.read("space-2").layout)).toEqual(["a1"]);
    expect(storage.getItem("polvo.chatTabs.agent-a")).toBeNull();
    expect(savedContents("space-2", storage)).toEqual(["a1"]);
  });
});

describe("the move from v1 to v2", () => {
  it("keeps every tab, in order, with its `at`; leaves the v1 key; is dirty and never synced", () => {
    const { storage, store } = setup();
    saveV1("s", ["a", "b", "c"], storage);
    const v1 = storage.getItem(v1Key("s"));
    const state = store.read("s");
    expect(contents(state.layout)).toEqual(["a", "b", "c"]);
    expect(state.layout.tabs.map((t) => t.at)).toEqual([0, 1, 2]);
    expect(state).toMatchObject({ rev: null, dirty: true });
    expect(tabLayoutSchema.safeParse(state.layout).success).toBe(true);
    // The v1 key stays as it was, for a rollback to 0.5.4.
    expect(storage.getItem(v1Key("s"))).toBe(v1);
    // Written at once, so every window reads the same tab ids.
    expect(storedV2("s", storage)).toMatchObject({ v: 2, rev: null, dirty: true });
    expect(savedContents("s", storage)).toEqual(["a", "b", "c"]);
  });

  it("happens once: a v2 cache, even empty, is never replaced by v1 again", () => {
    const { storage, store } = setup();
    saveV1("s", ["a"], storage);
    store.read("s");
    store.change("s", (l) => closeTab(l, l.tabs[0]!.id));
    expect(contents(store.read("s").layout)).toEqual([]);
    // A fresh window (a new store over the same storage) reads the empty v2 cache, not v1.
    expect(contents(setup(storage).store.read("s").layout)).toEqual([]);
  });

  it("no v1 and no v2: an empty layout, nothing written, not dirty", () => {
    const { storage, store } = setup();
    expect(store.read("s")).toMatchObject({ rev: null, dirty: false, layout: { tabs: [] } });
    expect(storage.getItem(v2Key("s"))).toBeNull();
  });

  it("a v1 tab the layout cannot hold is said, not dropped silently", async () => {
    const { storage, store, notices } = setup();
    saveV1("s", ["a", "x".repeat(2000), "b"], storage);
    expect(contents(store.read("s").layout)).toEqual(["a", "b"]);
    await settle();
    expect(notices).toEqual([{ spaceId: "s", lost: 1, unreadable: false }]);
  });
});

describe("the v2 cache", () => {
  it("a read is the same object while storage holds the same value; two spaces do not share", () => {
    const { storage, store } = setup();
    saveV2("one", ["a"], { storage });
    saveV2("two", ["b"], { storage });
    const first = store.read("one");
    expect(store.read("one")).toBe(first);
    expect(contents(store.read("two").layout)).toEqual(["b"]);
    saveV2("one", ["c"], { storage });
    expect(contents(store.read("one").layout)).toEqual(["c"]);
  });

  it("only `rev` or `dirty` moved: the layout stays the same object (nothing redraws)", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1 });
    const before = store.read("s").layout;
    saveV2("s", ["a"], { storage, rev: 2, dirty: true });
    const after = store.read("s");
    expect(after).toMatchObject({ rev: 2, dirty: true });
    expect(after.layout).toBe(before);
  });

  it("a change writes at once, dirty, keeps `rev`, tells this window's listeners; a no-op writes nothing", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 4 });
    const heard: string[] = [];
    store.onLocalChange((id) => heard.push(id));
    const subscriber = vi.fn();
    store.subscribe(subscriber);
    expect(store.change("s", (l) => l)).toBe(false);
    expect(heard).toEqual([]);
    expect(
      store.change("s", (l) => openContent(l, "b", "tab", 9, { ids: counterIds() }).layout),
    ).toBe(true);
    expect(heard).toEqual(["s"]);
    expect(subscriber).toHaveBeenCalled();
    expect(storedV2("s", storage)).toMatchObject({ rev: 4, dirty: true });
    expect(savedContents("s", storage)).toEqual(["a", "b"]);
  });

  it("a closed chat forgets where it was scrolled to", () => {
    const { storage, store } = setup();
    saveV2("s", ["a", "b"], { storage });
    rememberScroll("a", { fromBottom: 300, lastId: "r" });
    rememberScroll("b", { fromBottom: 300, lastId: "r" });
    store.change("s", (l) => closeTab(l, l.tabs[0]!.id));
    expect(recallScroll("a", "r")).toBeNull();
    expect(recallScroll("b", "r")).toBe(300);
  });

  it("version: moved by every write here and by another window's write, never by a read alone", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1 });
    const v0 = store.version("s");
    expect(store.version("s")).toBe(v0);
    store.change("s", (l) => openContent(l, "b", "tab", 9, { ids: counterIds() }).layout);
    const v1 = store.version("s");
    expect(v1).toBeGreaterThan(v0);
    // A no-op change writes nothing.
    store.change("s", (l) => l);
    expect(store.version("s")).toBe(v1);
    // Another window writes the same storage.
    saveV2("s", ["a"], { storage, rev: 1, seed: 3 });
    expect(store.version("s")).toBeGreaterThan(v1);
    // Even back to a value this store saw before: a write is a write.
    const v2 = store.version("s");
    saveV2("s", ["a"], { storage, rev: 1 });
    expect(store.version("s")).toBeGreaterThan(v2);
  });

  it("version: another window recording only rev or dirty is not a local change; other tabs or no value is", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1 });
    const v0 = store.version("s");
    // Another window records its PUT's answer (rev), then marks the cache dirty: same tabs.
    saveV2("s", ["a"], { storage, rev: 2 });
    expect(store.version("s")).toBe(v0);
    saveV2("s", ["a"], { storage, rev: 2, dirty: true });
    expect(store.version("s")).toBe(v0);
    expect(store.read("s")).toMatchObject({ rev: 2, dirty: true });
    // Other tabs: a change.
    saveV2("s", ["a", "b"], { storage, rev: 2 });
    const v1 = store.version("s");
    expect(v1).toBeGreaterThan(v0);
    // The value removed: a change.
    storage.removeItem(v2Key("s"));
    expect(store.version("s")).toBeGreaterThan(v1);
  });

  it("synced: clean when the cache is still the version sent, dirty when it moved since", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1, dirty: true });
    const sent = store.version("s");
    store.synced("s", sent, 2);
    expect(store.read("s")).toMatchObject({ rev: 2, dirty: false });
    store.change("s", (l) => openContent(l, "b", "tab", 9, { ids: counterIds() }).layout);
    const later = store.read("s").layout;
    store.synced("s", sent, 3);
    expect(store.read("s")).toMatchObject({ rev: 3, dirty: true });
    expect(store.read("s").layout).toBe(later);
  });

  it("synced: the same document again is still a later version (A, B, A): stays dirty", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1 });
    store.change("s", (l) => openContent(l, "b", "tab", 9, { ids: counterIds() }).layout);
    const sent = store.version("s");
    const ab = store.read("s").layout;
    store.change("s", (l) => closeTab(l, l.tabs[1]!.id));
    store.change("s", () => ab);
    // The cache holds the very document sent, but the owner changed it twice since.
    store.synced("s", sent, 2);
    expect(store.read("s")).toMatchObject({ rev: 2, dirty: true });
  });

  it("synced: a rev not newer than the cache's is ignored; keepDirty keeps it dirty", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 5, dirty: true });
    const before = store.read("s");
    store.synced("s", store.version("s"), 4);
    store.synced("s", store.version("s"), 5);
    expect(store.read("s")).toBe(before);
    store.synced("s", store.version("s"), 6, { keepDirty: true });
    expect(store.read("s")).toMatchObject({ rev: 6, dirty: true });
  });

  it("seenEmpty: rev 0, dirty kept; claim marks tabs dirty; nothing written when already so", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 3 });
    store.seenEmpty("s");
    expect(store.read("s")).toMatchObject({ rev: 0, dirty: false });
    store.seenEmpty("s", { claim: true });
    expect(store.read("s")).toMatchObject({ rev: 0, dirty: true });
    const v = store.version("s");
    store.seenEmpty("s", { claim: true });
    expect(store.version("s")).toBe(v);
    // An empty cache claims nothing.
    store.seenEmpty("t", { claim: true });
    expect(store.read("t")).toMatchObject({ rev: 0, dirty: false });
  });

  it("adopt: a different document replaces the cache and counts as a change from elsewhere", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1 });
    const before = store.remoteRev();
    store.adopt("s", plainLayout(["b", "c"], 9), 3);
    expect(contents(store.read("s").layout)).toEqual(["b", "c"]);
    expect(store.read("s")).toMatchObject({ rev: 3, dirty: false });
    expect(store.remoteRev()).toBe(before + 1);
  });

  it("adopt: an equal document only moves `rev`: the same layout object, no change from elsewhere", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1 });
    const layout = store.read("s").layout;
    const before = store.remoteRev();
    store.adopt("s", JSON.parse(JSON.stringify(layout)), 2);
    expect(store.read("s").layout).toBe(layout);
    expect(store.read("s").rev).toBe(2);
    expect(store.remoteRev()).toBe(before);
  });

  it("markDirty marks without changing the layout", () => {
    const { storage, store } = setup();
    saveV2("s", ["a"], { storage, rev: 1 });
    const layout = store.read("s").layout;
    store.markDirty("s");
    expect(store.read("s")).toMatchObject({ rev: 1, dirty: true });
    expect(store.read("s").layout).toBe(layout);
  });

  it("storage that throws: the layout lives in memory for the visit", () => {
    const broken = memoryStorage();
    broken.getItem = () => {
      throw new Error("denied");
    };
    broken.setItem = () => {
      throw new Error("denied");
    };
    const { store } = setup(broken);
    expect(store.read("s").layout.tabs).toEqual([]);
    store.change("s", (l) => openContent(l, "a", "tab", 1, { ids: counterIds() }).layout);
    expect(contents(store.read("s").layout)).toEqual(["a"]);
  });
});

describe("what a read had to drop is said once", () => {
  it("a repaired cache: the lost contents are counted, once per value", async () => {
    const { storage, store, notices } = setup();
    const { tabs } = plainLayout(["a", "b"]);
    // Two tabs hold the same chat: both stay (#799, once per tab); the bad tab's chat is lost.
    const dup = { ...tabs[1]!, root: { ...tabs[1]!.root, c: "a" } };
    const third = plainLayout(["c"], 2).tabs[0]!;
    const bad = { ...third, root: { t: "leaf", id: "no", c: "c" }, focus: "no" };
    storage.setItem(
      v2Key("s"),
      JSON.stringify({ v: 2, rev: 1, dirty: false, tabs: [tabs[0], dup, bad] }),
    );
    expect(contents(store.read("s").layout)).toEqual(["a", "a"]);
    store.read("s");
    await settle();
    expect(notices).toEqual([{ spaceId: "s", lost: 1, unreadable: false }]);
  });

  it("an unreadable cache is said; a sound one says nothing", async () => {
    const { storage, store, notices } = setup();
    storage.setItem(v2Key("bad"), "{not json");
    saveV2("good", ["a"], { storage });
    expect(store.read("bad").layout.tabs).toEqual([]);
    store.read("good");
    await settle();
    expect(notices).toEqual([{ spaceId: "bad", lost: 0, unreadable: true }]);
  });

  it("a notice found before anyone listened is given to the first listener", async () => {
    const storage = memoryStorage();
    storage.setItem(v2Key("s"), "{not json");
    const store = createLayoutStore({ storage: () => storage, events: null });
    store.read("s");
    await settle();
    const heard: DropNotice[] = [];
    store.onDropNotice((n) => heard.push(n));
    expect(heard).toEqual([{ spaceId: "s", lost: 0, unreadable: true }]);
  });

  it("an adopted server document the repair cuts is said too", async () => {
    const { store, notices } = setup();
    const doc = plainLayout(["a", "b"]);
    doc.tabs[1]!.root = { ...doc.tabs[1]!.root, c: "x".repeat(2000) } as never;
    store.adopt("s", doc, 1);
    await settle();
    expect(contents(store.read("s").layout)).toEqual(["a"]);
    expect(notices).toEqual([{ spaceId: "s", lost: 1, unreadable: false }]);
  });

  it("adopt replacing a never-synced cache says which of its chats the document lacks", async () => {
    const { storage, store, notices } = setup();
    saveV2("s", ["a", "b", "c"], { storage });
    store.adopt("s", plainLayout(["b", "x"], 9), 4, { replacing: true });
    await settle();
    expect(contents(store.read("s").layout)).toEqual(["b", "x"]);
    expect(notices).toEqual([{ spaceId: "s", lost: 0, unreadable: false, notCarried: ["a", "c"] }]);
  });

  it("adopt replacing with nothing lost says nothing; a plain adopt never says it", async () => {
    const { storage, store, notices } = setup();
    saveV2("s", ["a"], { storage });
    store.adopt("s", plainLayout(["a", "x"], 9), 4, { replacing: true });
    saveV2("t", ["a"], { storage, rev: 1 });
    store.adopt("t", plainLayout(["x"], 9), 4);
    await settle();
    expect(notices).toEqual([]);
  });

  it("a repair that only drops a duplicate tab loses no content and says nothing", async () => {
    const { store, notices } = setup();
    const doc = plainLayout(["a", "b"]);
    doc.tabs[1]!.root = { ...doc.tabs[1]!.root, c: "a" } as never;
    doc.tabs[1]!.id = doc.tabs[0]!.id;
    store.adopt("s", doc, 1);
    await settle();
    expect(contents(store.read("s").layout)).toEqual(["a"]);
    expect(notices).toEqual([]);
  });
});
