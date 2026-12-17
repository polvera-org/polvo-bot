// Splitting (multiplexing blueprint 2.3, 2.5 and 2.12, step 10): Split right and Split below from
// the top bar and a pane header, the empty pane and how an address fills it, `/tabs/<tabId>`, the
// 8-pane cap and the readable-size guard (240 x 150 px a half).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { setStageSize } from "../src/layout/panes/stageSize";
import { leavesOf } from "../src/layout/panes/tree";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";
import { layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");

const stage = () => document.getElementById("shell-stage")!;
const bar = () => document.querySelector<HTMLElement>(".shell__bar")!;
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const layout = () => storedLayout(SPACE.polvera);
type Server = { fetch: (url: string, init?: RequestInit) => Promise<Response> };
const inSpace = { headers: { "x-space-id": SPACE.polvera } };
/** How many open chats an agent has, as its chat list reads them. */
const chatCount = async (server: Server, agentId: string) =>
  (
    (await (await server.fetch(`/api/agents/${agentId}/threads?limit=100`, inSpace)).json()) as {
      items: unknown[];
    }
  ).items.length;
/** A second chat with an agent, made through the mock API. */
const newChat = async (server: Server, agentId: string, title: string) => {
  const res = await server.fetch(`/api/agents/${agentId}/threads`, {
    method: "POST",
    headers: { ...inSpace.headers, "content-type": "application/json" },
    body: JSON.stringify({ title }),
  });
  return ((await res.json()) as { id: string }).id;
};

afterEach(() => setStageSize(null));

describe("splitting", () => {
  it("Split right in the top bar turns a plain tab into a group with an empty pane, active", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    const box = await screen.findByPlaceholderText("Message Zine Editor");
    // a plain tab: no count, the split buttons
    expect(within(bar()).queryByText(/of 8 panes/)).toBeNull();
    // no key is promised until the keyboard map binds one (step 11a)
    for (const name of ["Split right", "Split below"]) {
      expect(within(bar()).getByRole("button", { name })).toHaveAttribute("title", name);
    }
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    const tab = layout().tabs[0]!;
    expect(tab.root).toMatchObject({ t: "split", dir: "row", sizes: [0.5, 0.5] });
    expect(path(router)).toBe(`/tabs/${tab.id}`);
    expect(router.state.historyAction).toBe("REPLACE");
    expect(await screen.findByRole("heading", { name: "Who do you need?" })).toBeInTheDocument();
    expect(within(bar()).getByText("2 of 8 panes")).toBeInTheDocument();
    // the chat beside it is the same screen, not a new one
    expect(screen.getByPlaceholderText("Message Zine Editor")).toBe(box);
    const active = stage().querySelector(".pane--active")!;
    expect(active).toHaveAttribute("data-leaf", tab.focus);
    expect(within(active as HTMLElement).getByText("New pane")).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe("New pane · Polvo"));
  });

  it("Split below in a pane header splits that pane, the other way", async () => {
    const u = user();
    const group = tabOf(1, row([leaf("zine", ZINE), leaf("research", RESEARCH)]));
    saveLayout(SPACE.polvera, layoutOf(group));
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Researcher");
    const research = stage().querySelector<HTMLElement>(`[data-leaf="${paneId("research")}"]`)!;
    await u.click(within(research).getByRole("button", { name: "Split below" }));
    const root = layout().tabs[0]!.root;
    expect(root).toMatchObject({ t: "split", dir: "row", sizes: [0.5, 0.5] });
    expect(root.t === "split" && root.kids[1]).toMatchObject({ t: "split", dir: "col" });
    expect(within(bar()).getByText("3 of 8 panes")).toBeInTheDocument();
  });

  it("a face opens that agent's chat picker; Back returns to the team and creates nothing", async () => {
    const u = user();
    const { server } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    const before = await chatCount(server, AGENT.polResearch);
    expect(before).toBeGreaterThan(0);
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    await u.click(await within(empty).findByRole("button", { name: /^Researcher/ }));
    const picker = await screen.findByRole("region", { name: "Open a chat with Researcher" });
    expect(await within(picker).findByText(/\(main chat\)$/)).toBeInTheDocument();
    // typed but not sent: still nothing made
    await u.type(within(picker).getByLabelText("New chat with Researcher"), "Half a thought");
    await u.click(within(picker).getByRole("button", { name: "Back to the team" }));
    expect(await screen.findByRole("region", { name: "Who do you need?" })).toBeInTheDocument();
    expect(await chatCount(server, AGENT.polResearch)).toBe(before);
    expect(leavesOf(layout().tabs[0]!.root).map((l) => l.c)).toEqual([ZINE, null]);
  });

  it("the picker leaves out chats open in this group; one picked opens beside them", async () => {
    const u = user();
    const { server } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    const other = await newChat(server, AGENT.polZine, "Cover ideas");
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    await u.click(await within(empty).findByRole("button", { name: /^Zine Editor/ }));
    const picker = await screen.findByRole("region", { name: "Open a chat with Zine Editor" });
    const list = await within(picker).findByRole("region", { name: "Chats with Zine Editor" });
    await within(list).findByRole("button", { name: "Cover ideas" });
    // the main chat is open in this group already: it is not offered
    expect(within(list).queryByText(/\(main chat\)$/)).toBeNull();
    expect(within(list).getAllByRole("listitem").length).toBeGreaterThan(1);
    await u.click(within(list).getByRole("button", { name: "Cover ideas" }));
    await waitFor(() =>
      expect(leavesOf(layout().tabs[0]!.root).map((l) => l.c)).toEqual([ZINE, other]),
    );
    expect(layout().tabs).toHaveLength(1);
    expect(await screen.findAllByPlaceholderText("Message Zine Editor")).toHaveLength(2);
  });

  it("a chat open in another group opens here too, that group untouched, its pane in the URL", async () => {
    const u = user();
    const other = tabOf(2, row([leaf("research", RESEARCH), leaf("review", REVIEW)]));
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("empty", null)]), { focus: "empty" }), other),
    );
    const group = layoutOf(tabOf(1, leaf("x", ZINE))).tabs[0]!.id;
    const { router } = renderApp(`/tabs/${group}`, polvera);
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    await u.click(await within(empty).findByRole("button", { name: /^Researcher/ }));
    const picker = await screen.findByRole("region", { name: "Open a chat with Researcher" });
    await u.click(await within(picker).findByRole("button", { name: /\(main chat\)$/ }));
    await waitFor(() => expect(router.state.location.search).toBe(`?pane=${paneId("empty")}`));
    expect(path(router)).toBe(`/chat/${RESEARCH}`);
    const tabs = layout().tabs;
    expect(tabs.map((t) => leavesOf(t.root).map((l) => l.c))).toEqual([
      [ZINE, RESEARCH],
      [RESEARCH, REVIEW],
    ]);
    expect(tabs[0]!.focus).toBe(paneId("empty"));
    // the strip's other group still goes to its own pane of that chat
    expect(tabs[1]).toEqual(other);
  });

  it("sending the picker's first message makes a new chat and opens it in the pane", async () => {
    const u = user();
    const { server } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    const before = await chatCount(server, AGENT.polZine);
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    await u.click(await within(empty).findByRole("button", { name: /^Zine Editor/ }));
    const picker = await screen.findByRole("region", { name: "Open a chat with Zine Editor" });
    await u.type(within(picker).getByLabelText("New chat with Zine Editor"), "Plan issue four");
    await u.click(within(picker).getByRole("button", { name: "Start chat" }));
    await waitFor(() => expect(leavesOf(layout().tabs[0]!.root)[1]!.c).not.toBeNull());
    const made = leavesOf(layout().tabs[0]!.root)[1]!.c!;
    expect(made).not.toBe(ZINE);
    expect(await chatCount(server, AGENT.polZine)).toBe(before + 1);
    expect(await screen.findByText("Plan issue four")).toBeInTheDocument();
    expect(await screen.findAllByPlaceholderText("Message Zine Editor")).toHaveLength(2);
  });

  /** The mock answers every message POST with `status` and `message` from here on. */
  const failSends = (server: Server, status: number, code: string, message: string) => {
    const real = server.fetch;
    (server as { fetch: Server["fetch"] }).fetch = (url, init) =>
      init?.method === "POST" && /\/messages$/.test(url)
        ? Promise.resolve(
            new Response(JSON.stringify({ error: { code, message } }), {
              status,
              headers: { "content-type": "application/json" },
            }),
          )
        : real(url, init);
    return () => ((server as { fetch: Server["fetch"] }).fetch = real);
  };

  /** Split, pick Zine Editor, type and send a first message in the picker. */
  const sendFirst = async (u: ReturnType<typeof user>) => {
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    await u.click(await within(empty).findByRole("button", { name: /^Zine Editor/ }));
    const picker = await screen.findByRole("region", { name: "Open a chat with Zine Editor" });
    const box = within(picker).getByLabelText("New chat with Zine Editor");
    await u.type(box, "Plan issue four");
    await u.click(within(picker).getByRole("button", { name: "Start chat" }));
    return { picker, box };
  };

  it("a first message refused for sure (409) leaves no chat, keeps the text and says why", async () => {
    const u = user();
    const { server } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    const before = await chatCount(server, AGENT.polZine);
    const restore = failSends(server, 409, "agent_paused", "Zine Editor is paused");
    const { picker, box } = await sendFirst(u);
    expect(
      await within(picker).findByText(
        "Zine Editor is paused. No chat was made; your message is still here.",
      ),
    ).toBeInTheDocument();
    expect(box).toHaveValue("Plan issue four");
    restore();
    expect(await chatCount(server, AGENT.polZine)).toBe(before);
    expect(leavesOf(layout().tabs[0]!.root).map((l) => l.c)).toEqual([ZINE, null]);
  });

  it("a first message that may have been stored (5xx) keeps the chat, opens it and says so", async () => {
    const u = user();
    const { server } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    const before = await chatCount(server, AGENT.polZine);
    const restore = failSends(server, 502, "unknown", "Bad gateway");
    await sendFirst(u);
    expect(
      await screen.findByText(
        "Couldn't tell whether your message was sent. The new chat is open: check it before sending again.",
      ),
    ).toBeInTheDocument();
    restore();
    expect(await chatCount(server, AGENT.polZine)).toBe(before + 1);
    await waitFor(() => expect(leavesOf(layout().tabs[0]!.root)[1]!.c).not.toBeNull());
  });

  it("8 panes is the limit: a ninth is refused with the mockup's sentence", async () => {
    const u = user();
    const eight = ["a", "b", "c", "d", "e", "f", "g", "h"].map((n, i) =>
      leaf(n, i === 0 ? ZINE : null),
    );
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, row(eight))));
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    const before = JSON.stringify(layout());
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    expect(
      await screen.findByText(
        "8 panes is the limit for one group. Close one first, or zoom the one you need.",
      ),
    ).toBeInTheDocument();
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("a split that would leave a half under 240 px wide or 150 px high is refused", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    // 470 px wide: halves of 235 px; 290 px high: halves of 145 px
    act(() => setStageSize({ w: 470, h: 290 }));
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    expect(
      await screen.findByText(
        "No room to split this pane sideways and keep both readable. Try the other direction or another pane.",
      ),
    ).toBeInTheDocument();
    await u.click(within(bar()).getByRole("button", { name: "Split below" }));
    expect(
      await screen.findByText(
        "No room to split this pane downwards and keep both readable. Try the other direction or another pane.",
      ),
    ).toBeInTheDocument();
    expect(layout().tabs[0]!.root.t).toBe("leaf");
    expect(path(router)).toBe(`/chat/${ZINE}`);
    // 480 x 300: exactly room for two halves
    act(() => setStageSize({ w: 480, h: 300 }));
    await u.click(within(bar()).getByRole("button", { name: "Split below" }));
    await waitFor(() => expect(layout().tabs[0]!.root.t).toBe("split"));
  });
});

