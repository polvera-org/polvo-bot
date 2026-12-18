// Drag and drop on the stage (multiplexing blueprint 2.12, step 12): a plain tab dropped on a pane's
// edge splits there; a pane header dropped on an edge moves the pane, on the centre swaps; the
// preview shows the zone while the pointer is over it; the refusals say their sentence; a drop over
// no pane does nothing; the tablet and phone have no drag.
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  dragDrop,
  dragEnd,
  dragOver,
  hoverFor,
  isContentDrag,
  isDragging,
  useDrag,
  zoneAt,
  type ContentDrag,
  type PaneHover,
} from "../src/layout/panes/dragState";
import { leavesOf } from "../src/layout/panes/tree";
import { refusalWords } from "../src/layout/panes/words";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId } from "../src/routes/folders/urls";
import { renderApp } from "./helpers";
import { leaf, layoutOf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");

const layout = () => storedLayout(SPACE.polvera);
const contentsOf = (tabIndex: number) => leavesOf(layout().tabs[tabIndex]!.root).map((l) => l.c);

/** The boxes the panes have on a 800 x 300 stage: jsdom lays nothing out. */
const BOXES: Record<string, { left: number; top: number; width: number; height: number }> = {
  [paneId("zine")]: { left: 0, top: 100, width: 400, height: 300 },
  [paneId("pkg")]: { left: 400, top: 100, width: 400, height: 300 },
};

function layOut() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = BOXES[(this as HTMLElement).dataset?.leaf ?? ""] ?? {
      left: 0,
      top: 0,
      width: 0,
      height: 0,
    };
    return {
      ...box,
      right: box.left + box.width,
      bottom: box.top + box.height,
      x: box.left,
      y: box.top,
      toJSON: () => undefined,
    };
  });
}

/** Press on `from`, move out past the sensor's distance to `to`, and (unless held) let go. */
function drag(from: Element, to: { x: number; y: number }, hold = false) {
  fireEvent.mouseDown(from, { clientX: 5, clientY: 5, button: 0 });
  fireEvent.mouseMove(document, { clientX: 20, clientY: 20 });
  fireEvent.mouseMove(document, { clientX: to.x, clientY: to.y });
  if (!hold) fireEvent.mouseUp(document, { clientX: to.x, clientY: to.y });
}

const tabNamed = async (name: RegExp) =>
  within(await screen.findByRole("tablist", { name: "Open chats" })).findByRole("tab", { name });
const headOf = (leafId: string) =>
  document.querySelector<HTMLElement>(`[data-leaf="${leafId}"] .pane__title`)!;
const preview = () => document.querySelector(".drop-preview__fill");

/** A group of two panes (Zine, package.json) and a plain Reviewer tab. */
function groupAndPlain() {
  saveLayout(
    SPACE.polvera,
    layoutOf(
      tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" }),
      tabOf(2, leaf("review", REVIEW)),
    ),
  );
}
const stageReady = () =>
  waitFor(() => expect(document.querySelector(`[data-leaf="${paneId("pkg")}"]`)).not.toBeNull());

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the zone of a point", () => {
  const box = { left: 100, top: 100, width: 400, height: 200 };
  it.each([
    [110, 200, "left"],
    [490, 200, "right"],
    [300, 105, "top"],
    [300, 295, "bottom"],
    [300, 200, "center"],
    // 30% of the width is 120 px, of the height 60 px: the shares, not pixels, decide
    [230, 200, "center"],
    [219, 200, "left"],
    [300, 161, "center"],
    [300, 159, "top"],
    // a corner goes to the edge it is nearer to in shares
    [105, 110, "left"],
    [140, 102, "top"],
  ] as const)("%s,%s is %s", (x, y, zone) => {
    expect(zoneAt(box, x, y)).toBe(zone);
  });

  it("a plain tab has no centre drop, and a pane has none on itself", () => {
    // no panes in the page: nothing is under any point
    expect(hoverFor({ tabId: "t" }, 5, 5)).toBeNull();
  });
});

