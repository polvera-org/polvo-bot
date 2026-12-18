import { describe, expect, it } from "vitest";

import {
  contentOfPath,
  placeOfPath,
  resolveArrival,
  tabAddressOf,
  tabsUrl,
  urlOfContent,
  urlOfPlace,
  urlOfTab,
} from "../src/layout/panes/address";
import {
  alreadyHere,
  autoName,
  plainAgain,
  refusalWords,
  tookYouThere,
} from "../src/layout/panes/words";
import { findLeaf, tabOf, whereIs } from "../src/layout/panes/tree";
import { chat, counterIds, doc, expectValid, L, pid, plain, S, T, tid } from "./panes-helpers";

const WS = "7c9d0e1f-0000-4000-8000-00000000b001";
const file = (path: string) => `file:${WS}:${path}`;

describe("content ids and URLs", () => {
  const cases: [string, string][] = [
    [chat(1), `/chat/${chat(1)}`],
    [file("apps/web/src/layout/tabs.ts"), `/folders/${WS}/apps/web/src/layout/tabs.ts`],
    [file("docs/a b/ü.md"), `/folders/${WS}/docs/a%20b/%C3%BC.md`],
    ["space:shared/context/INDEX.md", "/folders/space/shared/context/INDEX.md"],
  ];

  it("urlOfContent and contentOfPath are inverses for each kind", () => {
    for (const [content, url] of cases) {
      expect(urlOfContent(content)).toBe(url);
      expect(contentOfPath(url)).toBe(content);
    }
  });

  it("contentOfPath reads what today's active tab reads, trailing slash included", () => {
    expect(contentOfPath(`/chat/${chat(1)}/`)).toBe(chat(1));
    // the work screen keeps its chat's tab
    expect(contentOfPath(`/chat/${chat(1)}/work/abc`)).toBe(chat(1));
  });

  it("ignores a query or hash after the path", () => {
    expect(contentOfPath(`/chat/${chat(1)}?x=1#h`)).toBe(chat(1));
    expect(contentOfPath("/chat/abc?x=1#h")).toBe("abc");
    expect(contentOfPath(`/folders/${WS}/a/b.ts?x=1`)).toBe(file("a/b.ts"));
    expect(contentOfPath(`/folders/${WS}/a/b.ts#L4`)).toBe(file("a/b.ts"));
    expect(tabAddressOf(`/tabs/${tid(1)}?x=1`)).toEqual({ tabId: tid(1), files: false });
  });

  it("opens no content for a path with a `.` or `..` segment, plain or encoded", () => {
    for (const path of [
      `/folders/${WS}/a/../b.ts`,
      `/folders/${WS}/./b.ts`,
      `/folders/${WS}/a/%2e%2e/b.ts`,
      `/folders/${WS}/a/%2E%2E/b.ts`,
      "/folders/space/shared/../x.md",
      "/chat/..",
      "/chat/%2e%2e/work/x",
    ]) {
      expect(contentOfPath(path), path).toBeNull();
    }
    // a name that only contains dots is still a name
    expect(contentOfPath(`/folders/${WS}/a/...b.md`)).toBe(file("a/...b.md"));
  });

  it("is null for an address that is no content", () => {
    for (const path of [
      "/",
      "/chat",
      "/chat/new",
      "/chats/agent-1",
      "/folders",
      `/folders/${WS}`,
      "/folders/space",
      "/folders/space/shared",
      `/folders/chat/${chat(1)}/${chat(2)}`,
      // a folder id that is not a uuid has no content id that leads back here
      "/folders/not-a-uuid/README.md",
      `/folders/${WS}/bad%E0%A4%A`,
      "/chat/%E0%A4%A",
      `/tabs/${tid(1)}`,
      "/settings",
    ]) {
      expect(contentOfPath(path)).toBeNull();
    }
  });

  it("keeps dotted file names under /folders/, where the server serves the app for them (#719)", () => {
    // apps/api/src/static.ts: a path whose last segment has an extension is a static file unless it
    // starts with /folders/.
    const extname = (url: string) => {
      const base = url.slice(url.lastIndexOf("/") + 1);
      const dot = base.lastIndexOf(".");
      return dot <= 0 ? "" : base.slice(dot);
    };
    const servedAsApp = (url: string) => extname(url) === "" || url.startsWith("/folders/");
    for (const content of [
      file("README.md"),
      file(".env.example"),
      file("a.b/c.d.e"),
      "space:shared/notes.v2.md",
      chat(7),
    ]) {
      const url = urlOfContent(content);
      expect(servedAsApp(url)).toBe(true);
      expect(contentOfPath(url)).toBe(content);
    }
    expect(servedAsApp(tabsUrl(tid(1)))).toBe(true);
    // a legacy bookmark, still served as the app
    expect(servedAsApp(`${tabsUrl(tid(1))}/files`)).toBe(true);
  });
});

