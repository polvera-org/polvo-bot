// Which panes count as on screen when the layout drops gone things (multiplexing blueprint, section
// 3 "Gone things"): every pane of the tab on stage, a pane hidden by zoom too. An archived chat on
// screen keeps its pane; off screen it closes. A deleted chat closes wherever it is, and when it
// was the pane the address names, the address follows the tab.
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { clearZooms, setZoom } from "../src/layout/panes/zoom";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { renderApp } from "./helpers";
import { layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const REVIEW = threadOf(AGENT.polReview);
const ZINE = threadOf(AGENT.polZine);
// archived in the mock
const TAGLINE = CHAT.zineTagline;
const MISSING = "00000000-0000-4000-8000-00000000dead";

const layout = () => storedLayout(SPACE.polvera);
const contents = () =>
  layout().tabs.map(
    (t) =>
      JSON.stringify(t.root)
        .match(/"c":"[^"]*"/g)
        ?.join(" ") ?? "",
  );
/** Long enough for the chat list to be read and a prune to have happened. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 400)));

afterEach(() => clearZooms());

describe("archived chats and the tab on stage", () => {
  const group = () =>
    layoutOf(
      tabOf(1, row([leaf("rev", REVIEW), leaf("tag", TAGLINE)]), { focus: "rev" }),
      tabOf(2, leaf("zine", ZINE)),
    );

  it("an archived chat in a pane of the group on stage that is not the active one stays", async () => {
    saveLayout(SPACE.polvera, group());
    renderApp(`/chat/${REVIEW}`, polvera);
    await screen.findByPlaceholderText("Message Reviewer");
    await screen.findByTestId("thread-archived");
    await settle();
    expect(layout().tabs[0]!.root.t).toBe("split");
    expect(contents()[0]).toContain(TAGLINE);
  });

  it("hidden by a zoom it is still on screen: it stays", async () => {
    saveLayout(SPACE.polvera, group());
    setZoom(group().tabs[0]!.id, paneId("rev"));
    renderApp(`/chat/${REVIEW}`, polvera);
    expect(await screen.findByText("Zoomed · pane 1 of 2")).toBeInTheDocument();
    await settle();
    expect(contents()[0]).toContain(TAGLINE);
  });

  it("in a group that is not on stage it closes, and the group is a plain tab again", async () => {
    saveLayout(SPACE.polvera, group());
    renderApp(`/chat/${ZINE}`, polvera);
    await screen.findByPlaceholderText("Message Zine Editor");
    await waitFor(() => expect(contents()[0]).not.toContain(TAGLINE));
    expect(layout().tabs[0]!.root).toMatchObject({ t: "leaf", c: REVIEW });
  });
});

describe("a deleted chat in the pane the address names", () => {
  it("closes, and the address moves to the pane that took its place, replaced", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("dead", MISSING), leaf("zine", ZINE)]), { focus: "dead" })),
    );
    const { router } = renderApp(`/chat/${MISSING}`, polvera);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${ZINE}`));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(layout().tabs[0]!.root).toMatchObject({ t: "leaf", c: ZINE });
    expect(await screen.findByPlaceholderText("Message Zine Editor")).toBeInTheDocument();
  });
});
