import { threadSchema, type RunEvent, type ThreadDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  createThread,
  errorMessage,
  getCapacity,
  listAgentThreads,
  resetThread,
  subscribeRun,
  updateThreadSettings,
} from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { Roster } from "../src/layout/Roster";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { AgentChats } from "../src/routes/chat/AgentChats";
import { Home } from "../src/routes/chat/Home";
import { activityOf, applyRunEvent, newRunView } from "../src/routes/chat/run";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { startMockServer } from "./helpers";

/*
 * The chat pieces against the real API's shapes (`docs/plans/orchestration.design.md` 6.3, 8.7):
 * the network transport is on (`VITE_MOCK=0`) and `fetch` answers as the server does. The mock
 * only appears at the end, where it must refuse what the server refuses.
 */

const SPACE_ID = "00000000-0000-4000-8000-00000000aaaa";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minutesAgo: number) =>
  new Date(Date.parse("2026-11-12T10:00:00.000Z") - minutesAgo * 60_000).toISOString();

/** A chat as the server sends it (the schema fills in what a field leaves out). */
function chat(o: Partial<ThreadDto> & { id: string }): ThreadDto {
  return threadSchema.parse({
    kind: "agent",
    agentId: A,
    automationId: null,
    title: "New chat",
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
    createdAt: at(600),
    updatedAt: at(60),
    ...o,
  });
}

const agentRow = (agentId: string, name: string) => ({
  id: agentId,
  name,
  avatarSeed: null,
  directChat: true,
  job: "",
  skills: [],
});

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  space: string | null;
}

type Handler = (c: Call) => { status?: number; body?: unknown } | undefined;

/** `fetch` that answers like the API. Every call is kept, in order. */
function stubApi(handler: Handler): Call[] {
  vi.stubEnv("VITE_MOCK", "0");
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      const u = new URL(url, "http://polvo.test");
      const headers = (init.headers ?? {}) as Record<string, string>;
      const call: Call = {
        method: init.method ?? "GET",
        path: u.pathname,
        query: u.searchParams,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        space: headers["x-space-id"] ?? null,
      };
      calls.push(call);
      const res = handler(call) ?? {
        status: 404,
        body: { error: { code: "not_found", message: `No ${call.method} ${call.path}` } },
      };
      const status = res.status ?? 200;
      return Promise.resolve(
        new Response(status === 204 ? null : JSON.stringify(res.body ?? {}), { status }),
      );
    }),
  );
  return calls;
}

