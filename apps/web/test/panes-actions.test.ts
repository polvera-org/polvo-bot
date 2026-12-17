// The stage's pane actions without React (`paneActions`, layout/panes/usePanes.ts): the seams the
// keyboard map, the menus and drag (steps 11 and 12) call. Each applies one op, writes once, and
// moves the address only when the active pane changed.
import { afterEach, describe, expect, it } from "vitest";

import { answer, reportDirty } from "../src/layout/panes/guard";
import { tabOf as findTab, type TabLayout } from "../src/layout/panes/tree";
import { paneActions, type PaneDeps } from "../src/layout/panes/usePanes";
import { clearZooms, setZoom, zoomOf } from "../src/layout/panes/zoom";
import { col, layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

/** A fake app around `layout`: the store, the address and what was said. */
function world(layout: TabLayout, opts: { stage?: number; active?: string } = {}) {
  let now = layout;
  const went: { url: string; replace: boolean }[] = [];
  const said: string[] = [];
  const closed: string[] = [];
  const stageTabId = opts.stage === undefined ? null : layout.tabs[opts.stage]!.id;
  const deps: PaneDeps = {
    read: () => now,
    change: (fn) => {
      now = fn(now);
    },
    navigate: (url, replace) => went.push({ url, replace }),
    pathname: "/somewhere",
    stageTabId,
    activeLeafId: opts.active === undefined ? null : paneId(opts.active),
    closeTab: (id) => closed.push(id),
    say: (w) => said.push(w),
    focusIn: () => undefined,
  };
  return { actions: paneActions(deps), layout: () => now, went, said, closed, stageTabId };
}

afterEach(() => {
  clearZooms();
  reportDirty(paneId("b"), null);
  answer(false);
});

const three = () =>
  layoutOf(tabOf(1, row([leaf("a", A), col([leaf("b", B), leaf("c", C)])]), { name: "Three" }));

describe("pane actions", () => {
  it("focusNeighbour moves to the pane on that side, with replace; none there, nothing", () => {
    const w = world(three(), { stage: 0, active: "a" });
    w.actions.focusNeighbour("right");
    expect(w.went).toEqual([{ url: `/chat/${B}`, replace: true }]);
    expect(w.layout().tabs[0]!.focus).toBe(paneId("b"));
    w.actions.focusNeighbour("left");
    expect(w.went).toHaveLength(1);
  });

  it("swapWithNeighbour swaps contents, places stay; the address does not move", () => {
    const w = world(three(), { stage: 0, active: "a" });
    w.actions.swapWithNeighbour("right");
    const root = w.layout().tabs[0]!.root;
    expect(root.t === "split" && root.kids[0]).toMatchObject({ id: paneId("b"), c: B });
    expect(w.went).toEqual([]);
  });

  it("rename names a group; an empty name returns it to the automatic one", () => {
    const w = world(three());
    const id = three().tabs[0]!.id;
    w.actions.rename(id, "  Review  ");
    expect(findTab(w.layout(), id)!.name).toBe("Review");
    w.actions.rename(id, "");
    expect(findTab(w.layout(), id)!.name).toBeNull();
  });

  it("ungroup on stage asks first about unsaved text in a pane that would leave the stage", () => {
    const w = world(three(), { stage: 0, active: "a" });
    const id = three().tabs[0]!.id;
    reportDirty(paneId("b"), "Your changes to b.md will be lost.");
    w.actions.ungroup(id);
    // asked: nothing changed yet
    expect(w.layout().tabs).toHaveLength(1);
    answer(true);
    expect(w.layout().tabs.map((t) => t.root.t)).toEqual(["leaf", "leaf", "leaf"]);
    // the focus pane's tab keeps the group's id and stays on stage; the address follows it
    expect(w.layout().tabs[0]!.id).toBe(id);
    expect(w.went).toEqual([{ url: `/chat/${A}`, replace: true }]);
  });

  it("drop of a plain tab on a pane's edge splits there; the moved pane is active", () => {
    const layout = layoutOf(tabOf(1, row([leaf("a", A), leaf("b", B)])), tabOf(2, leaf("c", C)));
    const w = world(layout, { stage: 0, active: "a" });
    w.actions.drop({ tabId: layout.tabs[1]!.id }, paneId("b"), "bottom");
    expect(w.layout().tabs).toHaveLength(1);
    expect(w.layout().tabs[0]!.focus).toBe(paneId("c"));
    expect(w.went).toEqual([{ url: `/chat/${C}`, replace: true }]);
  });

  it("a refusal is said and changes nothing: a group dropped into a group", () => {
    const layout = layoutOf(three().tabs[0]!, tabOf(2, row([leaf("d", A + "d"), leaf("e", null)])));
    const w = world(layout, { stage: 1, active: "d" });
    w.actions.drop({ tabId: layout.tabs[0]!.id }, paneId("d"), "left");
    expect(w.layout()).toBe(layout);
    expect(w.said).toEqual([
      "A group cannot go inside another group. Drag one of its panes instead.",
    ]);
  });

  it("toggleZoom zooms the active pane of a group and back; a split ends a zoom", () => {
    const w = world(three(), { stage: 0, active: "b" });
    w.actions.toggleZoom();
    expect(zoomOf(w.stageTabId!)).toBe(paneId("b"));
    w.actions.toggleZoom();
    expect(zoomOf(w.stageTabId!)).toBeNull();
    setZoom(w.stageTabId!, paneId("b"));
    w.actions.split("row");
    expect(zoomOf(w.stageTabId!)).toBeNull();
  });

  it("closePane on a plain tab closes the tab the strip's way", () => {
    const layout = layoutOf(tabOf(1, leaf("a", A)));
    const w = world(layout, { stage: 0, active: "a" });
    w.actions.closePane();
    expect(w.closed).toEqual([layout.tabs[0]!.id]);
    expect(w.layout()).toBe(layout);
  });
});

describe("open with ifEmpty: a pane filled meanwhile is not taken over (#799)", () => {
  const withHole = () => layoutOf(tabOf(1, row([leaf("a", A), leaf("e", null)]), { focus: "e" }));

  it("the pane still empty: the content fills it", () => {
    const w = world(withHole(), { stage: 0, active: "e" });
    w.actions.open(B, "here", paneId("e"), { keep: true, ifEmpty: true });
    const root = w.layout().tabs[0]!.root;
    expect(root.t === "split" && root.kids.map((k) => k.t === "leaf" && k.c)).toEqual([A, B]);
  });

  it("the pane filled or gone by then: the content opens as a tab of its own", () => {
    for (const later of [
      layoutOf(tabOf(1, row([leaf("a", A), leaf("e", C)]), { focus: "e" })),
      layoutOf(tabOf(1, leaf("a", A))),
    ]) {
      // The store as it is once the first message came back: pane e filled, or closed.
      const fresh = world(later, { stage: 0, active: "e" });
      fresh.actions.open(B, "here", paneId("e"), { keep: true, ifEmpty: true });
      expect(fresh.layout().tabs).toHaveLength(2);
      expect(fresh.layout().tabs[0]).toEqual(later.tabs[0]);
      expect(fresh.layout().tabs[1]!.root).toMatchObject({ t: "leaf", c: B });
      expect(fresh.went.at(-1)).toEqual({ url: `/chat/${B}`, replace: false });
    }
  });
});
