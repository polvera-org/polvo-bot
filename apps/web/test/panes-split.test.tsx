// Splitting (multiplexing blueprint 2.3, 2.5 and 2.12, step 10): Split right and Split below from
// the top bar and a pane header, the empty pane and how an address fills it, `/tabs/<tabId>`, the
// 8-pane cap and the readable-size guard (240 x 150 px a half).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { setStageSize } from "../src/layout/panes/stageSize";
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

  it("a face in the empty pane opens that agent's chat in it", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    await u.click(within(bar()).getByRole("button", { name: "Split right" }));
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    await u.click(await within(empty).findByRole("button", { name: /^Researcher/ }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${RESEARCH}`));
    expect(await screen.findByPlaceholderText("Message Researcher")).toBeInTheDocument();
    const tabs = layout().tabs;
    expect(tabs).toHaveLength(1);
    const root = tabs[0]!.root;
    expect(root.t === "split" && root.kids.map((k) => k.t === "leaf" && k.c)).toEqual([
      ZINE,
      RESEARCH,
    ]);
  });

  it("a face moves a chat open in another tab into the empty pane", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), leaf("empty", null)]), { focus: "empty" }),
        tabOf(2, leaf("research", RESEARCH)),
      ),
    );
    const group = layoutOf(tabOf(1, leaf("x", ZINE))).tabs[0]!.id;
    const { router } = renderApp(`/tabs/${group}`, polvera);
    const empty = await screen.findByRole("region", { name: "Who do you need?" });
    await u.click(await within(empty).findByRole("button", { name: /^Researcher/ }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${RESEARCH}`));
    // one place only: its own tab is gone, it is in the group now
    await waitFor(() => expect(layout().tabs).toHaveLength(1));
    expect(layout().tabs[0]!.focus).toBe(paneId("empty"));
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
