// What each pane keeps to itself once several share the stage (the multiplexing step 10 carry
// list): the browser tab's title, the voice toast, the leave question for two panes with unsaved
// text, the setup panel's Escape, and what a phone shows of a group until its own layout (11d).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { describeDirty } from "../src/layout/panes/guard";
import { setDictationMock } from "../src/mock/domains/calls";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { VOICE_UNAVAILABLE } from "../src/routes/chat/Composer";
import { spaceTabId } from "../src/routes/folders/spaceUrls";
import { fileTabId } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";
import { layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, saveV2 } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");

const stage = () => document.getElementById("shell-stage")!;
const paneOf = (name: string) =>
  stage().querySelector<HTMLElement>(`[data-leaf="${paneId(name)}"]`);
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

describe("the browser tab's title", () => {
  it("is the active pane's, and follows the focus; a pane beside it never writes it", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]))));
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(document.title).toBe("Zine Editor · Polvo"));
    await waitFor(() => expect(paneOf("pkg")?.querySelector(".file-screen")).not.toBeNull());
    expect(document.title).toBe("Zine Editor · Polvo");
    fireEvent.pointerDown(paneOf("pkg")!.querySelector(".pane__body")!);
    await waitFor(() => expect(path(router)).toBe(`/folders/${WORKSPACE.polBook}/package.json`));
    await waitFor(() => expect(document.title).toBe("package.json · Polvo"));
    // the chat beside it re-renders as it reads, and still leaves the title alone
    await act(() => new Promise((r) => setTimeout(r, 200)));
    expect(document.title).toBe("package.json · Polvo");
  });
});

describe("the voice toast", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
  });
  afterEach(() => {
    setDictationMock("on");
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("is each composer's own: two chats side by side each say theirs", async () => {
    setDictationMock("off");
    const u = user();
    const SHOP = threadOf(AGENT.cobuShop);
    const COPY = threadOf(AGENT.cobuCopy);
    saveLayout(SPACE.cobu, layoutOf(tabOf(1, row([leaf("shop", SHOP), leaf("copy", COPY)]))));
    renderApp(`/chat/${SHOP}`, { spaceId: SPACE.cobu });
    const shop = await waitFor(() => {
      const p = paneOf("shop");
      expect(p && within(p).queryByRole("button", { name: "Voice input" })).not.toBeNull();
      return p!;
    });
    const copy = await waitFor(() => {
      const p = paneOf("copy");
      expect(p && within(p).queryByRole("button", { name: "Voice input" })).not.toBeNull();
      return p!;
    });
    await u.click(within(shop).getByRole("button", { name: "Voice input" }));
    expect(await screen.findByText(VOICE_UNAVAILABLE.off.title)).toBeInTheDocument();
    await u.click(within(copy).getByRole("button", { name: "Voice input" }));
    await waitFor(() => expect(screen.getAllByText(VOICE_UNAVAILABLE.off.title)).toHaveLength(2));
  });
});

describe("two panes with unsaved text", () => {
  it("the question names the active pane's first, then the other's", () => {
    const dirty = new Map([
      ["b", "Your changes to b.md will be lost."],
      ["a", "Your changes to a.md will be lost."],
    ]);
    expect(describeDirty(dirty, ["a", "b", "c"], "b")).toBe(
      "Your changes to b.md will be lost. Your changes to a.md will be lost.",
    );
    expect(describeDirty(dirty, ["a", "b"], null)).toBe(
      "Your changes to a.md will be lost. Your changes to b.md will be lost.",
    );
    expect(describeDirty(new Map(), ["a"], "a")).toBeNull();
  });

  it("leaving the tab asks once, about both, the active pane's first", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(
          1,
          row([
            leaf("index", spaceTabId("shared/INDEX.md")),
            leaf("memory", spaceTabId("zine-editor/MEMORY.md")),
          ]),
        ),
        tabOf(2, leaf("review", REVIEW)),
      ),
    );
    const { router } = renderApp("/folders/space/shared/INDEX.md", polvera);
    // in a group, the active pane's file controls are in the top bar
    const edit = async (name: string) => {
      await u.click(await screen.findByRole("button", { name: "Edit" }));
      await u.type(await screen.findByRole("textbox", { name: `Text of ${name}` }), "Mine.");
    };
    await edit("INDEX.md");
    fireEvent.pointerDown(paneOf("memory")!.querySelector(".pane__body")!);
    await waitFor(() => expect(path(router)).toBe("/folders/space/zine-editor/MEMORY.md"));
    // moving between the two panes asked nothing
    expect(screen.queryByRole("dialog")).toBeNull();
    await edit("MEMORY.md");

    const strip = within(await screen.findByRole("tablist", { name: "Open chats" }));
    await u.click(strip.getByRole("tab", { name: /^Reviewer/ }));
    const ask = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(ask).toHaveTextContent(
      "Your changes to MEMORY.md will be lost. Your changes to INDEX.md will be lost.",
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await u.click(within(ask).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
  });
});

describe("the setup panel in a group", () => {
  it("opens from a chat pane, which becomes the active one, and its Escape steps back there", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), leaf("research", RESEARCH)]), { focus: "research" }),
      ),
    );
    const { router, server } = renderApp(`/chat/${RESEARCH}`, polvera);
    await server.fetch("/api/plugins/codex", {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    const zine = await waitFor(() => {
      const p = paneOf("zine");
      expect(p && within(p).queryByTestId("status-setup")).not.toBeNull();
      return p!;
    });
    const open = within(zine).getByTestId("status-setup");
    fireEvent.pointerDown(open);
    fireEvent.click(open);
    await waitFor(() => expect(path(router)).toBe(`/chat/${ZINE}`));
    const panel = within(await screen.findByRole("dialog", { name: "Thinks with, works in" }));
    // another program: Apply asks calmly first (Switch or Cancel)
    fireEvent.click(await panel.findByRole("radio", { name: "Codex" }));
    fireEvent.click(panel.getByRole("button", { name: "Apply" }));
    expect(panel.getByRole("button", { name: "Switch" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(panel.getByRole("button", { name: "Apply" })).toBeInTheDocument();
    expect(panel.queryByRole("button", { name: "Switch" })).toBeNull();
    // one panel on the page, its ids its own
    for (const s of document.querySelectorAll("section[aria-labelledby]")) {
      const id = s.getAttribute("aria-labelledby")!;
      expect(document.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
    }
  });
});

describe("a group on a phone, until the phone's own layout", () => {
  it("shows the active pane alone, as a plain tab with its own bar; nothing else is mounted", async () => {
    saveV2(SPACE.polvera, []);
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), leaf("research", RESEARCH)]), { focus: "research" }),
      ),
    );
    renderApp(`/chat/${RESEARCH}`, { ...polvera, viewport: "phone" });
    expect(await screen.findByPlaceholderText("Message Researcher")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Message Zine Editor")).toBeNull();
    expect(stage().querySelector(".pane__head")).toBeNull();
    expect(within(stage()).queryAllByRole("separator")).toHaveLength(0);
    // the chat's own controls stay: its bar, with the way to the open tabs
    expect(await screen.findByRole("button", { name: /^Open chats/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Back/ })).toBeInTheDocument();
  });
});
