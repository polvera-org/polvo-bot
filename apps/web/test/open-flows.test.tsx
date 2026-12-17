// The doors that open things (multiplexing blueprint 2.12, step 11c): "+" with its file drill-down
// and split buttons, the empty pane's "Or browse your files" route, and Open anything (Ctrl/Cmd+K)
// with its three Enter targets. A stale empty pane in another tab is never filled by any of them.
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { tabsUrl } from "../src/layout/panes/address";
import { leavesOf } from "../src/layout/panes/tree";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId, fileUrl } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";
import { layoutOf, leaf, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const BOOK = WORKSPACE.polBook;
const PKG = fileTabId(BOOK, "package.json");
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);

const OLD = threadOf(AGENT.polReview);
/** A group whose active pane is empty (a plain tab with no content is not kept). */
const emptyGroup = (n: number, at: number) =>
  tabOf(n, row([leaf(`blank${n}`, null), leaf(`old${n}`, OLD)]), { at, focus: `blank${n}` });
const layout = () => storedLayout(SPACE.polvera);
const contents = (i: number) => leavesOf(layout().tabs[i]!.root).map((l) => l.c);
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const plus = () => screen.findByRole("button", { name: "New chat" }, { timeout: 3000 });

/** On the Zine Editor's chat, "+" open on the book folder's root. */
async function plusAtBook(viewport?: "tablet") {
  const u = user();
  saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
  const app = renderApp(`/chat/${ZINE}`, { ...polvera, viewport });
  await u.click(await plus());
  const menu = await screen.findByRole("menu", { name: "New chat with…" });
  await u.click(await within(menu).findByRole("menuitem", { name: /^book/ }));
  await within(menu).findByRole("menuitem", { name: /^package\.json$/ });
  return { u, menu, ...app };
}

describe('"+" : New chat with, then Open a file', () => {
  it("lists the agents, then the folders under Open a file", async () => {
    const u = user();
    renderApp("/", polvera);
    await u.click(await plus());
    const menu = await screen.findByRole("menu", { name: "New chat with…" });
    expect(await within(menu).findByRole("menuitem", { name: /^Zine Editor/ })).toBeInTheDocument();
    expect(within(menu).getByText("Open a file")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /^book/ })).toBeInTheDocument();
  });

  it("drills a folder one level at a time, with a back arrow", async () => {
    const { u, menu } = await plusAtBook();
    // one level down: the agents are gone, the back arrow names the folder
    expect(within(menu).queryByRole("menuitem", { name: /^Zine Editor/ })).toBeNull();
    await u.click(within(menu).getByRole("menuitem", { name: /^src/ }));
    expect(await within(menu).findByRole("menuitem", { name: "src" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: /package\.json/ })).toBeNull();
    await u.click(within(menu).getByRole("menuitem", { name: "src" }));
    expect(await within(menu).findByRole("menuitem", { name: /^package\.json$/ })).toBeVisible();
    await u.click(within(menu).getByRole("menuitem", { name: "book" }));
    expect(await within(menu).findByRole("menuitem", { name: /^Zine Editor/ })).toBeVisible();
  });

  it("a click on a file opens it in a new tab, at the end", async () => {
    const { u, menu, router } = await plusAtBook();
    await u.click(within(menu).getByRole("menuitem", { name: /^package\.json$/ }));
    expect(layout().tabs.map((t) => leavesOf(t.root).map((l) => l.c))).toEqual([[ZINE], [PKG]]);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
  });

  it("Split right puts it beside the pane on stage", async () => {
    const { u, menu, router } = await plusAtBook();
    await u.click(within(menu).getByRole("menuitem", { name: "Split right: package.json" }));
    expect(layout().tabs).toHaveLength(1);
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "row" });
    expect(contents(0)).toEqual([ZINE, PKG]);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
  });

  it("Split below puts it under the pane on stage", async () => {
    const { u, menu } = await plusAtBook();
    await u.click(within(menu).getByRole("menuitem", { name: "Split below: package.json" }));
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "col" });
    expect(contents(0)).toEqual([ZINE, PKG]);
  });

  it("a stale empty pane in another tab is not filled by any of the three", async () => {
    const u = user();
    const stale = emptyGroup(1, 1);
    saveLayout(SPACE.polvera, layoutOf(stale, tabOf(2, leaf("zine", ZINE), { at: 9 })));
    renderApp(`/chat/${ZINE}`, polvera);
    const open = async (name: string) => {
      await u.click(await plus());
      const menu = await screen.findByRole("menu", { name: "New chat with…" });
      await u.click(await within(menu).findByRole("menuitem", { name: /^book/ }));
      await u.click(await within(menu).findByRole("menuitem", { name }));
    };
    await open("Split right: package.json");
    expect(contents(0)).toEqual([null, OLD]);
    expect(contents(1)).toEqual([ZINE, PKG]);
    await open("Split below: README.md");
    expect(contents(0)).toEqual([null, OLD]);
    await u.click(await plus());
    const menu = await screen.findByRole("menu", { name: "New chat with…" });
    await u.click(await within(menu).findByRole("menuitem", { name: /^book/ }));
    await u.click(await within(menu).findByRole("menuitem", { name: "docs" }));
    await u.click(await within(menu).findByRole("menuitem", { name: /^guide\.md$/ }));
    expect(contents(0)).toEqual([null, OLD]);
    expect(layout().tabs).toHaveLength(3);
  });

  it("the split buttons are there but off when the tab on stage has 8 panes", async () => {
    const u = user();
    const kids = Array.from({ length: 8 }, (_, i) => leaf(`p${i}`, i === 0 ? ZINE : null));
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, row(kids))));
    renderApp(`/chat/${ZINE}`, polvera);
    await u.click(await plus());
    const menu = await screen.findByRole("menu", { name: "New chat with…" });
    await u.click(await within(menu).findByRole("menuitem", { name: /^book/ }));
    expect(
      await within(menu).findByRole("menuitem", { name: "Split right: package.json" }),
    ).toBeDisabled();
    expect(
      within(menu).getByRole("menuitem", { name: "Split below: package.json" }),
    ).toBeDisabled();
    expect(within(menu).getByRole("menuitem", { name: /^package\.json$/ })).toBeEnabled();
  });
});

