// A deleted agent's chat: its "…" menu offers one thing, deleting the chat, and only when the
// server allows it (`canDelete`). The mock deletes an agent with its chats, so the thread the
// screen reads is the real API's answer for such a chat: `agentDeleted`, with `canDelete` set as
// the API sets it (true even for the main chat once its agent is deleted, `dto/map.ts`).
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

/** A short thread (one earlier exchange): quick to draw. Its agent's main chat. */
const CHAT_ID = threadOf(AGENT.caciCopy);
const stub = vi.hoisted(() => ({ canDelete: true }));

vi.mock("../src/api", async (importOriginal) => {
  const api = await importOriginal<typeof import("../src/api")>();
  const { useMemo } = await import("react");
  return {
    ...api,
    useThreadTranscript: (id: string) => {
      const q = api.useThreadTranscript(id);
      // The same page object while the query's is the same, as the screen expects of a query.
      const data = useMemo(
        () =>
          q.data && id === CHAT_ID
            ? {
                ...q.data,
                thread: { ...q.data.thread, agentDeleted: true, canDelete: stub.canDelete },
              }
            : q.data,
        [q.data, id],
      );
      return { ...q, data } as typeof q;
    },
  };
});

afterEach(() => {
  stub.canDelete = true;
});

/** The screen has drawn the chat as a deleted agent's. */
const opened = () => screen.findByText(/was deleted\. This chat stays here to read/);

describe("a deleted agent's chat", () => {
  it("offers only Delete chat in its menu, which asks before deleting", async () => {
    const u = user();
    renderApp(`/chat/${CHAT_ID}`, { spaceId: SPACE.caci });
    await opened();
    await u.click(await screen.findByRole("button", { name: "Chat options" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent?.trim())).toEqual([
      "Delete chat…",
    ]);
    await u.click(within(menu).getByRole("menuitem", { name: "Delete chat…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete this chat?");
    expect(within(dialog).getByRole("button", { name: "Delete chat" })).toBeInTheDocument();
  });

  it("has no menu when the server does not allow deleting it", async () => {
    stub.canDelete = false;
    renderApp(`/chat/${CHAT_ID}`, { spaceId: SPACE.caci });
    await opened();
    expect(screen.queryAllByRole("button", { name: "Chat options" })).toEqual([]);
  });
});