describe("tab addresses", () => {
  it("tabsUrl and tabAddressOf are inverses", () => {
    expect(tabsUrl(tid(1))).toBe(`/tabs/${tid(1)}`);
    expect(tabAddressOf(`/tabs/${tid(1)}`)).toEqual({ tabId: tid(1), files: false });
    expect(tabAddressOf(`/tabs/${tid(1)}/files/`)).toEqual({ tabId: tid(1), files: true });
    for (const path of [
      "/tabs",
      "/tabs/",
      `/tabs/${tid(1)}/other`,
      `/tabs/${tid(1)}/files/x`,
      "/tabs/%E0%A4%A",
      "/chat/x",
    ]) {
      expect(tabAddressOf(path)).toBeNull();
    }
  });

  it("urlOfTab is the focus pane's content, or /tabs/<id> when that pane is empty", () => {
    const group = T(1, S("row", [L("a", chat(1)), L("e", null)]), { focus: "a" });
    expect(urlOfTab(group)).toBe(`/chat/${chat(1)}`);
    expect(urlOfTab({ ...group, focus: pid("e") })).toBe(`/tabs/${tid(1)}`);
  });

  it("placeOfPath names the tab and pane of an address", () => {
    const layout = doc(
      plain(1, "solo"),
      T(2, S("row", [L("a", chat(1)), L("f", file("x.md")), L("e", null)]), { focus: "e" }),
    );
    expect(placeOfPath(layout, `/chat/${chat(1)}`)).toEqual({ tabId: tid(2), leafId: pid("a") });
    expect(placeOfPath(layout, `/folders/${WS}/x.md`)).toEqual({ tabId: tid(2), leafId: pid("f") });
    expect(placeOfPath(layout, `/chat/${chat(1)}/work/s1`)).toEqual({
      tabId: tid(2),
      leafId: pid("a"),
    });
    expect(placeOfPath(layout, `/tabs/${tid(2)}`)).toEqual({ tabId: tid(2), leafId: pid("e") });
    expect(placeOfPath(layout, `/tabs/${tid(9)}`)).toBeNull();
    expect(placeOfPath(layout, `/chat/${chat(9)}`)).toBeNull();
    expect(placeOfPath(layout, "/")).toBeNull();
  });
});

describe("a chat open in several groups (#799)", () => {
  // chat 1 is open in two groups, chat 2 in one; each group has its own pane for chat 1.
  const twice = () =>
    doc(
      T(1, S("row", [L("a", chat(1)), L("b", chat(2))]), { focus: "b", at: 10 }),
      T(2, S("row", [L("c", chat(3)), L("d", chat(1))]), { focus: "c", at: 20 }),
    );
  const at = (leafId: string) => `/chat/${chat(1)}?pane=${pid(leafId)}`;

  it("a repeated content's URL names its pane; a content open once keeps its plain URL", () => {
    const layout = twice();
    expectValid(layout);
    expect(urlOfPlace(layout, { tabId: tid(2), leafId: pid("d") })).toBe(at("d"));
    expect(urlOfPlace(layout, { tabId: tid(1), leafId: pid("a") })).toBe(at("a"));
    expect(urlOfPlace(layout, { tabId: tid(1), leafId: pid("b") })).toBe(`/chat/${chat(2)}`);
    expect(urlOfTab({ ...tabOf(layout, tid(2))!, focus: pid("d") }, layout)).toBe(at("d"));
    // Without the layout, the plain URL (old callers).
    expect(urlOfTab({ ...tabOf(layout, tid(2))!, focus: pid("d") })).toBe(`/chat/${chat(1)}`);
    // An empty pane, or a pane that is gone: the tab's address.
    expect(urlOfPlace(layout, { tabId: tid(1), leafId: pid("zz") })).toBe(`/tabs/${tid(1)}`);
  });

  it("placeOfPath takes the pane the address names, else the first place", () => {
    const layout = twice();
    expect(placeOfPath(layout, at("d"))).toEqual({ tabId: tid(2), leafId: pid("d") });
    expect(placeOfPath(layout, at("a"))).toEqual({ tabId: tid(1), leafId: pid("a") });
    // A plain (old) link, or a pane that does not hold this chat: the first place.
    expect(placeOfPath(layout, `/chat/${chat(1)}`)).toEqual({ tabId: tid(1), leafId: pid("a") });
    expect(placeOfPath(layout, at("c"))).toEqual({ tabId: tid(1), leafId: pid("a") });
    expect(placeOfPath(layout, `/chat/${chat(1)}?pane=`)).toEqual({
      tabId: tid(1),
      leafId: pid("a"),
    });
    expect(placeOfPath(layout, `/chat/${chat(1)}?x=1&pane=${pid("d")}#h`)).toEqual({
      tabId: tid(2),
      leafId: pid("d"),
    });
  });

  it("arriving: the named pane, else the tab on stage's own, else the first; nothing moves", () => {
    const named = resolveArrival(twice(), at("d"), tid(1), 99);
    expect(named).toMatchObject({ kind: "stage", place: { tabId: tid(2), leafId: pid("d") } });
    if (named.kind !== "stage") throw new Error();
    expect(tabOf(named.layout, tid(2))).toMatchObject({ focus: pid("d"), at: 99 });
    expect(findLeaf(tabOf(named.layout, tid(1))!.root, pid("a"))?.c).toBe(chat(1));

    const onStage = resolveArrival(twice(), `/chat/${chat(1)}`, tid(2), 99);
    expect(onStage).toMatchObject({ kind: "stage", place: { tabId: tid(2), leafId: pid("d") } });
    const first = resolveArrival(twice(), `/chat/${chat(1)}`, null, 99);
    expect(first).toMatchObject({ kind: "stage", place: { tabId: tid(1), leafId: pid("a") } });
  });

  it("/tabs/<id> whose focus pane holds a repeated content goes to that pane's own URL", () => {
    const layout = doc(
      T(1, S("row", [L("a", chat(1)), L("b", chat(2))]), { focus: "b" }),
      T(2, S("row", [L("c", chat(3)), L("d", chat(1))]), { focus: "d" }),
    );
    expect(resolveArrival(layout, `/tabs/${tid(2)}`, null, 99)).toEqual({
      kind: "replace",
      to: at("d"),
    });
  });
});

