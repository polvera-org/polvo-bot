// Opening a file or an agent into a new tab or a split from where it is listed (#631, multiplexing
// blueprint 2.12): a Folders file row's menu, a space file row's menu, an agent's row in the
// sidebar. Not on a phone, and not without a tab on stage.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { leavesOf } from "../src/layout/panes/tree";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { T, type SpaceRow } from "../src/mock/types";
import { spaceFileUrl, spaceTabId } from "../src/routes/folders/spaceUrls";
import { fileTabId, fileUrl } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { mountApp, renderApp, startMockServer } from "./helpers";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { layoutOf, leaf, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const BOOK = WORKSPACE.polBook;
const README = fileTabId(BOOK, "README.md");
const PKG = fileTabId(BOOK, "package.json");

const stage = () => document.getElementById("shell-stage")!;
const layout = () => storedLayout(SPACE.polvera);
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const contents = (i = 0) => leavesOf(layout().tabs[i]!.root).map((l) => l.c);
const tree = (name: string) => screen.findByRole("tree", { name });
const menuOf = async (t: HTMLElement, file: string) =>
  within(t).findByRole("button", { name: `More actions for ${file}` });

/** The README of book on stage, the book folder's tree beside it. */
async function onReadme() {
  const u = user();
  const app = renderApp(fileUrl(BOOK, "README.md"), polvera);
  const book = await tree("book");
  await within(book).findByRole("treeitem", { name: /package\.json/ });
  return { u, book, ...app };
}

describe("a file from the Folders tree", () => {
  it("Split right opens it beside the file on stage, in the highlighted viewer", async () => {
    const { u, book, router } = await onReadme();
    await u.click(await menuOf(book, "package.json"));
    await u.click(await screen.findByRole("menuitem", { name: "Split right" }));
    expect(layout().tabs).toHaveLength(1);
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "row" });
    expect(contents()).toEqual([README, PKG]);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
    const pane = stage().querySelector<HTMLElement>(`[data-leaf="${layout().tabs[0]!.focus}"]`)!;
    expect(pane).toHaveClass("pane--active");
    // the file screen's own viewer, its text highlighted (#465)
    await waitFor(() => expect(pane.querySelector(".polvo-code [class*='hljs-']")).not.toBeNull());
  });

  it("Split below splits the other way", async () => {
    const { u, book } = await onReadme();
    await u.click(await menuOf(book, "package.json"));
    await u.click(await screen.findByRole("menuitem", { name: "Split below" }));
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "col" });
    expect(contents()).toEqual([README, PKG]);
  });

  it("Open in new tab gives it a tab of its own, after the one on stage", async () => {
    const { u, book, router } = await onReadme();
    await u.click(await menuOf(book, "package.json"));
    await u.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));
    expect(layout().tabs.map((t) => leavesOf(t.root).map((l) => l.c))).toEqual([[README], [PKG]]);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
    expect(router.state.historyAction).toBe("PUSH");
  });

  it("a file already on stage is not opened twice", async () => {
    const { u, book } = await onReadme();
    await u.click(await menuOf(book, "README.md"));
    await u.click(await screen.findByRole("menuitem", { name: "Split right" }));
    expect(layout().tabs).toHaveLength(1);
    expect(contents()).toEqual([README]);
  });

  it("a folder row has no open menu", async () => {
    const { book } = await onReadme();
    expect(within(book).getByRole("treeitem", { name: /^src/ })).toBeInTheDocument();
    expect(within(book).queryByRole("button", { name: "More actions for src" })).toBeNull();
  });

  it("no menu without any tab: a plain click already opens a tab", async () => {
    renderApp("/", polvera);
    const u = user();
    const book = await tree("book");
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await within(book).findByRole("treeitem", { name: /package\.json/ });
    expect(within(book).queryByRole("button", { name: /^More actions for/ })).toBeNull();
  });

  it("on the Workspace home with no file open, a split goes beside the tab seen last, which comes on stage", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, leaf("rev", REVIEW), { at: 5 }), tabOf(2, leaf("zine", ZINE), { at: 9 })),
    );
    const { router } = renderApp("/", polvera);
    const book = await tree("book");
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await u.click(await menuOf(book, "package.json"));
    await u.click(await screen.findByRole("menuitem", { name: "Split right" }));
    expect(layout().tabs).toHaveLength(2);
    expect(contents(0)).toEqual([REVIEW]);
    expect(layout().tabs[1]!.root).toMatchObject({ t: "split", dir: "row" });
    expect(contents(1)).toEqual([ZINE, PKG]);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
    // a page was left for the stage: Back returns to the Workspace home
    expect(router.state.historyAction).toBe("PUSH");
    expect(await screen.findByPlaceholderText("Message Zine Editor")).toBeInTheDocument();
  });

  it("on the Workspace home with no file open, Open in new tab adds a tab", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    const { router } = renderApp("/", polvera);
    const book = await tree("book");
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await u.click(await menuOf(book, "package.json"));
    await u.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));
    expect(layout().tabs.map((t) => leavesOf(t.root).map((l) => l.c))).toEqual([[ZINE], [PKG]]);
    expect(path(router)).toBe(fileUrl(BOOK, "package.json"));
  });

  it("no menu on a phone: a phone does not split", async () => {
    const u = user();
    renderApp(fileUrl(BOOK, "README.md"), { ...polvera, viewport: "phone" });
    const files = await screen.findAllByRole("button", { name: "Files" }, { timeout: 3000 });
    await u.click(files[0]!);
    const book = await tree("book");
    await within(book).findByRole("treeitem", { name: /package\.json/ });
    expect(within(book).queryByRole("button", { name: /^More actions for/ })).toBeNull();
  });

  it("a tablet splits, so it has the menu; the pick closes the Files drawer", async () => {
    const u = user();
    renderApp(fileUrl(BOOK, "README.md"), { ...polvera, viewport: "tablet" });
    await u.click(await screen.findByRole("button", { name: "Files" }, { timeout: 3000 }));
    const book = await tree("book");
    await u.click(await menuOf(book, "package.json"));
    await u.click(await screen.findByRole("menuitem", { name: "Split right" }));
    expect(contents()).toEqual([README, PKG]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Files" })).toBeNull());
  });
});