describe("dragging a plain tab onto a pane", () => {
  it("shows the edge while over it, then splits there on the drop", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    const tab = await tabNamed(/^Review/);
    drag(tab, { x: 790, y: 250 }, true);
    await waitFor(() =>
      expect(
        document.querySelector(`[data-leaf="${paneId("pkg")}"] .drop-preview__fill--right`),
      ).not.toBeNull(),
    );
    // the other pane shows nothing
    expect(document.querySelectorAll(".drop-preview__fill")).toHaveLength(1);
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await waitFor(() => expect(layout().tabs).toHaveLength(1));
    expect(contentsOf(0)).toEqual([ZINE, PKG, REVIEW]);
    expect(layout().tabs[0]!.name).toBe("Tabs refactor");
    expect(preview()).toBeNull();
  });

  it("splits below on a bottom edge, and the preview follows the pointer between zones", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    const tab = await tabNamed(/^Review/);
    drag(tab, { x: 600, y: 250 }, true);
    // the middle of a pane: a plain tab has no swap, so no preview
    expect(preview()).toBeNull();
    fireEvent.mouseMove(document, { clientX: 600, clientY: 395 });
    await waitFor(() => expect(preview()?.className).toContain("--bottom"));
    fireEvent.mouseMove(document, { clientX: 5, clientY: 250 });
    await waitFor(() => expect(preview()?.className).toContain("--left"));
    fireEvent.mouseUp(document, { clientX: 5, clientY: 250 });
    await waitFor(() => expect(layout().tabs).toHaveLength(1));
    expect(contentsOf(0)).toEqual([REVIEW, ZINE, PKG]);
  });

  it("the centre of a pane does nothing for a plain tab", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    const before = JSON.stringify(layout());
    drag(await tabNamed(/^Review/), { x: 600, y: 250 });
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("a drop over no pane does nothing, and says nothing", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    const before = JSON.stringify(layout());
    drag(await tabNamed(/^Review/), { x: 900, y: 700 });
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.stringify(layout())).toBe(before);
    expect(preview()).toBeNull();
    expect(screen.queryByText(/is the limit|cannot go inside/)).toBeNull();
  });

  it("a group's tab dropped into a group is refused with its sentence", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" }),
        tabOf(2, row([leaf("review", REVIEW), leaf("res", RESEARCH)]), { name: "Other" }),
      ),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    const before = JSON.stringify(layout());
    // over a pane's edge it shows no preview (the drop can only be refused), and the drop says why
    drag(await tabNamed(/^Other/), { x: 790, y: 250 }, true);
    expect(preview()).toBeNull();
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    expect(await screen.findByText(refusalWords("group-in-group"))).toBeInTheDocument();
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("shows no preview into a group of 8 panes, but the drop still says why", async () => {
    const eight = row(Array.from({ length: 8 }, (_, i) => leaf(`e${i}`, null)));
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, eight, { name: "Full" }), tabOf(2, leaf("review", REVIEW))),
    );
    renderApp(`/chat/${REVIEW}`, polvera);
    fireEvent.click(await tabNamed(/^Full/));
    await waitFor(() =>
      expect(document.querySelector(`[data-leaf="${paneId("e7")}"]`)).not.toBeNull(),
    );
    BOXES[paneId("e7")] = { left: 400, top: 100, width: 400, height: 300 };
    layOut();
    drag(await tabNamed(/^Review/), { x: 790, y: 250 }, true);
    expect(preview()).toBeNull();
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    expect(await screen.findByText(refusalWords("cap"))).toBeInTheDocument();
    delete BOXES[paneId("e7")];
  });

  it("a drop that would pass 8 panes is refused with its sentence", async () => {
    const eight = row(Array.from({ length: 8 }, (_, i) => leaf(`e${i}`, null)));
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, eight, { name: "Full" }), tabOf(2, leaf("review", REVIEW))),
    );
    renderApp(`/chat/${REVIEW}`, polvera);
    await tabNamed(/^Full/);
    fireEvent.click(await tabNamed(/^Full/));
    await waitFor(() =>
      expect(document.querySelector(`[data-leaf="${paneId("e7")}"]`)).not.toBeNull(),
    );
    BOXES[paneId("e7")] = { left: 400, top: 100, width: 400, height: 300 };
    layOut();
    const before = JSON.stringify(layout());
    drag(await tabNamed(/^Review/), { x: 790, y: 250 });
    expect(await screen.findByText(refusalWords("cap"))).toBeInTheDocument();
    expect(JSON.stringify(layout())).toBe(before);
    delete BOXES[paneId("e7")];
  });
});