describe("resolveArrival", () => {
  const withHole = () =>
    doc(
      plain(1, "solo", 10),
      T(2, S("row", [L("a", chat(1)), L("e", null)]), { focus: "e", at: 20 }),
      plain(3, "other", 30),
    );

  it("a content open in a pane: its tab on stage, that pane active, `focus` and `at` set", () => {
    const layout = withHole();
    const r = resolveArrival(layout, `/chat/${chat(1)}`, tid(1), 99);
    expect(r).toMatchObject({ kind: "stage", place: { tabId: tid(2), leafId: pid("a") } });
    if (r.kind !== "stage") throw new Error();
    expect(tabOf(r.layout, tid(2))).toMatchObject({ focus: pid("a"), at: 99 });
    expect(r.layout.tabs.map((t) => t.id)).toEqual([tid(1), tid(2), tid(3)]);
  });

  it("a content not open while the tab on stage has an empty active pane: it fills that pane", () => {
    const r = resolveArrival(withHole(), `/chat/${chat(5)}`, tid(2), 99, counterIds());
    if (r.kind !== "stage") throw new Error(r.kind);
    expect(r.place).toEqual({ tabId: tid(2), leafId: pid("e") });
    expect(findLeaf(tabOf(r.layout, tid(2))!.root, pid("e"))?.c).toBe(chat(5));
    expect(r.layout.tabs).toHaveLength(3);
    expectValid(r.layout);
  });

  it("an empty pane in a tab that is not on stage is not filled: a new tab instead", () => {
    const r = resolveArrival(withHole(), `/chat/${chat(5)}`, tid(1), 99, counterIds());
    if (r.kind !== "stage") throw new Error(r.kind);
    expect(r.place.tabId).toBe(tid(1001));
    expect(r.layout.tabs.map((t) => t.id)).toEqual([tid(1), tid(2), tid(3), tid(1001)]);
    expect(findLeaf(tabOf(r.layout, tid(2))!.root, pid("e"))?.c).toBeNull();
    const none = resolveArrival(withHole(), `/chat/${chat(5)}`, null, 99, counterIds());
    expect(none.kind === "stage" && none.place.tabId).toBe(tid(1001));
    const gone = resolveArrival(withHole(), `/chat/${chat(5)}`, tid(9), 99, counterIds());
    expect(gone.kind === "stage" && gone.place.tabId).toBe(tid(1001));
  });

  it("a new tab past 12 evicts the plain tab seen longest ago; refused when none may close", () => {
    const full = doc(...Array.from({ length: 12 }, (_, i) => plain(i + 1, `p${i}x`, 100 + i)));
    const r = resolveArrival(full, `/chat/${chat(5)}`, null, 999, counterIds());
    if (r.kind !== "stage") throw new Error(r.kind);
    expect(r.layout.tabs).toHaveLength(12);
    expect(r.layout.tabs.map((t) => t.id)).not.toContain(tid(1));
    const groups = doc(
      ...Array.from({ length: 12 }, (_, i) => T(i + 1, S("row", [L(`g${i}a`), L(`g${i}b`)]))),
    );
    expect(resolveArrival(groups, `/chat/${chat(5)}`, null, 999)).toEqual({
      kind: "refused",
      refused: "nothing-to-evict",
    });
  });

  it("/tabs/<id>: on stage when its focus pane is empty, else to that content, else home", () => {
    const layout = withHole();
    const r = resolveArrival(layout, `/tabs/${tid(2)}`, null, 50);
    expect(r).toMatchObject({ kind: "stage", place: { tabId: tid(2), leafId: pid("e") } });
    if (r.kind !== "stage") throw new Error();
    expect(tabOf(r.layout, tid(2))!.at).toBe(50);
    // a legacy `/files` bookmark is replaced by the tab's own address (the shell opens Files)
    expect(resolveArrival(layout, `/tabs/${tid(2)}/files`, null, 50)).toEqual({
      kind: "replace",
      to: tabsUrl(tid(2)),
    });
    expect(resolveArrival(layout, `/tabs/${tid(1)}`, null, 50)).toEqual({
      kind: "replace",
      to: "/chat/c-solo",
    });
    expect(resolveArrival(layout, `/tabs/${tid(1)}/files`, null, 50)).toEqual({
      kind: "replace",
      to: "/chat/c-solo",
    });
    expect(resolveArrival(layout, `/tabs/${tid(9)}`, null, 50)).toEqual({
      kind: "replace",
      to: "/",
    });
  });

  it("an address that is no pane's is elsewhere", () => {
    for (const path of [
      "/",
      "/settings",
      "/folders",
      "/chat/new",
      `/folders/chat/${chat(1)}/${chat(2)}`,
    ]) {
      expect(resolveArrival(withHole(), path, tid(2), 1)).toEqual({ kind: "elsewhere" });
    }
  });

  it("a content too long for the document is refused", () => {
    const long = `/folders/${WS}/${"x".repeat(1100)}.md`;
    expect(resolveArrival(withHole(), long, null, 1)).toEqual({
      kind: "refused",
      refused: "bad-content",
    });
  });

  it("arriving again with the same `at` changes nothing", () => {
    const first = resolveArrival(withHole(), `/chat/${chat(1)}`, null, 7);
    if (first.kind !== "stage") throw new Error();
    const again = resolveArrival(first.layout, `/chat/${chat(1)}`, null, 7);
    expect(again.kind === "stage" && again.layout).toBe(first.layout);
    expect(whereIs(first.layout, chat(1))?.tab.id).toBe(tid(2));
  });
});

