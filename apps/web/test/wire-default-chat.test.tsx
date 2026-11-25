import { threadSchema, type ThreadDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { Roster } from "../src/layout/Roster";
import { AgentProfile } from "../src/routes/agents/AgentProfile";
import { Home } from "../src/routes/chat/Home";
import { setActiveSpaceId } from "../src/state/activeSpace";

/*
 * An agent's main chat is made on first use (`POST /api/agents/:id/chat`). An instance whose chats
 * were not carried over has agents and no chats: every way into an agent's chat must still work,
 * none greyed out for want of a chat. The network transport is on and `fetch` answers as the
 * server does.
 */

const SPACE_ID = "00000000-0000-4000-8000-00000000aaaa";
const A = "00000000-0000-4000-8000-0000000000a1";
const MADE = "00000000-0000-4000-8000-0000000000c1";

const agent = {
  id: A,
  name: "Ada",
  avatarSeed: null,
  directChat: true,
  job: "Builds things",
  skills: [],
};

/** The chat the server makes on first use. */
const made: ThreadDto = threadSchema.parse({
  id: MADE,
  kind: "agent",
  agentId: A,
  automationId: null,
  title: "Ada",
  isDefault: true,
  lastMessage: null,
  unreadCount: 0,
  state: "idle",
  segment: {
    index: 0,
    sessionId: null,
    harness: null,
    model: null,
    pickedBy: null,
    workspaceId: null,
    workspaceName: null,
    branch: null,
  },
  clearedAt: null,
  createdAt: "2026-11-25T10:00:00.000Z",
  updatedAt: "2026-11-25T10:00:00.000Z",
});

interface Call {
  method: string;
  path: string;
}

/**
 * `fetch` as the API answers an instance with one agent and no chats. `open` answers
 * `POST /agents/:id/chat`; until it is called the chat list is empty.
 */
function stubApi(open: () => { status: number; body: unknown } = () => ({ status: 200, body: made })): Call[] {
  vi.stubEnv("VITE_MOCK", "0");
  const calls: Call[] = [];
  let opened = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      const u = new URL(url, "http://polvo.test");
      const call = { method: init.method ?? "GET", path: u.pathname };
      calls.push(call);
      const reply = (status: number, body: unknown) =>
        Promise.resolve(new Response(JSON.stringify(body), { status }));
      if (call.method === "POST" && call.path === `/api/agents/${A}/chat`) {
        const r = open();
        if (r.status === 200) opened = true;
        return reply(r.status, r.body);
      }
      if (call.method === "GET") {
        if (call.path === "/api/threads") return reply(200, { items: opened ? [made] : [] });
        if (call.path === "/api/agents") return reply(200, { items: [agent] });
        if (call.path === `/api/agents/${A}`) return reply(200, agent);
        if (call.path === "/api/agent-status" || call.path === "/api/automations")
          return reply(200, { items: [] });
      }
      return reply(404, { error: { code: "not_found", message: `No ${call.method} ${call.path}` } });
    }),
  );
  return calls;
}

function mount(path: string) {
  const router = createMemoryRouter(
    [
      { path: "/", element: <Roster /> },
      { path: "/home", element: <Home /> },
      { path: "/agents/:agentId", element: <AgentProfile /> },
      { path: "/chat/:threadId", element: <p>a chat</p> },
    ],
    { initialEntries: [path] },
  );
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({
    ...queryClient.getDefaultOptions(),
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

const opens = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST" && c.path === `/api/agents/${A}/chat`);

beforeEach(() => setActiveSpaceId(SPACE_ID));
afterEach(() => {
  setActiveSpaceId(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("an agent with no chat yet", () => {
  it("the profile's Message is enabled, makes the chat and opens it", async () => {
    const calls = stubApi();
    const router = mount(`/agents/${A}`);
    const message = await screen.findByRole("button", { name: "Message Ada" });
    expect(message.hasAttribute("disabled")).toBe(false);
    await userEvent.click(message);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${MADE}`));
    expect(opens(calls)).toHaveLength(1);
  });

  it("is in the chat list, not 'Nobody here yet', and its row makes the chat", async () => {
    const calls = stubApi();
    const router = mount("/");
    const list = await screen.findByRole("region", { name: "Agents" });
    expect(screen.queryByText("Nobody here yet")).toBeNull();
    const row = within(list).getByRole("link", { name: "Ada" });
    // A link to its page, for a new tab; a plain click opens the chat.
    expect(row.getAttribute("href")).toBe(`/agents/${A}`);
    expect(within(list).getByText("Builds things")).toBeTruthy();
    await userEvent.click(row);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${MADE}`));
    expect(opens(calls)).toHaveLength(1);
    // The chat list reads again and now carries the main chat: one row for Ada, not two.
    await waitFor(() => expect(calls.filter((c) => c.path === "/api/threads").length).toBeGreaterThan(1));
  });

  it("is on Home, and its face makes the chat", async () => {
    const calls = stubApi();
    const router = mount("/home");
    const face = await screen.findByRole("link", { name: /Ada/ });
    expect(screen.queryByText(/Nobody here yet/)).toBeNull();
    await userEvent.click(face);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${MADE}`));
    expect(opens(calls)).toHaveLength(1);
  });

  it("says the server's refusal and stays where it is", async () => {
    stubApi(() => ({
      status: 409,
      body: {
        error: {
          code: "conflict",
          message: "Ada is paused, so it takes no new work. Resume it on its page first.",
          details: { reason: "paused" },
        },
      },
    }));
    const router = mount(`/agents/${A}`);
    await userEvent.click(await screen.findByRole("button", { name: "Message Ada" }));
    expect(await screen.findByText(/Ada is paused, so it takes no new work/)).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/agents/${A}`);
  });
});
