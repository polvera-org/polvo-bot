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
const UNSENT = `polvo.review.decided.v1.unsent:${SPACE_ID}`;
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
 * `POST /api/review/decisions` (default: kept). Every POST body is in `posts`. `get` answers the
 * `n`th read of the log instead of the server's log, when it returns a response.
 */
function mount(
  list: QueueEntry[],
  {
    saved = [] as ReviewDecisionRecord[],
    post = (_body: Posted): Promise<Response> | Response =>
      new Response(JSON.stringify({ created: _body.decisions.length, kept: 0 }), { status: 200 }),
    get = (_n: number): Promise<Response> | Response | null => null,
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
        return (await get(state.gets)) ?? json({ decisions: state.saved });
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
    expect(r.querySelector(".review-kpis")).toHaveTextContent("Today 1 decided");
  });

  it("while the log is being read, the rhythm shows no numbers: no streak, no counts, an empty-looking matrix that says it is loading", async () => {
    mount([approval(1, "Send it")], { get: () => new Promise<Response>(() => {}) });
    const r = await rhythm();
    expect(within(r).getByText("Reading your decisions…")).toBeInTheDocument();
    expect(within(r).queryByText("No streak yet")).toBeNull();
    // Today, this week and the average wait: none.
    expect(r.querySelector(".review-kpis")).toBeNull();
    expect(within(r).getByRole("img", { name: "Your decisions are being read." })).toBeVisible();
    // A square says no count: blank, and no day is read out.
    expect(r.querySelectorAll(".review-matrix__cell[data-level]")).toHaveLength(0);
    within(r).getByRole("img").focus();
    expect(within(r).getByTestId("review-matrix-caption")).toHaveTextContent("16 weeks of your decisions on this page");
    // Still what waits now: that comes from the queue, not the log.
    expect(within(r).getByTestId("review-count")).toHaveTextContent("1 waits on you");
  });

  it("a log that cannot be read says so, with no fake zeros, and Try again reads it again", async () => {
    const u = user();
    mount([approval(1, "Send it")], {
      saved: [record(Date.now() - DAY), record(Date.now() - 1000)],
      get: (n) => (n === 1 ? new Response(JSON.stringify({ error: { code: "internal", message: "x" } }), { status: 500 }) : null),
    });
    const r = await rhythm();
    expect(await within(r).findByText("Couldn't read your decisions.")).toBeInTheDocument();
    expect(within(r).queryByText("No streak yet")).toBeNull();
    // Today, this week and the average wait: none.
    expect(r.querySelector(".review-kpis")).toBeNull();
    expect(within(r).getByRole("img", { name: "Your decisions could not be read." })).toBeVisible();
    await u.click(within(r).getByRole("button", { name: "Try again" }));
    expect(await within(r).findByText("2 days in a row")).toBeInTheDocument();
    expect(within(r).queryByText("Couldn't read your decisions.")).toBeNull();
  });

  it("Try again says the log is being read while it is, with no Try again to press twice", async () => {
    const u = user();
    let answer: (r: Response) => void = () => {};
    mount([approval(1, "Send it")], {
      saved: [record(Date.now() - 1000)],
      get: (n) =>
        n === 1
          ? new Response("{}", { status: 500 })
          : new Promise<Response>((done) => {
              answer = done;
            }),
    });
    const r = await rhythm();
    await u.click(await within(r).findByRole("button", { name: "Try again" }));
    expect(await within(r).findByText("Reading your decisions…")).toBeInTheDocument();
    expect(within(r).queryByText("Couldn't read your decisions.")).toBeNull();
    expect(within(r).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(within(r).getByRole("img", { name: "Your decisions are being read." })).toBeVisible();
    answer(new Response(JSON.stringify({ decisions: [record(Date.now() - 1000)] }), { status: 200 }));
    expect(await within(r).findByText("1 day in a row")).toBeInTheDocument();
  });

  it("a decision kept while the log could not be read still counts in this visit's progress", async () => {
    const u = user();
    const state = mount([approval(1, "Send it"), approval(2, "Keep it")], {
      get: () => new Response("{}", { status: 500 }),
    });
    const r = await rhythm();
    await within(r).findByText("Couldn't read your decisions.");
    await waitFor(() => expect(waiting()).toHaveLength(2));
    await u.click(within(waiting()[0]!).getByRole("button", { name: "Allow" }));
    // Kept by the server, so out of the outbox; the log it would join was never read.
    await waitFor(() => expect(state.posts).toHaveLength(1));
    await waitFor(() => expect(outbox()).toHaveLength(0));
    await waitFor(() => expect(waiting()).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 50));
    expect(r.querySelector("#review-rail-label")).toHaveTextContent("This visit · 1 of 2 decided");
  });

  it("a log read once stays shown when a later read fails", async () => {
    mount([approval(1, "Send it")], {
      saved: [record(Date.now() - 1000)],
      get: (n) => (n > 1 ? new Response("{}", { status: 500 }) : null),
    });
    const r = await rhythm();
    expect(await within(r).findByText("1 day in a row")).toBeInTheDocument();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((done) => setTimeout(done, 50));
    expect(within(r).getByText("1 day in a row")).toBeInTheDocument();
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

  /** A decision as the outbox keeps it, decided a minute ago on entry `n`. */
  const pending = (n: number, over: Record<string, unknown> = {}) => ({
    source: "review",
    id: crypto.randomUUID(),
    decidedAt: Date.now() - 60_000 + n,
    action: "approve",
    waitedMs: 1000,
    entry: approval(n, `Entry ${n}`),
    ...over,
  });
  const status = (code: number) =>
    new Response(JSON.stringify({ error: { code: "x", message: "x" } }), { status: code });
  const ids = (state: { posts: Posted[] }) => state.posts.map((p) => p.decisions.map((d) => d.id));

  it("a batch refused for one bad decision is sent one by one: the good ones are kept, the bad one dropped", async () => {
    const [a, bad, c] = [pending(1), pending(2), pending(3)];
    localStorage.setItem(OUTBOX, JSON.stringify([a, bad, c]));
    const state = mount([approval(9, "Keep it")], {
      post: (body) => (body.decisions.some((d) => d.id === bad.id) ? status(400) : new Response(
        JSON.stringify({ created: body.decisions.length, kept: 0 }), { status: 200 })),
    });
    await waitFor(() => expect(outbox()).toHaveLength(0));
    expect(ids(state)).toEqual([[a.id, bad.id, c.id], [a.id], [bad.id], [c.id]]);
    // What the server took is counted; the refused one is gone.
    expect(state.saved).toHaveLength(2);
  });

  it("a batch too large for the server (413) is split, and a single decision still too large is dropped", async () => {
    const [a, big, c] = [pending(1), pending(2), pending(3)];
    localStorage.setItem(OUTBOX, JSON.stringify([a, big, c]));
    const state = mount([approval(9, "Keep it")], {
      post: (body) =>
        body.decisions.length > 1 || body.decisions[0]!.id === big.id
          ? status(413)
          : new Response(JSON.stringify({ created: 1, kept: 0 }), { status: 200 }),
    });
    await waitFor(() => expect(outbox()).toHaveLength(0));
    expect(ids(state)).toEqual([[a.id, big.id, c.id], [a.id], [big.id], [c.id]]);
    expect(state.saved).toHaveLength(2);
  });

  it("a split that meets a failure worth retrying keeps what is left for the next visit", async () => {
    const [a, b, c] = [pending(1), pending(2), pending(3)];
    localStorage.setItem(OUTBOX, JSON.stringify([a, b, c]));
    const state = mount([approval(9, "Keep it")], {
      post: (body) =>
        body.decisions.length > 1
          ? status(400)
          : body.decisions[0]!.id === b.id
            ? status(503)
            : new Response(JSON.stringify({ created: 1, kept: 0 }), { status: 200 }),
    });
    await waitFor(() => expect(outbox().map((d) => d.id)).toEqual([b.id, c.id]));
    expect(ids(state)).toEqual([[a.id, b.id, c.id], [a.id], [b.id]]);
  });

  it("keeps each request well under the server's 1 MB body limit", async () => {
    const note = "x".repeat(20_000);
    const box = Array.from({ length: 40 }, (_, i) => pending(i + 1, { note }));
    localStorage.setItem(OUTBOX, JSON.stringify(box));
    const sizes: number[] = [];
    const state = mount([approval(99, "Keep it")], {
      post: (body) => {
        sizes.push(JSON.stringify(body).length);
        return new Response(JSON.stringify({ created: body.decisions.length, kept: 0 }), { status: 200 });
      },
    });
    await waitFor(() => expect(outbox()).toHaveLength(0));
    expect(state.posts.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThan(512 * 1024);
    expect(state.posts.flatMap((p) => p.decisions.map((d) => d.id))).toEqual(box.map((d) => d.id));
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
  const status = (code: number) =>
    new Response(JSON.stringify({ error: { code: "x", message: "x" } }), { status: code });
  const legacy = [
    { at: Date.now() - 2 * DAY, kind: "merge", waited: 5_000 },
    { at: Date.now() - DAY, kind: "approval", waited: 7_000 },
    { garbled: true },
  ];

  const unsent = () => JSON.parse(localStorage.getItem(UNSENT) ?? "null") as unknown;

  it("sends the old log once, as imports, then forgets it and reads the server again; a row it cannot send is kept aside", async () => {
    localStorage.setItem(LEGACY, JSON.stringify(legacy));
    const state = mount([approval(1, "Send it")]);
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(state.posts[0]!.decisions).toEqual([
      { source: "import", decidedAt: legacy[0]!.at, kind: "merge", waitedMs: 5_000 },
      { source: "import", decidedAt: legacy[1]!.at, kind: "approval", waitedMs: 7_000 },
    ]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    // The row that is not a decision is not lost: it waits under its own key.
    expect(unsent()).toEqual([{ garbled: true }]);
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

  it("an old log with nothing to send is set aside without a request", async () => {
    localStorage.setItem(LEGACY, JSON.stringify([{ garbled: true }, { at: "yesterday", kind: "merge", waited: 1 }]));
    const state = mount([approval(1, "Send it")]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(unsent()).toEqual([{ garbled: true }, { at: "yesterday", kind: "merge", waited: 1 }]);
    expect(state.posts).toHaveLength(0);
  });

  it("an old log that is not a list is set aside whole", async () => {
    localStorage.setItem(LEGACY, "{not json");
    const state = mount([approval(1, "Send it")]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(localStorage.getItem(UNSENT)).toBe(JSON.stringify(["{not json"]));
    expect(state.posts).toHaveLength(0);
  });

  it("rows set aside before are kept when more are set aside", async () => {
    localStorage.setItem(UNSENT, JSON.stringify([{ first: 1 }]));
    localStorage.setItem(LEGACY, JSON.stringify([{ second: 2 }]));
    mount([approval(1, "Send it")]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(unsent()).toEqual([{ first: 1 }, { second: 2 }]);
  });

  it("a time ahead of this browser's clock is brought back to now, and sent the same on a retry", async () => {
    const ahead = { at: Date.now() + 3 * DAY, kind: "merge", waited: 5_000 };
    localStorage.setItem(LEGACY, JSON.stringify([ahead]));
    const down = mount([approval(1, "Send it")], { post: () => status(503) });
    await waitFor(() => expect(down.posts).toHaveLength(1));
    const sent = down.posts[0]!.decisions[0]!.decidedAt as number;
    expect(sent).toBeLessThanOrEqual(Date.now());
    expect(sent).toBeGreaterThan(Date.now() - 60_000);
    // Kept as sent: the retry carries the same time, so the server keeps it once.
    expect(JSON.parse(localStorage.getItem(LEGACY)!)).toEqual([{ at: sent, kind: "merge", waited: 5_000 }]);

    unmount();
    await new Promise((done) => setTimeout(done, 5));
    const up = mount([approval(1, "Send it")]);
    await waitFor(() => expect(up.posts).toHaveLength(1));
    expect(up.posts[0]!.decisions).toEqual([
      { source: "import", decidedAt: sent, kind: "merge", waitedMs: 5_000 },
    ]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(localStorage.getItem(UNSENT)).toBeNull();
  });

  it("a batch the server refuses is split: what it takes is kept, what it refuses set aside, and nothing is sent again", async () => {
    // The server's clock runs behind: it refuses the last hour.
    const log = [1, 2, 3, 4, 5].map((n) => ({ at: Date.now() - n * DAY, kind: "merge", waited: n }));
    const recent = { at: Date.now() - 60_000, kind: "approval", waited: 9 };
    localStorage.setItem(LEGACY, JSON.stringify([...log, recent]));
    const state = mount([approval(1, "Send it")], {
      post: (body) =>
        body.decisions.some((d) => (d.decidedAt as number) > Date.now() - 3_600_000)
          ? status(400)
          : new Response(JSON.stringify({ created: body.decisions.length, kept: 0 }), { status: 200 }),
    });
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(unsent()).toEqual([recent]);
    const kept = state.saved.filter((d) => d.source === "import");
    expect(kept.map((d) => d.waitedMs).sort()).toEqual([1, 2, 3, 4, 5]);
    // Split in halves, not one by one: few requests for one bad row.
    expect(state.posts.length).toBeLessThanOrEqual(6);

    unmount();
    const next = mount([approval(1, "Send it")]);
    await rhythm();
    await waitFor(() => expect(next.gets).toBeGreaterThan(0));
    expect(next.posts).toHaveLength(0);
    expect(unsent()).toEqual([recent]);
  });

  it("an import the server refuses as not the owner's is set aside, not sent on every visit", async () => {
    localStorage.setItem(LEGACY, JSON.stringify(legacy));
    const state = mount([approval(1, "Send it")], { post: () => status(403) });
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(state.posts).toHaveLength(1);
    expect(unsent()).toEqual([legacy[2], legacy[0], legacy[1]]);
  });

  /** `n` rows of an old log, oldest first; a row's `waited` is its number, so a row is known by it. */
  const oldLog = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ at: Date.now() - (n - i) * 60_000, kind: "merge", waited: i }));
  /** A server that refuses a batch holding a row `bad` names (by its `waitedMs`), and keeps the rest. */
  const refusing = (bad: (waited: number) => boolean) => (body: Posted) =>
    body.decisions.some((d) => bad(d.waitedMs as number))
      ? status(400)
      : new Response(JSON.stringify({ created: body.decisions.length, kept: 0 }), { status: 200 });
  /** The rows a mount's server kept, by `waited`, each once (the stub server keeps a retry twice). */
  const keptBy = (state: { saved: ReviewDecisionRecord[] }) =>
    [...new Set(state.saved.filter((d) => d.source === "import").map((d) => d.waitedMs))].sort((a, b) => a - b);
  const legacyLeft = () => JSON.parse(localStorage.getItem(LEGACY) ?? "[]") as { waited: number }[];
  /** Lets an import that has stopped show it has: no request leaves after `ms`. */
  const settled = async (state: { posts: Posted[] }, ms = 100) => {
    for (;;) {
      const before = state.posts.length;
      await new Promise((done) => setTimeout(done, ms));
      if (state.posts.length === before) return;
    }
  };

  it("a server that refuses every row keeps the old log as it is, after a few requests, and sets nothing aside", async () => {
    const log = oldLog(300);
    localStorage.setItem(LEGACY, JSON.stringify(log));
    const down = mount([approval(1, "Send it")], { post: () => status(400) });
    await waitFor(() => expect(down.posts.length).toBeGreaterThan(0));
    await settled(down);
    // The whole log, each half, and one row alone: the server, not the rows.
    expect(down.posts.map((p) => p.decisions.length)).toEqual([300, 150, 150, 1]);
    expect(down.posts[3]!.decisions[0]!.waitedMs).toBe(0);
    // Every row kept; the one tried alone moved last, so the next visit tries another.
    expect(JSON.parse(localStorage.getItem(LEGACY)!)).toEqual([...log.slice(1), log[0]]);
    expect(localStorage.getItem(UNSENT)).toBeNull();

    // Once the server takes them, the next visit imports every row.
    unmount();
    const up = mount([approval(1, "Send it")]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(up.posts).toHaveLength(1);
    expect(keptBy(up)).toHaveLength(300);
    expect(localStorage.getItem(UNSENT)).toBeNull();
  });

  it("a one-row log the server refuses is kept, not set aside", async () => {
    const log = oldLog(1);
    localStorage.setItem(LEGACY, JSON.stringify(log));
    const down = mount([approval(1, "Send it")], { post: () => status(400) });
    await waitFor(() => expect(down.posts).toHaveLength(1));
    await settled(down);
    expect(JSON.parse(localStorage.getItem(LEGACY)!)).toEqual(log);
    expect(localStorage.getItem(UNSENT)).toBeNull();
  });

  it("bad rows in both halves are still found once one row alone is taken", async () => {
    localStorage.setItem(LEGACY, JSON.stringify(oldLog(16)));
    const state = mount([approval(1, "Send it")], { post: refusing((w) => w === 3 || w === 12) });
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(unsent()).toEqual([
      expect.objectContaining({ waited: 3 }),
      expect.objectContaining({ waited: 12 }),
    ]);
    expect(keptBy(state)).toEqual(Array.from({ length: 16 }, (_, i) => i).filter((w) => w !== 3 && w !== 12));
  });

  it("a bad first row does not hold the others back: it is moved last, and the next visit takes the rest", async () => {
    const bad = (w: number) => w === 0 || w === 3;
    localStorage.setItem(LEGACY, JSON.stringify(oldLog(4)));
    const first = mount([approval(1, "Send it")], { post: refusing(bad) });
    await waitFor(() => expect(first.posts.length).toBeGreaterThan(0));
    await settled(first);
    expect(legacyLeft().map((r) => r.waited)).toEqual([1, 2, 3, 0]);
    expect(localStorage.getItem(UNSENT)).toBeNull();

    unmount();
    const next = mount([approval(1, "Send it")], { post: refusing(bad) });
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(keptBy(next)).toEqual([1, 2]);
    expect(unsent()).toEqual([expect.objectContaining({ waited: 3 }), expect.objectContaining({ waited: 0 })]);
  });

  it("finding the refused rows costs at most 20 requests a visit; the next visit goes on, and no row is lost or set aside twice", async () => {
    const bad = (w: number) => w % 10 === 9;
    const log = oldLog(400);
    localStorage.setItem(LEGACY, JSON.stringify(log));
    const kept = new Set<number>();
    let visits = 0;
    const onlyBadLeft = () => legacyLeft().every((r) => bad(r.waited));
    while (!onlyBadLeft() && visits < 40) {
      visits++;
      const visit = mount([approval(1, "Send it")], { post: refusing(bad) });
      await waitFor(() => expect(visit.posts.length).toBeGreaterThan(0));
      await settled(visit, 30);
      // The whole log, then at most 20 more.
      expect(visit.posts.length).toBeLessThanOrEqual(21);
      for (const w of keptBy(visit)) kept.add(w);
      // Every row is somewhere: kept by the server, still in the old log, or set aside; once.
      const aside = ((unsent() ?? []) as { waited: number }[]).map((r) => r.waited);
      expect(new Set(aside).size).toBe(aside.length);
      expect(aside.every(bad)).toBe(true);
      const left = legacyLeft().map((r) => r.waited);
      const all = [...kept, ...left, ...aside].sort((a, b) => a - b);
      expect([...new Set(all)]).toEqual(log.map((r) => r.waited));
      unmount();
    }
    // More than one visit, each going on from the last, until every row the server takes is in.
    expect(visits).toBeGreaterThan(1);
    expect(visits).toBeLessThan(40);
    expect([...kept].sort((a, b) => a - b)).toEqual(log.map((r) => r.waited).filter((w) => !bad(w)));
    // The refused rows: set aside, or (refused alone in a visit that took nothing) still in the
    // old log, tried again; each once.
    const aside = ((unsent() ?? []) as { waited: number }[]).map((r) => r.waited);
    const left = legacyLeft().map((r) => r.waited);
    expect([...aside, ...left].sort((a, b) => a - b)).toEqual(log.map((r) => r.waited).filter(bad));
  });

  it("an empty old log is removed, without a request", async () => {
    localStorage.setItem(LEGACY, "[]");
    const state = mount([approval(1, "Send it")]);
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    await rhythm();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    expect(state.posts).toHaveLength(0);
    expect(localStorage.getItem(UNSENT)).toBeNull();
  });

  it("a row set aside before, by a visit that stopped halfway or another tab, is not set aside twice", async () => {
    const log = oldLog(6);
    const recent = log[5]!;
    // A visit set the refused row aside, then stopped before writing the old log back.
    localStorage.setItem(UNSENT, JSON.stringify([{ garbled: true }, recent]));
    localStorage.setItem(LEGACY, JSON.stringify([...log, { garbled: true }]));
    mount([approval(1, "Send it")], { post: refusing((w) => w === 5) });
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull());
    expect(unsent()).toEqual([{ garbled: true }, recent]);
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
