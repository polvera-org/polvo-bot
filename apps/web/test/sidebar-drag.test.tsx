// Dragging from the sidebars onto the stage (#824, docs/plans/workspace-files-sidebar.design.md
// step 3): an agent's row or a chat of its fold (left), a file (right) onto a pane's edge, an empty
// pane, a group's filled centre, or the empty stage. The words of the preview match the outcome,
// a plain tab's centre does nothing, unsaved text is asked about before a replace, and the
// keyboard shortcuts wait while a drag is in flight.
import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dragDrop, dragEnd, hoverFor, isDragging } from "../src/layout/panes/dragState";
import { reportDirty } from "../src/layout/panes/guard";
import { leavesOf } from "../src/layout/panes/tree";
import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { spaceTabId } from "../src/routes/folders/spaceUrls";
import { fileTabId } from "../src/routes/folders/urls";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";
import { leaf, layoutOf, paneId, row, tabOf } from "./panes-host-helpers";
import { saveLayout, storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera, resume: false };
const ZINE = threadOf(AGENT.polZine);
const RESEARCH = threadOf(AGENT.polResearch);
const PKG = fileTabId(WORKSPACE.polBook, "package.json");
const README = fileTabId(WORKSPACE.polBook, "README.md");

const layout = () => storedLayout(SPACE.polvera);
const contentsOf = (tabIndex: number) => leavesOf(layout().tabs[tabIndex]!.root).map((l) => l.c);

type Box = { left: number; top: number; width: number; height: number };
/** The boxes the panes have: jsdom lays nothing out. The stage is 800 x 300 at (0, 100). */
const BOXES = new Map<string, Box>();
const STAGE: Box = { left: 0, top: 100, width: 800, height: 300 };

function layOut(boxes: Record<string, Box> = {}) {
  BOXES.clear();
  for (const [name, box] of Object.entries(boxes)) BOXES.set(paneId(name), box);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const el = this as HTMLElement;
    const box = BOXES.get(el.dataset?.leaf ?? "") ??
      (el.id === "shell-stage" ? STAGE : undefined) ?? {
        left: 0,
        top: 0,
        width: 0,
        height: 0,
      };
    return {
      ...box,
      right: box.left + box.width,
      bottom: box.top + box.height,
      x: box.left,
      y: box.top,
      toJSON: () => undefined,
    };
  });
}

/** Press on `from`, move out past the sensors' distance to `to`, and (unless held) let go. */
function drag(from: Element, to: { x: number; y: number }, hold = false) {
  fireEvent.mouseDown(from, { clientX: 5, clientY: 5, button: 0 });
  fireEvent.mouseMove(document, { clientX: 20, clientY: 20 });
  fireEvent.mouseMove(document, { clientX: to.x, clientY: to.y });
  if (!hold) fireEvent.mouseUp(document, { clientX: to.x, clientY: to.y });
}

const roster = () => screen.findByRole("complementary", { name: "Agents" }, { timeout: 3000 });
/** The agent's row (its `li`), the handle of a drag. */
const agentRow = async (name: RegExp) =>
  (await within(await roster()).findByRole("link", { name }, { timeout: 3000 })).closest("li")!;
const files = () => screen.findByRole("complementary", { name: "Files" }, { timeout: 3000 });
/** A row of the first folder's tree, opened first. */
async function fileRow(name: string) {
  const tree = await within(await files()).findByRole("tree", { name: "book" }, { timeout: 3000 });
  const root = within(tree).getAllByRole("treeitem")[0]!;
  if (root.getAttribute("aria-expanded") !== "true") fireEvent.click(root);
  return within(tree).findByRole("treeitem", { name: new RegExp(`^${name}`) }, { timeout: 3000 });
}

const preview = () => document.querySelector(".drop-preview__fill");
const word = () => document.querySelector(".drop-preview__word")?.textContent;
const stageReady = (name: string) =>
  waitFor(() => expect(document.querySelector(`[data-leaf="${paneId(name)}"]`)).not.toBeNull());
