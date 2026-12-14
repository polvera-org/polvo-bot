import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { seed } from "../src/mock/fixtures";
import { AGENT, AUTOMATION, routineThread, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { T } from "../src/mock/types";
import { parseTabs } from "../src/layout/tabs";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { mountApp, renderApp, startMockServer } from "./helpers";

/*
 * The open chats as tabs in the shell's top bar (docs/plans/chat-shell.design.md), on the mock:
 * what the strip holds, the one rule for going to a chat, closing, "+", and the screens it stays on.
 */

const polvera = { spaceId: SPACE.polvera };
const KEY = `polvo.tabs.v1.${SPACE.polvera}`;
const ZINE = AGENT.polZine;
type Server = ReturnType<typeof startMockServer>;
type Router = ReturnType<typeof renderApp>["router"];

function api(server: Server, path: string, init: RequestInit = {}) {
  return server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
  });
}

const saved = () => parseTabs(localStorage.getItem(KEY)).map((t) => t.id);
const save = (ids: string[]) =>
  localStorage.setItem(KEY, JSON.stringify({ v: 1, tabs: ids.map((id, at) => ({ id, at })) }));
const strip = async () =>
  within(await screen.findByRole("tablist", { name: "Open chats" }, { timeout: 3000 }));
const names = async () =>
  (await strip()).getAllByRole("tab").map((t) => t.getAttribute("aria-label"));
const selectedTab = async () =>
  (await strip()).queryAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true");
const path = (router: Router) => router.state.location.pathname;
const roster = () => screen.findByRole("complementary", { name: "Chats" });
const bar = () => document.querySelector<HTMLElement>(".shell__bar")!;

/** Main chats' tab names: the agent alone, or with its unread count. */
const ZINE_MAIN = /^Zine Editor(, \d+ new)?$/;
const GLOSSARY = /^Zine Editor, Glossary for the zine/;
const COVER = /^Zine Editor, Cover ideas for issue 3/;
const QUESTIONS = /^Zine Editor, Reader questions from the newsletter/;

