import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { parentName } from "../src/routes/chat/ThreadScreen";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

/**
 * The header's own stylesheet, so user-event sees what a pointer would: the title is one big
 * button under its content, and the content lets clicks through to it (`pointer-events: none`).
 * jsdom does not read `@layer`, so the rules are unwrapped. Tests run with `css: false`, which is
 * why this is loaded by hand.
 */
let sheet: HTMLStyleElement;
beforeAll(() => {
  const css = readFileSync(
    resolve(import.meta.dirname, "../../../packages/ui/src/components/Screen/Screen.css"),
    "utf8",
  )
    .replace(/^@layer[^{]*\{/, "")
    .replace(/\}\s*$/, "");
  sheet = document.createElement("style");
  sheet.textContent = css;
  document.head.append(sheet);
});
afterAll(() => sheet.remove());

describe("a child's chat header", () => {
  it("the way back in the top bar opens the lead's chat, not the agent's profile", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${CHILD_CHAT.queued}`, polvera);
    const where = await screen.findByTestId("parent-link", {}, { timeout: 3000 });
    expect(where.closest(".shell__bar")).not.toBeNull();
    expect(where).toHaveAccessibleName(/^Back to .*Chapter 4 sprint/);
    await u.click(where);
    expect(router.state.location.pathname).toBe(`/chat/${CHAT.leadSprint}`);
  });

  it("on a phone has a back chevron left of the avatar that returns to the lead's chat", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${CHILD_CHAT.queued}`, { ...polvera, viewport: "phone" });
    const back = await screen.findByRole(
      "button",
      { name: /^Back to .*Chapter 4 sprint/ },
      { timeout: 3000 },
    );
    // Before the avatar in the bar.
    const face = screen.getByTestId("thread-face");
    expect(back.compareDocumentPosition(face) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await u.click(back);
    expect(router.state.location.pathname).toBe(`/chat/${CHAT.leadSprint}`);
  });

  it("on a phone with the lead behind in history, the chevron pops to it", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${CHAT.leadSprint}`, { ...polvera, viewport: "phone" });
    await act(() => router.navigate(`/chat/${CHILD_CHAT.queued}`));
    await u.click(await screen.findByTestId("parent-back", {}, { timeout: 3000 }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${CHAT.leadSprint}`));
    expect(router.state.historyAction).toBe("POP");
  });

  it("names the lead's chat by its title, the lead's main chat by the lead's name", () => {
    expect(parentName({ title: "Chapter 4 sprint", isDefault: false }, "Polvo")).toBe(
      "Chapter 4 sprint",
    );
    expect(parentName({ title: "Polvo", isDefault: true }, "Polvo lead")).toBe("Polvo lead");
    expect(parentName(undefined, "Polvo")).toBe("the lead's chat");
  });

  it("on a phone has one back control, the chevron to the lead's chat", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${CHILD_CHAT.queued}`, { ...polvera, viewport: "phone" });
    const chevron = await screen.findByTestId("parent-back", {}, { timeout: 3000 });
    expect(chevron).toHaveAccessibleName(/^Back to .*Chapter 4 sprint/);
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
    await u.click(chevron);
    expect(router.state.location.pathname).toBe(`/chat/${CHAT.leadSprint}`);
  });

  it("on a phone keeps the arrow to the chat list in a chat that is not a child's", async () => {
    renderApp(`/chat/${threadOf(AGENT.polZine)}`, { ...polvera, viewport: "phone" });
    await screen.findByTestId("thread-face", {}, { timeout: 3000 });
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    expect(screen.queryByTestId("parent-back")).toBeNull();
  });

  it("has no back chevron in a chat that is not a child's", async () => {
    renderApp(`/chat/${threadOf(AGENT.polZine)}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Zine Editor" }, { timeout: 3000 });
    await screen.findByRole("button", { name: "Chat options" });
    expect(screen.queryByRole("button", { name: /^Back to / })).toBeNull();
  });
});