function mount(path: string) {
  const router = createMemoryRouter(
    [
      { path: "/", element: <Roster /> },
      { path: "/home", element: <Home /> },
      { path: "/chats/:agentId", element: <AgentChats /> },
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

beforeEach(() => setActiveSpaceId(SPACE_ID));
afterEach(() => setActiveSpaceId(null));

describe("the chat calls, as the API takes them", () => {
  it("pages an agent's chats with the cursor the server gave, and filters the archived", async () => {
    const calls = stubApi(() => ({ body: { items: [], nextCursor: null } }));
    const cursor = `${at(30)}|${id(9)}`;
    await listAgentThreads(A, { archived: true, before: cursor, limit: 20 });
    await listAgentThreads(A);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: `/api/agents/${A}/threads`,
      space: SPACE_ID,
    });
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      archived: "true",
      before: cursor,
      limit: "20",
    });
    // Nothing asked: the server's defaults (open chats, no children, 30).
    expect([...calls[1]!.query.keys()]).toEqual([]);
  });

  it("starts a chat with or without a title, renames, archives and clears", async () => {
    const calls = stubApi((c) => ({
      status: c.method === "POST" && c.path.endsWith("/threads") ? 201 : 200,
      body: chat({ id: id(1), isDefault: false }),
    }));
    await expect(createThread(A)).resolves.toMatchObject({ id: id(1), title: "New chat" });
    await createThread(A, { title: "Cover ideas" });
    await updateThreadSettings(id(1), { title: "Cover" });
    await updateThreadSettings(id(1), { archived: true });
    await resetThread(id(1), "clear");
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["POST", `/api/agents/${A}/threads`, {}],
      ["POST", `/api/agents/${A}/threads`, { title: "Cover ideas" }],
      ["PATCH", `/api/threads/${id(1)}`, { title: "Cover" }],
      ["PATCH", `/api/threads/${id(1)}`, { archived: true }],
      ["POST", `/api/threads/${id(1)}/reset`, { mode: "clear" }],
    ]);
  });

  it("reads a refusal's reason and says the server's own sentence", async () => {
    stubApi(() => ({
      status: 409,
      body: {
        error: {
          code: "conflict",
          message: "The agent's main chat cannot be archived.",
          details: { reason: "default_chat" },
        },
      },
    }));
    const err = await updateThreadSettings(id(1), { archived: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 409,
      code: "conflict",
      details: { reason: "default_chat" },
    });
    expect(errorMessage(err, "fallback")).toBe("The agent's main chat cannot be archived.");
  });

  it("asks for the run slots without a space", async () => {
    const calls = stubApi(() => ({ body: { max: 4, running: 2, queued: 0 } }));
    await expect(getCapacity()).resolves.toEqual({ max: 4, running: 2, queued: 0 });
    expect(calls[0]).toMatchObject({ path: "/api/instance/capacity", space: null });
  });
});

describe("a queued run says its place", () => {
  const ev = (seq: number, body: Record<string, unknown>) =>
    ({ runId: "r", seq, at: at(0), ...body }) as RunEvent;

  it("from the newest run.queue event; 0 reads next", () => {
    let view = newRunView("r", "queued");
    expect(activityOf(view)?.label).toBe("Getting ready…");
    view = applyRunEvent(view, ev(1, { type: "run.queue", ahead: 2 }));
    expect(activityOf(view)?.label).toBe("Queued, 2 ahead");
    view = applyRunEvent(view, ev(2, { type: "run.queue", ahead: 0 }));
    expect(activityOf(view)?.label).toBe("Queued, next");
    view = applyRunEvent(view, ev(3, { type: "run.status", status: "running" }));
    expect(activityOf(view)?.label).not.toMatch(/Queued/);
  });

  it("the run stream passes run.queue through, as the server writes it", async () => {
    vi.stubEnv("VITE_MOCK", "0");
    const sources: FakeSource[] = [];
    class FakeSource {
      onerror: ((e: Event) => void) | null = null;
      onopen: ((e: Event) => void) | null = null;
      listeners = new Map<string, (e: MessageEvent<unknown>) => void>();
      constructor(readonly url: string) {
        sources.push(this);
      }
      addEventListener(type: string, fn: (e: MessageEvent<unknown>) => void) {
        this.listeners.set(type, fn);
      }
      close() {}
    }
    vi.stubGlobal("EventSource", FakeSource);
    const seen: RunEvent[] = [];
    const stop = subscribeRun("r", { onEvent: (e) => seen.push(e), onEnd: () => undefined });
    await waitFor(() => expect(sources).toHaveLength(1));
    const data = JSON.stringify({ runId: "r", seq: 1, at: at(0), type: "run.queue", ahead: 3 });
    sources[0]!.listeners.get("run.queue")?.(new MessageEvent("run.queue", { data }));
    stop();
    expect(seen).toMatchObject([{ type: "run.queue", ahead: 3 }]);
  });
});

