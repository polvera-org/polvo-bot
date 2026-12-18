// The read-only file screen at /folders/:id/*: every kind of file, from disk and from the copy.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FILES_OPEN_KEY } from "../src/layout/filesPanel";
import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { FileViewer } from "../src/routes/folders/FileViewer";
import { renderApp } from "./helpers";
import { render } from "@testing-library/react";

const BOOK = WORKSPACE.polBook; // on disk
const SHOP = WORKSPACE.cobuSite; // polvo's copy

const open = (id: string, path: string, spaceId: string = SPACE.polvera) =>
  renderApp(`/folders/${id}/${path}`, { spaceId });

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
});

describe("file viewer, on disk", () => {
  it("renders markdown like chat, with a Source toggle", async () => {
    const user = userEvent.setup();
    open(BOOK, "docs/guide.md");
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeTruthy();
    // topHeading 2: a document's # is an h2, the screen keeps the one h1
    expect(screen.getByRole("heading", { name: "Guide" }).tagName).toBe("H2");
    await user.click(screen.getByRole("radio", { name: "Source" }));
    expect(screen.getByRole("region", { name: /source/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Guide" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Rendered" }));
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeTruthy();
  });

  it("shows code with line numbers in a named region", async () => {
    open(BOOK, "src/index.ts");
    const region = await screen.findByRole("region", { name: "index.ts" });
    expect(region.textContent).toContain("export const book");
    expect(region.textContent).toContain("1");
  });

  it("header: source, breadcrumb with the folder's name", async () => {
    open(BOOK, "src/index.ts");
    await screen.findByRole("region", { name: "index.ts" });
    expect(screen.getByText("On disk")).toBeTruthy();
    const crumbs = screen.getByRole("navigation", { name: "Path" });
    expect(crumbs.textContent).toContain("src");
    expect(crumbs.textContent).toContain("index.ts");
  });

  it("the folder crumb opens Files on that folder and keeps the file open (#823)", async () => {
    const user = userEvent.setup();
    localStorage.setItem(FILES_OPEN_KEY, "0");
    const { router } = open(BOOK, "src/index.ts");
    await screen.findByRole("region", { name: "index.ts" });
    expect(screen.queryByRole("complementary", { name: "Files" })).toBeNull();
    const crumb = within(screen.getByRole("navigation", { name: "Path" })).getByRole("button", {
      name: "book",
    });
    await user.click(crumb);
    const files = await screen.findByRole("complementary", { name: "Files" });
    // that folder is open in it, with the file's row selected, and the file is still on screen
    expect(await within(files).findByRole("tree", { name: "book" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/folders/${BOOK}/src/index.ts`);
    expect(screen.getByRole("region", { name: "index.ts" })).toBeInTheDocument();
    expect(localStorage.getItem(FILES_OPEN_KEY)).toBe("1");
  });

  it("on a tablet the folder crumb opens the Files drawer over the same file", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/folders/${BOOK}/src/index.ts`, {
      spaceId: SPACE.polvera,
      viewport: "tablet",
    });
    await screen.findByRole("region", { name: "index.ts" });
    await user.click(
      within(screen.getByRole("navigation", { name: "Path" })).getByRole("button", { name: "book" }),
    );
    expect(await screen.findByRole("dialog", { name: "Files" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/folders/${BOOK}/src/index.ts`);
  });

  it("an image is drawn with its size", async () => {
    open(BOOK, "assets/logo.png");
    const img = await screen.findByRole("img", { name: "logo.png" });
    expect(img.getAttribute("src")).toBeTruthy();
    expect(screen.getByText(/PNG · /)).toBeTruthy();
  });

  it("a secret file is not shown", async () => {
    open(BOOK, ".env");
    expect(await screen.findByText("This file may hold secrets, so polvo doesn't show it.")).toBeTruthy();
  });

  it("a missing file says so and closes its tab", async () => {
    open(BOOK, "gone.md");
    expect(await screen.findByText("This file isn't on main any more.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close tab" })).toBeTruthy();
  });

  it("a modified file shows the working copy and its mark in words", async () => {
    open(BOOK, "README.md");
    expect(await screen.findByRole("heading", { name: "Polvera book" })).toBeTruthy();
    expect(screen.getAllByText(/modified, not committed/).length).toBeGreaterThan(0);
  });

  it("a deleted file shows HEAD's version under a banner", async () => {
    open(BOOK, "docs/old.md");
    expect(await screen.findByText("Deleted on disk. This is the last committed version.")).toBeTruthy();
    expect(screen.getAllByText(/deleted, not committed/).length).toBeGreaterThan(0);
  });

  it("an untracked file is shown", async () => {
    open(BOOK, "src/new.ts");
    await screen.findByRole("region", { name: "new.ts" });
    expect(screen.getAllByText(/not tracked by git/).length).toBeGreaterThan(0);
  });

  it("a folder that is not here says so", async () => {
    open("00000000-0000-4000-8000-00000000dead", "x.md");
    expect(await screen.findByText("This folder isn't here any more.")).toBeTruthy();
  });

  it("Copy path and Refresh are in the bar", async () => {
    open(BOOK, "src/index.ts");
    await screen.findByRole("region", { name: "index.ts" });
    expect(screen.getByRole("button", { name: "Copy path" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });
});

describe("file viewer, up", () => {
  it("phone: Up from a file lands on the Workspace home", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/folders/${BOOK}/docs/guide.md`, {
      spaceId: SPACE.polvera,
      viewport: "phone",
    });
    await screen.findByRole("heading", { name: "Guide" });
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  it("wide: the sidebar is the root, so no Back", async () => {
    open(BOOK, "docs/guide.md");
    await screen.findByRole("heading", { name: "Guide" });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });
});

describe("file viewer, polvo's copy", () => {
  it("labels the copy with its branch, sha and reason", async () => {
    open(SHOP, "src/main.ts", SPACE.cobu);
    await screen.findByRole("region", { name: "main.ts" });
    expect(screen.getByText("polvo's copy")).toBeTruthy();
    expect(screen.getByText("main")).toBeTruthy();
    const meta = document.querySelector(".file-head__meta");
    expect(meta?.querySelector("code")?.textContent).toHaveLength(7);
    expect(meta?.children.length).toBeGreaterThanOrEqual(4); // source, branch, sha, reason
  });

  it("a folder with no disk copy says why it shows polvo's copy", async () => {
    open(SHOP, "README.md", SPACE.cobu);
    await waitFor(() => expect(screen.getByText("polvo's copy")).toBeTruthy());
    expect(await screen.findByText("This folder comes from a git address.")).toBeTruthy();
  });

  it("markdown from the copy renders", async () => {
    open(SHOP, "README.md", SPACE.cobu);
    await waitFor(() => expect(screen.getByRole("heading", { name: "shop-site" })).toBeTruthy());
  });
});

describe("FileViewer kinds", () => {
  const view = (content: Parameters<typeof FileViewer>[0]["content"], bytes: number, path = "a.bin") =>
    render(<FileViewer path={path} bytes={bytes} content={content} />);

  it("empty", () => {
    view({ kind: "text", text: "" }, 0, "empty.txt");
    expect(screen.getByText("This file is empty.")).toBeTruthy();
  });
  it("binary", () => {
    view({ kind: "binary" }, 16, "body.woff2");
    expect(screen.getByText("polvo can't show this file. It isn't text.")).toBeTruthy();
    expect(screen.getByText("16 B")).toBeTruthy();
  });
  it("too large", () => {
    view({ kind: "too_large", limit: 1_048_576 }, 3_000_000, "big.csv");
    expect(screen.getByText("This file is too large to show here (3.0 MB; the limit is 1.0 MB).")).toBeTruthy();
  });
  it("hidden", () => {
    view({ kind: "hidden" }, 24, ".env");
    expect(screen.getByText("This file may hold secrets, so polvo doesn't show it.")).toBeTruthy();
  });
  it("link and submodule", () => {
    view({ kind: "link" }, 0);
    expect(screen.getByText("This is a link to somewhere else. polvo doesn't follow links.")).toBeTruthy();
    cleanup();
    view({ kind: "submodule" }, 0);
    expect(screen.getByText("This is another repository inside this one.")).toBeTruthy();
  });
  it("text without a language is plain, numbered code", () => {
    view({ kind: "text", text: "one\ntwo\n" }, 8, "notes.txt");
    expect(screen.getByRole("region", { name: "notes.txt" }).textContent).toContain("one");
  });
});