const calm = () => new Promise((r) => setTimeout(r, 30));

afterEach(() => {
  vi.restoreAllMocks();
  dragEnd();
});

describe("an agent's row onto the stage", () => {
  it("an edge of a plain tab's pane splits there, and the preview shows that half", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    drag(await agentRow(/^Research/), { x: 790, y: 250 }, true);
    await waitFor(() => expect(preview()?.className).toContain("--right"));
    expect(word()).toBeUndefined();
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, RESEARCH]));
    expect(layout().tabs).toHaveLength(1);
    expect(preview()).toBeNull();
    expect(isDragging()).toBe(false);
  });

  it("the centre of a plain tab's only pane does nothing, and shows nothing", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    const before = JSON.stringify(layout());
    drag(await agentRow(/^Research/), { x: 400, y: 250 }, true);
    expect(preview()).toBeNull();
    fireEvent.mouseUp(document, { clientX: 400, clientY: 250 });
    await calm();
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("the centre of a filled pane of a group says Replace and replaces it", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Group" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("pkg");
    layOut({
      zine: { left: 0, top: 100, width: 400, height: 300 },
      pkg: { left: 400, top: 100, width: 400, height: 300 },
    });
    drag(await agentRow(/^Research/), { x: 600, y: 250 }, true);
    await waitFor(() => expect(word()).toBe("Replace"));
    expect(preview()?.closest("[data-leaf]")?.getAttribute("data-leaf")).toBe(paneId("pkg"));
    fireEvent.mouseUp(document, { clientX: 600, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, RESEARCH]));
    expect(layout().tabs[0]!.name).toBe("Group");
  });

  it("an empty pane says Open here anywhere in it, and is filled", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("blank", null)]), { name: "Group" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("blank");
    layOut({
      zine: { left: 0, top: 100, width: 400, height: 300 },
      blank: { left: 400, top: 100, width: 400, height: 300 },
    });
    // the edge of an empty pane fills it too: nothing to split
    drag(await agentRow(/^Research/), { x: 790, y: 250 }, true);
    await waitFor(() => expect(word()).toBe("Open here"));
    expect(preview()?.className).toContain("--center");
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, RESEARCH]));
  });

  it("an agent open in another tab stays there too (kept)", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(
        tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Group" }),
        tabOf(2, leaf("res", RESEARCH)),
      ),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("pkg");
    layOut({
      zine: { left: 0, top: 100, width: 400, height: 300 },
      pkg: { left: 400, top: 100, width: 400, height: 300 },
    });
    drag(await agentRow(/^Research/), { x: 790, y: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, PKG, RESEARCH]));
    expect(contentsOf(1)).toEqual([RESEARCH]);
  });

  it("a drop over no pane, or outside the stage, does nothing", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    const before = JSON.stringify(layout());
    drag(await agentRow(/^Research/), { x: 900, y: 700 }, true);
    expect(preview()).toBeNull();
    fireEvent.mouseUp(document, { clientX: 900, clientY: 700 });
    await calm();
    expect(JSON.stringify(layout())).toBe(before);
    expect(isDragging()).toBe(false);
  });

  it("the empty stage on the Workspace home opens it as a new tab", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp("/", polvera);
    await roster();
    layOut();
    drag(await agentRow(/^Research/), { x: 400, y: 250 }, true);
    await waitFor(() => expect(word()).toBe("Open in new tab"));
    expect(preview()?.className).toContain("--center");
    fireEvent.mouseUp(document, { clientX: 400, clientY: 250 });
    await waitFor(() => expect(layout().tabs).toHaveLength(2));
    expect(contentsOf(1)).toEqual([RESEARCH]);
  });

  it("a press that never moves 6 px is a click: nothing is carried", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    const li = await agentRow(/^Research/);
    fireEvent.mouseDown(li, { clientX: 5, clientY: 5, button: 0 });
    fireEvent.mouseMove(document, { clientX: 8, clientY: 6 });
    expect(isDragging()).toBe(false);
    fireEvent.mouseUp(document, { clientX: 8, clientY: 6 });
  });
});