/** The sidebar's answer: per agent the default chat (with `otherChats`) and its newest five. */
function sidebarApi(extra: Handler = () => undefined): Call[] {
  // The owner wrote in each: Chat 1 most recently, then Chat 2, ...
  const others = [1, 2, 3, 4, 5].map((n) =>
    chat({ id: id(n), isDefault: false, title: `Chat ${n}`, updatedAt: at(n), lastOwnerAt: at(n) }),
  );
  return stubApi((c) => {
    const own = extra(c);
    if (own) return own;
    // the sidebar's order and fold prefs: nothing stored, and a save is accepted as sent
    if (c.path === "/api/me/nav-prefs") {
      const saved: Record<string, unknown> = c.method === "PUT" ? (c.body as Record<string, unknown>) : {};
      return {
        body: {
          sectionOrder: [],
          agentOrder: [],
          agentOpen: [],
          updatedAt: null,
          ...saved,
        },
      };
    }
    if (c.path === "/api/threads")
      return {
        body: {
          items: [
            chat({ id: id(100), title: "Zine Editor", otherChats: 7 }),
            ...others,
            chat({ id: id(200), agentId: B, title: "Copywriter", otherChats: 1 }),
            chat({ id: id(201), agentId: B, isDefault: false, title: "Taglines" }),
          ],
        },
      };
    if (c.path === "/api/agents")
      return { body: { items: [agentRow(A, "Zine Editor"), agentRow(B, "Copywriter")] } };
    if (c.path === "/api/agent-status") return { body: { items: [] } };
    if (c.path === "/api/instance/capacity") return { body: { max: 4, running: 3, queued: 1 } };
    return undefined;
  });
}