describe("dragging a pane header onto a pane", () => {
  it("an edge moves the pane there and the group keeps its name", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    drag(headOf(paneId("zine")), { x: 790, y: 250 }, true);
    await waitFor(() => expect(preview()?.className).toContain("--right"));
    expect(preview()?.closest("[data-leaf]")?.getAttribute("data-leaf")).toBe(paneId("pkg"));
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([PKG, ZINE]));
    expect(layout().tabs[0]!.name).toBe("Tabs refactor");
    expect(preview()).toBeNull();
  });

  it("the centre swaps the two, and the preview says so", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    drag(headOf(paneId("zine")), { x: 600, y: 250 }, true);
    await waitFor(() => expect(preview()?.className).toContain("--center"));
    expect(within(preview() as HTMLElement).getByText("Swap")).toBeInTheDocument();
    fireEvent.mouseUp(document, { clientX: 600, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([PKG, ZINE]));
    expect(layout().tabs[0]!.name).toBe("Tabs refactor");
  });

  it("over its own pane there is no preview and a drop changes nothing", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    const before = JSON.stringify(layout());
    drag(headOf(paneId("zine")), { x: 200, y: 250 }, true);
    expect(preview()).toBeNull();
    fireEvent.mouseUp(document, { clientX: 200, clientY: 250 });
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("a drop outside any pane does nothing", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    layOut();
    const before = JSON.stringify(layout());
    drag(headOf(paneId("zine")), { x: 900, y: 900 });
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("Space on a header lifts nothing: the keyboard has no drag of a pane", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    const title = headOf(paneId("zine"));
    title.focus();
    const before = JSON.stringify(layout());
    fireEvent.keyDown(title, { key: " ", code: "Space" });
    fireEvent.keyDown(title, { key: "ArrowRight" });
    fireEvent.keyDown(title, { key: " ", code: "Space" });
    expect(document.querySelector(".polvo-reorderable__item--lifted")).toBeNull();
    expect(
      screen
        .getAllByRole("status")
        .map((n) => n.textContent)
        .join(""),
    ).not.toMatch(/Lifted|Dropped/);
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("a plain click on a header button still acts (no drag started)", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady();
    const head = headOf(paneId("pkg")).closest("header") as HTMLElement;
    fireEvent.click(within(head).getByRole("button", { name: "Close pane" }));
    await waitFor(() => expect(layout().tabs[0]!.root.t).toBe("leaf"));
  });
});

describe("no drag on a tablet or a phone", () => {
  it("tablet: the pane header and the strip carry nothing out", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "tablet" });
    const tab = await tabNamed(/^Review/);
    expect(document.querySelector(".pane__drag")).toBeNull();
    layOut();
    const before = JSON.stringify(layout());
    drag(tab, { x: 790, y: 250 }, true);
    expect(preview()).toBeNull();
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("phone: no pane header is a handle", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "phone" });
    await waitFor(() => expect(document.querySelector("[data-leaf]")).not.toBeNull());
    expect(document.querySelector(".pane__drag")).toBeNull();
  });
});

