import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { QueueEntry, ReviewDecisionRecord } from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { resetDecisionCache } from "../src/routes/review/history";
import { ReviewPage } from "../src/routes/review/ReviewPage";
import { setSoundOn } from "../src/routes/review/sound";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";

/*
 * The Review page's decision log on the server (#754): the streak and the matrix read what every
 * device decided, a decision is counted at once and sent with what was pressed and the entry as
 * shown, one the server could not take is kept and sent again, and a browser's old local log is
 * imported once.
 */

const SPACE_ID = "00000000-0000-4000-8000-00000000aaaa";
const OTHER_SPACE = "00000000-0000-4000-8000-00000000bbbb";
const LEGACY = `polvo.review.decided.v1:${SPACE_ID}`;
const OUTBOX = `polvo.review.outbox.v1:${SPACE_ID}`;
const DAY = 24 * 60 * 60 * 1000;
const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const approval = (n: number, title: string): QueueEntry => ({
  id: `approval:${sid(n)}`,
  kind: "approval",
  sourceId: sid(n),
  title,
  from: { kind: "chat", threadId: null, agentId: null, label: "A chat" },
  asks: "Yes does it.",
  details: [],
  actions: ["approve", "deny"],
  link: "/",
  blocking: false,
  problem: null,
  since: new Date(Date.now() - 60_000).toISOString(),
  expiresAt: null,
  state: "waiting",
});

const record = (at: number, over: Partial<ReviewDecisionRecord> = {}): ReviewDecisionRecord => ({
  id: crypto.randomUUID(),
  decidedAt: new Date(at).toISOString(),
  kind: "approval",
  entryId: "approval:x",
  action: "approve",
  waitedMs: 60_000,
  source: "review",
  ...over,
});

interface Posted {
  decisions: Record<string, unknown>[];
}

/**
 * Mounts the page on `list` with a server whose decision log is `saved`. `post` answers each
 * `POST /api/review/decisions` (default: kept). Every POST body is in `posts`.
 */
function mount(
  list: QueueEntry[],
  {
    saved = [] as ReviewDecisionRecord[],
    post = (_body: Posted): Promise<Response> | Response =>
      new Response(JSON.stringify({ created: _body.decisions.length, kept: 0 }), { status: 200 }),
  } = {},
) {
  const state = { list, saved: [...saved], posts: [] as Posted[], gets: 0 };
  setActiveSpaceId(SPACE_ID);
  vi.stubEnv("VITE_MOCK", "0");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const { pathname } = new URL(url, "http://polvo.test");
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status });
      const decided = /^\/api\/approvals\/([^/]+)\/decision$/.exec(pathname);
      if (pathname === "/api/review/decisions" && init.method === "POST") {
        const body = JSON.parse(init.body as string) as Posted;
        state.posts.push(body);
        const res = await post(body);
        // The server keeps what it took: the next read lists it.
        if (res.ok)
          for (const d of body.decisions)
            state.saved.push(
              record(d.decidedAt as number, {
                kind: (d.kind ?? (d.entry as QueueEntry).kind) as QueueEntry["kind"],
                waitedMs: d.waitedMs as number,
                source: d.source as "review" | "import",
              }),
            );
        return res;
      }
      if (pathname === "/api/review/decisions") {
        state.gets++;
        return json({ decisions: state.saved });
      }
      if (pathname === "/api/review") {
        const count = state.list.length;
        return json({ entries: state.list, count, items: [], ready: [], open: count });
      }
      if (pathname === "/api/agents" || pathname === "/api/threads") return json({ items: [] });
      if (decided && init.method === "POST") {
        state.list = state.list.filter((e) => e.sourceId !== decided[1]);
        return json({ id: decided[1], status: "approved" });
      }
      return json({ error: { code: "not_found", message: "Not here." } }, 404);
    }),
  );
  const router = createMemoryRouter([{ path: "/", element: <ReviewPage /> }], {
    initialEntries: ["/"],
  });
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
  return state;
}