describe("the tab strip", () => {
  it("opens the chat on screen as the selected tab, and saves it for the space", async () => {
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tab = await (await strip()).findByRole("tab", { name: GLOSSARY });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(tab).toHaveAttribute("aria-controls", "shell-stage");
    // a blob fills about four fifths of its box: 24 px keeps its face readable in the strip
    const face = tab.querySelector<HTMLElement>(".polvo-agent-avatar");
    expect(face?.style.width).toBe("24px");
    expect(document.getElementById("shell-stage")?.tagName).toBe("MAIN");
    expect(saved()).toEqual([CHAT.zineGlossary]);
  });

  it("holds chats of different agents; a sidebar row adds a tab and never replaces one", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${threadOf(ZINE)}`, polvera);
    await (await strip()).findByRole("tab", { name: ZINE_MAIN });
    // The Researcher has one chat: its main one.
    const row = await within(await roster()).findByRole("link", { name: /^Researcher/ });
    await u.click(row);
    expect(path(router)).toBe(`/chat/${threadOf(AGENT.polResearch)}`);
    await waitFor(async () => expect(await names()).toHaveLength(2));
    const tabs = await strip();
    expect(tabs.getAllByRole("tab")[0]).toHaveAccessibleName(ZINE_MAIN);
    expect(tabs.getAllByRole("tab")[1]).toHaveAccessibleName(/^Researcher/);
    expect(tabs.getAllByRole("tab")[1]).toHaveAttribute("aria-selected", "true");
    // The first agent again opens its last chat, a tab of its own beside its main one: the
    // newest chat the owner wrote in is focused.
    await u.click(within(await roster()).getByRole("link", { name: /^Zine Editor/ }));
    await waitFor(async () =>
      expect((await selectedTab())?.getAttribute("aria-label")).toMatch(COVER),
    );
    expect(await names()).toHaveLength(3);
    // The strip is in the order they were opened; the store ranks them by the last one shown.
    expect(await names()).toEqual([
      expect.stringMatching(ZINE_MAIN),
      expect.stringMatching(/^Researcher/),
      expect.stringMatching(COVER),
    ]);
    expect(saved()).toEqual([threadOf(ZINE), threadOf(AGENT.polResearch), CHAT.zineCover]);
  });

  it("labels: the name for a main chat, name and title for another, a routine's title, a child's agent", async () => {
    save([threadOf(ZINE), CHAT.zineCover, routineThread(AUTOMATION.digest), CHILD_CHAT.queued]);
    renderApp(`/chat/${threadOf(ZINE)}`, polvera);
    const tabs = await strip();
    const main = await tabs.findByRole("tab", { name: ZINE_MAIN });
    expect(main).toHaveTextContent(/^Zine Editor$/);
    const cover = await tabs.findByRole("tab", { name: COVER });
    expect(cover.querySelector(".polvo-window-tab__label")).toHaveTextContent("Zine Editor");
    expect(cover.querySelector(".polvo-window-tab__detail")).toHaveTextContent(
      "Cover ideas for issue 3",
    );
    expect(await tabs.findByRole("tab", { name: /^Morning research digest/ })).toBeInTheDocument();
    // A child's chat: the child's agent (the Researcher, asked by the lead), then its title.
    expect(
      await tabs.findByRole("tab", { name: /^Researcher, Summarise reader feedback/ }),
    ).toBeInTheDocument();
  });

  it("closing the selected tab goes to its right neighbour with replace, and it stays closed", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineQuestions, CHAT.zineGlossary]);
    const { router, unmount } = renderApp(`/chat/${CHAT.zineQuestions}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: QUESTIONS });
    await u.click(
      tabs.getByRole("button", {
        name: 'Close the tab "Zine Editor · Reader questions from the newsletter"',
      }),
    );
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    expect(router.state.historyAction).toBe("REPLACE");
    await waitFor(async () =>
      expect((await selectedTab())?.getAttribute("aria-label")).toMatch(GLOSSARY),
    );
    expect(tabs.queryByRole("tab", { name: QUESTIONS })).toBeNull();
    expect(saved()).toEqual([CHAT.zineCover, CHAT.zineGlossary]);

    unmount();
    mountApp(`/chat/${CHAT.zineGlossary}`);
    const again = await strip();
    await again.findByRole("tab", { name: GLOSSARY });
    expect(again.queryByRole("tab", { name: QUESTIONS })).toBeNull();
  });

  it("closing the last tab on the right goes left; Back does not bring the closed chat back", async () => {
    const u = user();
    save([CHAT.zineCover]);
    const { router } = renderApp(`/chat/${CHAT.zineCover}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: COVER });
    // A second chat, opened from the sidebar: a push.
    await u.click(within(await roster()).getByRole("link", { name: /^Researcher/ }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${threadOf(AGENT.polResearch)}`));
    await (await strip()).findByRole("tab", { name: /^Researcher/ });
    await u.click((await strip()).getByRole("button", { name: 'Close the tab "Researcher"' }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
    void router.navigate(-1);
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
    expect(saved()).toEqual([CHAT.zineCover]);
  });

  it("closing the only tab goes home; closing a background tab leaves the URL alone", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: COVER });
    await u.click(
      tabs.getByRole("button", { name: 'Close the tab "Zine Editor · Cover ideas for issue 3"' }),
    );
    await waitFor(() => expect(saved()).toEqual([CHAT.zineGlossary]));
    expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`);

    await u.click(
      tabs.getByRole("button", { name: 'Close the tab "Zine Editor · Glossary for the zine"' }),
    );
    await waitFor(() => expect(path(router)).toBe("/"));
    expect(saved()).toEqual([]);
    expect((await strip()).queryAllByRole("tab")).toHaveLength(0);
  });

  it("“Close the other tabs” and “Close all tabs”", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineQuestions, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineQuestions}`, polvera);
    await (await strip()).findByRole("tab", { name: COVER });
    await u.click(within(bar()).getByRole("button", { name: "Open chats" }));
    await u.click(await screen.findByRole("menuitem", { name: "Close the other tabs" }));
    await waitFor(() => expect(saved()).toEqual([CHAT.zineQuestions]));
    expect(path(router)).toBe(`/chat/${CHAT.zineQuestions}`);

    await u.click(within(bar()).getByRole("button", { name: "Open chats" }));
    await u.click(await screen.findByRole("menuitem", { name: "Close all tabs" }));
    await waitFor(() => expect(path(router)).toBe("/"));
    expect(saved()).toEqual([]);
  });

  it("the open chats menu lists every tab with its state, and goes to one", async () => {
    const u = user();
    save([CHAT.zineCover, threadOf(AGENT.polLesson)]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, { ...polvera, resume: false });
    await (await strip()).findByRole("tab", { name: /^Lesson Writer/ });
    await u.click(within(bar()).getByRole("button", { name: "Open chats" }));
    const menu = await screen.findByRole("menu", { name: "Open chats" });
    await within(menu).findByRole("menuitem", { name: "Lesson Writer, needs your OK" });
    expect(
      within(menu).getByRole("menuitem", { name: "All chats with Zine Editor, archived too" }),
    ).toBeInTheDocument();
    await u.click(
      within(menu).getByRole("menuitem", { name: "Zine Editor · Cover ideas for issue 3" }),
    );
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
    expect(router.state.historyAction).toBe("PUSH");
  });

  it("drops a saved tab whose chat is gone, and an archived one", async () => {
    const missing = "00000000-0000-4000-8000-00000000dead";
    save([missing, CHAT.zineTagline, CHAT.zineCover]);
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: COVER });
    await waitFor(() => expect(saved()).toEqual([CHAT.zineCover, CHAT.zineGlossary]));
    expect(tabs.queryByRole("tab", { name: /Old tagline/ })).toBeNull();
    expect(tabs.queryByRole("tab", { name: /^…/ })).toBeNull();
  });

  it("an archived chat keeps its tab while it is on screen", async () => {
    const u = user();
    renderApp(`/chat/${CHAT.zineTagline}`, polvera);
    const tabs = await strip();
    expect(await tabs.findByRole("tab", { name: /Old tagline brainstorm/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await screen.findByTestId("thread-archived");
    await u.click(within(await roster()).getByRole("link", { name: /^Researcher/ }));
    await waitFor(() => expect(saved()).toEqual([threadOf(AGENT.polResearch)]));
  });

  it("archiving the chat on screen keeps its tab until you leave it", async () => {
    const u = user();
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: GLOSSARY });
    await u.click(await screen.findByRole("button", { name: "Chat options" }));
    await u.click(await screen.findByRole("menuitem", { name: "Archive this chat" }));
    await screen.findByTestId("thread-archived");
    expect(saved()).toEqual([CHAT.zineGlossary]);
    expect(tabs.getByRole("tab", { name: GLOSSARY })).toBeInTheDocument();
    await u.click(within(await roster()).getByRole("link", { name: /^Researcher/ }));
    await waitFor(() => expect(saved()).toEqual([threadOf(AGENT.polResearch)]));
  });

  it("a chat that does not exist shows the error and leaves no tab", async () => {
    renderApp("/chat/00000000-0000-4000-8000-00000000beef", polvera);
    await screen.findByText("Couldn't open this chat.", {}, { timeout: 3000 });
    await waitFor(() => expect(saved()).toEqual([]));
    expect((await strip()).queryAllByRole("tab")).toHaveLength(0);
  });

  it("+ lists the agents, the selected tab's first, and starts a chat in a new tab", async () => {
    const u = user();
    const { router, server } = renderApp(`/chat/${threadOf(AGENT.polResearch)}`, polvera);
    await (await strip()).findByRole("tab", { name: /^Researcher/ });
    await u.click(within(bar()).getByRole("button", { name: "New chat" }));
    const menu = await screen.findByRole("menu", { name: "New chat with…" });
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items[0]).toBe("Researcher");
    expect(items).toEqual(expect.arrayContaining(["Lesson Writer", "Zine Editor"]));
    // Agents that only take work from other agents are not offered.
    expect(items).not.toContain("Reviewer");
    await u.click(within(menu).getByRole("menuitem", { name: "Zine Editor" }));
    await waitFor(() => expect(path(router)).not.toBe(`/chat/${threadOf(AGENT.polResearch)}`));
    const id = path(router).split("/").pop()!;
    const made = (await (await api(server, `/threads/${id}`)).json()) as {
      agentId: string;
      isDefault: boolean;
    };
    expect(made).toMatchObject({ agentId: ZINE, isDefault: false });
    await waitFor(() => expect(saved()).toEqual([threadOf(AGENT.polResearch), id]));
    await waitFor(async () => {
      const tabs = (await strip()).getAllByRole("tab");
      expect(tabs).toHaveLength(2);
      expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    });
  });

  it("stays on Review and Settings with no tab selected, and a click returns to the chat", async () => {
    const u = user();
    save([CHAT.zineCover]);
    const { router } = renderApp("/review", polvera);
    await screen.findByRole("heading", { level: 1, name: "Review" });
    const tab = await (await strip()).findByRole("tab", { name: COVER });
    expect(tab).toHaveAttribute("aria-selected", "false");
    // Nothing selected: the first tab is the strip's one stop.
    expect(tab).toHaveAttribute("tabindex", "0");
    await u.click(screen.getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(path(router)).toBe("/settings"));
    expect(await selectedTab()).toBeUndefined();
    await u.click((await strip()).getByRole("tab", { name: COVER }));
    expect(path(router)).toBe(`/chat/${CHAT.zineCover}`);
  });

  it("handed-off work keeps its chat's tab selected", async () => {
    const session = (seed()[T.sessions] ?? []).find(
      (r) => (r as unknown as { spaceId: string }).spaceId === SPACE.polvera,
    ) as unknown as { id: string };
    renderApp(`/chat/${threadOf(AGENT.polLesson)}/work/${session.id}`, polvera);
    await waitFor(async () =>
      expect((await selectedTab())?.getAttribute("aria-label")).toMatch(/^Lesson Writer/),
    );
  });

  it("a background tab says in words that it works or needs your OK", async () => {
    save([threadOf(AGENT.polResearch), threadOf(AGENT.polLesson)]);
    renderApp(`/chat/${CHAT.zineCover}`, { ...polvera, resume: false });
    const tabs = await strip();
    const working = await tabs.findByRole("tab", { name: "Researcher, working" });
    // Its mark is the kit's row of three dots, not inside the one-glyph grid that stacked them.
    const dots = working.querySelector(".polvo-window-tab__mark .polvo-typing");
    expect(dots).toHaveClass("tab-mark--working");
    expect(dots).not.toHaveClass("tab-mark");
    expect(dots?.querySelectorAll(".polvo-typing__dot")).toHaveLength(3);
    expect(
      await tabs.findByRole("tab", { name: "Lesson Writer, needs your OK" }),
    ).toBeInTheDocument();
  });

  it("moves the per-agent tabs of before into the space's set, and removes them", async () => {
    localStorage.setItem(`polvo.chatTabs.${ZINE}`, JSON.stringify([CHAT.zineCover]));
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: COVER });
    expect(saved()).toEqual([CHAT.zineCover, CHAT.zineGlossary]);
    expect(localStorage.getItem(`polvo.chatTabs.${ZINE}`)).toBeNull();
  });

  it("the arrow keys move along the strip without opening anything", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    const glossary = await tabs.findByRole("tab", { name: GLOSSARY });
    glossary.focus();
    await u.keyboard("{ArrowRight}");
    expect(tabs.getByRole("tab", { name: COVER })).toHaveFocus();
    expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`);
    await u.keyboard("{Enter}");
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
  });
});

describe("reordering the tabs", () => {
  it("Space lifts a tab, the arrows move it, Space drops it; the order is kept in the browser", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineQuestions, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    const cover = await tabs.findByRole("tab", { name: COVER });
    cover.focus();
    await u.keyboard(" {ArrowRight}{ArrowRight} ");
    await waitFor(() =>
      expect(saved()).toEqual([CHAT.zineQuestions, CHAT.zineGlossary, CHAT.zineCover]),
    );
    expect((await names()).map((n) => n?.split(",")[1]?.trim().slice(0, 5))).toEqual([
      "Reade",
      "Gloss",
      "Cover",
    ]);
    expect(tabs.getByRole("tab", { name: COVER })).toHaveFocus();
    // Space on a tab lifts it; it did not open it.
    expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`);
    // The stored shape is the same: polvo.tabs.v1.<space>, order = array order.
    expect(JSON.parse(localStorage.getItem(KEY)!).v).toBe(1);
  });

  it("Escape puts a lifted tab back; Enter still opens a tab", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    const cover = await tabs.findByRole("tab", { name: COVER });
    cover.focus();
    await u.keyboard(" {ArrowRight}{Escape}");
    expect(saved()).toEqual([CHAT.zineCover, CHAT.zineGlossary]);
    await u.keyboard("{Enter}");
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
  });

  it("another window's new order shows through the storage event; a new chat opens at the end", async () => {
    save([CHAT.zineCover, CHAT.zineGlossary]);
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: COVER });
    save([CHAT.zineGlossary, CHAT.zineCover]);
    fireEvent(window, new StorageEvent("storage", { key: KEY }));
    await waitFor(async () => expect((await names())[0]).toMatch(GLOSSARY));
  });
});

