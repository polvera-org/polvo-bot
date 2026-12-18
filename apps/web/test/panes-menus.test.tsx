// The tab menu, the pane menu and renaming a group in place (multiplexing blueprint 2.11): the
// items, their order and disabled states; Copy; the browser's own menu kept where it is the
// owner's (a text field, a link, a picture); Enter, blur and Escape in the name; the refusal of
// Ungroup.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keepsBrowserMenu } from "../src/layout/panes/PaneMenu";
import { leavesOf } from "../src/layout/panes/tree";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";
import { col, layoutOf, leaf, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");

const layout = () => storedLayout(SPACE.polvera);
const stripOf = async () => within(await screen.findByRole("tablist", { name: "Open chats" }));
const items = () =>
  screen.getAllByRole("menuitem").map((i) => i.querySelector(".polvo-menu__label")?.textContent);
const item = (name: string) => screen.getByRole("menuitem", { name });
const shortcutOf = (name: string) => item(name).querySelector(".polvo-menu__shortcut")?.textContent;
const paneBody = (leafId: string) =>
  document.querySelector<HTMLElement>(`[data-leaf="${leafId}"] .pane__body`)!;

/** A group of two panes (Zine, package.json) and a plain tab of the Reviewer. */
function groupAndPlain() {
  saveLayout(
    SPACE.polvera,
    layoutOf(
      tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Tabs refactor" }),
      tabOf(2, leaf("review", REVIEW)),
    ),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  window.getSelection()?.removeAllRanges();
});

describe("the tab menu", () => {
  it("lists a plain tab's items in the mockup's order, with the shortcuts", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, leaf("zine", ZINE)), tabOf(2, leaf("rev", REVIEW))),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Zine Editor/ }));
    await screen.findByRole("menu");
    expect(items()).toEqual(["Close tab", "Close other tabs", "Split right", "Split below"]);
    expect(shortcutOf("Close tab")).toBe("Alt+W");
    expect(shortcutOf("Split right")).toBe("Alt+\\");
    expect(shortcutOf("Split below")).toBe("Alt+-");
    expect(item("Close other tabs")).toBeEnabled();
  });

  it("a group adds Rename group and Ungroup into tabs, and says Close group", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Tabs refactor/ }));
    await screen.findByRole("menu");
    expect(items()).toEqual([
      "Close group",
      "Close other tabs",
      "Split right",
      "Split below",
      "Rename group",
      "Ungroup into tabs",
    ]);
    expect(shortcutOf("Rename group")).toBe("Alt+R");
    expect(within(screen.getByRole("menu")).getAllByRole("separator")).toHaveLength(2);
  });

  it.each([
    ["a group tab", /^Tabs refactor/],
    ["a plain tab", /^Reviewer|^Review/],
  ])("%s shows no tooltip over its menu, even hovered and focused first", async (_n, name) => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    const tab = await (await stripOf()).findByRole("tab", { name });
    fireEvent.mouseEnter(tab);
    fireEvent.focus(tab);
    expect(await screen.findByRole("tooltip")).toBeInTheDocument();
    fireEvent.contextMenu(tab);
    await screen.findByRole("menu");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it.each([
    ["tablet", false],
    ["desktop", true],
  ] as const)("at %s width the tab and pane menus offer Split: %s", async (viewport, splits) => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport });
    const has = () =>
      screen.queryAllByRole("menuitem", { name: /^Split (right|below)$/ }).length === 2;
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Tabs refactor/ }));
    await screen.findByRole("menu");
    expect(has()).toBe(splits);
    // the rest stays, tablet or not
    for (const name of ["Close group", "Close other tabs", "Rename group", "Ungroup into tabs"])
      expect(item(name)).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(document.querySelector('[data-leaf="p_zine00"] .pane__body')).not.toBeNull(),
    );
    fireEvent.contextMenu(paneBody("p_zine00"));
    await screen.findByRole("menu");
    expect(has()).toBe(splits);
    expect(item("Close pane")).toBeInTheDocument();
  });

  it("Close other tabs is disabled with one tab", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Zine Editor/ }));
    await screen.findByRole("menu");
    expect(item("Close other tabs")).toBeDisabled();
  });

  it("Close other tabs keeps this one; Close tab closes it", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, leaf("zine", ZINE)),
        tabOf(2, leaf("rev", REVIEW)),
        tabOf(3, leaf("res", RESEARCH)),
      ),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Reviewer/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Close other tabs" }));
    await waitFor(() => expect(layout().tabs.map((t) => leavesOf(t.root)[0]!.c)).toEqual([REVIEW]));
  });

  it("Split right on a tab off stage selects it and splits its focus pane", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, leaf("zine", ZINE)), tabOf(2, leaf("rev", REVIEW))),
    );
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Reviewer/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Split right" }));
    await waitFor(() => expect(layout().tabs[1]!.root).toMatchObject({ t: "split", dir: "row" }));
    expect(layout().tabs[0]!.root.t).toBe("leaf");
    // the new empty pane is the active one
    expect(router.state.location.pathname).toBe(`/tabs/${layout().tabs[1]!.id}`);
  });

  it("Split below on the tab on stage splits it", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Zine Editor/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Split below" }));
    await waitFor(() => expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "col" }));
  });

  it("both splits are disabled at 8 panes", async () => {
    const eight = Array.from({ length: 8 }, (_, i) => leaf(`p${i}`, i === 0 ? ZINE : null));
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, row([...eight.slice(0, 4), col(eight.slice(4))]))));
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab"));
    await screen.findByRole("menu");
    expect(item("Split right")).toBeDisabled();
    expect(item("Split below")).toBeDisabled();
  });

  it("Ungroup into tabs makes one tab per pane", async () => {
    const u = user();
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Tabs refactor/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Ungroup into tabs" }));
    await waitFor(() => expect(layout().tabs).toHaveLength(3));
    expect(layout().tabs.every((t) => t.root.t === "leaf")).toBe(true);
  });

  it("an Ungroup that cannot fit says why and changes nothing", async () => {
    const u = user();
    const groups = Array.from({ length: 11 }, (_, i) =>
      tabOf(i + 2, row([leaf(`g${i}a`, RESEARCH), leaf(`g${i}b`, null)]), {
        name: `Group ${i + 2}`,
      }),
    );
    const first = tabOf(1, row([leaf("a", ZINE), leaf("b", PKG)]), { name: "Group 1" });
    saveLayout(SPACE.polvera, layoutOf(first, ...groups));
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Group 1,/ }));
    const shape = () =>
      JSON.stringify(layout().tabs.map(({ id, root, name }) => ({ id, root, name })));
    const before = shape();
    await u.click(await screen.findByRole("menuitem", { name: "Ungroup into tabs" }));
    expect(layout().tabs).toHaveLength(12);
    expect(await screen.findByText(/12 tabs is the limit/)).toBeInTheDocument();
    expect(shape()).toBe(before);
  });
});

