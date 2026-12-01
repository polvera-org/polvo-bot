// "Delete this chat?" and where it goes after: the agent's main chat, or home when the agent is
// deleted (its main chat cannot be opened, and may be the chat just deleted).
import { ToastProvider } from "@polvo/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openAgentChat } from "../src/api";
import { DeleteChat } from "../src/routes/chat/DeleteChat";
import { user } from "./chat-helpers";

vi.mock("../src/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api")>()),
  openAgentChat: vi.fn(),
  useDeleteThread: () => ({
    isPending: false,
    mutate: (_id: string, o: { onSuccess: () => Promise<void> }) => void o.onSuccess(),
  }),
}));

afterEach(() => vi.mocked(openAgentChat).mockReset());

function mount(props: { agentId: string | null; agentDeleted?: boolean }) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: <DeleteChat open threadId="t1" onClose={() => undefined} {...props} />,
      },
    ],
    { initialEntries: ["/chat/t1"] },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

async function confirm() {
  const dialog = await screen.findByRole("dialog");
  await user().click(within(dialog).getByRole("button", { name: "Delete chat" }));
}

describe("deleting a chat", () => {
  it("goes to the agent's main chat", async () => {
    vi.mocked(openAgentChat).mockResolvedValue({ id: "main" } as Awaited<
      ReturnType<typeof openAgentChat>
    >);
    const router = mount({ agentId: "a1" });
    await confirm();
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/main"));
  });

  it("goes home when the agent is deleted, without opening its main chat", async () => {
    vi.mocked(openAgentChat).mockResolvedValue({ id: "main" } as Awaited<
      ReturnType<typeof openAgentChat>
    >);
    const router = mount({ agentId: "a1", agentDeleted: true });
    await confirm();
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(openAgentChat).not.toHaveBeenCalled();
  });
});
