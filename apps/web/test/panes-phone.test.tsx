// A group on a phone and a tablet (multiplexing blueprint 2.13, step 11d): the panes in pairs, the
// pairs as a second row of tabs, swipes, Full height, the message-box rule, the phone's header.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pairsOf } from "../src/layout/panes/geometry";
import { pairRects, pairView, swipeStep, wrapPair } from "../src/layout/panes/PhoneStage";
import { clearZooms } from "../src/layout/panes/zoom";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId } from "../src/routes/folders/urls";
import { renderApp } from "./helpers";
import { col, layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";
import type { TabLayout } from "../src/layout/panes/tree";

const polvera = { spaceId: SPACE.polvera };
const phone = { ...polvera, viewport: "phone" as const };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const LESSON = threadOf(AGENT.polLesson);
const file = (name: string) => fileTabId(WORKSPACE.polBook, name);

afterEach(() => {
  clearZooms();
  vi.unstubAllGlobals();
});

const stage = () => document.getElementById("shell-stage")!;
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const heads = () =>
  [...stage().querySelectorAll(".pane__head .pane__title")].map((n) => n.textContent);
const pairTabs = () => within(stage()).queryAllByRole("tab");
const pairTab = (i: number) => within(stage()).getAllByRole("tab")[i]!;

/** Pointer events as a finger makes them (jsdom has no PointerEvent with coordinates). */
function pointer(el: Element, type: string, x: number, y: number) {
  const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(e, "pointerId", { value: 1 });
  act(() => void el.dispatchEvent(e));
}
function swipe(el: Element, dx: number, dy = 0) {
  pointer(el, "pointerdown", 200, 300);
  pointer(el, "pointerup", 200 + dx, 300 + dy);
}

/** Eight panes: four pairs. */
const EIGHT = () =>
  layoutOf(
    tabOf(
      1,
      row([
        col([leaf("a", ZINE), leaf("b", RESEARCH)]),
        col([leaf("c", REVIEW), leaf("d", LESSON)]),
        col([leaf("e", file("package.json")), leaf("f", file("README.md"))]),
        col([leaf("g", file("a.ts")), leaf("h", file("b.ts"))]),
      ]),
      { name: "Eight" },
    ),
  );
/** Three panes: two pairs, the second an odd pane out. */
const THREE = () =>
  layoutOf(
    tabOf(1, row([leaf("a", ZINE), leaf("b", RESEARCH), leaf("c", REVIEW)]), { name: "Three" }),
  );
const PAIR = () =>
  layoutOf(
    tabOf(1, row([leaf("a", ZINE), leaf("b", RESEARCH)]), { name: "Two" }),
    tabOf(2, leaf("p", REVIEW)),
  );

describe("the pairs, as pure functions", () => {
  it("a swipe needs 50 px and to be mostly sideways; left is next", () => {
    expect(swipeStep(-50, 0)).toBe(1);
    expect(swipeStep(50, 0)).toBe(-1);
    expect(swipeStep(-49, 0)).toBe(0);
    expect(swipeStep(-120, 70)).toBe(0);
    expect(swipeStep(-120, 40)).toBe(1);
    expect(swipeStep(0, 200)).toBe(0);
  });

  it("the pairs wrap after the last and before the first", () => {
    expect(wrapPair(3, 4, 1)).toBe(0);
    expect(wrapPair(0, 4, -1)).toBe(3);
    expect(wrapPair(1, 4, 1)).toBe(2);
  });

  it("8 panes are four pairs; 3 are two, the odd one out alone and full", () => {
    const eight = EIGHT().tabs[0]!;
    expect(pairsOf(eight.root).map((p) => p.length)).toEqual([2, 2, 2, 2]);
    const three = THREE().tabs[0]!;
    const first = pairView(three, paneId("a"), null, null);
    expect(first.pairs).toHaveLength(2);
    expect(first.leaves.map((l) => l.id)).toEqual([paneId("a"), paneId("b")]);
    expect(first.full).toBeNull();
    const last = pairView(three, paneId("c"), null, null);
    expect(last.index).toBe(1);
    expect(last.full).toBe(paneId("c"));
  });

  it("Full height and a typing half give one pane the stage; only a pane of the pair counts", () => {
    const tab = EIGHT().tabs[0]!;
    expect(pairView(tab, paneId("a"), paneId("b"), null).full).toBe(paneId("b"));
    expect(pairView(tab, paneId("a"), paneId("c"), null).full).toBeNull();
    expect(pairView(tab, paneId("c"), null, paneId("d")).full).toBe(paneId("d"));
    expect(pairView(tab, paneId("c"), paneId("d"), paneId("c")).full).toBe(paneId("d"));
  });

  it("a group's glyph is the pair it shows, upper half over lower", () => {
    const tab = EIGHT().tabs[0]!;
    const { rects, active } = pairRects({ root: tab.root, focus: paneId("d") });
    expect(rects.map((r) => r.id)).toEqual([paneId("c"), paneId("d")]);
    expect(rects.map((r) => [r.x, r.y, r.w, r.h])).toEqual([
      [0, 0, 1, 0.5],
      [0, 0.5, 1, 0.5],
    ]);
    expect(active).toBe(paneId("d"));
  });
});

describe("a group on a phone", () => {
  it("shows its two panes with their headers, no split door, and only those two mounted", async () => {
    saveLayout(SPACE.polvera, THREE());
    renderApp(`/chat/${ZINE}`, phone);
    expect(await screen.findByPlaceholderText("Message Zine Editor")).toBeInTheDocument();
    expect(await screen.findByPlaceholderText("Message Researcher")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Message Reviewer")).toBeNull();
    expect(heads()).toEqual(["Zine Editor", "Researcher"]);
    expect(within(stage()).queryByRole("button", { name: /^Split/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Full height" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Close pane" })).toHaveLength(2);
    expect(stage().querySelectorAll(".phone-half")).toHaveLength(2);
  });

  it("two pairs are labelled with the names of their panes", async () => {
    saveLayout(SPACE.polvera, THREE());
    renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(pairTabs().map((t) => t.textContent)).toEqual(["Zine Editor + Researcher", "Reviewer"]);
    expect(pairTab(0)).toHaveAttribute("aria-selected", "true");
  });

  it("from three pairs on they are faces only, and 8 panes are four of them", async () => {
    saveLayout(SPACE.polvera, EIGHT());
    renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(pairTabs()).toHaveLength(4);
    for (const t of pairTabs()) expect(t.querySelector(".phone-pair__name")).toBeNull();
    expect(pairTab(1)).toHaveAccessibleName("Pair 2 of 4: Reviewer + Lesson Writer");
  });

  it("a tap on a pair shows it, and the focus is what is written", async () => {
    saveLayout(SPACE.polvera, THREE());
    const { router } = renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Zine Editor");
    fireEvent.click(pairTab(1));
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
    expect(await screen.findByPlaceholderText("Message Reviewer")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Message Zine Editor")).toBeNull();
    expect(pairTab(1)).toHaveAttribute("aria-selected", "true");
    // an odd pane out has the whole stage: its header has no Full height
    expect(heads()).toEqual(["Reviewer"]);
    expect(screen.queryByRole("button", { name: "Full height" })).toBeNull();
    expect(stage().querySelector(".phone-half")).not.toHaveAttribute("data-folded");
    // back to the first pair: its chat focuses itself on mounting, which is not the owner typing
    pointer(pairTab(0), "pointerdown", 10, 10);
    fireEvent.click(pairTab(0));
    await screen.findByPlaceholderText("Message Researcher");
    await new Promise((r) => setTimeout(r, 100));
    expect(stage().querySelectorAll(".phone-half[data-folded]")).toHaveLength(0);
  });

  it("a swipe across the row of pairs goes to the next, and after the last to the first", async () => {
    saveLayout(SPACE.polvera, THREE());
    const { router } = renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Zine Editor");
    const row = stage().querySelector(".phone-pairs")!;
    swipe(row, -80);
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
    swipe(stage().querySelector(".phone-pairs")!, -80);
    await waitFor(() => expect(path(router)).toBe(`/chat/${ZINE}`));
    swipe(stage().querySelector(".phone-pairs")!, 80);
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
  });

  it("a swipe may start on a pair tab; a plain tap on one still selects it", async () => {
    saveLayout(SPACE.polvera, THREE());
    const { router } = renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Zine Editor");
    // every pair is a button: the swipe begins on one
    swipe(pairTab(0), -80);
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
    swipe(pairTab(1), 80);
    await waitFor(() => expect(path(router)).toBe(`/chat/${ZINE}`));
    // the click a browser sends right after a swipe that began on a tab is not a tap on it
    swipe(pairTab(1), -80);
    fireEvent.click(pairTab(0));
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
    await new Promise((r) => setTimeout(r, 20));
    // a tap (press and lift in place, then the click) selects the pair it is on
    pointer(pairTab(0), "pointerdown", 10, 10);
    pointer(pairTab(0), "pointerup", 12, 10);
    fireEvent.click(pairTab(0));
    await waitFor(() => expect(path(router)).toBe(`/chat/${ZINE}`));
  });

  it("a swipe on a pane header goes the same way; a short or a mostly vertical one does not", async () => {
    saveLayout(SPACE.polvera, THREE());
    const { router } = renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Zine Editor");
    const head = () => stage().querySelector(".pane__head")!;
    swipe(head(), -30);
    swipe(head(), -90, 80);
    expect(path(router)).toBe(`/chat/${ZINE}`);
    swipe(head(), -90);
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
  });

  it("Full height shows one pane alone, and again shows both; both stay mounted", async () => {
    saveLayout(SPACE.polvera, THREE());
    renderApp(`/chat/${ZINE}`, phone);
    const box = await screen.findByPlaceholderText("Message Researcher");
    fireEvent.click(screen.getAllByRole("button", { name: "Full height" })[1]!);
    const halves = () => [...stage().querySelectorAll(".phone-half")];
    await waitFor(() => expect(halves()[0]).toHaveAttribute("data-folded"));
    expect(halves()[1]).not.toHaveAttribute("data-folded");
    // the same screen, not remounted
    expect(screen.getByPlaceholderText("Message Researcher")).toBe(box);
    expect(screen.getByPlaceholderText("Message Zine Editor")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show both" }));
    await waitFor(() => expect(halves().some((h) => h.hasAttribute("data-folded"))).toBe(false));
  });

  it("while a message box has the focus its half has the full height, and gives it back after", async () => {
    saveLayout(SPACE.polvera, THREE());
    renderApp(`/chat/${ZINE}`, phone);
    const top = await screen.findByPlaceholderText("Message Zine Editor");
    const bottom = await screen.findByPlaceholderText("Message Researcher");
    const halves = () => [...stage().querySelectorAll(".phone-half")];
    // the chat's own autofocus on opening is not the owner typing: both halves stay
    expect(halves().some((h) => h.hasAttribute("data-folded"))).toBe(false);
    pointer(bottom, "pointerdown", 10, 10);
    act(() => bottom.focus());
    await waitFor(() => expect(halves()[0]).toHaveAttribute("data-folded"));
    expect(halves()[1]).not.toHaveAttribute("data-folded");
    expect(document.activeElement).toBe(bottom);
    pointer(top, "pointerdown", 10, 10);
    act(() => top.focus());
    await waitFor(() => expect(halves()[1]).toHaveAttribute("data-folded"));
    act(() => top.blur());
    await waitFor(() => expect(halves().some((h) => h.hasAttribute("data-folded"))).toBe(false));
  });

  it("a Send press held past the release time does not unfold the other half under the finger", async () => {
    saveLayout(SPACE.polvera, THREE());
    renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Zine Editor");
    const bottom = await screen.findByPlaceholderText("Message Researcher");
    const halves = () => [...stage().querySelectorAll(".phone-half")];
    pointer(bottom, "pointerdown", 10, 10);
    act(() => bottom.focus());
    await waitFor(() => expect(halves()[0]).toHaveAttribute("data-folded"));
    // the finger goes down on Send: the box loses the focus at once
    const send = bottom.closest(".composer")!.querySelector(".composer__send")!;
    pointer(send, "pointerdown", 10, 10);
    act(() => bottom.blur());
    await new Promise((r) => setTimeout(r, 400));
    expect(halves()[0]).toHaveAttribute("data-folded");
    pointer(send, "pointerup", 10, 10);
    await waitFor(() => expect(halves().some((h) => h.hasAttribute("data-folded"))).toBe(false));
  });

  it("the header is the open tabs: a group is one tab, Up goes to the chat list from any pair, with the tabs button", async () => {
    saveLayout(SPACE.polvera, PAIR());
    const { router } = renderApp(`/chat/${RESEARCH}`, phone);
    await screen.findByPlaceholderText("Message Researcher");
    const header = within(document.querySelector<HTMLElement>(".phone-header")!);
    const tabs = header.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toHaveAccessibleName(/^Two, group of 2 panes/);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(header.getByRole("button", { name: /^Open chats, 2/ })).toBeInTheDocument();
    fireEvent.click(header.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(path(router)).toBe("/"));
  });

  it("a plain tab fills the screen under the strip, with its own bar and no pane header", async () => {
    saveLayout(SPACE.polvera, PAIR());
    renderApp(`/chat/${REVIEW}`, phone);
    await screen.findByPlaceholderText("Message Reviewer");
    const header = within(document.querySelector<HTMLElement>(".phone-header")!);
    expect(header.getAllByRole("tab")).toHaveLength(2);
    expect(header.queryByRole("button", { name: "Back" })).toBeNull();
    expect(stage().querySelector(".pane__head")).toBeNull();
    expect(stage().querySelector(".phone-pairs")).toBeNull();
    // the chat's own bar has Up and the way to the open tabs, once
    expect(screen.getAllByRole("button", { name: /^Open chats/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /^Back/ })).toBeInTheDocument();
  });

  it("there is no header away from the tabs", async () => {
    saveLayout(SPACE.polvera, PAIR());
    renderApp("/folders", phone);
    await screen.findByRole("heading", { name: /Folders/ });
    expect(document.querySelector(".phone-header")).toBeNull();
  });

  it("closing a pane is a close; moving between panes and pairs never changes a tree's shape", async () => {
    saveLayout(SPACE.polvera, EIGHT());
    const { server } = renderApp(`/chat/${ZINE}`, phone);
    const real = server.fetch.bind(server);
    const puts: { layout: TabLayout }[] = [];
    vi.spyOn(server, "fetch").mockImplementation((url, init) => {
      if (String(url).includes("/me/tab-layout") && init?.method === "PUT") {
        puts.push(JSON.parse(init.body as string) as { layout: TabLayout });
      }
      return real(url, init);
    });
    await screen.findByPlaceholderText("Message Zine Editor");
    const shape = EIGHT().tabs[0]!.root;
    fireEvent.click(pairTab(2));
    fireEvent.click(pairTab(1));
    fireEvent.click(screen.getAllByRole("button", { name: "Full height" })[0]!);
    swipe(stage().querySelector(".phone-pairs")!, -90);
    await waitFor(() => expect(puts.length).toBeGreaterThan(0), { timeout: 3000 });
    for (const body of puts) expect(body.layout.tabs[0]!.root).toEqual(shape);
    expect(storedLayout(SPACE.polvera).tabs[0]!.root).toEqual(shape);
  });

  it("Close pane on a half closes that pane, and the pair is formed again", async () => {
    saveLayout(SPACE.polvera, THREE());
    renderApp(`/chat/${ZINE}`, phone);
    await screen.findByPlaceholderText("Message Researcher");
    fireEvent.click(screen.getAllByRole("button", { name: "Close pane" })[1]!);
    expect(await screen.findByPlaceholderText("Message Reviewer")).toBeInTheDocument();
    await waitFor(() => expect(heads()).toEqual(["Zine Editor", "Reviewer"]));
    expect(pairTabs()).toHaveLength(0);
  });
});

describe("a group on a tablet", () => {
  it("shows the pair side by side, no split door, and the pairs row", async () => {
    saveLayout(SPACE.polvera, THREE());
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "tablet" });
    await screen.findByPlaceholderText("Message Researcher");
    expect(stage().querySelector(".phone-stage")).toHaveAttribute("data-side");
    expect(heads()).toEqual(["Zine Editor", "Researcher"]);
    expect(within(stage()).queryByRole("button", { name: /^Split/ })).toBeNull();
    expect(within(stage()).queryAllByRole("separator")).toHaveLength(0);
    expect(pairTabs()).toHaveLength(2);
  });

  it("the top bar has no split buttons below desktop width, and has them on desktop", async () => {
    saveLayout(SPACE.polvera, THREE());
    const tablet = renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "tablet" });
    await screen.findByPlaceholderText("Message Researcher");
    expect(document.querySelector(".stage-tools")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Split right" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Split below" })).toBeNull();
    expect(screen.getByText(/of 8 panes/)).toBeInTheDocument();
    tablet.unmount();
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "desktop" });
    await screen.findAllByPlaceholderText(/^Message /);
    const bar = document.querySelector<HTMLElement>(".stage-tools")!;
    expect(within(bar).getByRole("button", { name: "Split right" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Split below" })).toBeInTheDocument();
  });
});