describe("renaming a group in place", () => {
  const nameInput = () => screen.findByRole("textbox", { name: "Name" });
  const rename = async (to: string | null, how: "Enter" | "Escape" | "blur") => {
    const u = user();
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    const tab = await (await stripOf()).findByRole("tab", { name: /^Tabs refactor/ });
    await u.dblClick(tab);
    const input = await nameInput();
    expect(input).toHaveValue("Tabs refactor");
    await u.clear(input);
    if (to) await u.type(input, to);
    if (how === "blur") await u.tab();
    else await u.keyboard(`{${how}}`);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull());
  };

  it("Enter keeps the typed name", async () => {
    await rename("Plan", "Enter");
    expect(layout().tabs[0]!.name).toBe("Plan");
    expect(await (await stripOf()).findByRole("tab", { name: /^Plan, group of 2/ })).toBeVisible();
  });

  it("blur keeps it too", async () => {
    await rename("Plan B", "blur");
    expect(layout().tabs[0]!.name).toBe("Plan B");
  });

  it("Escape cancels", async () => {
    await rename("Nope", "Escape");
    expect(layout().tabs[0]!.name).toBe("Tabs refactor");
  });

  it("an empty name returns to the automatic one", async () => {
    await rename(null, "Enter");
    expect(layout().tabs[0]!.name).toBeNull();
    expect(
      await (
        await stripOf()
      ).findByRole("tab", { name: /^Zine Editor \+ package\.json, group of 2/ }),
    ).toBeVisible();
  });

  it("F2 starts it, from the keyboard", async () => {
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    const tab = await (await stripOf()).findByRole("tab", { name: /^Tabs refactor/ });
    tab.focus();
    fireEvent.keyDown(tab, { key: "F2" });
    expect(await nameInput()).toBeVisible();
  });

  it("Rename group in the menu starts it", async () => {
    const u = user();
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    fireEvent.contextMenu(await (await stripOf()).findByRole("tab", { name: /^Tabs refactor/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Rename group" }));
    expect(await nameInput()).toBeVisible();
  });

  it("a plain tab has no name to edit", async () => {
    groupAndPlain();
    renderApp(`/chat/${REVIEW}`, polvera);
    const tab = await (await stripOf()).findByRole("tab", { name: /^Reviewer/ });
    fireEvent.doubleClick(tab);
    fireEvent.keyDown(tab, { key: "F2" });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  });
});

describe("the pane menu", () => {
  const select = (node: Node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  };

  it("a pane of a group offers Close pane, Close group, Close other tabs, splits, rename, ungroup", async () => {
    groupAndPlain();
    renderApp(`/folders/${WORKSPACE.polBook}/package.json`, polvera);
    await screen.findByRole("region", { name: "package.json" }).catch(() => undefined);
    await waitFor(() => expect(paneBody("p_pkg000")).toBeTruthy());
    fireEvent.contextMenu(paneBody("p_pkg000"));
    await screen.findByRole("menu", { name: "Pane" });
    expect(items()).toEqual([
      "Close pane",
      "Close group",
      "Close other tabs",
      "Split right",
      "Split below",
      "Rename group",
      "Ungroup into tabs",
    ]);
    expect(shortcutOf("Close pane")).toBe("Alt+W");
    expect(shortcutOf("Close group")).toBeUndefined();
  });

  it("a plain tab's pane says Close tab with the shortcut, and has no group items", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, leaf("zine", ZINE)), tabOf(2, leaf("rev", REVIEW))),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(paneBody("p_zine00")).toBeTruthy());
    fireEvent.contextMenu(paneBody("p_zine00"));
    await screen.findByRole("menu", { name: "Pane" });
    expect(items()).toEqual(["Close tab", "Close other tabs", "Split right", "Split below"]);
    expect(shortcutOf("Close tab")).toBe("Alt+W");
  });

  it("makes the pane active first", async () => {
    groupAndPlain();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(paneBody("p_pkg000")).toBeTruthy());
    fireEvent.contextMenu(paneBody("p_pkg000"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/folders/${WORKSPACE.polBook}/package.json`),
    );
  });

  it("Copy shows only with text selected in the pane, and copies it", async () => {
    const u = user();
    const write = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: write },
      configurable: true,
    });
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(paneBody("p_zine00")).toBeTruthy());
    const body = paneBody("p_zine00");
    // nothing selected: no Copy
    fireEvent.contextMenu(body);
    await screen.findByRole("menu", { name: "Pane" });
    expect(screen.queryByRole("menuitem", { name: "Copy" })).toBeNull();
    await u.keyboard("{Escape}");
    // a selection inside the pane
    const words = document.createElement("p");
    words.textContent = "some words";
    body.appendChild(words);
    select(words);
    fireEvent.contextMenu(words);
    expect(items()[0]).toBe("Copy");
    expect(screen.getAllByRole("separator").length).toBeGreaterThan(0);
    await u.click(item("Copy"));
    expect(write).toHaveBeenCalledWith("some words");
  });

  it("a selection outside the pane does not count", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(paneBody("p_zine00")).toBeTruthy());
    const elsewhere = document.createElement("p");
    elsewhere.textContent = "outside";
    document.body.appendChild(elsewhere);
    select(elsewhere);
    fireEvent.contextMenu(paneBody("p_zine00"));
    await screen.findByRole("menu", { name: "Pane" });
    expect(screen.queryByRole("menuitem", { name: "Copy" })).toBeNull();
    elsewhere.remove();
  });

  it("splits this pane, not the active one", async () => {
    const u = user();
    groupAndPlain();
    renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(paneBody("p_pkg000")).toBeTruthy());
    fireEvent.contextMenu(paneBody("p_pkg000"));
    await u.click(await screen.findByRole("menuitem", { name: "Split below" }));
    await waitFor(() => expect(leavesOf(layout().tabs[0]!.root)).toHaveLength(3));
    const kids = (layout().tabs[0]!.root as { kids: { t: string }[] }).kids;
    expect(kids.map((k) => k.t)).toEqual(["leaf", "split"]);
  });
});

describe("where the browser's own menu stays", () => {
  const html = (markup: string) => {
    const box = document.createElement("div");
    box.innerHTML = markup;
    document.body.appendChild(box);
    return box;
  };

  it.each([
    ["a message box", "<textarea></textarea>", "textarea"],
    ["a text field", "<input type=text>", "input"],
    ["an editable block", "<div contenteditable=true><b>x</b></div>", "b"],
    ["a link", "<a href='/x'><span>link</span></a>", "span"],
    ["a picture", "<img alt=''>", "img"],
    ["a video", "<video></video>", "video"],
    ["an embedded page", "<iframe></iframe>", "iframe"],
  ])("%s keeps it", (_name, markup, selector) => {
    const box = html(markup);
    expect(keepsBrowserMenu(box.querySelector(selector))).toBe(true);
    box.remove();
  });

  it("plain text and an anchor with no address do not", () => {
    const box = html("<p>text</p><a>no href</a><div contenteditable=false>x</div>");
    expect(keepsBrowserMenu(box.querySelector("p"))).toBe(false);
    expect(keepsBrowserMenu(box.querySelector("a"))).toBe(false);
    expect(keepsBrowserMenu(box.querySelector("div"))).toBe(false);
    box.remove();
  });

  it("a right click on a link, a text field or a picture in a pane opens no menu and is not prevented", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(paneBody("p_zine00")).toBeTruthy());
    const body = paneBody("p_zine00");
    const probe = document.createElement("div");
    probe.innerHTML = "<a href='/x'>l</a><textarea></textarea><img alt='' />";
    body.appendChild(probe);
    for (const tag of ["a", "textarea", "img"]) {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      act(() => void probe.querySelector(tag)!.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
    }
    expect(screen.queryByRole("menu")).toBeNull();
    // the same body, on plain text, does open the pane menu
    const text = document.createElement("p");
    body.appendChild(text);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => void text.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    await screen.findByRole("menu", { name: "Pane" });
  });
});
