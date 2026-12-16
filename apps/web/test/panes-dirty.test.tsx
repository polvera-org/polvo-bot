// The stage holds the page's one guard on unsaved text (multiplexing blueprint 2.6, rule 5): a
// dirty space file asks before the address leaves it, by a tab, a sidebar click or Back, and the
// router never holds two blockers.
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { spaceFileUrl } from "../src/routes/folders/spaceUrls";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const KEY = `polvo.tabs.v1.${SPACE.polvera}`;
const FILE = spaceFileUrl("shared/INDEX.md");
const save = (ids: string[]) =>
  localStorage.setItem(KEY, JSON.stringify({ v: 1, tabs: ids.map((id, at) => ({ id, at })) }));
const strip = async () =>
  within(await screen.findByRole("tablist", { name: "Open chats" }, { timeout: 3000 }));
const path = (r: ReturnType<typeof renderApp>["router"]) => r.state.location.pathname;

let warn: MockInstance;
beforeEach(() => {
  warn = vi.spyOn(console, "warn");
});
afterEach(() => {
  // React Router warns when a second blocker is registered: the page has one at a time.
  const twice = warn.mock.calls.filter((c) => /one blocker/i.test(String(c[0])));
  warn.mockRestore();
  expect(twice).toEqual([]);
});

/** The shared index, open with "Mine." typed into it. `from`: the page before it, for Back. */
async function editing(from?: string) {
  const u = user();
  save([CHAT.zineGlossary]);
  const app = renderApp(from ?? FILE, polvera);
  if (from) await app.router.navigate(FILE);
  await u.click(await screen.findByRole("button", { name: "Edit" }));
  await u.type(screen.getByRole("textbox", { name: "Text of INDEX.md" }), "Mine.");
  return { u, ...app };
}

async function asked() {
  const ask = await screen.findByRole("dialog", { name: "Leave without saving?" });
  expect(ask).toHaveTextContent("Your changes to INDEX.md will be lost.");
  return ask;
}

describe("leaving a space file with unsaved text", () => {
  it("by a tab: Keep editing stays, Leave goes", async () => {
    const { u, router } = await editing();
    const tabs = await strip();
    await u.click(tabs.getByRole("tab", { name: /Glossary/ }));
    await u.click(within(await asked()).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(path(router)).toBe(FILE);
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Text of INDEX.md" }).value,
    ).toContain("Mine.");

    await u.click(tabs.getByRole("tab", { name: /Glossary/ }));
    await u.click(within(await asked()).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("by a sidebar click", async () => {
    const { u, router } = await editing();
    const rail = await screen.findByRole("navigation", { name: /Places|Main/ });
    await u.click(within(rail).getAllByRole("link")[0]!);
    await asked();
    expect(path(router)).toBe(FILE);
  });

  it("by Back", async () => {
    const { router } = await editing("/folders");
    void router.navigate(-1);
    await asked();
    expect(path(router)).toBe(FILE);
  });

  it("saved text leaves without a question", async () => {
    const { u, router } = await editing();
    await u.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("INDEX.md saved")).toBeInTheDocument();
    await u.click((await strip()).getByRole("tab", { name: /Glossary/ }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.zineGlossary}`));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });
});
