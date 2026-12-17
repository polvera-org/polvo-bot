// The pane host (multiplexing blueprint 2.6, step 10): the tab on stage drawn as its tree of
// panes, each screen kept mounted while the tree around it changes.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { assignKeys, NO_KEYS } from "../src/layout/panes/hosts";
import { closeLeaf } from "../src/layout/panes/ops";
import { layoutStore } from "../src/layout/panes/store";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fileTabId } from "../src/routes/folders/urls";
import { renderApp } from "./helpers";
import { col, layoutOf, leaf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const LESSON = threadOf(AGENT.polReview);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");

const composer = (agent: string) => screen.findByPlaceholderText(`Message ${agent}`);
const stage = () => document.getElementById("shell-stage")!;
const separators = () => within(stage()).queryAllByRole("separator");

/** Zine Editor beside (package.json over Researcher), and a plain Reviewer tab. */
const tabsRefactor = () =>
  layoutOf(
    tabOf(1, row([leaf("zine", ZINE), col([leaf("pkg", PKG), leaf("research", RESEARCH)])]), {
      name: "Tabs refactor",
    }),
    tabOf(2, leaf("lesson", LESSON)),
  );

describe("pane keys", () => {
  it("a pane keeps its key; a plain tab after a plain tab takes its key; a group's new panes their own", () => {
    const a = assignKeys(NO_KEYS, ["A"]);
    expect(a.byLeaf).toEqual({ A: "pane:A" });
    // the same panes: the same object
    expect(assignKeys(a, ["A"])).toBe(a);
    // another plain tab: its screen takes the place of the first one's
    const b = assignKeys(a, ["B"]);
    expect(b.byLeaf).toEqual({ B: "pane:A" });
    // a split: the pane keeps its key, the new one gets its own
    const split = assignKeys(b, ["B", "C"]);
    expect(split.byLeaf).toEqual({ B: "pane:A", C: "pane:C" });
    expect(split.solo).toBeNull();
    // closed down to one: still its own key
    const back = assignKeys(split, ["C"]);
    expect(back.byLeaf).toEqual({ C: "pane:C" });
    // a group after a group: nothing inherited
    expect(assignKeys(split, ["D", "E"]).byLeaf).toEqual({ D: "pane:D", E: "pane:E" });
  });
});

describe("the pane host", () => {
  it("a plain tab is its one pane: no pane header, no border, the screen as before", async () => {
    saveLayout(SPACE.polvera, tabsRefactor());
    renderApp(`/chat/${LESSON}`, polvera);
    expect(await composer("Reviewer")).toBeInTheDocument();
    expect(separators()).toHaveLength(0);
    expect(stage().querySelector(".pane--group")).toBeNull();
    expect(stage().querySelectorAll(".pane")).toHaveLength(1);
  });

  it("a chat inside a group shows the whole group, on a reload too", async () => {
    saveLayout(SPACE.polvera, tabsRefactor());
    renderApp(`/chat/${RESEARCH}`, polvera);
    expect(await composer("Researcher")).toBeInTheDocument();
    expect(await composer("Zine Editor")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        stage().querySelector('.file-screen, [data-leaf="p_pkg000"] .polvo-screen'),
      ).not.toBeNull(),
    );
    // Zine Editor | (package.json / Researcher): a border in the row, one in the column
    expect(separators()).toHaveLength(2);
    // each border is named by the panes it lies between, never all after the group
    expect(separators().map((d) => d.getAttribute("aria-label"))).toEqual([
      "Resize between Zine Editor and package.json",
      "Resize between package.json and Researcher",
    ]);
    expect(stage().querySelectorAll(".pane--group")).toHaveLength(3);
  });

  it("only the tab on stage is mounted", async () => {
    saveLayout(SPACE.polvera, tabsRefactor());
    renderApp(`/chat/${ZINE}`, polvera);
    expect(await composer("Zine Editor")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Message Reviewer")).toBeNull();
    expect(document.querySelectorAll(".pane-host")).toHaveLength(3);
  });

  it("a pane keeps its screen, its draft and its focus when the tree around it changes", async () => {
    saveLayout(SPACE.polvera, tabsRefactor());
    renderApp(`/chat/${ZINE}`, polvera);
    const box = await composer("Zine Editor");
    fireEvent.change(box, { target: { value: "half a thought" } });
    box.focus();
    const groupId = tabsRefactor().tabs[0]!.id;
    // The column closes down to one pane, then the row: the Zine Editor ends alone.
    act(() => void layoutStore.change(SPACE.polvera, (l) => closeLeaf(l, groupId, paneId("pkg"))));
    await waitFor(() => expect(separators()).toHaveLength(1));
    act(
      () =>
        void layoutStore.change(SPACE.polvera, (l) => closeLeaf(l, groupId, paneId("research"))),
    );
    await waitFor(() => expect(separators()).toHaveLength(0));
    expect(screen.getByPlaceholderText("Message Zine Editor")).toBe(box);
    expect(box).toHaveValue("half a thought");
    expect(document.activeElement).toBe(box);
  });
});

describe("pane headers and the active pane", () => {
  it("each pane of a group has a header with its name; the one the address names is active", async () => {
    saveLayout(SPACE.polvera, tabsRefactor());
    renderApp(`/chat/${RESEARCH}`, polvera);
    await composer("Researcher");
    const panes = await waitFor(() => {
      const all = [...stage().querySelectorAll<HTMLElement>(".pane--group")];
      expect(all).toHaveLength(3);
      return all;
    });
    const heads = panes.map((p) => p.querySelector(".pane__head")?.textContent);
    expect(heads).toEqual(["Zine Editor", "package.jsonbook", "Researcher"]);
    const active = stage().querySelectorAll(".pane--active");
    expect(active).toHaveLength(1);
    expect(active[0]).toHaveAttribute("data-leaf", paneId("research"));
    expect(active[0]).toHaveAttribute("aria-current", "true");
  });

  it("a press in another pane makes it active: the address is its content, replaced", async () => {
    saveLayout(SPACE.polvera, tabsRefactor());
    const { router } = renderApp(`/chat/${RESEARCH}`, polvera);
    await composer("Researcher");
    const zine = stage().querySelector<HTMLElement>(`[data-leaf="${paneId("zine")}"]`)!;
    fireEvent.pointerDown(zine.querySelector(".pane__body")!);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${ZINE}`));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(zine).toHaveClass("pane--active");
    // the file pane by keyboard: a focus inside it is enough
    const pkg = stage().querySelector<HTMLElement>(`[data-leaf="${paneId("pkg")}"]`)!;
    await waitFor(() => expect(pkg.querySelector(".pane__body button")).not.toBeNull());
    act(() => pkg.querySelector<HTMLElement>(".pane__body button")!.focus());
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/folders/${WORKSPACE.polBook}/package.json`),
    );
    expect(router.state.historyAction).toBe("REPLACE");
    // the layout keeps the focus pane for the next time the tab is selected
    expect(storedLayout(SPACE.polvera).tabs[0]!.focus).toBe(paneId("pkg"));
  });

  it("the top bar holds the active pane's controls only", async () => {
    saveLayout(SPACE.polvera, tabsRefactor());
    const { router } = renderApp(`/chat/${RESEARCH}`, polvera);
    await composer("Researcher");
    const bar = () => document.querySelector<HTMLElement>(".shell-bar__context")!;
    await waitFor(() => expect(bar().childElementCount).toBeGreaterThan(0));
    // the chat's own controls, once: a chat draws no bar of its own to lift on a wide screen
    expect(within(bar()).getAllByRole("button", { name: "Call Researcher" })).toHaveLength(1);
    const before = bar().innerHTML;
    fireEvent.pointerDown(stage().querySelector(`[data-leaf="${paneId("pkg")}"] .pane__body`)!);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/folders/${WORKSPACE.polBook}/package.json`),
    );
    await waitFor(() => expect(bar().innerHTML).not.toBe(before));
    // one screen's controls at a time
    expect(bar().querySelectorAll('[aria-label="Refresh"]').length).toBeLessThanOrEqual(1);
  });
});