describe("the sidebar on the real API", () => {
  it("each agent row opens its last chat; the fold offers the other chats and all of them", async () => {
    const u = user();
    sidebarApi();
    const router = mount("/");
    const link = await screen.findByRole("link", { name: /^Zine Editor/ });
    // no count on the row any more: the fold says it
    expect(screen.queryByTestId("agent-chat-count")).toBeNull();
    const zine = link.closest<HTMLElement>("[data-testid=roster-agent]")!;
    await u.click(within(zine).getByRole("button", { name: "Zine Editor: show chats" }));
    // the main chat, then the five the list carries; the server's `otherChats` is seven
    expect(within(zine).getAllByTestId("fold-chat")).toHaveLength(6);
    expect(within(zine).getByRole("button", { name: "See all chats" })).toBeInTheDocument();

    // The owner's last chat is the newest one they wrote in: Chat 1, at(1), over the main chat.
    await u.click(link);
    expect(router.state.location.pathname).toBe(`/chat/${id(1)}`);
    // With a modifier the browser gets the click: the row is a link to the agent's page.
    expect(link).toHaveAttribute("href", `/agents/${A}`);
  });

  it("an agent working in a chat beyond the owner's five says so on its row (#486)", async () => {
    // The server lists a busy chat besides the five the owner last wrote in: the lead's work-loop
    // chat, which only the lead's own work writes in.
    sidebarApi((c) => {
      if (c.path !== "/api/threads") return undefined;
      const others = [1, 2, 3, 4, 5].map((n) =>
        chat({ id: id(n), isDefault: false, title: `Chat ${n}`, updatedAt: at(n), lastOwnerAt: at(n) }),
      );
      const loop = chat({ id: id(6), isDefault: false, title: "Work loop", state: "working", updatedAt: at(0) });
      return { body: { items: [chat({ id: id(100), title: "Zine Editor", otherChats: 6 }), loop, ...others] } };
    });
    mount("/");
    expect(await screen.findByRole("link", { name: "Zine Editor, working in Work loop" })).toBeInTheDocument();
  });

  it("Home shows that agent's face working and moving, opening the busy chat (#486)", async () => {
    sidebarApi((c) => {
      if (c.path !== "/api/threads") return undefined;
      const loop = chat({ id: id(6), isDefault: false, title: "Work loop", state: "working", updatedAt: at(0) });
      return { body: { items: [chat({ id: id(100), title: "Zine Editor", otherChats: 1 }), loop] } };
    });
    mount("/home");
    const face = await screen.findByRole("link", { name: /^Zine Editor/ });
    expect(face).toHaveAttribute("href", `/chat/${id(6)}`);
    const avatar = face.querySelector(".polvo-agent-avatar")!;
    expect(avatar).toHaveAttribute("data-state", "working");
    expect(avatar).toHaveClass("polvo-agent-avatar--animated");
  });

  it("a deleted agent's row opens its chat, and asks for no chat of it", async () => {
    const u = user();
    const gone = id(300);
    const calls = sidebarApi((c) => {
      // Its agent is deleted: it is no agent of the space any more, and its chat stays readable.
      if (c.path === "/api/agents") return { body: { items: [] } };
      if (c.path === "/api/threads")
        return {
          body: {
            items: [
              chat({
                id: gone,
                agentId: A,
                title: "Old helper",
                archived: true,
                agentDeleted: true,
              }),
            ],
          },
        };
      return undefined;
    });
    const router = mount("/");
    const link = await screen.findByRole("link", { name: /^Old helper/ });
    // The row is the chat itself: a deleted agent has no page left to link to.
    expect(link).toHaveAttribute("href", `/chat/${gone}`);
    await u.click(link);
    expect(router.state.location.pathname).toBe(`/chat/${gone}`);
    // Never POST /agents/:id/chat for it: that route answers 404 once the agent is gone.
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("the slot meter reads the host's capacity, with no space", async () => {
    const calls = sidebarApi();
    mount("/");
    expect(await screen.findByTestId("slot-meter")).toHaveTextContent(
      "3 running · 1 waiting",
    );
    expect(calls.find((c) => c.path === "/api/instance/capacity")).toMatchObject({ space: null });
  });
});

describe("All chats on the real API", () => {
  /** Two pages of open chats; the main chat is quiet, so the server has it on neither. */
  function allChatsApi(extra: Handler = () => undefined): Call[] {
    const cursor = `${at(2)}|${id(2)}`;
    return sidebarApi((c) => {
      const own = extra(c);
      if (own) return own;
      if (c.method !== "GET" || c.path !== `/api/agents/${A}/threads`) return undefined;
      if (c.query.get("archived") === "true")
        return {
          body: {
            items: [chat({ id: id(9), isDefault: false, archived: true, title: "Old tagline" })],
            nextCursor: null,
          },
        };
      if (c.query.get("before") === cursor)
        return {
          body: {
            items: [chat({ id: id(3), isDefault: false, title: "Chat 3" })],
            nextCursor: null,
          },
        };
      return {
        body: {
          items: [
            chat({ id: id(1), isDefault: false, title: "Chat 1" }),
            chat({ id: id(2), isDefault: false, title: "Chat 2" }),
          ],
          nextCursor: cursor,
        },
      };
    });
  }

  it("keeps the main chat first, pages with nextCursor, and stops when it is null", async () => {
    const u = user();
    const calls = allChatsApi();
    mount(`/chats/${A}`);
    await waitFor(() => expect(screen.getAllByTestId("agent-chat")).toHaveLength(3));
    const rows = screen.getAllByTestId("agent-chat");
    expect(rows[0]).toHaveTextContent("Zine Editor (main chat)");
    expect(within(rows[0]!).queryByRole("button", { name: /options/ })).toBeNull();

    await u.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(screen.getAllByTestId("agent-chat")).toHaveLength(4));
    expect(screen.getAllByTestId("agent-chat")[3]).toHaveTextContent("Chat 3");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    const pages = calls.filter((c) => c.path === `/api/agents/${A}/threads`);
    expect(pages.map((c) => c.query.get("before"))).toEqual([null, `${at(2)}|${id(2)}`]);
    expect(pages.every((c) => c.query.get("archived") === "false")).toBe(true);
  });

  it("renames through PATCH, and an archived chat offers only to bring it back", async () => {
    const u = user();
    const calls = allChatsApi((c) =>
      c.method === "PATCH" ? { body: chat({ id: id(1), isDefault: false }) } : undefined,
    );
    mount(`/chats/${A}`);
    await u.click(await screen.findByRole("button", { name: "Chat 1: options" }));
    await u.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await u.clear(name);
    await u.type(name, "Cover ideas");
    await u.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")).toMatchObject({
        path: `/api/threads/${id(1)}`,
        body: { title: "Cover ideas" },
      }),
    );

    await u.click(screen.getByRole("radio", { name: "Archived" }));
    await waitFor(() => expect(screen.getAllByTestId("agent-chat")).toHaveLength(1));
    // No main chat among the archived.
    expect(screen.getByTestId("agent-chat")).toHaveTextContent("Old tagline");
    await u.click(screen.getByRole("button", { name: "Old tagline: options" }));
    expect(screen.queryByRole("menuitem", { name: "Rename…" })).toBeNull();
    await u.click(await screen.findByRole("menuitem", { name: "Bring back" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PATCH").at(-1)).toMatchObject({
        path: `/api/threads/${id(9)}`,
        body: { archived: false },
      }),
    );
  });

  it("says why the server refused to archive", async () => {
    const u = user();
    allChatsApi((c) =>
      c.method === "PATCH"
        ? {
            status: 409,
            body: {
              error: {
                code: "conflict",
                message: "The agent is working in this chat. Stop it first.",
                details: { reason: "busy", runId: null },
              },
            },
          }
        : undefined,
    );
    mount(`/chats/${A}`);
    await u.click(await screen.findByRole("button", { name: "Chat 2: options" }));
    await u.click(await screen.findByRole("menuitem", { name: "Archive" }));
    expect(
      await screen.findByText("The agent is working in this chat. Stop it first."),
    ).toBeInTheDocument();
  });
});