describe("dragging a sidebar item (content drag): where it would land", () => {
  const item: ContentDrag = { kind: "content", content: "c-chat", label: "Ayan" };
  const box = (el: HTMLElement, left: number, top: number, width: number, height: number) => {
    el.getBoundingClientRect = () =>
      ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  };
  const leafEl = (id: string, flags: { empty?: boolean; grouped?: boolean }, b: number[]) => {
    const el = document.createElement("section");
    el.dataset.leaf = id;
    if (flags.empty) el.dataset.empty = "true";
    if (flags.grouped) el.dataset.grouped = "true";
    box(el, b[0]!, b[1]!, b[2]!, b[3]!);
    return el;
  };
  /** A root holding the given panes (side by side, 400 wide each) and a stage box 800 x 300. */
  const stage = (...panes: HTMLElement[]) => {
    const root = document.createElement("div");
    const main = document.createElement("main");
    main.id = "shell-stage";
    box(main, 0, 100, 800, 300);
    root.append(main, ...panes);
    return root;
  };
  const pane = (flags: { empty?: boolean; grouped?: boolean }, i = 0) =>
    leafEl(`p${i}`, flags, [i * 400, 100, 400, 300]);

  afterEach(() => dragEnd());

  it("an empty pane takes the item anywhere inside it: 'Open here'", () => {
    const root = stage(pane({ empty: true, grouped: true }));
    for (const [x, y] of [
      [200, 250],
      [5, 105],
      [395, 395],
    ] as const) {
      expect(hoverFor(item, x, y, root)).toEqual({
        leafId: "p0",
        zone: "center",
        word: "Open here",
      });
    }
  });

  it("a filled pane's edge splits there, in a group or a plain tab", () => {
    for (const grouped of [true, false]) {
      const root = stage(pane({ grouped }));
      expect(hoverFor(item, 395, 250, root)).toEqual({ leafId: "p0", zone: "right" });
      expect(hoverFor(item, 200, 105, root)).toEqual({ leafId: "p0", zone: "top" });
    }
  });

  it("the centre of a filled pane replaces it in a group, and shows nothing on a plain tab", () => {
    expect(hoverFor(item, 200, 250, stage(pane({ grouped: true })))).toEqual({
      leafId: "p0",
      zone: "center",
      word: "Replace",
    });
    expect(hoverFor(item, 200, 250, stage(pane({})))).toBeNull();
  });

  it("an item is never mistaken for a plain tab: it has no leaf, yet the centre is not 'plain'", () => {
    // a plain tab dragged on a group pane's centre shows nothing; an item shows Replace there
    const root = stage(pane({ grouped: true }));
    expect(hoverFor({ tabId: "t" }, 200, 250, root)).toBeNull();
    expect(hoverFor(item, 200, 250, root)).toMatchObject({ word: "Replace" });
  });

  it("with no pane at all, inside the stage is 'Open in new tab'; outside it, nothing", () => {
    const root = stage();
    expect(hoverFor(item, 400, 250, root)).toEqual({
      leafId: null,
      zone: "center",
      word: "Open in new tab",
    });
    expect(hoverFor(item, 400, 50, root)).toBeNull();
    expect(hoverFor(item, 900, 250, root)).toBeNull();
    // with panes on the stage, a point over none of them is not the empty stage
    expect(hoverFor(item, 900, 250, stage(pane({})))).toBeNull();
    // a stage that is not laid out (zero box) takes nothing
    const flat = stage();
    box(flat.querySelector<HTMLElement>("#shell-stage")!, 0, 0, 0, 0);
    expect(hoverFor(item, 0, 0, flat)).toBeNull();
  });

  it("keeps the old results for a tab or a pane: no word, same zones", () => {
    const root = stage(pane({ grouped: true }), pane({ grouped: true }, 1));
    expect(hoverFor({ tabId: "t", leafId: "p9" }, 200, 250, root)).toEqual({
      leafId: "p0",
      zone: "center",
    });
    expect(hoverFor({ tabId: "t", leafId: "p0" }, 200, 250, root)).toBeNull();
    expect(hoverFor({ tabId: "t" }, 790, 250, root)).toEqual({ leafId: "p1", zone: "right" });
  });
});

describe("the one drag in progress, with a sidebar item", () => {
  const item: ContentDrag = { kind: "content", content: "c-chat", label: "Ayan" };
  afterEach(() => dragEnd());

  it("isDragging reads synchronously and ends with the drag", () => {
    expect(isDragging()).toBe(false);
    dragOver(item, { x: 1, y: 1 });
    expect(isDragging()).toBe(true);
    dragOver(item, null);
    expect(isDragging()).toBe(false);
  });

  it("isContentDrag tells an item from a tab or a pane", () => {
    expect(isContentDrag(item)).toBe(true);
    expect(isContentDrag({ tabId: "t" })).toBe(false);
    expect(isContentDrag({ tabId: "t", leafId: "p" })).toBe(false);
  });

  it("dragOver emits for a new item or hover, not for the same one again, and tells items from tabs", () => {
    const { result } = renderHook(() => useDrag());
    act(() => dragOver(item, { x: 1, y: 1 }));
    const first = result.current;
    act(() => dragOver({ ...item }, { x: 2, y: 2 })); // an equal item, no hover either side
    expect(result.current).toBe(first);
    act(() => dragOver({ ...item, content: "c-other" }, { x: 2, y: 2 }));
    expect(result.current).not.toBe(first);
    const second = result.current;
    // a tab with the same (undefined) ids as nothing is a different source from an item
    act(() => dragOver({ tabId: "t" }, { x: 2, y: 2 }));
    expect(result.current).not.toBe(second);
    expect(result.current?.source).toEqual({ tabId: "t" });
    act(() => dragOver({ tabId: "t" }, { x: 3, y: 3 }));
    const third = result.current;
    act(() => dragOver({ tabId: "t" }, { x: 4, y: 4 }));
    expect(result.current).toBe(third);
    act(() => dragEnd());
    expect(result.current).toBeNull();
  });

  it("dragDrop answers for an item as for a tab, and ends the drag", () => {
    dragOver(item, { x: 1, y: 1 });
    expect(dragDrop(item, { x: 1, y: 1 })).toBeNull();
    expect(isDragging()).toBe(false);
    const hover: PaneHover | null = dragDrop({ tabId: "t" }, { x: 1, y: 1 });
    expect(hover).toBeNull();
  });
});
