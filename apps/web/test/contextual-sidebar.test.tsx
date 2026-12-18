import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler } from "react";
import { RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { SidebarHandle } from "../src/layout/SidebarHandle";
import {
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_WIDTH_KEY,
  type SidebarWidth,
} from "../src/layout/sidebarWidth";
import { sidebarOf } from "../src/layout/sidebars";
import { SPACE } from "../src/mock/fixtures/ids";
import { currentSetting } from "../src/routes/settings/nav";
import { createTestRouter } from "../src/router";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const h1 = () => screen.findByRole("heading", { level: 1 }, { timeout: 3000 });
const side = (name: string) => screen.findByRole("complementary", { name }, { timeout: 3000 });
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

describe("contextual sidebar: which one a place shows", () => {
  it("Settings and the screens tucked into it have their own; every other place keeps the agents", () => {
    for (const p of ["/settings", "/settings/general", "/agents", "/agents/a/edit", "/skills"])
      expect(sidebarOf(p)?.label).toBe("Settings");
    for (const p of ["/team", "/plugins/github", "/plugins/catalog/core/juno"])
      expect(sidebarOf(p)?.label).toBe("Settings");
    for (const p of ["/", "/chat/t1", "/office", "/review", "/automations/x", "/pages/home", "/nope"])
      expect(sidebarOf(p)).toBeNull();
  });
});

describe("contextual sidebar: the settings row that is open", () => {
  const rows = [
    "/settings/account",
    "/settings/general",
    "/agents",
    "/skills",
    "/plugins",
    "/settings/advanced",
  ];

  it("lights the row of the page, and of the pages under it", () => {
    expect(currentSetting("/settings/general", rows)).toBe("/settings/general");
    expect(currentSetting("/settings/general/", rows)).toBe("/settings/general");
    expect(currentSetting("/agents/a1/edit", rows)).toBe("/agents");
    expect(currentSetting("/plugins/github", rows)).toBe("/plugins");
  });

  it("lights Advanced for the pages behind it, unless one has a row of its own", () => {
    expect(currentSetting("/settings/leads", rows)).toBe("/settings/advanced");
    expect(currentSetting("/settings/security", rows)).toBe("/settings/advanced");
    expect(currentSetting("/settings/spaces", rows)).toBe("/settings/advanced");
    expect(currentSetting("/settings/spaces", [...rows, "/settings/spaces"])).toBe(
      "/settings/spaces",
    );
  });

  it("lights nothing on the overview or on a page with no row", () => {
    expect(currentSetting("/settings", rows)).toBeNull();
    expect(currentSetting("/settings/github", rows)).toBeNull();
    // A prefix of a word is not a parent: /agentsx is not under /agents.
    expect(currentSetting("/agentsx", rows)).toBeNull();
  });
});

describe("contextual sidebar: Settings on a wide screen", () => {
  it("shows the settings sections beside the page instead of the agents", async () => {
    renderApp("/settings/general", polvera);
    expect(await h1()).toHaveTextContent("General");
    const aside = await side("Settings");
    const nav = within(aside).getByRole("navigation", { name: "Settings sections" });
    for (const group of ["Connections", "System", "Your team", "More"])
      expect(within(nav).getByRole("heading", { name: group })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "General" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Your account" })).not.toHaveAttribute(
      "aria-current",
    );
    // The agents are not listed here, and the chat list's "New agent" is not in the band.
    expect(screen.queryByRole("complementary", { name: "Agents" })).toBeNull();
    expect(within(aside).queryByRole("button", { name: "New agent" })).toBeNull();
    // The band stays: the space and the search.
    expect(within(aside).getByRole("button", { name: /Space: polvera/ })).toBeInTheDocument();
    expect(within(aside).getByRole("button", { name: "Search" })).toBeInTheDocument();
  });

  it("a section's page needs no back arrow: the list is beside it", async () => {
    renderApp("/settings/general", polvera);
    expect(await h1()).toHaveTextContent("General");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("a page deeper than a section keeps its back arrow", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/leads", polvera);
    expect(await h1()).toHaveTextContent("Helpers and merging");
    const nav = within(await side("Settings")).getByRole("navigation", {
      name: "Settings sections",
    });
    expect(within(nav).getByRole("link", { name: "Advanced" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(path(router)).toBe("/settings/advanced"));
  });

  it("moves between sections from the sidebar", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/general", polvera);
    const nav = within(await side("Settings")).getByRole("navigation", {
      name: "Settings sections",
    });
    await user.click(within(nav).getByRole("link", { name: "Spending" }));
    expect(path(router)).toBe("/settings/budgets");
    expect(await h1()).toHaveTextContent("Spending");
    expect(within(nav).getByRole("link", { name: "Spending" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(within(nav).getByRole("link", { name: "Agents" }));
    expect(path(router)).toBe("/agents");
    expect(await h1()).toHaveTextContent("Agents");
    // Still Settings' sidebar: the agents' own page is one of its sections.
    expect(await side("Settings")).toBeInTheDocument();
  });

  it("finds a section by a word, the pages behind Advanced included", async () => {
    const user = userEvent.setup();
    renderApp("/settings/general", polvera);
    const aside = await side("Settings");
    const box = within(aside).getByRole("searchbox", { name: "Search settings" });
    await user.type(box, "budget");
    const nav = within(aside).getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual(["Spending"]);
    await user.clear(box);
    await user.type(box, "helpers");
    expect(within(nav).getByRole("link", { name: "Helpers and merging" })).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "zzzz");
    expect(within(aside).getByText('Nothing called "zzzz"')).toBeInTheDocument();
  });

  it("lists Spaces once while searching, with more than one space", async () => {
    const user = userEvent.setup();
    renderApp("/settings/spaces", polvera);
    const aside = await side("Settings");
    await user.type(within(aside).getByRole("searchbox", { name: "Search settings" }), "spaces");
    const nav = within(aside).getByRole("navigation", { name: "Settings sections" });
    const spaces = within(nav).getAllByRole("link", { name: "Spaces" });
    expect(spaces).toHaveLength(1);
    expect(spaces[0]).toHaveAttribute("aria-current", "page");
  });

  it("lists no GitHub row: GitHub is a place on the strip, and its page keeps the agents (#625)", async () => {
    renderApp("/settings", polvera);
    const nav = within(await side("Settings")).getByRole("navigation", {
      name: "Settings sections",
    });
    expect(await within(nav).findByRole("link", { name: /^Plugins/ })).toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: /^GitHub/ })).toBeNull();
    expect(nav.querySelector('a[href="/github"], a[href="/settings/github"]')).toBeNull();
  });

  it("GitHub's page has no sidebar of its own: the agents stay beside it", async () => {
    renderApp("/github", polvera);
    await h1();
    expect(await side("Agents")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  });

  it("chats keep the agents' sidebar", async () => {
    renderApp("/", polvera);
    await h1();
    const aside = await side("Agents");
    expect(await within(aside).findByRole("link", { name: /^Zine Editor/ })).toBeInTheDocument();
    expect(within(aside).getByRole("button", { name: "New agent" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  });

  it("a tablet screen that took the whole width keeps its back arrow", async () => {
    renderApp("/team", { ...polvera, viewport: "tablet" });
    expect(await h1()).toHaveTextContent("Who can ask whom");
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
  });
});

describe("contextual sidebar: on a phone nothing changes", () => {
  it("Settings is still the list, and a section has its back arrow", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings", { ...polvera, viewport: "phone" });
    expect(await h1()).toHaveTextContent("Settings");
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
    expect(screen.queryByRole("separator", { name: "Resize the sidebar" })).toBeNull();
    await user.click(await screen.findByRole("link", { name: /^General/ }));
    expect(await h1()).toHaveTextContent("General");
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(path(router)).toBe("/settings"));
  });
});

describe("contextual sidebar: resizing", () => {
  // A 1440 px window, where the widest end is the fixed one (jsdom's own is 1024).
  const jsdomWidth = window.innerWidth;
  beforeEach(() => {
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
  });
  afterEach(() => {
    window.innerWidth = jsdomWidth;
  });
  const handle = () => screen.findByRole("separator", { name: "Resize the sidebar" });
  const width = (el: HTMLElement) =>
    (el.closest(".shell") as HTMLElement).style.getPropertyValue("--shell-side-w");

  it("starts at the frame's width and tells assistive tech the limits", async () => {
    renderApp("/", polvera);
    const h = await handle();
    expect(h).toHaveAttribute("aria-orientation", "vertical");
    expect(h).toHaveAttribute("aria-valuemin", String(SIDEBAR_MIN));
    expect(h).toHaveAttribute("aria-valuemax", String(SIDEBAR_MAX));
    expect(h).toHaveAttribute("aria-valuenow", "320");
    expect(h).toHaveAttribute("tabindex", "0");
    expect(width(h)).toBe("");
  });

  it("the arrow keys widen and narrow it, and the width is kept on this device", async () => {
    const user = userEvent.setup();
    const app = renderApp("/", polvera);
    const h = await handle();
    h.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(h).toHaveAttribute("aria-valuenow", "352");
    expect(width(h)).toBe("352px");
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("352");
    await user.keyboard("{Home}");
    expect(h).toHaveAttribute("aria-valuenow", String(SIDEBAR_MIN));
    app.unmount();

    // Next visit, the same width; and it is the same sidebar width in Settings.
    renderApp("/settings/general", polvera);
    expect(await handle()).toHaveAttribute("aria-valuenow", String(SIDEBAR_MIN));
  });

  it("dragging the edge sets the width inside the limits", async () => {
    renderApp("/", polvera);
    const h = await handle();
    // jsdom lays nothing out: the sidebar starts at x = 0, so the pointer's x is the width.
    fireEvent.pointerDown(h, { clientX: 320, pointerId: 1, button: 0 });
    fireEvent.pointerMove(h, { clientX: 400, pointerId: 1 });
    expect(h).toHaveAttribute("aria-valuenow", "400");
    fireEvent.pointerMove(h, { clientX: 50, pointerId: 1 });
    expect(h).toHaveAttribute("aria-valuenow", String(SIDEBAR_MIN));
    fireEvent.pointerMove(h, { clientX: 2000, pointerId: 1 });
    expect(h).toHaveAttribute("aria-valuenow", String(SIDEBAR_MAX));
    fireEvent.pointerUp(h, { clientX: 2000, pointerId: 1 });
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe(String(SIDEBAR_MAX));
    // Moving after the release does nothing.
    fireEvent.pointerMove(h, { clientX: 300, pointerId: 1 });
    expect(h).toHaveAttribute("aria-valuenow", String(SIDEBAR_MAX));
  });

  it("never wider than 40% of a narrow window", async () => {
    window.innerWidth = 1024;
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(SIDEBAR_MAX));
    // not the Workspace: there the files sidebar is docked too (its own tests below)
    renderApp("/review", polvera);
    const h = await handle();
    expect(h).toHaveAttribute("aria-valuemax", "409");
    expect(h).toHaveAttribute("aria-valuenow", "409");
    expect(width(h)).toBe("409px");
  });

  it("a double-click puts it back to the frame's width", async () => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "400");
    renderApp("/", polvera);
    const h = await handle();
    expect(h).toHaveAttribute("aria-valuenow", "400");
    fireEvent.doubleClick(h);
    expect(h).toHaveAttribute("aria-valuenow", "320");
    expect(width(h)).toBe("");
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();
  });

  it("Enter puts it back to the frame's width from the keyboard", async () => {
    const user = userEvent.setup();
    renderApp("/", polvera);
    const h = await handle();
    h.focus();
    // From Home, the arrow steps never land on the frame's 320 again.
    await user.keyboard("{Home}");
    expect(h).toHaveAttribute("aria-valuenow", String(SIDEBAR_MIN));
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe(String(SIDEBAR_MIN));
    await user.keyboard("{Enter}");
    expect(h).toHaveAttribute("aria-valuenow", "320");
    expect(width(h)).toBe("");
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();
    expect(h).toHaveAttribute("title", "Drag to resize. Double-click or Enter to reset.");
  });
});

describe("contextual sidebar: dragging stays cheap and leaves nothing behind", () => {
  const jsdomWidth = window.innerWidth;
  beforeEach(() => {
    window.innerWidth = 1440;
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
  });
  afterEach(() => {
    window.innerWidth = jsdomWidth;
  });

  it("a drag moves the edge without re-rendering the app, and keeps the last width on release", async () => {
    startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const queryClient = createQueryClient();
    let commits = 0;
    const { container } = render(
      <Profiler id="app" onRender={() => (commits += 1)}>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <RouterProvider router={createTestRouter("/")} />
          </ToastProvider>
        </QueryClientProvider>
      </Profiler>,
    );
    const h = await screen.findByRole("separator", { name: "Resize the sidebar" });
    const shell = container.querySelector(".shell") as HTMLElement;
    fireEvent.pointerDown(h, { clientX: 320, pointerId: 1, button: 0 });
    const before = commits;
    for (const x of [340, 360, 380, 400, 420]) fireEvent.pointerMove(h, { clientX: x, pointerId: 1 });
    // The frame's column and the handle follow the pointer, with no React commit per move.
    expect(commits).toBe(before);
    expect(shell.style.getPropertyValue("--shell-side-w")).toBe("420px");
    expect(h).toHaveAttribute("aria-valuenow", "420");
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();
    fireEvent.pointerUp(h, { clientX: 420, pointerId: 1 });
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("420");
    expect(shell.style.getPropertyValue("--shell-side-w")).toBe("420px");
    expect(h).toHaveAttribute("aria-valuenow", "420");
    expect(shell).not.toHaveClass("shell--resizing");
  });

  it("a press and release with no move keeps the width it had", async () => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, "400");
    renderApp("/", polvera);
    const h = await screen.findByRole("separator", { name: "Resize the sidebar" });
    fireEvent.pointerDown(h, { clientX: 400, pointerId: 1, button: 0 });
    fireEvent.pointerUp(h, { clientX: 400, pointerId: 1 });
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("400");
    expect(h).toHaveAttribute("aria-valuenow", "400");
  });

  it("a drag that comes back to the frame's width keeps it, so the frame and the handle agree", async () => {
    renderApp("/", polvera);
    const h = await screen.findByRole("separator", { name: "Resize the sidebar" });
    const shell = h.closest(".shell") as HTMLElement;
    fireEvent.pointerDown(h, { clientX: 320, pointerId: 1, button: 0 });
    fireEvent.pointerMove(h, { clientX: 400, pointerId: 1 });
    fireEvent.pointerMove(h, { clientX: 320, pointerId: 1 });
    fireEvent.pointerUp(h, { clientX: 320, pointerId: 1 });
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("320");
    expect(shell.style.getPropertyValue("--shell-side-w")).toBe("320px");
    expect(h).toHaveAttribute("aria-valuenow", "320");
  });

  it("losing the pointer mid-drag ends the drag", async () => {
    renderApp("/", polvera);
    const h = await screen.findByRole("separator", { name: "Resize the sidebar" });
    const shell = h.closest(".shell") as HTMLElement;
    fireEvent.pointerDown(h, { clientX: 320, pointerId: 1, button: 0 });
    fireEvent.pointerMove(h, { clientX: 380, pointerId: 1 });
    expect(shell).toHaveClass("shell--resizing");
    fireEvent(h, new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }));
    expect(shell).not.toHaveClass("shell--resizing");
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe("380");
    // A move after it does nothing.
    fireEvent.pointerMove(h, { clientX: 450, pointerId: 1 });
    expect(h).toHaveAttribute("aria-valuenow", "380");
  });

  it("a handle that goes away mid-drag says the drag is over", () => {
    const dragging: boolean[] = [];
    const width: SidebarWidth = {
      picked: null,
      shown: 320,
      max: SIDEBAR_MAX,
      set: () => undefined,
      reset: () => undefined,
    };
    const { unmount } = render(
      <SidebarHandle width={width} onDragging={(d) => dragging.push(d)} onPreview={() => undefined} />,
    );
    const h = screen.getByRole("separator", { name: "Resize the sidebar" });
    fireEvent.pointerDown(h, { clientX: 320, pointerId: 1, button: 0 });
    expect(dragging).toEqual([true]);
    unmount();
    expect(dragging).toEqual([true, false]);
  });

  it("a handle that goes away mid-drag keeps the width it was dragged to", () => {
    const kept: number[] = [];
    const width: SidebarWidth = {
      picked: null,
      shown: 320,
      max: SIDEBAR_MAX,
      set: (w) => void kept.push(w),
      reset: () => undefined,
    };
    const { unmount } = render(
      <SidebarHandle width={width} onDragging={() => undefined} onPreview={() => undefined} />,
    );
    const h = screen.getByRole("separator", { name: "Resize the sidebar" });
    fireEvent.pointerDown(h, { clientX: 320, pointerId: 1, button: 0 });
    fireEvent.pointerMove(h, { clientX: 430, pointerId: 1 });
    unmount();
    expect(kept).toEqual([430]);
  });

  it("a handle that goes away when no drag is on says nothing", () => {
    const dragging: boolean[] = [];
    const width: SidebarWidth = {
      picked: null,
      shown: 320,
      max: SIDEBAR_MAX,
      set: () => undefined,
      reset: () => undefined,
    };
    const { unmount } = render(
      <SidebarHandle width={width} onDragging={(d) => dragging.push(d)} onPreview={() => undefined} />,
    );
    unmount();
    expect(dragging).toEqual([]);
  });
});
