import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { fid } from "../src/mock/ids";
import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { K } from "../src/mock/fixtures/ids";
import { parseTabs } from "../src/layout/tabs";
import { fileTabId, fileUrl } from "../src/routes/folders/urls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

/*
 * Files as tabs in the shell's top bar, beside chats (docs/plans/folders-tab.plan.mdx, F-10):
 * arrive at a file URL, mixed order, closing, pruning, and the one rule that a file id is never
 * read as a thread.
 */

const polvera = { spaceId: SPACE.polvera };
const KEY = `polvo.tabs.v1.${SPACE.polvera}`;
const BOOK = WORKSPACE.polBook;
const README = fileTabId(BOOK, "README.md");
const INDEX = fileTabId(BOOK, "src/index.ts");
type Router = ReturnType<typeof renderApp>["router"];

const saved = () => parseTabs(localStorage.getItem(KEY)).map((t) => t.id);
const save = (ids: string[]) =>
  localStorage.setItem(KEY, JSON.stringify({ v: 1, tabs: ids.map((id, at) => ({ id, at })) }));
const strip = async () =>
  within(await screen.findByRole("tablist", { name: "Open chats" }, { timeout: 3000 }));
const selectedTab = async () =>
  (await strip()).queryAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true");
const path = (router: Router) => router.state.location.pathname;
const GLOSSARY = /^Zine Editor, Glossary for the zine/;

describe("file tabs", () => {
  it("a file tab is marked for its own width and hints its whole path on hover", async () => {
    const u = user();
    renderApp(fileUrl(BOOK, "src/index.ts"), polvera);
    const tab = await (await strip()).findByRole("tab", { name: "index.ts, in book" });
    expect(tab.closest(".polvo-window-tab")).toHaveClass("shell-tab--file");
    await u.hover(tab);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("book/src/index.ts");
  });

  it("arriving at a file URL opens a selected tab with the file's name and its folder", async () => {
    renderApp(fileUrl(BOOK, "README.md"), polvera);
    const tab = await (await strip()).findByRole("tab", { name: "README.md, in book" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(tab.querySelector(".polvo-window-tab__label")).toHaveTextContent("README.md");
    expect(tab.querySelector(".polvo-window-tab__detail")).toHaveTextContent("book");
    expect(tab.querySelector("svg")).not.toBeNull();
    expect(tab.querySelector(".polvo-agent-avatar")).toBeNull();
    await waitFor(() => expect(saved()).toEqual([README]));
  });

  it("a file beside a chat: two tabs, the file one selected; select and close go to the right URL", async () => {
    const u = user();
    save([CHAT.zineGlossary]);
    const { router } = renderApp(fileUrl(BOOK, "src/index.ts"), polvera);
    const tabs = await strip();
    const file = await tabs.findByRole("tab", { name: "index.ts, in book" });
    expect(file).toHaveAttribute("aria-selected", "true");
    expect(tabs.getAllByRole("tab")).toHaveLength(2);
    await u.click(tabs.getByRole("tab", { name: GLOSSARY }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    await u.click(tabs.getByRole("tab", { name: "index.ts, in book" }));
    await waitFor(() => expect(path(router)).toBe("/folders/" + BOOK + "/src/index.ts"));
    // closing the active file goes to its neighbour (the chat), with replace
    await u.click(tabs.getByRole("button", { name: 'Close the tab "index.ts · book"' }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(saved()).toEqual([CHAT.zineGlossary]);
  });

  it("closing the only tab, a file, goes to /folders", async () => {
    const u = user();
    const { router } = renderApp(fileUrl(BOOK, "README.md"), polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: "README.md, in book" });
    await u.click(tabs.getByRole("button", { name: 'Close the tab "README.md · book"' }));
    await waitFor(() => expect(path(router)).toBe("/folders"));
    expect(saved()).toEqual([]);
  });

  it("reorder mixes chats and files, and the order is kept", async () => {
    const u = user();
    save([CHAT.zineGlossary, README, CHAT.zineCover]);
    renderApp(fileUrl(BOOK, "README.md"), polvera);
    const tabs = await strip();
    const file = await tabs.findByRole("tab", { name: "README.md, in book" });
    file.focus();
    await u.keyboard(" {ArrowLeft} ");
    await waitFor(() => expect(saved()).toEqual([README, CHAT.zineGlossary, CHAT.zineCover]));
    expect(tabs.getAllByRole("tab")[0]).toHaveAccessibleName("README.md, in book");
  });

  it("a folder that is no longer listed loses its file tabs; the chats stay", async () => {
    const gone = fileTabId(fid(K.workspace, 999), "x.md");
    save([CHAT.zineGlossary, gone, README]);
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await waitFor(() => expect(saved()).toEqual([CHAT.zineGlossary, README]));
  });

  it("a file id is never requested as a thread", async () => {
    save([CHAT.zineGlossary, README, INDEX]);
    const { server } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const seen: string[] = [];
    const real = server.fetch.bind(server);
    server.fetch = (path: string, init?: RequestInit) => {
      seen.push(path);
      return real(path, init);
    };
    await (await strip()).findByRole("tab", { name: "index.ts, in book" });
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.filter((url) => url.includes("file%3A") || url.includes("file:"))).toEqual([]);
  });

  it("Alt+. and Alt+, and Alt+W work across chats and files", async () => {
    save([CHAT.zineGlossary, README]);
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: "README.md, in book" });
    fireEvent.keyDown(document.body, { key: "≥", code: "Period", altKey: true });
    await waitFor(() => expect(path(router)).toBe(fileUrl(BOOK, "README.md")));
    fireEvent.keyDown(document.body, { key: "≤", code: "Comma", altKey: true });
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    fireEvent.keyDown(document.body, { key: "≥", code: "Period", altKey: true });
    await waitFor(async () =>
      expect((await selectedTab())?.getAttribute("aria-label")).toBe("README.md, in book"),
    );
    fireEvent.keyDown(document.body, { key: "∑", code: "KeyW", altKey: true });
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    expect(saved()).toEqual([CHAT.zineGlossary]);
  });
});
