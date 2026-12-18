// The Files panel (the Workspace's right sidebar): the space's own root first, the owner's folders under it, disk or copy.
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteWorkspace } from "../src/api";
import { createQueryClient, spaceKey } from "../src/api/queryClient";
import { FilesPanelContext, type FilesPanelControl } from "../src/layout/filesPanel";
import { type MockServer } from "../src/mock";
import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { buildFolderItems, sourceLabel } from "../src/routes/folders/FolderTree";
import { FoldersPane } from "../src/routes/folders/FoldersSidebar";
import { OPEN_CAP, loadOpen, saveOpen, treeStorageKey } from "../src/routes/folders/treeState";
import { fileUrl } from "../src/routes/folders/urls";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { renderApp, startMockServer } from "./helpers";

const BOOK = WORKSPACE.polBook;
const ZINE = "00000004-0000-4000-8000-000000000202";
let server: MockServer;
let client: QueryClient;
beforeEach(() => {
  window.localStorage.clear();
  server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
  client = createQueryClient();
  client.setDefaultOptions({
    ...client.getDefaultOptions(),
    queries: { ...client.getDefaultOptions().queries, retry: false },
  });
});
afterEach(() => {
  server.dispose();
  setActiveSpaceId(null);
});

function mount(at = "/folders") {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route path="*" element={<FoldersPane />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** `mount`, with a files panel around it that holds a pending reveal. */
function mountWith(control: FilesPanelControl) {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <FilesPanelContext.Provider value={control}>
          <MemoryRouter initialEntries={["/"]}>
            <Routes>
              <Route path="*" element={<FoldersPane />} />
            </Routes>
          </MemoryRouter>
        </FilesPanelContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const tree = (name: string) => screen.findByRole("tree", { name });
const rowsOf = (t: HTMLElement) => within(t).getAllByRole("treeitem");
const row = (t: HTMLElement, name: RegExp | string) => within(t).getByRole("treeitem", { name });
const treeQueries = (id: string) =>
  client
    .getQueryCache()
    .findAll({ queryKey: spaceKey(SPACE.polvera, "workspaces", id) })
    .filter((q) => q.queryKey.includes("tree"));

describe("sidebar layout", () => {
  it("the space's own files come first, then the folders", async () => {
    mount();
    await tree("book");
    const names = screen.getAllByRole("tree").map((t) => t.getAttribute("aria-label"));
    expect(names).toEqual(["Polvo's own files", "book", "zine-notes"]);
  });

  it("without folders: the space's files, the sentence, an Add a folder button that opens the sheet", async () => {
    await deleteWorkspace(BOOK);
    await deleteWorkspace(ZINE);
    mount();
    expect(
      await screen.findByText(/A folder or code project an agent may work in/),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("tree").map((t) => t.getAttribute("aria-label"))).toEqual([
      "Polvo's own files",
    ]);
    expect(screen.queryByRole("button", { name: "Refresh folders" })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add a folder" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("with folders: the header + opens the same sheet, and Refresh is there", async () => {
    mount();
    await tree("book");
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Refresh folders" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add a folder" }));
    const dialog = within(await screen.findByRole("dialog"));
    // The one "Add a folder" sheet: "A folder I have" is the folder picker, not a typed path.
    await user.click(dialog.getByRole("radio", { name: "A folder I have" }));
    expect(dialog.getByText("These are the folders on the computer running polvo.")).toBeInTheDocument();
    const list = within(await dialog.findByRole("region", { name: "Folders in /home/you" }));
    expect(list.getAllByRole("button").map((b) => b.textContent)).toEqual(["Documents", "Pictures", "work"]);
    expect(dialog.queryByLabelText("Paste a path")).toBeNull();
  });
});

describe("Files is not a place any more", () => {
  it("wide screens: /folders lands on the Workspace with Files docked, no back arrow", async () => {
    const { router } = renderApp("/folders", { spaceId: SPACE.polvera });
    await screen.findByRole("tree", { name: /.*/ }, { timeout: 3000 });
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("complementary", { name: "Files" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Open navigation/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
  });

  it("the band says Files, and has Refresh and Add a folder", async () => {
    mount();
    await tree("book");
    expect(screen.getByRole("heading", { name: "Files" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Folders" })).toBeNull();
    // the sidebar variant has no close button; the drawer's has one
    expect(screen.queryByRole("button", { name: "Close files" })).toBeNull();
  });

  it("a deleted folder id lands on the Workspace with Files open and nothing revealed", async () => {
    const { router } = renderApp("/folders/00000000-0000-4000-8000-00000000dead", {
      spaceId: SPACE.polvera,
    });
    await screen.findByRole("tree", { name: "book" }, { timeout: 3000 });
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("complementary", { name: "Files" })).toBeVisible();
  });

  it("/folders/:id opens that folder in the sidebar and lands on /", async () => {
    const { router } = renderApp(`/folders/${BOOK}`, { spaceId: SPACE.polvera });
    expect(await screen.findByText("README.md", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });
});

describe("root rows", () => {
  it("a folder on disk says so with its branch and ahead/behind in words", async () => {
    mount();
    const book = await tree("book");
    await waitFor(() => expect(within(book).getByText("On disk · main")).toBeInTheDocument());
    expect(within(book).getByText("2 commits not pushed, 1 to pull")).toBeInTheDocument();
  });

  it("a folder polvo cannot open is dim, says why, and links to the folder settings", async () => {
    mount();
    const zine = await tree("zine-notes");
    const root = rowsOf(zine)[0]!;
    expect(root).toHaveAttribute("aria-disabled", "true");
    expect(root).toHaveTextContent("There is no folder at");
    expect(
      within(zine).getByRole("treeitem", { name: "Open folder settings" }),
    ).toBeInTheDocument();
  });

  it("a problem folder's reason wraps under its name, not in the one-line detail", async () => {
    mount();
    const zine = await tree("zine-notes");
    const root = rowsOf(zine)[0]!;
    expect(root.querySelector(".folders-tree__why")).toHaveTextContent("There is no folder at");
    expect(root.querySelector(".polvo-tree__detail")).toBeNull();
  });

  it("a clone is polvo's copy, with the reason in its title", async () => {
    setActiveSpaceId(SPACE.cobu);
    mount();
    const shop = await tree("shop-site");
    await waitFor(() => expect(within(shop).getByText("polvo's copy · main")).toBeInTheDocument());
    expect(shop.querySelector(".polvo-tree__label")?.getAttribute("title")).toContain(
      "This folder comes from a git address.",
    );
  });

  it("a folder still being copied says Copying… and does not open", async () => {
    setActiveSpaceId(SPACE.mavu);
    mount();
    const docs = await tree("mavu-docs");
    expect(within(docs).getByText("Copying…")).toBeInTheDocument();
    expect(rowsOf(docs)[0]).not.toHaveAttribute("aria-expanded");
  });
});

describe("files", () => {
  it("fetches children when a branch opens, not before", async () => {
    const user = userEvent.setup();
    mount();
    const book = await tree("book");
    await waitFor(() => expect(within(book).getByText("On disk · main")).toBeInTheDocument());
    expect(treeQueries(BOOK)).toHaveLength(0);
    await user.click(row(book, /^book/));
    await screen.findByText("README.md");
    expect(treeQueries(BOOK)).toHaveLength(1);
    expect(treeQueries(ZINE)).toHaveLength(0);
    // a folder below fetches only once opened
    await user.click(row(book, /^src/));
    await screen.findByText("index.ts");
    expect(treeQueries(BOOK)).toHaveLength(2);
  });

  it("marks files by git status in words and letters, strikes a deleted one, rolls changes up", async () => {
    const user = userEvent.setup();
    mount();
    const book = await tree("book");
    await user.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    expect(
      await within(book).findByRole("treeitem", {
        name: /README\.md\s*,\s*modified, not committed/,
      }),
    ).toBeInTheDocument();
    expect(row(book, /^src.*1 change inside/)).toBeInTheDocument();
    await user.click(row(book, /^docs/));
    const old = await within(book).findByRole("treeitem", {
      name: /old\.md\s*,\s*deleted, not committed/,
    });
    expect(old.querySelector(".folders-tree__name--deleted")).not.toBeNull();
    await user.click(row(book, /^notes/));
    expect(
      await within(book).findByRole("treeitem", { name: /merge\.md\s*,\s*has a merge conflict/ }),
    ).toBeInTheDocument();
    await user.click(row(book, /^src/));
    expect(
      await within(book).findByRole("treeitem", { name: /new\.ts\s*,\s*new, not tracked by git/ }),
    ).toBeInTheDocument();
    // a sensitive file is shown with a lock and is still a row to open
    expect(within(book).getByText(".env")).toBeInTheDocument();
  });

  it("activating a file opens its URL", async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <MemoryRouter initialEntries={["/folders"]}>
            <Routes>
              <Route
                path="*"
                element={
                  <>
                    <FoldersPane />
                    <Where onPath={(p) => seen.push(p)} />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    const book = await tree("book");
    await user.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await user.click(await within(book).findByRole("treeitem", { name: /package.json/ }));
    expect(seen.at(-1)).toBe(fileUrl(BOOK, "package.json"));
  });
});

describe("open state", () => {
  it("is kept per space in localStorage and read again on the next visit", async () => {
    const user = userEvent.setup();
    const first = mount();
    const book = await tree("book");
    await user.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await screen.findByText("README.md");
    expect(window.localStorage.getItem(treeStorageKey(SPACE.polvera))).toContain(BOOK);
    first.unmount();
    client.clear();
    mount();
    expect(await screen.findByText("README.md")).toBeInTheDocument();
  });

  it("bad JSON means nothing open, and at most 500 keys are kept", () => {
    window.localStorage.setItem(treeStorageKey("s"), "{nope");
    expect(loadOpen("s").size).toBe(0);
    saveOpen("s", new Set(Array.from({ length: OPEN_CAP + 20 }, (_, i) => `k${i}`)));
    expect(loadOpen("s").size).toBe(OPEN_CAP);
  });

  it("arriving at a file opens its folders, selects its row", async () => {
    mount(fileUrl(BOOK, "src/index.ts"));
    const book = await tree("book");
    const file = await within(book).findByRole("treeitem", { name: /index.ts/ });
    expect(file).toHaveAttribute("aria-selected", "true");
    expect(row(book, /^src/)).toHaveAttribute("aria-expanded", "true");
  });

  it("a folder another screen asked for (the open file's crumb) opens once, and the request is cleared", async () => {
    const cleared = vi.fn();
    const control: FilesPanelControl = {
      isOpen: true,
      id: "files",
      open: vi.fn(),
      openAndShow: vi.fn(),
      close: vi.fn(),
      toggle: vi.fn(),
      revealWorkspaceId: BOOK,
      clearReveal: cleared,
    };
    mountWith(control);
    expect(await screen.findByText("README.md", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("a folder that no longer exists opens nothing, and the request is still cleared", async () => {
    const cleared = vi.fn();
    mountWith({
      isOpen: true,
      id: "files",
      open: vi.fn(),
      openAndShow: vi.fn(),
      close: vi.fn(),
      toggle: vi.fn(),
      revealWorkspaceId: "00000000-0000-4000-8000-00000000dead",
      clearReveal: cleared,
    });
    await tree("book");
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("README.md")).toBeNull();
  });
});

describe("refresh and fallback", () => {
  it("Refresh folders reads the open listings again", async () => {
    const user = userEvent.setup();
    mount(fileUrl(BOOK, "README.md"));
    const book = await tree("book");
    await within(book).findByRole("treeitem", { name: /README.md/ });
    const before = treeQueries(BOOK)[0]!.state.dataUpdatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await user.click(screen.getByRole("button", { name: "Refresh folders" }));
    await waitFor(() => expect(treeQueries(BOOK)[0]!.state.dataUpdatedAt).toBeGreaterThan(before));
  });

  it("a disk read that finds the folder gone falls back to the copy", async () => {
    setActiveSpaceId(SPACE.cobu);
    // the cached source still says disk (a clone cannot be); the disk call answers 409 not_on_disk
    client.setQueryData(spaceKey(SPACE.cobu, "workspaces", WORKSPACE.cobuSite, "source"), {
      workspaceId: WORKSPACE.cobuSite,
      source: "disk",
      reason: null,
      git: null,
      checkedAt: new Date().toISOString(),
    });
    const user = userEvent.setup();
    mount();
    const shop = await tree("shop-site");
    await user.click(await within(shop).findByRole("treeitem", { name: /^shop-site/ }));
    await waitFor(() => expect(within(shop).getByText("polvo's copy · main")).toBeInTheDocument());
    expect(await within(shop).findByText("README.md")).toBeInTheDocument();
  });
});

describe("rows built from data", () => {
  const ws = {
    id: "w",
    name: "big",
    source: { kind: "path", path: "/x" },
    defaultBranch: "main",
    status: "ready",
    createdAt: "",
    updatedAt: "",
  } as const;
  it("a cut listing ends in a row that says how many are not shown", () => {
    const entries = Array.from({ length: 3 }, (_, i) => ({
      name: `f${i}`,
      path: `f${i}`,
      kind: "file" as const,
      sensitive: false,
      status: null,
      changesInside: 0,
    }));
    const items = buildFolderItems({
      ws: ws,
      open: new Set(["w"]),
      selected: null,
      source: undefined,
      lists: new Map([
        [
          "",
          {
            isPending: false,
            isError: false,
            data: { entries, total: 503, truncated: true },
          } as never,
        ],
      ]),
    });
    const last = items.at(-1)!;
    expect(last).toMatchObject({ label: "500 more not shown", disabled: true, kind: "leaf" });
  });

  it("a listing that failed is a row that says so and can be tried again, never a spinner", () => {
    const items = buildFolderItems({
      ws: ws,
      open: new Set(["w"]),
      selected: null,
      source: undefined,
      lists: new Map([["", { isPending: false, isError: true, data: undefined } as never]]),
    });
    expect(items.at(-1)).toMatchObject({
      id: "~retry:w",
      label: "Couldn't load. Try again",
      kind: "leaf",
    });
    expect(items.at(-1)?.disabled).toBeFalsy();
    expect(items.some((i) => i.label === "Loading…")).toBe(false);
  });

  it("labels", () => {
    expect(sourceLabel({ source: "copy", git: null }, "dev")).toBe("polvo's copy · dev");
    expect(sourceLabel({ source: "disk", git: null }, "dev")).toBe("On disk");
    expect(sourceLabel(undefined, "dev")).toBe("");
  });
});

function Where({ onPath }: { onPath: (p: string) => void }) {
  const loc = useLocationPath();
  onPath(loc);
  return null;
}
import { useLocation } from "react-router";
function useLocationPath() {
  return useLocation().pathname;
}
