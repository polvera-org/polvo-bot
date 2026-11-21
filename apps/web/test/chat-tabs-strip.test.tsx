import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, AUTOMATION, routineThread, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { readTabs } from "../src/routes/chat/tabs";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { mountApp, renderApp, startMockServer } from "./helpers";

/*
 * The tab strip above a chat (`ChatTabs`), on the mock: which chats it shows, what closing and
 * "+" do, where it is left out, and the sidebar row it keeps lit.
 */

const polvera = { spaceId: SPACE.polvera };
const ZINE = AGENT.polZine;
type Server = ReturnType<typeof startMockServer>;

function api(server: Server, path: string, init: RequestInit = {}) {
  return server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
  });
}

const saveTabs = (ids: string[]) =>
  localStorage.setItem(`polvo.chatTabs.${ZINE}`, JSON.stringify(ids));
const strip = async () => within(await screen.findByTestId("chat-tabs", {}, { timeout: 3000 }));
const tabNames = async () => (await strip()).getAllByRole("tab").map((t) => t.textContent);

/**
 * The mock with enough new chats that the Zine Editor's older ones are on neither list the strip
 * reads: the first page of its chats (20) and the sidebar's newest five.
 */
async function withNewerChats(path: string) {
  const server = startMockServer();
  for (let i = 0; i < 21; i++)
    await api(server, `/agents/${ZINE}/threads`, { method: "POST", body: "{}" });
  setActiveSpaceId(SPACE.polvera);
  return { ...mountApp(path), server };
}

