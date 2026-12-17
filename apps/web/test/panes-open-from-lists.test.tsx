// Opening a file or an agent into a new tab or a split from where it is listed (#631, multiplexing
// blueprint 2.12): a Folders file row's menu, a space file row's menu, an agent's row in the
// sidebar. Not on a phone, and not without a tab on stage.
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { leavesOf } from "../src/layout/panes/tree";
import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { T, type SpaceRow } from "../src/mock/types";
import { spaceFileUrl, spaceTabId } from "../src/routes/folders/spaceUrls";
import { fileTabId, fileUrl } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";
import { storedLayout } from "./tabs-storage";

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

  it("no menu without a tab on stage: a plain click already opens a tab", async () => {
    renderApp("/folders", polvera);
    const u = user();
    const book = await tree("book");
    await u.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await within(book).findByRole("treeitem", { name: /package\.json/ });
    expect(within(book).queryByRole("button", { name: /^More actions for/ })).toBeNull();
  });

  it("no menu on a phone: a phone does not split", async () => {
    const u = user();
    renderApp(fileUrl(BOOK, "README.md"), { ...polvera, viewport: "phone" });
    const menu = await screen.findAllByRole(
      "button",
      { name: /^Open navigation/ },
      { timeout: 3000 },
    );
    await u.click(menu[0]!);
    const book = await tree("book");
    await within(book).findByRole("treeitem", { name: /package\.json/ });
    expect(within(book).queryByRole("button", { name: /^More actions for/ })).toBeNull();
  });

  it("a tablet splits, so it has the menu", async () => {
    renderApp(fileUrl(BOOK, "README.md"), { ...polvera, viewport: "tablet" });
    const book = await tree("book");
    expect(await menuOf(book, "package.json")).toBeInTheDocument();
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