describe("a screen that is in no tab yet", () => {
  // The app adopts a routed chat into a tab at once in jsdom, so the transient state is staged on
  // the DOM a pane draws: an untabbed pane's `data-leaf` is its content id, not a leaf of the layout.
  const pane = (attrs: string) => {
    document.body.innerHTML = `<main id="shell-stage"><section data-leaf="c-1" ${attrs}></section></main>`;
    layOut();
    BOXES.set("c-1", STAGE);
  };
  const source = { kind: "content", content: "file-1", label: "a.txt" } as const;

  it("offers nothing over it, so the drop does nothing either", () => {
    pane('data-grouped="false" data-untabbed="true"');
    expect(hoverFor(source, 790, 250)).toBeNull();
    expect(hoverFor(source, 400, 250)).toBeNull();
    expect(dragDrop(source, { x: 790, y: 250 })).toBeNull();
  });

  it("a pane of a tab still offers its edge (control)", () => {
    pane("");
    expect(hoverFor(source, 790, 250)).toMatchObject({ leafId: "c-1", zone: "right" });
  });

  it("the pane frame marks itself untabbed only without a tab", async () => {
    renderApp(`/chat/${ZINE}`, polvera);
    await waitFor(() => expect(document.querySelector("[data-leaf]")).not.toBeNull());
    expect(document.querySelector("[data-leaf]")!.hasAttribute("data-untabbed")).toBe(false);
  });
});

describe("a chat of an agent's fold onto the stage", () => {
  it("opens that chat where it is let go", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    const body = (await agentRow(/^Zine/)).closest<HTMLElement>("[data-testid=roster-agent]")!;
    const chats = await within(body).findAllByTestId("fold-chat");
    const other = chats[1] ?? chats[0]!;
    drag(within(other).getByRole("link"), { x: 790, y: 250 }, true);
    await waitFor(() => expect(preview()?.className).toContain("--right"));
    // the link's own browser drag is stopped while the row is carried
    const native = createEvent.dragStart(within(other).getByRole("link"));
    fireEvent(within(other).getByRole("link"), native);
    expect(native.defaultPrevented).toBe(true);
    // the agent above did not lift with it
    expect(document.querySelector(".polvo-reorderable__item--dragging")).toBeNull();
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toHaveLength(2));
  });
});

describe("a file onto the stage", () => {
  it("an edge splits there; the file is not reordered in the tree", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    const item = await fileRow("package.json");
    const order = () =>
      within(screen.getByRole("tree", { name: "book" }))
        .getAllByRole("treeitem")
        .map((r) => r.textContent);
    const before = order();
    drag(item, { x: 790, y: 250 }, true);
    await waitFor(() => expect(preview()?.className).toContain("--right"));
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, PKG]));
    expect(order()).toEqual(before);
  });

  it("the centre of a group's filled pane replaces it; a file already in the tab only takes the focus", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Group" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("pkg");
    layOut({
      zine: { left: 0, top: 100, width: 400, height: 300 },
      pkg: { left: 400, top: 100, width: 400, height: 300 },
    });
    // README.md over the chat's centre: replaces the chat
    drag(await fileRow("README.md"), { x: 200, y: 250 }, true);
    await waitFor(() => expect(word()).toBe("Replace"));
    fireEvent.mouseUp(document, { clientX: 200, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([README, PKG]));
    // package.json is open in the tab: dropped on the other pane's centre it replaces nothing
    drag(await fileRow("package.json"), { x: 200, y: 250 });
    await calm();
    expect(contentsOf(0)).toEqual([README, PKG]);
  });

  it("a space file (Polvo's own files) is carried the same way", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    const tree = await within(await files()).findByRole("tree", { name: "Polvo's own files" });
    const root = await within(tree).findByRole("treeitem", { name: /^Shared/ });
    if (root.getAttribute("aria-expanded") !== "true") fireEvent.click(root);
    const item = await within(tree).findByRole("treeitem", { name: /^INDEX\.md/ });
    drag(item, { x: 790, y: 250 }, true);
    await waitFor(() => expect(preview()?.className).toContain("--right"));
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, spaceTabId("shared/INDEX.md")]));
  });

  it("a press on the row's menu button never starts a drag", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("zine");
    layOut({ zine: STAGE });
    const item = await fileRow("package.json");
    const menu = within(item).getByRole("button", { name: /More actions for package.json/ });
    drag(menu, { x: 790, y: 250 }, true);
    expect(isDragging()).toBe(false);
    fireEvent.mouseUp(document, { clientX: 790, clientY: 250 });
    expect(contentsOf(0)).toEqual([ZINE]);
  });
});

