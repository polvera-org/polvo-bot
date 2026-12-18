// The Workspace's frame with Files (#823): the right sidebar on desktop (docked in the Workspace
// only, open until closed, resizable beside the agents), the right drawer on phone and tablet,
// and the Workspace's names (the strip, the jump sheet).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FILES_OPEN_KEY } from "../src/layout/filesPanel";
import { AREA_NAMES, PLACES, placeOf } from "../src/layout/places";
import { FILES_WIDTH_KEY, SIDEBAR_WIDTH_KEY } from "../src/layout/sidebarWidth";
import { resetNavLedger } from "../src/lib/navLedger";
import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileUrl } from "../src/routes/folders/urls";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera, resume: false };
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const frame = () => document.querySelector<HTMLElement>(".shell")!;
const aside = () => document.querySelector<HTMLElement>(".shell__files");
const filesAside = () => screen.findByRole("complementary", { name: "Files" }, { timeout: 3000 });
const toggle = () => screen.findByRole("button", { name: "Files" }, { timeout: 3000 });

const jsdomWidth = window.innerWidth;
beforeEach(resetNavLedger);
afterEach(() => {
  vi.unstubAllGlobals();
  window.innerWidth = jsdomWidth;
});

describe("the Workspace's names", () => {
  it("is the strip's place for /, chats, files and empty panes; Folders is not a place", () => {
    expect(PLACES.map((p) => p.label)).toEqual([
      "Home",
      "Workspace",
      "Review",
      "Automations",
      "GitHub",
      "Settings",
    ]);
    expect(AREA_NAMES.home).toBe("Workspace");
    for (const p of [
      "/",
      "/chat/abc",
      "/folders",
      "/folders/x/src/a.ts",
      "/folders/space/shared/INDEX.md",
      "/tabs/t1",
      "/tabs/t1/files",
    ])
      expect(placeOf(p)).toBe("chats");
  });

  it("the jump sheet still finds the Workspace by its old name, chats", async () => {
    const user = userEvent.setup();
    renderApp("/review", polvera);
    await screen.findByRole("heading", { level: 1, name: "Review" }, { timeout: 3000 });
    await user.keyboard("{Control>}k{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    await user.type(within(sheet).getByRole("textbox"), "chats");
    expect(await within(sheet).findByRole("link", { name: /^Workspace/ })).toHaveAttribute(
      "href",
      "/",
    );
  });

  it("the strip has no Folders icon, and Workspace is lit on a file", async () => {
    renderApp(fileUrl(WORKSPACE.polBook, "README.md"), polvera);
    const nav = within(await screen.findByRole("navigation", { name: "Main" }, { timeout: 3000 }));
    expect(nav.queryByRole("link", { name: /Folders/ })).toBeNull();
    const current = nav.getAllByRole("link").filter((l) => l.getAttribute("aria-current"));
    expect(current.map((l) => l.getAttribute("data-place"))).toEqual(["chats"]);
    // the agents stay beside the open file
    expect(screen.getByRole("complementary", { name: "Agents" })).toBeInTheDocument();
  });
});

describe("the right sidebar on desktop", () => {
  it("is docked in the Workspace from the start: four columns, headed Files, with its handle", async () => {
    renderApp("/", polvera);
    const files = await filesAside();
    expect(frame()).toHaveClass("shell--files");
    expect(within(files).getByRole("heading", { name: "Files" })).toBeInTheDocument();
    expect(within(files).getByRole("separator", { name: "Resize the files sidebar" })).toBeVisible();
    // the agents' sidebar has its own handle
    expect(screen.getByRole("separator", { name: "Resize the sidebar" })).toBeInTheDocument();
    expect(await within(files).findByRole("tree", { name: "book" })).toBeInTheDocument();
  });

  it("stays mounted but hidden off the Workspace, with no fourth column", async () => {
    renderApp("/review", polvera);
    await screen.findByRole("heading", { level: 1, name: "Review" }, { timeout: 3000 });
    expect(frame()).not.toHaveClass("shell--files");
    expect(aside()).not.toBeNull();
    expect(aside()).toHaveAttribute("hidden");
    expect(screen.queryByRole("complementary", { name: "Files" })).toBeNull();
    expect(screen.getByRole("button", { name: "Files" })).toHaveAttribute("aria-pressed", "false");
  });

  it("is not there on Settings, which keeps its own sidebar", async () => {
    renderApp("/settings/general", polvera);
    await screen.findByRole("heading", { level: 1, name: "General" }, { timeout: 3000 });
    expect(frame()).not.toHaveClass("shell--files");
    expect(screen.queryByRole("complementary", { name: "Files" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Settings" })).toBeInTheDocument();
  });

  it("the top bar toggles it, and the choice is kept on this device", async () => {
    const user = userEvent.setup();
    const first = renderApp("/", polvera);
    await filesAside();
    expect(await toggle()).toHaveAttribute("aria-pressed", "true");
    await user.click(await toggle());
    await waitFor(() => expect(aside()).toBeNull());
    expect(frame()).not.toHaveClass("shell--files");
    expect(localStorage.getItem(FILES_OPEN_KEY)).toBe("0");
    expect(await toggle()).toHaveAttribute("aria-pressed", "false");
    first.unmount();
    // a reload keeps it closed
    renderApp("/", polvera);
    await screen.findByRole("heading", { level: 1 }, { timeout: 3000 });
    expect(aside()).toBeNull();
    await user.click(await toggle());
    expect(await filesAside()).toBeVisible();
    expect(localStorage.getItem(FILES_OPEN_KEY)).toBe("1");
  });

  it("from another place, the top bar's Files button lands in the Workspace with Files open", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/review", polvera);
    await screen.findByRole("heading", { level: 1, name: "Review" }, { timeout: 3000 });
    await user.click(await toggle());
    await waitFor(() => expect(path(router)).toBe("/"));
    expect(await filesAside()).toBeVisible();
    expect(frame()).toHaveClass("shell--files");
  });

  it("an open file's row is highlighted in it, and the agents stay on the left", async () => {
    renderApp(fileUrl(WORKSPACE.polBook, "src/index.ts"), polvera);
    const files = await filesAside();
    const book = await within(files).findByRole("tree", { name: "book" });
    expect(await within(book).findByRole("treeitem", { name: /index\.ts/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("complementary", { name: "Agents" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });
});

describe("resizing both sidebars", () => {
  it("the files handle: ArrowLeft widens, ArrowRight narrows, and the width is kept", async () => {
    const user = userEvent.setup();
    window.innerWidth = 1440;
    renderApp("/", polvera);
    const handle = await screen.findByRole("separator", { name: "Resize the files sidebar" });
    expect(handle).toHaveAttribute("aria-valuenow", "280");
    handle.focus();
    await user.keyboard("{ArrowLeft}");
    expect(handle).toHaveAttribute("aria-valuenow", "296");
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBe("296");
    expect(frame().style.getPropertyValue("--shell-files-w")).toBe("296px");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(handle).toHaveAttribute("aria-valuenow", "264");
    await user.keyboard("{Enter}");
    expect(handle).toHaveAttribute("aria-valuenow", "280");
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBeNull();
  });

  it("dragging the files handle's left edge: the pointer's distance from the right edge is the width", async () => {
    window.innerWidth = 1440;
    // jsdom has no PointerEvent: without one a fired pointer event carries no button and no x.
    if (typeof window.PointerEvent !== "function")
      vi.stubGlobal(
        "PointerEvent",
        class extends MouseEvent {
          pointerId: number;
          constructor(type: string, init: PointerEventInit = {}) {
            super(type, init);
            this.pointerId = init.pointerId ?? 0;
          }
        },
      );
    renderApp("/", polvera);
    const handle = await screen.findByRole("separator", { name: "Resize the files sidebar" });
    // jsdom lays nothing out: so the aside's right edge is given here (x = 1000)
    const box = aside()!;
    box.getBoundingClientRect = () => ({ right: 1000, left: 720, width: 280 }) as DOMRect;
    fireEvent.pointerDown(handle, { clientX: 720, pointerId: 1, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 640, pointerId: 1 });
    expect(handle).toHaveAttribute("aria-valuenow", "360");
    fireEvent.pointerMove(handle, { clientX: 100, pointerId: 1 });
    expect(handle).toHaveAttribute("aria-valuenow", "480");
    fireEvent.pointerUp(handle, { clientX: 100, pointerId: 1 });
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBe("480");
  });

  it("with both stored wide in a narrow window the files give way first and the stage keeps 360px", async () => {
    window.innerWidth = 1100;
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "480");
    localStorage.setItem(FILES_WIDTH_KEY, "480");
    renderApp("/", polvera);
    const files = await screen.findByRole("separator", { name: "Resize the files sidebar" });
    const agents = screen.getByRole("separator", { name: "Resize the sidebar" });
    const left = Number(agents.getAttribute("aria-valuenow"));
    const right = Number(files.getAttribute("aria-valuenow"));
    expect(right).toBe(244);
    expect(left).toBe(440);
    expect(56 + left + right + 360).toBeLessThanOrEqual(1100);
    // the frame says so itself, so the CSS default never overrides the clamp
    expect(frame().style.getPropertyValue("--shell-files-w")).toBe("244px");
    expect(frame().style.getPropertyValue("--shell-side-w")).toBe("440px");
    // nothing was written back
    expect(localStorage.getItem(FILES_WIDTH_KEY)).toBe("480");
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("480");
  });

  it("a wider window gives the stored widths back", async () => {
    window.innerWidth = 1100;
    localStorage.setItem(FILES_WIDTH_KEY, "400");
    renderApp("/", polvera);
    const files = await screen.findByRole("separator", { name: "Resize the files sidebar" });
    const narrow = Number(files.getAttribute("aria-valuenow"));
    expect(narrow).toBeLessThan(400);
    act(() => {
      window.innerWidth = 1600;
      window.dispatchEvent(new Event("resize"));
    });
    await waitFor(() => expect(files).toHaveAttribute("aria-valuenow", "400"));
  });

  it("off the Workspace the agents sidebar takes the single-sidebar limits again", async () => {
    window.innerWidth = 1100;
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "480");
    renderApp("/review", polvera);
    const agents = await screen.findByRole("separator", { name: "Resize the sidebar" });
    expect(agents).toHaveAttribute("aria-valuenow", "440");
  });
});

describe("the files drawer on phone and tablet", () => {
  const phone = { ...polvera, viewport: "phone" as const };
  const tablet = { ...polvera, viewport: "tablet" as const };
  const drawer = () => screen.queryByRole("dialog", { name: "Files" });
  const touch = (type: string, x: number, y: number, target: Element | Document = document) => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, "touches", {
      value: type === "touchend" ? [] : [{ clientX: x, clientY: y }],
    });
    act(() => void target.dispatchEvent(event));
  };

  it("phone: the Files button in the list's band opens it; Close and Escape close it", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", phone);
    const open = (await screen.findAllByRole("button", { name: "Files" }, { timeout: 3000 }))[0]!;
    await user.click(open);
    const files = await screen.findByRole("dialog", { name: "Files" });
    expect(within(files).getByRole("heading", { name: "Files" })).toBeInTheDocument();
    expect(path(router)).toBe("/");
    await user.click(within(files).getByRole("button", { name: "Close files" }));
    await waitFor(() => expect(drawer()).toBeNull());
    expect(path(router)).toBe("/");
    await user.click(open);
    await screen.findByRole("dialog", { name: "Files" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(drawer()).toBeNull());
    expect(open).toHaveFocus();
  });

  it("phone: it is a history entry, so back closes it and stays on the page", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", phone);
    await user.click((await screen.findAllByRole("button", { name: "Files" }))[0]!);
    await screen.findByRole("dialog", { name: "Files" });
    await act(() => router.navigate(-1));
    await waitFor(() => expect(drawer()).toBeNull());
    expect(path(router)).toBe("/");
  });

  it("phone: opening a file closes the drawer and shows the file; back goes to the page", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", phone);
    await user.click((await screen.findAllByRole("button", { name: "Files" }))[0]!);
    const files = await screen.findByRole("dialog", { name: "Files" });
    const book = await within(files).findByRole("tree", { name: "book" });
    await user.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await user.click(await within(book).findByRole("treeitem", { name: /package\.json/ }));
    await waitFor(() => expect(path(router)).toBe(fileUrl(WORKSPACE.polBook, "package.json")));
    await waitFor(() => expect(drawer()).toBeNull());
    await act(() => router.navigate(-1));
    await waitFor(() => expect(path(router)).toBe("/"));
    expect(drawer()).toBeNull();
  });

  it("phone: a folder opening in the tree keeps the drawer open", async () => {
    const user = userEvent.setup();
    renderApp("/", phone);
    await user.click((await screen.findAllByRole("button", { name: "Files" }))[0]!);
    const files = await screen.findByRole("dialog", { name: "Files" });
    const book = await within(files).findByRole("tree", { name: "book" });
    await user.click(await within(book).findByRole("treeitem", { name: /^book/ }));
    await within(book).findByRole("treeitem", { name: /package\.json/ });
    expect(drawer()).not.toBeNull();
  });

  it("phone: a file on screen has the button in its header, and the header Files opens the drawer", async () => {
    const user = userEvent.setup();
    renderApp(fileUrl(WORKSPACE.polBook, "README.md"), phone);
    const header = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".phone-header");
      if (!el) throw new Error("no header yet");
      return el;
    });
    await user.click(within(header).getByRole("button", { name: "Files" }));
    expect(await screen.findByRole("dialog", { name: "Files" })).toBeInTheDocument();
  });

  it("phone: a swipe left from the right edge opens it, but not from the very edge or mid-screen", async () => {
    window.innerWidth = 390;
    renderApp("/", phone);
    await screen.findAllByRole("button", { name: "Files" }, { timeout: 3000 });
    // the very edge is the browser's own
    touch("touchstart", 387, 300);
    touch("touchmove", 280, 302);
    touch("touchend", 280, 302);
    expect(drawer()).toBeNull();
    // mid-screen
    touch("touchstart", 200, 300);
    touch("touchmove", 90, 302);
    touch("touchend", 90, 302);
    expect(drawer()).toBeNull();
    // a vertical drag from the zone is a scroll
    touch("touchstart", 366, 300);
    touch("touchmove", 360, 420);
    touch("touchmove", 280, 425);
    touch("touchend", 280, 425);
    expect(drawer()).toBeNull();
    touch("touchstart", 366, 300);
    touch("touchmove", 330, 303);
    touch("touchmove", 290, 304);
    await waitFor(() => expect(drawer()).not.toBeNull());
  });

  it("phone: a swipe that starts on the pair strip, a pane header or the tabs is theirs, not ours", async () => {
    window.innerWidth = 390;
    renderApp("/", phone);
    await screen.findAllByRole("button", { name: "Files" }, { timeout: 3000 });
    for (const cls of ["phone-pairs", "pane__head", "phone-header__tabs"]) {
      const el = document.createElement("div");
      el.className = cls;
      document.body.append(el);
      touch("touchstart", 366, 300, el);
      touch("touchmove", 330, 303, el);
      touch("touchmove", 290, 304, el);
      touch("touchend", 290, 304, el);
      expect(drawer()).toBeNull();
      el.remove();
    }
  });

  it("phone: the navigation drawer is places and agents only; Folders is not in it", async () => {
    const user = userEvent.setup();
    renderApp("/", phone);
    await user.click((await screen.findAllByRole("button", { name: /^Open navigation/ }))[0]!);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).queryByRole("link", { name: /Folders/ })).toBeNull();
    expect(within(nav).getByRole("link", { name: /^Workspace/ })).toBeInTheDocument();
  });

  it("tablet: the top bar's Files opens it over the page as an overlay, not a third column", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/folders/${WORKSPACE.polBook}/README.md`, tablet);
    await user.click(await toggle());
    const files = await screen.findByRole("dialog", { name: "Files" });
    expect(frame()).not.toHaveClass("shell--files");
    expect(aside()).toBeNull();
    expect(path(router)).toBe(`/folders/${WORKSPACE.polBook}/README.md`);
    await user.click(within(files).getByRole("button", { name: "Close files" }));
    await waitFor(() => expect(drawer()).toBeNull());
  });

  it("tablet: leaving the desktop width does not clobber the sidebar's saved state", async () => {
    localStorage.setItem(FILES_OPEN_KEY, "1");
    renderApp("/", tablet);
    await screen.findByRole("heading", { level: 1 }, { timeout: 3000 });
    expect(aside()).toBeNull();
    expect(localStorage.getItem(FILES_OPEN_KEY)).toBe("1");
  });

  it("phone: /folders lands on the Workspace with the drawer open, and Close stays on the page", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/folders", phone);
    const files = await screen.findByRole("dialog", { name: "Files" }, { timeout: 3000 });
    expect(path(router)).toBe("/");
    await user.click(within(files).getByRole("button", { name: "Close files" }));
    await waitFor(() => expect(drawer()).toBeNull());
    expect(path(router)).toBe("/");
  });

  it("phone: /folders/<id> opens the drawer with that folder open", async () => {
    renderApp(`/folders/${WORKSPACE.polBook}`, phone);
    const files = await screen.findByRole("dialog", { name: "Files" }, { timeout: 3000 });
    expect(await within(files).findByText("README.md")).toBeInTheDocument();
  });
});