describe("the empty pane's address", () => {
  const groupWithHole = () =>
    layoutOf(
      tabOf(1, row([leaf("zine", ZINE), leaf("empty", null)]), { focus: "empty" }),
      tabOf(2, leaf("review", REVIEW)),
    );
  const holeTab = () => groupWithHole().tabs[0]!.id;

  it("/tabs/<id> shows the tab with its empty pane active; a content picked next fills it", async () => {
    saveLayout(SPACE.polvera, groupWithHole());
    const { router } = renderApp(`/tabs/${holeTab()}`, polvera);
    expect(await screen.findByRole("heading", { name: "Who do you need?" })).toBeInTheDocument();
    expect(stage().querySelector(".pane--active")).toHaveAttribute("data-leaf", paneId("empty"));
    // a file opened from anywhere (the Folders tree, a link): it fills the empty active pane
    await act(() => router.navigate(`/folders/${WORKSPACE.polBook}/package.json`));
    await waitFor(() => {
      const root = layout().tabs[0]!.root;
      expect(root.t === "split" && root.kids[1]).toMatchObject({ id: paneId("empty"), c: PKG });
    });
    expect(layout().tabs).toHaveLength(2);
  });

  it("an empty pane left in a tab that is not on stage is not filled: a new tab opens", async () => {
    saveLayout(SPACE.polvera, groupWithHole());
    const { router } = renderApp(`/chat/${REVIEW}`, polvera);
    await screen.findByPlaceholderText("Message Reviewer");
    await act(() => router.navigate(`/chat/${RESEARCH}`));
    await waitFor(() => expect(layout().tabs).toHaveLength(3));
    const root = layout().tabs[0]!.root;
    expect(root.t === "split" && root.kids[1]).toMatchObject({ c: null });
  });

  it("/tabs/<id> of a tab whose focus pane has a content goes to it; of no tab, home", async () => {
    saveLayout(SPACE.polvera, groupWithHole());
    const review = groupWithHole().tabs[1]!.id;
    const { router } = renderApp(`/tabs/${review}`, polvera);
    await waitFor(() => expect(path(router)).toBe(`/chat/${REVIEW}`));
    expect(router.state.historyAction).toBe("REPLACE");
    await act(() => router.navigate("/tabs/0b0e5f6e-3c1d-4a53-9a55-00000000ffff"));
    await waitFor(() => expect(path(router)).toBe("/"));
  });

  it("a press in the empty pane makes it active and keeps it so", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("empty", null)]), { focus: "zine" })),
    );
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    fireEvent.pointerDown(empty);
    await waitFor(() => expect(path(router)).toBe(`/tabs/${holeTab()}`));
    // the address is not bounced back to the chat
    await new Promise((r) => setTimeout(r, 50));
    expect(path(router)).toBe(`/tabs/${holeTab()}`);
    expect(layout().tabs[0]!.focus).toBe(paneId("empty"));
  });
});