describe("the empty pane", () => {
  const EMPTY = emptyGroup(1, 5);

  it('"Or browse your files" goes to /tabs/<id>/files: the pane, with the Folders sidebar', async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    const { router } = renderApp(tabsUrl(EMPTY.id), polvera);
    expect(await screen.findByRole("heading", { name: "Who do you need?" })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Or browse your files" }));
    expect(path(router)).toBe(`/tabs/${EMPTY.id}/files`);
    expect(await screen.findByRole("complementary", { name: "Folders" })).toBeInTheDocument();
    // the same pane is still on stage
    expect(screen.getByRole("heading", { name: "Who do you need?" })).toBeInTheDocument();
  });

  it("a file picked in that sidebar fills the pane, not a new tab", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    const { router } = renderApp(tabsUrl(EMPTY.id, true), polvera);
    const side = await screen.findByRole("complementary", { name: "Folders" }, { timeout: 3000 });
    const book = await within(side).findByRole("tree", { name: "book" });
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await u.click(await within(book).findByRole("treeitem", { name: /package\.json/ }));
    await waitFor(() => expect(contents(0)).toEqual([PKG, OLD]));
    expect(layout().tabs).toHaveLength(1);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
  });

  it("a stale empty pane in another tab is not filled; the one on stage is", async () => {
    const u = user();
    const stale = emptyGroup(1, 1);
    const here = emptyGroup(2, 9);
    saveLayout(SPACE.polvera, layoutOf(stale, here));
    renderApp(tabsUrl(here.id, true), polvera);
    const side = await screen.findByRole("complementary", { name: "Folders" }, { timeout: 3000 });
    const book = await within(side).findByRole("tree", { name: "book" });
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await u.click(await within(book).findByRole("treeitem", { name: /package\.json/ }));
    await waitFor(() => expect(contents(1)).toEqual([PKG, OLD]));
    expect(contents(0)).toEqual([null, OLD]);
  });

  it("the grid's face opens the agent's chats in this pane, as before", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    renderApp(tabsUrl(EMPTY.id), polvera);
    const empty = await screen.findByRole(
      "region",
      { name: "Who do you need?" },
      { timeout: 3000 },
    );
    await u.click(await within(empty).findByRole("button", { name: /^Zine Editor/ }));
    expect(await screen.findByRole("button", { name: "Back to the team" })).toBeInTheDocument();
  });

  it("a phone has no way to browse: no Folders sidebar beside a pane", async () => {
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    renderApp(tabsUrl(EMPTY.id), { ...polvera, viewport: "phone" });
    expect(
      await screen.findByRole("heading", { name: "Who do you need?" }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Or browse your files" })).toBeNull();
  });
});