describe("words", () => {
  it("has the mockup's sentences for each refusal", () => {
    expect(refusalWords("cap")).toBe(
      "8 panes is the limit for one group. Close one first, or zoom the one you need.",
    );
    expect(refusalWords("no-room", "row")).toBe(
      "No room to split this pane sideways and keep both readable. Try the other direction or another pane.",
    );
    expect(refusalWords("no-room", "col")).toContain("downwards");
    expect(refusalWords("group-in-group")).toBe(
      "A group cannot go inside another group. Drag one of its panes instead.",
    );
    expect(refusalWords("nothing-to-evict")).toContain("12 tabs");
    expect(refusalWords("bad-content")).toBe("This cannot open in a tab.");
  });

  it("notices and the automatic group name", () => {
    expect(tookYouThere("Vero", "Tabs refactor")).toBe(
      'Vero is open in "Tabs refactor". Took you there.',
    );
    expect(alreadyHere("tabs.ts", "group")).toBe("tabs.ts is already in this group.");
    expect(plainAgain("Tabs refactor")).toBe(
      '"Tabs refactor" is a plain tab again: one pane left.',
    );
    expect(plainAgain(null)).toBe("One pane left: a plain tab again.");
    expect(autoName([])).toBe("New group");
    expect(autoName(["Ayan"])).toBe("Ayan");
    expect(autoName(["Ayan", "tabs.ts"])).toBe("Ayan + tabs.ts");
    expect(autoName(["Ayan", "Vero", "Mila", "Iza"])).toBe("Ayan, Vero +2");
  });
});
