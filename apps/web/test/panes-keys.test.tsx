// The keyboard map for tabs and panes (multiplexing blueprint 2.10): one test per key and per
// guard, with the caret in the message box. Handled once at the shell (layout/useTabKeys.ts).
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { leavesOf } from "../src/layout/panes/tree";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId } from "../src/routes/folders/urls";
import { renderApp } from "./helpers";
import { col, layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");
const PKG_URL = `/folders/${WORKSPACE.polBook}/package.json`;

const stored = () => storedLayout(SPACE.polvera);
const strip = async () => within(await screen.findByRole("tablist", { name: "Open chats" }));
const pathOf = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

/** Sends a key from the message box (the caret is in it), as the owner would type it. */
function press(code: string, mods: { shift?: boolean; ctrl?: boolean; meta?: boolean } = {}) {
  const target = document.querySelector("textarea") ?? document.body;
  return fireEvent.keyDown(target, {
    code,
    key: code,
    altKey: true,
    shiftKey: mods.shift,
    ctrlKey: mods.ctrl,
    metaKey: mods.meta,
  });
}

/** A group of Zine | package.json | (Research above Review), the Zine pane active. */
function group3(focus = "zine") {
  saveLayout(
    SPACE.polvera,
    layoutOf(
      tabOf(
        1,
        row([
          leaf("zine", ZINE),
          leaf("pkg", PKG),
          col([leaf("res", RESEARCH), leaf("rev", REVIEW)]),
        ]),
        { focus, name: "Tabs refactor" },
      ),
    ),
  );
}

const plain = (...contents: string[]) =>
  saveLayout(
    SPACE.polvera,
    layoutOf(...contents.map((c, i) => tabOf(i + 1, leaf(`t${i}`, c), { at: i + 1 }))),
  );

const focusOf = () => stored().tabs[0]!.focus;
const contentsOf = () => leavesOf(stored().tabs[0]!.root).map((l) => l.c);

afterEach(() => vi.unstubAllGlobals());

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const leafOfCaret = () => document.activeElement?.closest("[data-leaf]")?.getAttribute("data-leaf");

/** The active pane comes from the address: a slow navigation moves it late, as in a browser. */
function slowNavigation(router: { navigate: unknown }, ms: number) {
  const r = router as { navigate: (...a: unknown[]) => Promise<void> };
  const navigate = r.navigate.bind(router);
  vi.spyOn(r, "navigate").mockImplementation(
    (...a: unknown[]) =>
      new Promise<void>((done) => setTimeout(() => void navigate(...a).then(done), ms)),
  );
}

describe("focus", () => {
  it("Alt+arrows and Alt+H/J/K/L move the active pane that way, and stop at an edge", async () => {
    group3();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("ArrowRight")).toBe(false);
    await waitFor(() => expect(pathOf(router)).toBe(PKG_URL));
    press("KeyL");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${RESEARCH}`));
    // The caret follows the active pane: it leaves the box the key came from.
    await waitFor(() =>
      expect(document.activeElement?.closest("[data-leaf]")?.getAttribute("data-leaf")).toBe(
        paneId("res"),
      ),
    );
    press("KeyJ");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${REVIEW}`));
    press("KeyK");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${RESEARCH}`));
    press("KeyK");
    press("KeyL");
    expect(pathOf(router)).toBe(`/chat/${RESEARCH}`);
    press("ArrowLeft");
    await waitFor(() => expect(pathOf(router)).toBe(PKG_URL));
    press("KeyH");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${ZINE}`));
    press("KeyH");
    expect(pathOf(router)).toBe(`/chat/${ZINE}`);
  });

  it("the caret follows the pane even when the move shows 400 ms after the key", async () => {
    group3();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    // The active pane comes from the address: a slow navigation moves it late, as in a browser.
    slowNavigation(router, 400);
    press("KeyL");
    // Past the old two-frame wait, before the move: the caret has not been taken anywhere yet.
    await new Promise((r) => setTimeout(r, 100));
    expect(pathOf(router)).toBe(`/chat/${ZINE}`);
    await waitFor(() => expect(pathOf(router)).toBe(PKG_URL), { timeout: 2000 });
    await waitFor(() =>
      expect(document.querySelector(".pane--active")?.getAttribute("data-leaf")).toBe(
        paneId("pkg"),
      ),
    );
    // Two keys in a row (the file pane takes no caret): it ends in the pane the last one reached.
    press("KeyL");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${RESEARCH}`), { timeout: 3000 });
    await waitFor(() => expect(leafOfCaret()).toBe(paneId("res")), { timeout: 2000 });
    // Gaps of 150 ms, the class a real second key falls in (not all inside the settle time).
    press("KeyJ");
    await wait(150);
    press("KeyK");
    await wait(150);
    press("KeyJ");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${REVIEW}`), { timeout: 4000 });
    await waitFor(() => expect(leafOfCaret()).toBe(paneId("rev")), { timeout: 2000 });
  });

  it("two keys 150 ms apart with slow moves end with the caret in the last pane", async () => {
    // Zine | package.json above Review: Right then Down, both from Zine (the first move has not
    // shown when the second key is pressed), so the first move lands on the file, the last on Review.
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, col([row([leaf("zine", ZINE), leaf("pkg", PKG)]), leaf("rev", REVIEW)]), {
          focus: "zine",
          name: "Tabs refactor",
        }),
      ),
    );
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    slowNavigation(router, 400);
    press("ArrowRight");
    await wait(150);
    press("ArrowDown");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${REVIEW}`), { timeout: 3000 });
    await wait(1000);
    expect(leafOfCaret()).toBe(paneId("rev"));
  });

  it("a key that moves nothing does not pull the caret back from where the keyboard went", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    press("KeyH"); // the left edge: nothing moves, the follow waits for the cap
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    await wait(3300);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  }, 8000);

  it("in a plain tab the keys keep their browser meaning", async () => {
    plain(ZINE, REVIEW);
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    for (const code of ["ArrowLeft", "ArrowRight", "KeyH", "KeyL", "KeyF", "KeyR"]) {
      expect(press(code)).toBe(true);
    }
    expect(press("ArrowRight", { shift: true })).toBe(true);
  });
});

describe("swap", () => {
  it("Alt+Shift+arrows swap the active pane with that neighbour, and the focus follows", async () => {
    group3();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("ArrowRight", { shift: true })).toBe(false);
    await waitFor(() => expect(contentsOf()[0]).toBe(PKG));
    expect(contentsOf().slice(0, 2)).toEqual([PKG, ZINE]);
    // The focus follows Zine to the second place; the address still names Zine.
    const leaves = leavesOf(stored().tabs[0]!.root);
    expect(leaves[1]!.id).toBe(focusOf());
    expect(leaves[1]!.c).toBe(ZINE);
    expect(pathOf(router)).toBe(`/chat/${ZINE}`);
    press("ArrowLeft", { shift: true });
    await waitFor(() => expect(contentsOf().slice(0, 2)).toEqual([ZINE, PKG]));
  });

  it("does nothing at an edge, and keeps the letters for focus only", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    press("ArrowLeft", { shift: true });
    expect(press("KeyL", { shift: true })).toBe(true);
    expect(contentsOf().slice(0, 2)).toEqual([ZINE, PKG]);
  });
});

describe("split", () => {
  it("Alt+Backslash splits right and Alt+Minus below: an empty pane, made active", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]))));
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("Backslash")).toBe(false);
    await waitFor(() => expect(leavesOf(stored().tabs[0]!.root)).toHaveLength(3));
    expect(contentsOf().filter((c) => c === null)).toHaveLength(1);
    await waitFor(() => expect(pathOf(router)).toMatch(/^\/tabs\//));
    press("Minus");
    await waitFor(() => expect(leavesOf(stored().tabs[0]!.root)).toHaveLength(4));
  });

  it("splits a plain tab into a group", async () => {
    plain(ZINE);
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    press("Backslash");
    await waitFor(() => expect(leavesOf(stored().tabs[0]!.root)).toHaveLength(2));
  });

  it("does nothing on a tablet, where the pairs of the phone show", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "tablet" });
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("Backslash")).toBe(true);
    expect(press("Minus")).toBe(true);
    expect(leavesOf(stored().tabs[0]!.root)).toHaveLength(4);
    // The other keys still work there.
    press("ArrowRight");
    await waitFor(() => expect(focusOf()).toBe(paneId("pkg")));
  });
});

describe("zoom", () => {
  it("Alt+F zooms the active pane and again shows all; Escape also leaves the zoom", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("KeyF")).toBe(false);
    await screen.findByText(/Zoomed · pane 1 of 4/);
    press("KeyF");
    await waitFor(() => expect(screen.queryByText(/Zoomed/)).toBeNull());
    press("KeyF");
    await screen.findByText(/Zoomed/);
    fireEvent.keyDown(screen.getByPlaceholderText("Message Zine Editor"), {
      code: "Escape",
      key: "Escape",
    });
    await waitFor(() => expect(screen.queryByText(/Zoomed/)).toBeNull());
  });

  it("Escape does nothing when another handler took it, or a menu is open", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    press("KeyF");
    await screen.findByText(/Zoomed/);
    const taken = new Event("keydown", { cancelable: true, bubbles: true });
    Object.assign(taken, { code: "Escape", key: "Escape" });
    const claim = (e: Event) => e.preventDefault();
    document.body.addEventListener("keydown", claim);
    document.body.dispatchEvent(taken);
    document.body.removeEventListener("keydown", claim);
    expect(screen.getByText(/Zoomed/)).toBeTruthy();
    fireEvent.contextMenu(await screen.findByRole("tab", { name: /^Tabs refactor/ }));
    await screen.findByRole("menu");
    fireEvent.keyDown(document.body, { code: "Escape", key: "Escape" });
    expect(screen.getByText(/Zoomed/)).toBeTruthy();
  });

  it("Escape without a zoom is left alone", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(fireEvent.keyDown(document.body, { code: "Escape", key: "Escape" })).toBe(true);
  });
});

describe("rename", () => {
  it("Alt+R opens the strip's inline rename of the group, as F2 does", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("KeyR")).toBe(false);
    const input = await screen.findByDisplayValue("Tabs refactor");
    expect(input.tagName).toBe("INPUT");
  });

  it("is nothing in a plain tab", async () => {
    plain(ZINE);
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    press("KeyR");
    expect(screen.queryByRole("textbox", { name: /name/i })).toBeNull();
    expect((await strip()).getAllByRole("tab")).toHaveLength(1);
  });
});

describe("close", () => {
  it("Alt+W closes the active pane of a group, not the group", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("KeyW")).toBe(false);
    await waitFor(() => expect(leavesOf(stored().tabs[0]!.root)).toHaveLength(3));
    expect(contentsOf()).not.toContain(ZINE);
    expect(stored().tabs).toHaveLength(1);
  });

  it("Alt+W in a plain tab closes the tab", async () => {
    plain(ZINE, REVIEW);
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    press("KeyW");
    await waitFor(() => expect(stored().tabs).toHaveLength(1));
    expect(contentsOf()).toEqual([REVIEW]);
  });
});

describe("tabs", () => {
  const nine = () =>
    plain(
      ZINE,
      RESEARCH,
      REVIEW,
      fileTabId(WORKSPACE.polBook, "package.json"),
      fileTabId(WORKSPACE.polBook, "README.md"),
      fileTabId(WORKSPACE.polBook, "src/index.ts"),
      fileTabId(WORKSPACE.polBook, "src/styles.css"),
      fileTabId(WORKSPACE.polBook, "docs/guide.md"),
      fileTabId(WORKSPACE.polBook, "empty.txt"),
    );

  it("Alt+1 to Alt+9 go to that tab: the ninth is the ninth, not the last", async () => {
    nine();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    await waitFor(async () => expect((await strip()).getAllByRole("tab")).toHaveLength(9));
    expect(press("Digit3")).toBe(false);
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${REVIEW}`));
    press("Digit2");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${RESEARCH}`));
    press("Digit9");
    await waitFor(() => expect(pathOf(router)).toBe(`/folders/${WORKSPACE.polBook}/empty.txt`));
    press("Digit1");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${ZINE}`));
  });

  it("a number with no such tab does nothing", async () => {
    plain(ZINE, REVIEW);
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("Digit5")).toBe(true);
    expect(pathOf(router)).toBe(`/chat/${ZINE}`);
  });

  it("Alt+. and Alt+, still step through the tabs", async () => {
    plain(ZINE, REVIEW);
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    press("Period");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${REVIEW}`));
    press("Comma");
    await waitFor(() => expect(pathOf(router)).toBe(`/chat/${ZINE}`));
  });
});

describe("guards", () => {
  it("no key acts with a menu open", async () => {
    group3();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    fireEvent.contextMenu(await screen.findByRole("tab", { name: /^Tabs refactor/ }));
    await screen.findByRole("menu");
    const before = JSON.stringify(stored());
    for (const code of [
      "ArrowRight",
      "KeyL",
      "Backslash",
      "Minus",
      "KeyF",
      "KeyR",
      "KeyW",
      "Digit1",
    ])
      expect(press(code)).toBe(true);
    expect(press("ArrowRight", { shift: true })).toBe(true);
    expect(JSON.stringify(stored())).toBe(before);
    expect(pathOf(router)).toBe(`/chat/${ZINE}`);
  });

  it("another modifier with Alt is not ours", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(press("ArrowRight", { ctrl: true })).toBe(true);
    expect(press("KeyF", { meta: true })).toBe(true);
    expect(press("Digit2", { ctrl: true })).toBe(true);
  });

  it("a phone has no keys at all", async () => {
    group3();
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "phone" });
    await screen.findByPlaceholderText("Message Zine Editor");
    for (const code of ["ArrowRight", "Backslash", "KeyF", "KeyW", "Period", "Digit1"])
      expect(press(code)).toBe(true);
    expect(leavesOf(stored().tabs[0]!.root)).toHaveLength(4);
  });
});