describe("the chat tab strip", () => {
  it("opens the chat on screen as the selected tab, and saves it", async () => {
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tab = await (await strip()).findByRole("tab", { name: "Glossary for the zine" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(readTabs(ZINE)).toEqual([CHAT.zineGlossary]);
  });

  it("opens a chat outside the loaded lists too, and keeps a saved one until it is read", async () => {
    saveTabs([CHAT.zineWebPost, CHAT.zineTagline]);
    await withNewerChats(`/chat/${CHAT.zineRetro}`);
    const tabs = await strip();
    const current = await tabs.findByRole("tab", { name: "Issue 2 retrospective" });
    expect(current).toHaveAttribute("aria-selected", "true");
    // Read on its own, it keeps its tab; the archived one drops out.
    expect(
      await tabs.findByRole("tab", { name: "Animated web post for page 5" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(tabs.queryByRole("tab", { name: "Old tagline brainstorm" })).toBeNull(),
    );
    expect(tabs.queryByRole("tab", { name: "…" })).toBeNull();
  });

  it("drops a saved tab whose chat is deleted", async () => {
    const missing = "00000000-0000-4000-8000-00000000dead";
    saveTabs([missing, CHAT.zineCover]);
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: "Cover ideas for issue 3" });
    await waitFor(() => expect(tabs.queryByRole("tab", { name: "…" })).toBeNull());
  });

  it("closing the tab on screen goes to the next tab, and it stays closed after a reload", async () => {
    const u = user();
    saveTabs([CHAT.zineCover, CHAT.zineQuestions, CHAT.zineGlossary]);
    const { router, unmount } = renderApp(`/chat/${CHAT.zineQuestions}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: "Reader questions from the newsletter" });
    await u.click(
      tabs.getByRole("button", { name: 'Close the tab "Reader questions from the newsletter"' }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${CHAT.zineGlossary}`));
    const next = await strip();
    expect(await next.findByRole("tab", { name: "Glossary for the zine" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(next.queryByRole("tab", { name: "Reader questions from the newsletter" })).toBeNull();
    expect(readTabs(ZINE)).toEqual([CHAT.zineCover, CHAT.zineGlossary]);

    unmount();
    mountApp(`/chat/${CHAT.zineGlossary}`);
    const again = await strip();
    await again.findByRole("tab", { name: "Glossary for the zine" });
    expect(again.queryByRole("tab", { name: "Reader questions from the newsletter" })).toBeNull();
  });

  it("closing the last tab on screen goes to the main chat", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${CHAT.zineCover}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: "Cover ideas for issue 3" });
    await u.click(tabs.getByRole("button", { name: 'Close the tab "Cover ideas for issue 3"' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${threadOf(ZINE)}`));
    expect(readTabs(ZINE)).toEqual([]);
  });

  it("archiving a chat closes its tab", async () => {
    const u = user();
    saveTabs([CHAT.zineCover]);
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: "Glossary for the zine" });
    await u.click(await screen.findByRole("button", { name: "Chat options" }));
    await u.click(await screen.findByRole("menuitem", { name: "Archive this chat" }));
    await waitFor(() => expect(readTabs(ZINE)).toEqual([CHAT.zineCover]));
    await waitFor(() =>
      expect(tabs.queryByRole("tab", { name: "Glossary for the zine" })).toBeNull(),
    );
  });

  it("+ starts a chat with the agent and opens it as the selected tab", async () => {
    const u = user();
    const { router, server } = renderApp(`/chat/${threadOf(ZINE)}`, polvera);
    const tabs = await strip();
    await u.click(tabs.getByRole("button", { name: "New chat with Zine Editor" }));
    await waitFor(() => expect(router.state.location.pathname).not.toBe(`/chat/${threadOf(ZINE)}`));
    const id = router.state.location.pathname.split("/").pop()!;
    const made = (await (await api(server, `/threads/${id}`)).json()) as {
      agentId: string;
      isDefault: boolean;
    };
    expect(made).toMatchObject({ agentId: ZINE, isDefault: false });
    // The new chat's own strip: its tab is the selected one, after the agent's.
    await waitFor(() => expect(readTabs(ZINE)).toEqual([id]));
    await waitFor(async () => {
      const all = (await strip()).getAllByRole("tab");
      expect(all).toHaveLength(2);
      expect(all[1]).toHaveAttribute("aria-selected", "true");
    });
  });

  it("arrow keys move between tabs", async () => {
    const u = user();
    saveTabs([CHAT.zineCover]);
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    const glossary = await tabs.findByRole("tab", { name: "Glossary for the zine" });
    expect(await tabNames()).toHaveLength(3);
    glossary.focus();
    await u.keyboard("{ArrowRight}");
    // Past the last tab: back to the agent.
    expect(tabs.getAllByRole("tab")[0]).toHaveFocus();
    await u.keyboard("{ArrowRight}");
    expect(tabs.getByRole("tab", { name: "Cover ideas for issue 3" })).toHaveFocus();
    await u.keyboard("{ArrowLeft}");
    expect(tabs.getAllByRole("tab")[0]).toHaveFocus();
  });
});

describe("where the strip is left out", () => {
  it("not on a routine's thread", async () => {
    renderApp(`/chat/${routineThread(AUTOMATION.digest)}`, polvera);
    await screen.findAllByTestId("routine-run", {}, { timeout: 3000 });
    expect(screen.queryByTestId("chat-tabs")).toBeNull();
  });

  it("not on a child's chat", async () => {
    renderApp(`/chat/${CHILD_CHAT.queued}`, polvera);
    await screen.findByTestId("parent-link", {}, { timeout: 3000 });
    expect(screen.queryByTestId("chat-tabs")).toBeNull();
  });

  it("not on a deleted agent's chat", async () => {
    const server = startMockServer();
    // The mock does not model a deleted agent; the server marks its chats `agentDeleted`.
    const real = server.fetch;
    server.fetch = async (url, init) => {
      const res = await real(url, init);
      if (!String(url).endsWith(`/threads/${CHAT.zineCover}/messages`) || !res.ok) return res;
      const body = (await res.json()) as { thread: Record<string, unknown> };
      const thread = { ...body.thread, agentDeleted: true };
      return new Response(JSON.stringify({ ...body, thread }), {
        status: res.status,
        headers: res.headers,
      });
    };
    setActiveSpaceId(SPACE.polvera);
    mountApp(`/chat/${CHAT.zineCover}`);
    await screen.findByText(/was deleted\. This chat stays here to read/, {}, { timeout: 3000 });
    expect(screen.queryByTestId("chat-tabs")).toBeNull();
  });
});

describe("the sidebar row on an agent's other chat", () => {
  const roster = () => screen.findByRole("complementary", { name: "Chats" });

  it("stays lit on a chat the sidebar lists", async () => {
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const link = await within(await roster()).findByRole("link", { name: /^Zine Editor/ });
    await waitFor(() => expect(link).toHaveAttribute("aria-current", "page"));
  });

  it("stays lit on an older chat the sidebar does not list", async () => {
    await withNewerChats(`/chat/${CHAT.zineRetro}`);
    const link = await within(await roster()).findByRole("link", { name: /^Zine Editor/ });
    await waitFor(() => expect(link).toHaveAttribute("aria-current", "page"));
  });
});