describe("a space file from Polvo's own files", () => {
  it("opens beside the file on stage; the owner's Delete stays below a line", async () => {
    const u = user();
    const { router } = renderApp(spaceFileUrl("shared/notes/house-style.md"), polvera);
    const own = await tree("Polvo's own files");
    // a sibling of the file on stage, its folder opened on arrival
    await u.click(await within(own).findByRole("button", { name: "More actions for glossary.md" }));
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Open in new tab", "Split right", "Split below", "Delete file…"]);
    await u.click(within(menu).getByRole("menuitem", { name: "Split below" }));
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "col" });
    expect(contents()).toEqual([
      spaceTabId("shared/notes/house-style.md"),
      spaceTabId("shared/notes/glossary.md"),
    ]);
    expect(path(router)).toBe(spaceFileUrl("shared/notes/glossary.md"));
  });

  it("a member opens a file too, with no Delete; a folder has no menu", async () => {
    const u = user();
    const { server } = renderApp(spaceFileUrl("shared/notes/house-style.md"), polvera);
    server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role: "member" });
    const own = await tree("Polvo's own files");
    await u.click(await within(own).findByRole("button", { name: "More actions for glossary.md" }));
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Open in new tab", "Split right", "Split below"]);
    expect(within(own).getByRole("treeitem", { name: /^notes/ })).toBeInTheDocument();
    expect(within(own).queryByRole("button", { name: "More actions for notes" })).toBeNull();
  });
});

const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const roster = () => screen.findByRole("complementary", { name: "Agents" }, { timeout: 3000 });
/** The agent's row in the sidebar: the link its menu is asked on. */
const agentRow = async (name: RegExp) =>
  within(await roster()).findByRole("link", { name }, { timeout: 3000 });
/** A right click on `el`; whether the page took it from the browser. */
/**
 * On the Zine Editor's chat, with the Researcher listed as an agent with no main chat yet (the mock
 * makes every agent's main chat as it lists them, so the list answer leaves it out). `refuse`: the
 * main chat can't be made (409). `made` counts the asks to make it.
 */