describe("Open anything: Ctrl/Cmd+K", () => {
  async function sheetOn(viewport?: "phone") {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    const app = renderApp(`/chat/${ZINE}`, { ...polvera, viewport });
    await screen.findAllByRole(
      "button",
      { name: /^Open navigation|^New chat$/ },
      { timeout: 3000 },
    );
    await u.keyboard("{Control>}k{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    await u.type(within(sheet).getByRole("textbox"), "researcher");
    await within(sheet).findByRole("link", { name: /^Researcher/ });
    return { u, sheet, ...app };
  }

  it("Enter opens the chat in a new tab", async () => {
    const { u, router } = await sheetOn();
    await u.keyboard("{Enter}");
    expect(layout().tabs.map((t) => leavesOf(t.root).map((l) => l.c))).toEqual([
      [ZINE],
      [RESEARCH],
    ]);
    expect(path(router)).toBe(`/chat/${RESEARCH}`);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Jump to" })).toBeNull());
  });

  it("Ctrl+Enter splits right", async () => {
    const { u } = await sheetOn();
    await u.keyboard("{Control>}{Enter}{/Control}");
    expect(layout().tabs).toHaveLength(1);
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "row" });
    expect(contents(0)).toEqual([ZINE, RESEARCH]);
  });

  it("Cmd+Enter splits right too", async () => {
    const { u } = await sheetOn();
    await u.keyboard("{Meta>}{Enter}{/Meta}");
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "row" });
  });

  it("Shift+Enter splits below", async () => {
    const { u } = await sheetOn();
    await u.keyboard("{Shift>}{Enter}{/Shift}");
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "col" });
    expect(contents(0)).toEqual([ZINE, RESEARCH]);
  });

  it("the same keys work on a row reached with the arrows", async () => {
    const { u, sheet } = await sheetOn();
    await u.keyboard("{ArrowDown}");
    expect(within(sheet).getAllByRole("link")[0]).toHaveFocus();
    await u.keyboard("{Shift>}{Enter}{/Shift}");
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "col" });
  });

  it("a chat already open shows 'open'", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByRole("button", { name: "New chat" }, { timeout: 3000 });
    await u.keyboard("{Control>}k{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    const row = await within(sheet).findByRole("link", { name: /^Zine Editor/ });
    expect(row).toHaveTextContent("open");
    expect(within(sheet).getByRole("link", { name: /^Researcher/ })).not.toHaveTextContent("open");
  });

  it("a stale empty pane in another tab is not filled by Enter", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(emptyGroup(1, 1), tabOf(2, leaf("zine", ZINE), { at: 9 })));
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByRole("button", { name: "New chat" }, { timeout: 3000 });
    await u.keyboard("{Control>}k{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    await u.type(within(sheet).getByRole("textbox"), "researcher");
    await within(sheet).findByRole("link", { name: /^Researcher/ });
    await u.keyboard("{Enter}");
    expect(contents(0)).toEqual([null, OLD]);
    expect(contents(2)).toEqual([RESEARCH]);
  });

  it("a page (not a chat) still goes there, whatever keys are held", async () => {
    const u = user();
    const { router } = renderApp("/", polvera);
    await screen.findByRole("button", { name: "New chat" }, { timeout: 3000 });
    await u.keyboard("{Control>}k{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    await u.type(within(sheet).getByRole("textbox"), "spend");
    await u.keyboard("{Shift>}{Enter}{/Shift}");
    expect(path(router)).toBe("/settings/budgets");
  });

  it("the bar's search button opens it", async () => {
    const u = user();
    renderApp("/", polvera);
    await u.click(await screen.findByRole("button", { name: "Open anything" }, { timeout: 3000 }));
    expect(await screen.findByRole("dialog", { name: "Jump to" })).toBeInTheDocument();
  });

  it("says what the three Enters do", async () => {
    const { sheet } = await sheetOn();
    expect(sheet).toHaveTextContent("new tab");
    expect(sheet).toHaveTextContent("split right");
    expect(sheet).toHaveTextContent("split below");
  });

  it("on a phone every Enter opens a plain tab, and no split is offered", async () => {
    const { u, sheet } = await sheetOn("phone");
    expect(sheet).not.toHaveTextContent("split");
    await u.keyboard("{Control>}{Enter}{/Control}");
    expect(layout().tabs.map((t) => leavesOf(t.root).map((l) => l.c))).toEqual([
      [ZINE],
      [RESEARCH],
    ]);
  });
});
