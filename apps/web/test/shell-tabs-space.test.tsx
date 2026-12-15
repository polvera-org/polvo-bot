import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { parseTabs } from "../src/layout/tabs";
import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { spaceFileUrl, spaceTabId } from "../src/routes/folders/spaceUrls";
import { fileTabId } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

/*
 * Space files as tabs (docs/plans/folders-tab.plan.mdx, F-32): named by the agent, never by a
 * handle or an id; mixed with chats and folder files; pruned when their root is gone.
 */

const polvera = { spaceId: SPACE.polvera };
const KEY = `polvo.tabs.v1.${SPACE.polvera}`;
const ZINE_MEMORY = spaceTabId("zine-editor/MEMORY.md");
const SHARED = spaceTabId("shared/INDEX.md");
const README = fileTabId(WORKSPACE.polBook, "README.md");

const saved = () => parseTabs(localStorage.getItem(KEY)).map((t) => t.id);
const save = (ids: string[]) =>
  localStorage.setItem(KEY, JSON.stringify({ v: 1, tabs: ids.map((id, at) => ({ id, at })) }));
const strip = async () =>
  within(await screen.findByRole("tablist", { name: "Open chats" }, { timeout: 3000 }));
const path = (r: ReturnType<typeof renderApp>["router"]) => r.state.location.pathname;

describe("space file tabs", () => {
  it("arriving at a space file opens a tab titled with the agent's name, never the handle", async () => {
    const { router } = renderApp(spaceFileUrl("zine-editor/MEMORY.md"), polvera);
    const tab = await (await strip()).findByRole("tab", { name: "MEMORY.md, in Zine Editor" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(tab.querySelector(".polvo-window-tab__label")).toHaveTextContent("MEMORY.md");
    expect(tab.querySelector(".polvo-window-tab__detail")).toHaveTextContent("Zine Editor");
    expect(tab.querySelector(".polvo-agent-avatar")).not.toBeNull();
    expect(tab.textContent).not.toMatch(/zine-editor/);
    await waitFor(() => expect(saved()).toEqual([ZINE_MEMORY]));
    expect(path(router)).toBe("/folders/space/zine-editor/MEMORY.md");
  });

  it("shared knowledge has its own words", async () => {
    renderApp(spaceFileUrl("shared/INDEX.md"), polvera);
    const tab = await (await strip()).findByRole("tab", { name: "INDEX.md, in Shared knowledge" });
    expect(tab.querySelector(".polvo-agent-avatar")).toBeNull();
    expect(tab.querySelector("svg")).not.toBeNull();
  });

  it("a space file beside a chat and a folder file: select and close navigate to the right URL", async () => {
    const u = user();
    save([CHAT.zineGlossary, README]);
    const { router } = renderApp(spaceFileUrl("zine-editor/MEMORY.md"), polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: "MEMORY.md, in Zine Editor" });
    expect(tabs.getAllByRole("tab")).toHaveLength(3);
    await u.click(tabs.getByRole("tab", { name: "README.md, in book" }));
    await waitFor(() => expect(path(router)).toBe(`/folders/${WORKSPACE.polBook}/README.md`));
    await u.click(tabs.getByRole("tab", { name: "MEMORY.md, in Zine Editor" }));
    await waitFor(() => expect(path(router)).toBe("/folders/space/zine-editor/MEMORY.md"));
    // closing the active one goes to its left neighbour, with replace
    await u.click(tabs.getByRole("button", { name: 'Close the tab "MEMORY.md · Zine Editor"' }));
    await waitFor(() => expect(path(router)).toBe(`/folders/${WORKSPACE.polBook}/README.md`));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(saved()).toEqual([CHAT.zineGlossary, README]);
  });

  it("closing a space file with unsaved text: Keep editing keeps the tab, Leave closes it", async () => {
    const u = user();
    save([CHAT.zineGlossary, SHARED]);
    const { router } = renderApp(spaceFileUrl("shared/INDEX.md"), polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: "INDEX.md, in Shared knowledge" });
    await u.click(await screen.findByRole("button", { name: "Edit" }));
    await u.type(screen.getByRole("textbox", { name: "Text of INDEX.md" }), "Mine.");
    const closeTab = () =>
      u.click(tabs.getByRole("button", { name: 'Close the tab "INDEX.md · Shared knowledge"' }));

    await closeTab();
    let ask = await screen.findByRole("dialog", { name: "Leave without saving?" });
    await u.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(path(router)).toBe("/folders/space/shared/INDEX.md");
    expect(saved()).toEqual([CHAT.zineGlossary, SHARED]);
    expect(tabs.getByRole("tab", { name: "INDEX.md, in Shared knowledge" })).toBeInTheDocument();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Text of INDEX.md" });
    expect(box.value).toContain("Mine.");

    await closeTab();
    ask = await screen.findByRole("dialog", { name: "Leave without saving?" });
    await u.click(within(ask).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    expect(router.state.historyAction).toBe("REPLACE");
    await waitFor(() => expect(saved()).toEqual([CHAT.zineGlossary]));
  });

  it("reorder mixes chats and files, and the order is kept", async () => {
    const u = user();
    save([CHAT.zineGlossary, ZINE_MEMORY, CHAT.zineCover]);
    renderApp(spaceFileUrl("zine-editor/MEMORY.md"), polvera);
    const tabs = await strip();
    const file = await tabs.findByRole("tab", { name: "MEMORY.md, in Zine Editor" });
    file.focus();
    await u.keyboard(" {ArrowLeft} ");
    await waitFor(() => expect(saved()).toEqual([ZINE_MEMORY, CHAT.zineGlossary, CHAT.zineCover]));
  });

  it("a tab whose root is gone is pruned; the others stay", async () => {
    const gone = spaceTabId("nobody-here/MEMORY.md");
    save([CHAT.zineGlossary, gone, SHARED]);
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await waitFor(() => expect(saved()).toEqual([CHAT.zineGlossary, SHARED]));
  });

  it("a space file id is never requested as a thread", async () => {
    save([CHAT.zineGlossary, ZINE_MEMORY, SHARED]);
    const { server } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const seen: string[] = [];
    const real = server.fetch.bind(server);
    server.fetch = (p: string, init?: RequestInit) => {
      seen.push(p);
      return real(p, init);
    };
    await (await strip()).findByRole("tab", { name: "INDEX.md, in Shared knowledge" });
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.filter((url) => url.includes("space%3A") || url.includes("space:"))).toEqual([]);
  });

  it("a bare root URL opens no tab", async () => {
    renderApp("/folders/space/shared", polvera);
    await new Promise((r) => setTimeout(r, 400));
    expect(saved()).toEqual([]);
  });
});