function withoutResearchMain(refuse = false) {
  const server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
  const real = server.fetch;
  const asks = { made: 0 };
  server.fetch = async (url, init) => {
    const path = String(url).split("?")[0];
    if (path === `/api/agents/${AGENT.polResearch}/chat` && init?.method === "POST") {
      asks.made += 1;
      if (refuse) {
        const error = { code: "conflict", message: "Researcher is paused." };
        return new Response(JSON.stringify({ error }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
    }
    const res = await real(url, init);
    if (path !== "/api/threads" || (init?.method ?? "GET") !== "GET" || !res.ok) return res;
    const body = (await res.json()) as { items: { agentId: string | null; isDefault?: boolean }[] };
    const items = body.items.filter(
      (t) => !(t.agentId === AGENT.polResearch && t.isDefault !== false),
    );
    return new Response(JSON.stringify({ ...body, items }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { server, asks, ...mountApp(`/chat/${ZINE}`) };
}
const rightClick = (el: HTMLElement, at = { clientX: 40, clientY: 60 }) =>
  !fireEvent.contextMenu(el, at);

describe("an agent from the sidebar", () => {
  it("a right click offers the choices; Split right opens its main chat beside the chat on stage", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(rightClick(await agentRow(/^Researcher/))).toBe(true);
    const menu = await screen.findByRole("menu", { name: "Open Researcher" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Open in new tab", "Split right", "Split below"]);
    await u.click(within(menu).getByRole("menuitem", { name: "Split right" }));
    expect(layout().tabs).toHaveLength(1);
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "row" });
    expect(contents()).toEqual([ZINE, RESEARCH]);
    expect(path(router)).toBe(`/chat/${RESEARCH}`);
    expect(await screen.findByPlaceholderText("Message Researcher")).toBeInTheDocument();
  });

  it("its main chat open in another tab stays there and opens here too (#799)", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, leaf("zine", ZINE)),
        tabOf(2, row([leaf("res", RESEARCH), leaf("rev", REVIEW)])),
      ),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    rightClick(await agentRow(/^Researcher/));
    await u.click(await screen.findByRole("menuitem", { name: "Split below" }));
    expect(contents(0)).toEqual([ZINE, RESEARCH]);
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "col" });
    expect(contents(1)).toEqual([RESEARCH, REVIEW]);
  });

  it("an agent with no main chat yet gets one, opened as asked", async () => {
    const u = user();
    const { asks } = withoutResearchMain();
    await screen.findByPlaceholderText("Message Zine Editor");
    rightClick(await agentRow(/^Researcher/));
    await u.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));
    await waitFor(() => expect(layout().tabs).toHaveLength(2));
    // the server's answer to "get or make the main chat" is what opens
    expect(asks.made).toBe(1);
    expect(contents(1)).toEqual([RESEARCH]);
  });

  it("a main chat that can't be made is said in a toast, and nothing opens", async () => {
    const u = user();
    const { asks } = withoutResearchMain(true);
    await screen.findByPlaceholderText("Message Zine Editor");
    const before = JSON.stringify(layout());
    rightClick(await agentRow(/^Researcher/));
    await u.click(await screen.findByRole("menuitem", { name: "Split right" }));
    expect(await screen.findByText("Researcher is paused.")).toBeInTheDocument();
    expect(asks.made).toBe(1);
    expect(JSON.stringify(layout())).toBe(before);
    expect(screen.getAllByPlaceholderText(/^Message /)).toHaveLength(1);
  });

  it("the keyboard's menu opens it at the row", async () => {
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(rightClick(await agentRow(/^Researcher/), { clientX: 0, clientY: 0 })).toBe(true);
    expect(await screen.findByRole("menu", { name: "Open Researcher" })).toBeInTheDocument();
  });

  it("no tab on stage: the browser keeps its own menu", async () => {
    renderApp("/", polvera);
    expect(rightClick(await agentRow(/^Researcher/))).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("on a phone: the browser keeps its own menu", async () => {
    const u = user();
    renderApp(`/chat/${ZINE}`, { ...polvera, viewport: "phone" });
    const nav = await screen.findAllByRole(
      "button",
      { name: /^Open navigation/ },
      { timeout: 3000 },
    );
    await u.click(nav[0]!);
    const drawer = await screen.findByRole("dialog", { name: "Navigation" }, { timeout: 3000 });
    const researcher = await within(drawer).findByRole("link", { name: /^Researcher/ });
    expect(rightClick(researcher)).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
