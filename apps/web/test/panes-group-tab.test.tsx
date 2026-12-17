// The group tab in the strip (multiplexing blueprint 2.11, "Group tab"): the layout glyph, the
// name (typed or automatic), the pane count and the worst state inside.
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { groupState } from "../src/layout/TabStrip";
import type { StagePane } from "../src/layout/panes/useStage";
import type { OpenChat } from "../src/layout/useTabThreads";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";
import { col, layoutOf, leaf, row, tabOf } from "./panes-host-helpers";
import { saveLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const REVIEW = threadOf(AGENT.polReview);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");

const strip = async () => within(await screen.findByRole("tablist", { name: "Open chats" }));

const pane = (face: OpenChat["face"], unread = 0, label: string = face): StagePane => ({
  leafId: `p_${label}`.padEnd(8, "0"),
  content: label,
  chat: { face, unread, label, status: `is ${face}`, kind: "agent" } as OpenChat,
});

describe("a group's worst state", () => {
  it("needs you, then failed, then working, then the unread total; an empty pane counts for nothing", () => {
    const empty: StagePane = { leafId: "p_empty0", content: null, chat: null };
    const all = [pane("done", 2), pane("working"), pane("failed"), pane("needs-you"), empty];
    expect(groupState(all)).toMatchObject({ face: "needs-you", chat: { label: "needs-you" } });
    expect(groupState(all.slice(0, 3))).toMatchObject({ face: "failed" });
    expect(groupState(all.slice(0, 2))).toMatchObject({ face: "working" });
    expect(groupState([pane("done", 2, "a"), pane("done", 3, "b"), empty])).toEqual({
      face: "done",
      unread: 5,
      chat: null,
    });
    expect(groupState([pane("idle"), empty])).toEqual({ face: "idle", unread: 0, chat: null });
  });
});

describe("the group tab", () => {
  it("shows the glyph, the typed name and the pane count, selected while one of its panes is", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), col([leaf("pkg", PKG), leaf("research", RESEARCH)])]), {
          name: "Tabs refactor",
        }),
        tabOf(2, leaf("review", REVIEW)),
      ),
    );
    renderApp(`/chat/${RESEARCH}`, polvera);
    const tab = await (
      await strip()
    ).findByRole("tab", { name: /^Tabs refactor, group of 3 panes/ });
    expect(tab).toHaveAttribute("aria-selected", "true");
    // the glyph draws the three panes
    expect(tab.querySelectorAll(".polvo-pane-glyph rect")).toHaveLength(3);
    expect(within(tab).getByTitle("3 panes")).toHaveTextContent("3");
    expect(within(tab).getByText("Tabs refactor")).toBeInTheDocument();
    // the plain tab beside it is as it was
    const plain = (await strip()).getByRole("tab", { name: /^Reviewer/ });
    expect(plain).toHaveAttribute("aria-selected", "false");
    expect(plain.querySelector(".polvo-pane-glyph")).toBeNull();
  });

  it("an unnamed group is called after its panes; selecting it goes to its focus pane", async () => {
    const u = user();
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { focus: "pkg" }),
        tabOf(2, leaf("review", REVIEW)),
      ),
    );
    const { router } = renderApp(`/chat/${REVIEW}`, polvera);
    const tab = await (
      await strip()
    ).findByRole("tab", { name: /^Zine Editor \+ package\.json, group of 2 panes/ });
    await u.click(tab);
    expect(router.state.location.pathname).toBe(`/folders/${WORKSPACE.polBook}/package.json`);
    expect(tab).toHaveAttribute("aria-selected", "true");
  });

  it("the open chats menu lists a group by its name and size", async () => {
    const u = user();
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]))));
    renderApp(`/chat/${ZINE}`, polvera);
    await strip();
    await u.click(screen.getByRole("button", { name: "Open chats" }));
    expect(
      await screen.findByRole("menuitem", {
        name: /^Zine Editor \+ package\.json, group of 2 panes/,
      }),
    ).toBeInTheDocument();
  });
});