describe("the mock refuses what the server refuses", () => {
  let server: ReturnType<typeof startMockServer>;
  async function fetchMock(
    method: string,
    path: string,
    body?: unknown,
    space: string | null = SPACE.polvera,
  ) {
    const res = await server.fetch(`/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...(space ? { "x-space-id": space } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : undefined) as {
        title?: string;
        archived?: boolean;
        error?: { details?: { reason?: string } };
      },
    };
  }
  beforeEach(() => {
    server = startMockServer();
  });

  it("an archived chat is read-only until it is brought back; then it takes the change", async () => {
    const archived = CHAT.zineTagline;
    expect((await fetchMock("GET", `/threads/${archived}`)).body.archived).toBe(true);
    for (const [method, path, body] of [
      ["PATCH", `/threads/${archived}`, { title: "Kept" }],
      ["POST", `/threads/${archived}/reset`, { mode: "clear" }],
      ["POST", `/threads/${archived}/messages`, { text: "hi", attachmentIds: [] }],
    ] as const) {
      const res = await fetchMock(method, path, body);
      expect(res.status).toBe(409);
      expect(res.body.error?.details?.reason).toBe("archived");
    }
    const back = await fetchMock("PATCH", `/threads/${archived}`, {
      archived: false,
      title: "Kept",
    });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ archived: false, title: "Kept" });
  });

  it("a main chat is never renamed", async () => {
    const res = await fetchMock("PATCH", `/threads/${threadOf(AGENT.polZine)}`, { title: "x" });
    expect(res.status).toBe(409);
    expect(res.body.error?.details?.reason).toBe("default_chat");
  });

  it("the run slots need a signed-in user and no space", async () => {
    expect((await fetchMock("GET", "/instance/capacity", undefined, null)).status).toBe(200);
    await fetchMock("POST", "/auth/sign-out", {}, null);
    expect((await fetchMock("GET", "/instance/capacity", undefined, null)).status).toBe(401);
  });

  it("a page cursor that is not one is refused", async () => {
    const res = await fetchMock("GET", `/agents/${AGENT.polZine}/threads?before=nope`);
    expect(res.status).toBe(400);
  });
});