describe("unsaved text in the pane that would be replaced", () => {
  async function dirtyGroup() {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Group" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("pkg");
    layOut({
      zine: { left: 0, top: 100, width: 400, height: 300 },
      pkg: { left: 400, top: 100, width: 400, height: 300 },
    });
    act(() => reportDirty(paneId("pkg"), "Your changes to package.json will be lost."));
  }
  const asked = () => screen.findByRole("dialog", { name: "Leave without saving?" });

  it("asks first; Keep editing leaves the layout as it was", async () => {
    await dirtyGroup();
    const before = JSON.stringify(layout());
    drag(await agentRow(/^Research/), { x: 600, y: 250 });
    const dialog = await asked();
    expect(dialog).toHaveTextContent("Your changes to package.json will be lost.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    await calm();
    expect(JSON.stringify(layout())).toBe(before);
  });

  it("Leave replaces it", async () => {
    await dirtyGroup();
    drag(await agentRow(/^Research/), { x: 600, y: 250 });
    fireEvent.click(within(await asked()).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, RESEARCH]));
  });

  it("an edge split asks nothing: no pane is replaced", async () => {
    await dirtyGroup();
    drag(await agentRow(/^Research/), { x: 790, y: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, PKG, RESEARCH]));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });

  it("the same split from the row's menu asks nothing either (the guard read a stale layout)", async () => {
    await dirtyGroup();
    const link = await within(await roster()).findByRole("link", { name: /^Research/ });
    fireEvent.contextMenu(link.closest("ul")!, { clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Split right" }));
    // beside the active pane (the chat), so the dirty file is not between them
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, RESEARCH, PKG]));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });

  it("the dirty file itself dropped on the group asks nothing and keeps its text", async () => {
    await dirtyGroup();
    drag(await fileRow("package.json"), { x: 200, y: 250 });
    await calm();
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(contentsOf(0)).toEqual([ZINE, PKG]);
  });
});

describe("the keyboard while a drag is in flight", () => {
  it("Alt+W closes the active pane, but not while an agent is carried", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("pkg", PKG)]), { name: "Group" })),
    );
    renderApp(`/chat/${ZINE}`, polvera);
    await stageReady("pkg");
    layOut({
      zine: { left: 0, top: 100, width: 400, height: 300 },
      pkg: { left: 400, top: 100, width: 400, height: 300 },
    });
    drag(await agentRow(/^Research/), { x: 790, y: 250 }, true);
    await waitFor(() => expect(isDragging()).toBe(true));
    fireEvent.keyDown(document.body, { key: "w", code: "KeyW", altKey: true });
    await calm();
    expect(contentsOf(0)).toEqual([ZINE, PKG]);
    // let go on dead space: the drag ends, the key works again
    fireEvent.mouseMove(document, { clientX: 900, clientY: 700 });
    fireEvent.mouseUp(document, { clientX: 900, clientY: 700 });
    await waitFor(() => expect(isDragging()).toBe(false));
    fireEvent.keyDown(document.body, { key: "w", code: "KeyW", altKey: true });
    await waitFor(() =>
      expect(layout().tabs.length === 1 && contentsOf(0).length === 1).toBe(true),
    );
  });
});

