// The doors that open things (multiplexing blueprint 2.12, step 11c): "+" with "Or browse your
// files" (#823), the empty pane's button for the same Files panel, and Open anything (Ctrl/Cmd+K)
// with its three Enter targets. A stale empty pane in another tab is never filled by any of them.
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { FILES_OPEN_KEY } from "../src/layout/filesPanel";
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

/** Where the desktop sidebar was left (`filesPanel.ts`): this device's choice. */
const sidebarClosed = () => localStorage.setItem(FILES_OPEN_KEY, "0");
const filesAside = () => screen.findByRole("complementary", { name: "Files" }, { timeout: 3000 });

describe('"+" : New chat with, then Or browse your files', () => {
  async function menuOn(path: string, opts: Parameters<typeof renderApp>[1] = polvera) {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    const app = renderApp(path, opts);
    await u.click(await plus());
    const menu = await screen.findByRole("menu", { name: "New chat with…" });
    return { u, menu, ...app };
  }

  it("lists the agents, then one way to browse files: no folder drill-down", async () => {
    const { menu } = await menuOn("/");
    expect(await within(menu).findByRole("menuitem", { name: /^Zine Editor/ })).toBeInTheDocument();
    const items = within(menu).getAllByRole("menuitem");
    expect(items.at(-1)).toHaveAccessibleName("Or browse your files");
    expect(within(menu).queryByText("Open a file")).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: /^book/ })).toBeNull();
  });

  it("is there with no git folder at all: the files panel always holds the space's own files", async () => {
    const { menu } = await menuOn("/", { spaceId: SPACE.cobu });
    expect(await within(menu).findByRole("menuitem", { name: "Or browse your files" })).toBeVisible();
  });

  it("opens the Files sidebar on desktop, and keeps it open on this device", async () => {
    sidebarClosed();
    const { u, menu } = await menuOn(`/chat/${ZINE}`);
    expect(screen.queryByRole("complementary", { name: "Files" })).toBeNull();
    await u.click(await within(menu).findByRole("menuitem", { name: "Or browse your files" }));
    expect(await filesAside()).toBeVisible();
    expect(localStorage.getItem(FILES_OPEN_KEY)).toBe("1");
  });

  it("from outside the Workspace, goes to it with Files open", async () => {
    sidebarClosed();
    const { u, menu, router } = await menuOn("/review");
    await u.click(await within(menu).findByRole("menuitem", { name: "Or browse your files" }));
    await waitFor(() => expect(path(router)).toBe("/"));
    expect(await filesAside()).toBeVisible();
  });

  it("opens the Files drawer on a tablet", async () => {
    const { u, menu, router } = await menuOn(`/chat/${ZINE}`, { ...polvera, viewport: "tablet" });
    await u.click(await within(menu).findByRole("menuitem", { name: "Or browse your files" }));
    const drawer = await screen.findByRole("dialog", { name: "Files" });
    expect(within(drawer).getByRole("heading", { name: "Files" })).toBeInTheDocument();
    expect(path(router)).toBe(`/chat/${ZINE}`);
  });
});

describe("the empty pane", () => {
  const EMPTY = emptyGroup(1, 5);
  const pickPackage = async (u: ReturnType<typeof user>) => {
    const side = await filesAside();
    const book = await within(side).findByRole("tree", { name: "book" });
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await u.click(await within(book).findByRole("treeitem", { name: /package\.json/ }));
  };

  it('"Or browse your files" opens Files and keeps the pane on stage, at the same address', async () => {
    const u = user();
    sidebarClosed();
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    const { router } = renderApp(tabsUrl(EMPTY.id), polvera);
    expect(await screen.findByRole("heading", { name: "Who do you need?" })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Or browse your files" }));
    expect(await filesAside()).toBeVisible();
    expect(path(router)).toBe(tabsUrl(EMPTY.id));
    // the same pane is still on stage
    expect(screen.getByRole("heading", { name: "Who do you need?" })).toBeInTheDocument();
  });

  it("a file picked in that sidebar fills the pane, not a new tab", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    const { router } = renderApp(tabsUrl(EMPTY.id), polvera);
    await pickPackage(u);
    await waitFor(() => expect(contents(0)).toEqual([PKG, OLD]));
    expect(layout().tabs).toHaveLength(1);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
  });

  it("a legacy /tabs/<id>/files bookmark opens Files and is replaced by /tabs/<id>", async () => {
    sidebarClosed();
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    const { router } = renderApp(`${tabsUrl(EMPTY.id)}/files`, polvera);
    expect(await filesAside()).toBeVisible();
    await waitFor(() => expect(path(router)).toBe(tabsUrl(EMPTY.id)));
    expect(await screen.findByRole("heading", { name: "Who do you need?" })).toBeInTheDocument();
  });

  it("a stale empty pane in another tab is not filled; the one on stage is", async () => {
    const u = user();
    const stale = emptyGroup(1, 1);
    const here = emptyGroup(2, 9);
    saveLayout(SPACE.polvera, layoutOf(stale, here));
    renderApp(tabsUrl(here.id), polvera);
    await pickPackage(u);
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

  it("a phone can browse too: the button opens the Files drawer, and a pick fills the pane", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(EMPTY));
    const { router } = renderApp(tabsUrl(EMPTY.id), { ...polvera, viewport: "phone" });
    await u.click(await screen.findByRole("button", { name: "Or browse your files" }, { timeout: 3000 }));
    const drawer = await screen.findByRole("dialog", { name: "Files" });
    const book = await within(drawer).findByRole("tree", { name: "book" });
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await u.click(await within(book).findByRole("treeitem", { name: /package\.json/ }));
    await waitFor(() => expect(contents(0)).toEqual([PKG, OLD]));
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Files" })).toBeNull());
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
