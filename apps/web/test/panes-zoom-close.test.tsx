// Zoom and close in a group (multiplexing blueprint 2.3, 2.6 and step 10): a zoomed pane alone
// with the others mounted and hidden (and not read), "Show all", closing a pane, a group of one
// pane left is a plain tab again, and the question before a pane with unsaved text closes.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearZooms, setZoom } from "../src/layout/panes/zoom";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { spaceTabId } from "../src/routes/folders/spaceUrls";
import { fileTabId } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";
import { col, layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const sent = vi.hoisted(() => [] as { url: string; method: string }[]);
vi.mock("../src/api/transport", async (orig) => {
  const real = await orig<typeof import("../src/api/transport")>();
  return {
    ...real,
    transportFetch: (url: string, init: RequestInit) => {
      sent.push({ url, method: init.method ?? "GET" });
      return real.transportFetch(url, init);
    },
  };
});

afterEach(() => {
  sent.length = 0;
  clearZooms();
});

const polvera = { spaceId: SPACE.polvera };
// The Zine Editor's main chat has an unread answer in the mock.
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");
const INDEX = spaceTabId("shared/INDEX.md");

const stage = () => document.getElementById("shell-stage")!;
const paneOf = (name: string) =>
  stage().querySelector<HTMLElement>(`[data-leaf="${paneId(name)}"]`);
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const layout = () => storedLayout(SPACE.polvera);
const reads = (id: string) =>
  sent.filter((r) => r.method === "POST" && r.url === `/api/threads/${id}/read`);

const pair = () =>
  layoutOf(
    tabOf(1, row([leaf("zine", ZINE), leaf("research", RESEARCH)]), {
      focus: "research",
      name: "Pair",
    }),
  );
const groupId = () => pair().tabs[0]!.id;

describe("zoom", () => {
  it("the zoom button shows one pane alone; the others stay mounted, hidden; Show all brings them back", async () => {
    const u = user();
    saveLayout(SPACE.polvera, pair());
    renderApp(`/chat/${RESEARCH}`, polvera);
    const zineBox = await screen.findByPlaceholderText("Message Zine Editor");
    fireEvent.change(zineBox, { target: { value: "kept while hidden" } });
    await u.click(within(paneOf("research")!).getByRole("button", { name: "Zoom pane" }));

    expect(await screen.findByText("Zoomed · pane 2 of 2")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Message Zine Editor")).toBeNull();
    expect(within(stage()).queryAllByRole("separator")).toHaveLength(0);
    const research = paneOf("research")!;
    // no key is promised until the keyboard map binds it (step 11a)
    expect(within(research).getByRole("button", { name: "Close pane" })).toHaveAttribute(
      "title",
      "Close pane",
    );
    expect(within(research).getByRole("button", { name: "Show all panes" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await u.click(screen.getByRole("button", { name: "Show all" }));
    expect(screen.queryByText(/^Zoomed/)).toBeNull();
    // the same screen, with what was typed in it
    expect(screen.getByPlaceholderText("Message Zine Editor")).toBe(zineBox);
    expect(zineBox).toHaveValue("kept while hidden");
  });

  it("a double click on a pane header zooms it and makes it active; again shows all", async () => {
    saveLayout(SPACE.polvera, pair());
    const { router } = renderApp(`/chat/${RESEARCH}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    fireEvent.doubleClick(paneOf("zine")!.querySelector(".pane__head")!);
    expect(await screen.findByText("Zoomed · pane 1 of 2")).toBeInTheDocument();
    await waitFor(() => expect(path(router)).toBe(`/chat/${ZINE}`));
    fireEvent.doubleClick(paneOf("zine")!.querySelector(".pane__head")!);
    await waitFor(() => expect(screen.queryByText(/^Zoomed/)).toBeNull());
    // zoom is per device: never in the layout
    expect(JSON.stringify(layout())).not.toMatch(/zoom/i);
  });

  it("a chat hidden by zoom is not marked read; shown, it is", async () => {
    saveLayout(SPACE.polvera, pair());
    setZoom(groupId(), paneId("research"));
    renderApp(`/chat/${RESEARCH}`, polvera);
    expect(await screen.findByText("Zoomed · pane 2 of 2")).toBeInTheDocument();
    await screen.findByPlaceholderText("Message Researcher");
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(reads(ZINE)).toEqual([]);
    await user().click(screen.getByRole("button", { name: "Show all" }));
    await waitFor(() => expect(reads(ZINE)).toHaveLength(1));
  });
});

describe("closing a pane", () => {
  it("closing panes down to one makes the group a plain tab again, and says so", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), col([leaf("pkg", PKG), leaf("research", RESEARCH)])]), {
          name: "Tabs refactor",
        }),
      ),
    );
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    const box = await screen.findByPlaceholderText("Message Zine Editor");
    await waitFor(() => expect(paneOf("pkg")).not.toBeNull());
    await u.click(within(paneOf("pkg")!).getByRole("button", { name: "Close pane" }));
    await waitFor(() => expect(paneOf("pkg")).toBeNull());
    expect(layout().tabs[0]!.name).toBe("Tabs refactor");
    await u.click(within(paneOf("research")!).getByRole("button", { name: "Close pane" }));
    expect(
      await screen.findByText('"Tabs refactor" is a plain tab again: one pane left.'),
    ).toBeInTheDocument();
    const tab = layout().tabs[0]!;
    expect(tab.name).toBeNull();
    expect(tab.root).toMatchObject({ t: "leaf", c: ZINE });
    // a plain tab again: no header, the screen still the same one
    await waitFor(() => expect(stage().querySelector(".pane__head")).toBeNull());
    expect(screen.getByPlaceholderText("Message Zine Editor")).toBe(box);
    // closing a pane that is not the active one never moved the address
    expect(path(router)).toBe(`/chat/${ZINE}`);
    expect(router.state.historyAction).toBe("POP");
  });

  it("closing the active pane makes the one that took its place active, with replace", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG), leaf("research", RESEARCH)]))),
    );
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    const research = await screen.findByPlaceholderText("Message Researcher");
    await u.click(within(paneOf("zine")!).getByRole("button", { name: "Close pane" }));
    await waitFor(() => expect(path(router)).toBe(`/folders/${WORKSPACE.polBook}/package.json`));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(paneOf("pkg")).toHaveClass("pane--active");
    // the panes left were never unmounted, while the address caught up with the close
    expect(screen.getByPlaceholderText("Message Researcher")).toBe(research);
    // the keyboard goes to the pane that took the place (a file: its title), never the page
    await waitFor(() =>
      expect(document.activeElement).toBe(paneOf("pkg")!.querySelector(".pane__title")),
    );
  });

  it("closing a group's last pane with a content closes the tab, the strip's way", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), leaf("empty", null)])),
        tabOf(2, leaf("research", RESEARCH)),
      ),
    );
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    await u.click(within(paneOf("zine")!).getByRole("button", { name: "Close pane" }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${RESEARCH}`));
    await waitFor(() => expect(layout().tabs).toHaveLength(1));
  });

  it("a pane with unsaved text asks first: Keep editing keeps it, Leave closes it", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("index", INDEX)]), { focus: "index" })),
    );
    const { router } = renderApp("/folders/space/shared/INDEX.md", polvera);
    const index = await waitFor(() => {
      const p = paneOf("index");
      expect(p).not.toBeNull();
      return p!;
    });
    // in a group the file's own controls are in the top bar, the active pane's
    await u.click(await screen.findByRole("button", { name: "Edit" }));
    await u.type(within(index).getByRole("textbox", { name: "Text of INDEX.md" }), "Mine.");

    await u.click(within(index).getByRole("button", { name: "Close pane" }));
    const ask = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(ask).toHaveTextContent("Your changes to INDEX.md will be lost.");
    await u.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(paneOf("index")).not.toBeNull();
    expect(layout().tabs[0]!.root.t).toBe("split");

    await u.click(within(index).getByRole("button", { name: "Close pane" }));
    await u.click(
      within(await screen.findByRole("dialog", { name: "Leave without saving?" })).getByRole(
        "button",
        { name: "Leave" },
      ),
    );
    await waitFor(() => expect(path(router)).toBe(`/chat/${ZINE}`));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(layout().tabs[0]!.root).toMatchObject({ t: "leaf", c: ZINE });
    // after Leave the keyboard is in the chat left on stage
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByPlaceholderText("Message Zine Editor")),
    );
  });

  it("moving between panes of a tab never asks, with unsaved text in one", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("index", INDEX)]), { focus: "index" })),
    );
    const { router } = renderApp("/folders/space/shared/INDEX.md", polvera);
    const index = await waitFor(() => paneOf("index")!);
    // in a group the file's own controls are in the top bar, the active pane's
    await u.click(await screen.findByRole("button", { name: "Edit" }));
    await u.type(within(index).getByRole("textbox", { name: "Text of INDEX.md" }), "Mine.");
    fireEvent.pointerDown(paneOf("zine")!.querySelector(".pane__body")!);
    await waitFor(() => expect(path(router)).toBe(`/chat/${ZINE}`));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      within(index).getByRole<HTMLTextAreaElement>("textbox", { name: "Text of INDEX.md" }).value,
    ).toContain("Mine.");
  });
});

describe("the keyboard on opening a group", () => {
  it("only the active pane's message box takes the focus; a chat beside it never does", async () => {
    saveLayout(SPACE.polvera, pair());
    const { router } = renderApp(`/chat/${RESEARCH}`, polvera);
    const zine = await screen.findByPlaceholderText("Message Zine Editor");
    const research = await screen.findByPlaceholderText("Message Researcher");
    await waitFor(() => expect(document.activeElement).toBe(research));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(document.activeElement).not.toBe(zine);
    expect(path(router)).toBe(`/chat/${RESEARCH}`);
    expect(paneOf("research")).toHaveClass("pane--active");
  });
});