/**
 * On the Zine Editor's chat, with the Researcher listed as an agent with no main chat yet (the
 * mock makes every agent's main chat as it lists them, so the list answer leaves it out). `refuse`:
 * the main chat can't be made (409). `made` counts the asks to make it.
 */
function withoutResearchMain(refuse = false, hold?: Promise<void>) {
  const server = startMockServer({ resume: false });
  setActiveSpaceId(SPACE.polvera);
  const real = server.fetch;
  const asks = { made: 0 };
  server.fetch = async (url, init) => {
    const path = String(url).split("?")[0];
    if (path === `/api/agents/${AGENT.polResearch}/chat` && init?.method === "POST") {
      asks.made += 1;
      await hold;
      if (refuse) {
        const error = { code: "conflict", message: "Researcher is paused." };
        return new Response(JSON.stringify({ error }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
    }
    const res = await real(url, init);
    if (path !== "/api/threads" || (init?.method ?? "GET") !== "GET" || !res.ok) return res;
    const body = (await res.json()) as { items: { agentId: string | null; isDefault?: boolean }[] };
    const items = body.items.filter(
      (t) => !(t.agentId === AGENT.polResearch && t.isDefault !== false),
    );
    return new Response(JSON.stringify({ ...body, items }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { asks, ...mountApp(`/chat/${ZINE}`) };
}

describe("an agent with no chat yet", () => {
  it("makes its chat only when the drop lands: hovering and a cancelled drag ask for nothing", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    const { asks } = withoutResearchMain();
    await stageReady("zine");
    layOut({ zine: STAGE });
    const li = await agentRow(/^Researcher/);
    drag(li, { x: 790, y: 250 }, true);
    await waitFor(() => expect(preview()?.className).toContain("--right"));
    // back over the dead space, then let go there
    fireEvent.mouseMove(document, { clientX: 900, clientY: 700 });
    fireEvent.mouseUp(document, { clientX: 900, clientY: 700 });
    await calm();
    expect(asks.made).toBe(0);
    expect(contentsOf(0)).toEqual([ZINE]);
    // a real drop makes it once and opens it where it landed
    drag(li, { x: 790, y: 250 });
    await waitFor(() => expect(contentsOf(0)).toEqual([ZINE, RESEARCH]));
    expect(asks.made).toBe(1);
  });

  it("a chat that can't be made says so and drops nothing", async () => {
    saveLayout(SPACE.polvera, layoutOf(tabOf(1, leaf("zine", ZINE))));
    const { asks } = withoutResearchMain(true);
    await stageReady("zine");
    layOut({ zine: STAGE });
    drag(await agentRow(/^Researcher/), { x: 790, y: 250 });
    expect(await screen.findByText("Researcher is paused.")).toBeInTheDocument();
    expect(asks.made).toBe(1);
    expect(contentsOf(0)).toEqual([ZINE]);
  });

  it("dropped where the pane has gone meanwhile, it opens as a tab of its own", async () => {
    saveLayout(
      SPACE.polvera,
      layoutOf(tabOf(1, row([leaf("zine", ZINE), leaf("blank", null)]), { name: "Group" })),
    );
    let release = () => {};
    const { asks } = withoutResearchMain(false, new Promise<void>((r) => (release = r)));
    await stageReady("blank");
    layOut({
      zine: { left: 0, top: 100, width: 400, height: 300 },
      blank: { left: 400, top: 100, width: 400, height: 300 },
    });
    drag(await agentRow(/^Researcher/), { x: 600, y: 250 });
    await waitFor(() => expect(asks.made).toBe(1));
    // the pane it was let go on is closed before the chat is made
    const target = document.querySelector<HTMLElement>(`[data-leaf="${paneId("blank")}"]`)!;
    fireEvent.click(within(target).getByRole("button", { name: "Close pane" }));
    await waitFor(() =>
      expect(document.querySelector(`[data-leaf="${paneId("blank")}"]`)).toBeNull(),
    );
    release();
    await waitFor(() => expect(layout().tabs).toHaveLength(2));
    expect(contentsOf(1)).toEqual([RESEARCH]);
  });
});