describe("the keys for the tabs", () => {
  const alt = (code: string, key: string) =>
    fireEvent.keyDown(document.body, { key, code, altKey: true });

  it("Alt+. and Alt+, go to the next and previous tab, and wrap", async () => {
    save([CHAT.zineCover, CHAT.zineQuestions, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: COVER });
    alt("Period", "≥");
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
    expect(router.state.historyAction).toBe("PUSH");
    alt("Comma", "≤");
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    alt("Comma", "≤");
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineQuestions}`));
  });

  it("from a screen that is not a chat, Alt+. goes to the chat looked at last", async () => {
    save([CHAT.zineCover, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineCover}`, polvera);
    await (await strip()).findByRole("tab", { name: COVER });
    await waitFor(() => expect(parseTabs(localStorage.getItem(KEY))[0]!.at).toBeGreaterThan(1));
    void router.navigate("/review");
    await screen.findByRole("heading", { level: 1, name: "Review" });
    alt("Period", ".");
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
  });

  it("Alt+W closes the selected tab", async () => {
    save([CHAT.zineCover, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineCover}`, polvera);
    await (await strip()).findByRole("tab", { name: GLOSSARY });
    alt("KeyW", "∑");
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    expect(saved()).toEqual([CHAT.zineGlossary]);
  });

  it("does nothing with a sheet or a menu open, or with another modifier", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: COVER });
    fireEvent.keyDown(document.body, { key: ".", code: "Period", altKey: true, ctrlKey: true });
    fireEvent.keyDown(document.body, { key: ".", code: "Period", altKey: true, shiftKey: true });
    fireEvent.keyDown(document.body, { key: "k", code: "KeyK", ctrlKey: true });
    await screen.findByRole("dialog");
    alt("Period", ".");
    alt("KeyW", "w");
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await u.click(within(bar()).getByRole("button", { name: "Open chats" }));
    await screen.findByRole("menu", { name: "Open chats" });
    alt("Period", ".");
    expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`);
    expect(saved()).toEqual([CHAT.zineCover, CHAT.zineGlossary]);
  });
});