const rhythm = () => screen.findByRole("region", { name: "Your review rhythm" });
const waiting = () =>
  within(screen.getByRole("list", { name: "Waiting for your decision" })).getAllByTestId(
    "review-entry",
  );
const outbox = () => JSON.parse(localStorage.getItem(OUTBOX) ?? "[]") as { id: string }[];

/** Resets everything between mounts inside one test. */
const unmount = () => {
  cleanup();
  resetDecisionCache();
};

afterEach(() => {
  resetDecisionCache();
  setSoundOn(true);
  setActiveSpaceId(null);
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the decision log on the server", () => {
  it("reads what every device decided: the streak and the matrix count the server's log", async () => {
    mount([approval(1, "Send it")], {
      saved: [record(Date.now() - DAY), record(Date.now() - 1000)],
    });
    const r = await rhythm();
    expect(await within(r).findByText("2 days in a row")).toBeInTheDocument();
    expect(within(r).getByRole("img", { name: /^Last 16 weeks: 2 decisions on 2 days/ })).toBeVisible();
  });

  it("the caption no longer says the log lives in this browser", async () => {
    mount([approval(1, "Send it")]);
    const caption = await screen.findByTestId("review-matrix-caption");
    expect(caption).toHaveTextContent("16 weeks of your decisions on this page");
    expect(caption).not.toHaveTextContent("browser");
  });

  it("counts a decision at once and sends it with the button pressed and the entry as shown", async () => {
    const u = user();
    let answer!: (r: Response) => void;
    const state = mount([approval(1, "Send it"), approval(2, "Keep it")], {
      post: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    await waitFor(() => expect(waiting()).toHaveLength(2));
    const r = await rhythm();
    await u.click(within(waiting()[0]!).getByRole("button", { name: "Allow" }));
    // Counted before the server answered.
    expect(await within(r).findByText("1 day in a row")).toBeInTheDocument();
    await waitFor(() => expect(state.posts).toHaveLength(1));
    const [sent] = state.posts[0]!.decisions;
    expect(sent).toMatchObject({
      source: "review",
      action: "approve",
      entry: { id: `approval:${sid(1)}`, title: "Send it", kind: "approval" },
    });
    expect(sent!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent!.waitedMs).toBeGreaterThanOrEqual(60_000);
    expect(outbox()).toHaveLength(1);
    answer(new Response(JSON.stringify({ created: 1, kept: 0 }), { status: 200 }));
    await waitFor(() => expect(outbox()).toHaveLength(0));
    expect(within(r).getByText("1 day in a row")).toBeInTheDocument();
  });

  it("Not now is sent as deny", async () => {
    const u = user();
    const state = mount([approval(1, "Send it"), approval(2, "Keep it")]);
    await waitFor(() => expect(waiting()).toHaveLength(2));
    await u.click(within(waiting()[0]!).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(state.posts[0]!.decisions[0]).toMatchObject({ source: "review", action: "deny" });
  });

  it("a decision the server could not take stays counted, and is sent again on the next visit", async () => {
    const u = user();
    const first = mount([approval(1, "Send it"), approval(2, "Keep it")], {
      post: () => new Response(JSON.stringify({ error: { code: "internal", message: "x" } }), { status: 503 }),
    });
    await waitFor(() => expect(waiting()).toHaveLength(2));
    await u.click(within(waiting()[0]!).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(first.posts).toHaveLength(1));
    const id = first.posts[0]!.decisions[0]!.id as string;
    expect(outbox().map((d) => d.id)).toEqual([id]);
    expect(within(await rhythm()).getByText("1 day in a row")).toBeInTheDocument();

    unmount();
    const second = mount([approval(2, "Keep it")]);
    await waitFor(() => expect(second.posts).toHaveLength(1));
    expect(second.posts[0]!.decisions.map((d) => d.id)).toEqual([id]);
    await waitFor(() => expect(outbox()).toHaveLength(0));
  });

  it("a decision the server refuses as invalid is dropped, not sent forever", async () => {
    const u = user();
    const state = mount([approval(1, "Send it"), approval(2, "Keep it")], {
      post: () =>
        new Response(JSON.stringify({ error: { code: "validation_error", message: "x" } }), { status: 400 }),
    });
    await waitFor(() => expect(waiting()).toHaveLength(2));
    await u.click(within(waiting()[0]!).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(state.posts).toHaveLength(1));
    await waitFor(() => expect(outbox()).toHaveLength(0));
  });

  it("a decision kept for another space is not sent to this one", async () => {
    const other = `polvo.review.outbox.v1:${OTHER_SPACE}`;
    localStorage.setItem(
      other,
      JSON.stringify([
        { source: "review", id: crypto.randomUUID(), decidedAt: Date.now(), action: "approve", waitedMs: 1, entry: approval(9, "x") },
      ]),
    );
    const state = mount([approval(1, "Send it")]);
    await rhythm();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    expect(state.posts).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(other)!)).toHaveLength(1);
  });
});

describe("the import of a browser's old local log", () => {
  const legacy = [
    { at: Date.now() - 2 * DAY, kind: "merge", waited: 5_000 },
    { at: Date.now() - DAY, kind: "approval", waited: 7_000 },
    { garbled: true },
  ];

  it("sends the old log once, as imports, then forgets it and reads the server again", async () => {
    localStorage.setItem(LEGACY, JSON.stringify(legacy));
    const state = mount([approval(1, "Send it")]);
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(state.posts[0]!.decisions).toEqual([
      { source: "import", decidedAt: legacy[0]!.at, kind: "merge", waitedMs: 5_000 },
      { source: "import", decidedAt: legacy[1]!.at, kind: "approval", waitedMs: 7_000 },
    ]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    // Read again after the import: the rhythm counts the two days it brought.
    expect(await within(await rhythm()).findByText("2 days in a row")).toBeInTheDocument();

    // The next visit has nothing to import.
    unmount();
    const next = mount([approval(1, "Send it")]);
    await rhythm();
    await waitFor(() => expect(next.gets).toBeGreaterThan(0));
    expect(next.posts).toHaveLength(0);
  });

  it("keeps the old log while the server cannot take it, and tries again on the next visit", async () => {
    localStorage.setItem(LEGACY, JSON.stringify(legacy));
    const down = mount([approval(1, "Send it")], {
      post: () => new Response(JSON.stringify({ error: { code: "internal", message: "x" } }), { status: 503 }),
    });
    await waitFor(() => expect(down.posts).toHaveLength(1));
    expect(localStorage.getItem(LEGACY)).not.toBeNull();

    unmount();
    const up = mount([approval(1, "Send it")]);
    await waitFor(() => expect(up.posts).toHaveLength(1));
    expect(up.posts[0]!.decisions).toHaveLength(2);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
  });

  it("an old log with nothing worth keeping is forgotten without a request", async () => {
    localStorage.setItem(LEGACY, JSON.stringify([{ garbled: true }]));
    const state = mount([approval(1, "Send it")]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(state.posts).toHaveLength(0);
  });
});

describe("without storage", () => {
  it("a decision is still counted and sent when this browser cannot keep it", async () => {
    const u = user();
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    try {
      const state = mount([approval(1, "Send it"), approval(2, "Keep it")]);
      await waitFor(() => expect(waiting()).toHaveLength(2));
      await u.click(within(waiting()[0]!).getByRole("button", { name: "Allow" }));
      expect(await within(await rhythm()).findByText("1 day in a row")).toBeInTheDocument();
      await waitFor(() => expect(state.posts).toHaveLength(1));
    } finally {
      set.mockRestore();
    }
  });
});