describe("the sidebar row on an agent's other chat", () => {
  /**
   * The mock with enough new chats that the Zine Editor's older ones are on neither list the app
   * reads: the first page of its chats (20) and the sidebar's newest five.
   */
  async function withNewerChats(at: string) {
    const server = startMockServer();
    for (let i = 0; i < 21; i++)
      await api(server, `/agents/${ZINE}/threads`, { method: "POST", body: "{}" });
    setActiveSpaceId(SPACE.polvera);
    return { ...mountApp(at), server };
  }

  it("stays lit on a chat the sidebar lists", async () => {
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const link = await within(await roster()).findByRole("link", { name: /^Zine Editor/ });
    await waitFor(() => expect(link).toHaveAttribute("aria-current", "page"));
  });

  it("stays lit on an older chat the sidebar does not list, which gets its tab too", async () => {
    await withNewerChats(`/chat/${CHAT.zineRetro}`);
    const link = await within(await roster()).findByRole("link", { name: /^Zine Editor/ });
    await waitFor(() => expect(link).toHaveAttribute("aria-current", "page"));
    expect(
      await (await strip()).findByRole("tab", { name: /^Zine Editor, Issue 2 retrospective/ }),
    ).toHaveAttribute("aria-selected", "true");
  });
});

describe("on a phone", () => {
  const phone = { ...polvera, viewport: "phone" as const };
  const header = () =>
    within(screen.getByRole("main").querySelector<HTMLElement>(".polvo-screen__bar")!);

  it("has no strip; the chat's header lists the open chats, and picking one replaces the entry", async () => {
    const u = user();
    save([CHAT.zineCover, CHAT.zineGlossary]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, phone);
    await screen.findByTestId("thread-face", {}, { timeout: 3000 });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(document.querySelector(".shell__bar")).toBeNull();
    await u.click(await header().findByRole("button", { name: "Open chats, 2" }));
    await u.click(
      await screen.findByRole("menuitem", { name: "Zine Editor · Cover ideas for issue 3" }),
    );
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineCover}`));
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("the header is one row: the agent's name, the chat's title and the status, never the description", async () => {
    renderApp(`/chat/${CHAT.zineGlossary}`, phone);
    await screen.findByTestId("thread-face", {}, { timeout: 3000 });
    expect(header().getByRole("heading", { level: 1, name: "Zine Editor" })).toBeInTheDocument();
    const sub = () => screen.getByRole("main").querySelector(".polvo-screen__subtitle");
    expect(sub()).toHaveTextContent(/^Glossary for the zine$/);
    // One open chat: the button has no count.
    expect(header().getByRole("button", { name: "Open chats" })).toBeInTheDocument();
    expect(header().queryByRole("button", { name: /^New chat/ })).toBeNull();
  });

  it("the main chat's sub-line is its status alone, and nothing while idle", async () => {
    renderApp(`/chat/${threadOf(AGENT.polLesson)}`, { ...phone, resume: false });
    await screen.findByTestId("thread-face", {}, { timeout: 3000 });
    expect(header().getByRole("heading", { level: 1, name: "Lesson Writer" })).toBeInTheDocument();
    const sub = () => screen.getByRole("main").querySelector(".polvo-screen__subtitle");
    await waitFor(() => expect(sub()).toHaveTextContent(/^Needs your OK$/));
  });
});
