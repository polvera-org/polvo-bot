import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { QueueEntry } from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { SPACE } from "../src/mock/fixtures/ids";
import {
  averageWait,
  buildMatrix,
  dayKey,
  formatWait,
  levelOf,
  MATRIX_WEEKS,
  merge,
  recentCounts,
  resetDecisionCache,
  streakOf,
  type Decision,
} from "../src/routes/review/history";
import {
  filterCounts,
  matches,
  nextAfterDecision,
  progress,
  skipTarget,
  splitQueue,
} from "../src/routes/review/queue";
import { ReviewPage } from "../src/routes/review/ReviewPage";
import { Rhythm } from "../src/routes/review/Rhythm";
import { playTone, primeSound, setSoundOn, soundOn } from "../src/routes/review/sound";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

/*
 * The revamped Review page: the queue's logic (filters, where one by one goes next, the visit's
 * progress), the decision log behind the matrix and the streak, the sounds, and the page itself.
 */

const polvera = { spaceId: SPACE.polvera };

afterEach(() => {
  resetDecisionCache();
  setSoundOn(true);
  setActiveSpaceId(null);
});

/**
 * WebAudio as far as the sounds use it: `started` gets the frequency of every note played. The
 * sounds keep the first context they make for the whole file, so the list is shared and each test
 * empties it first.
 */
const started: number[] = [];
class FakeContext {
  state = "running";
  currentTime = 0;
  destination = {};
  resume = vi.fn();
  createOscillator() {
    return {
      type: "sine",
      frequency: { setValueAtTime: (f: number) => started.push(f) },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
  }
  createGain() {
    return {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
    };
  }
}
const fakeAudio = () => {
  started.length = 0;
  vi.stubGlobal("AudioContext", FakeContext);
};

const entry = (over: Partial<QueueEntry> & { id: string }): QueueEntry => ({
  kind: "approval",
  sourceId: "00000000-0000-4000-8000-000000000000",
  title: over.id,
  from: { kind: "chat", threadId: null, agentId: null, label: "A chat" },
  asks: "Yes does it.",
  details: [],
  actions: ["approve", "deny"],
  link: "/",
  blocking: false,
  problem: null,
  since: "2026-11-20T10:00:00.000Z",
  expiresAt: null,
  state: "waiting",
  ...over,
});

describe("the queue's logic", () => {
  const queue = [
    entry({ id: "a", blocking: true }),
    entry({ id: "b", kind: "merge", actions: ["approve", "reject", "send_back"] }),
    entry({ id: "c", kind: "pr_tick", actions: ["done"], state: "in_progress" }),
    entry({ id: "d", kind: "pr_tick", actions: ["done"] }),
  ];

  it("filters by kind or by what holds a run, and leaves out the chips that keep nothing", () => {
    expect(queue.filter((e) => matches(e, null))).toHaveLength(4);
    expect(queue.filter((e) => matches(e, "blocking")).map((e) => e.id)).toEqual(["a"]);
    expect(queue.filter((e) => matches(e, "pull_requests")).map((e) => e.id)).toEqual(["c", "d"]);
    // The chips count what waits on the owner: "c" is under way, so it is not counted.
    expect(filterCounts(queue)).toEqual([
      { value: "blocking", label: "Holding a run", count: 1 },
      { value: "approvals", label: "Approvals", count: 1 },
      { value: "merges", label: "Merges", count: 1 },
      { value: "pull_requests", label: "Pull requests", count: 1 },
    ]);
    expect(filterCounts([queue[2]!])).toEqual([]);
  });

  it("splits what waits on the owner from what is under way or only opens", () => {
    const openOnly = entry({ id: "e", kind: "merge", actions: ["open"] });
    const onGithub = entry({ id: "f", kind: "github", actions: ["open"] });
    const { queue: waits, underWay } = splitQueue([...queue, openOnly, onGithub]);
    expect(waits.map((e) => e.id)).toEqual(["a", "b", "d", "f"]);
    expect(underWay.map((e) => e.id)).toEqual(["c", "e"]);
  });

  it("after a decision, goes to the next entry that waits, wrapping round, skipping what is under way", () => {
    expect(nextAfterDecision(queue, "b")?.id).toBe("d");
    expect(nextAfterDecision(queue, "d")?.id).toBe("a");
    expect(nextAfterDecision([queue[0]!], "a")).toBeUndefined();
    // Nothing else waits: an entry under way is never the next one.
    expect(nextAfterDecision([queue[0]!, queue[2]!], "a")).toBeUndefined();
  });

  it("skip moves on one, wrapping, and has nowhere to go with one entry", () => {
    expect(skipTarget(queue, 0)?.id).toBe("b");
    expect(skipTarget(queue, 3)?.id).toBe("a");
    expect(skipTarget([queue[0]!], 0)).toBeUndefined();
  });

  it("the visit's progress: decided out of decided plus waiting", () => {
    expect(progress(0, 0)).toEqual({ done: 0, total: 0, pct: 0, complete: false });
    expect(progress(0, 4)).toEqual({ done: 0, total: 4, pct: 0, complete: false });
    expect(progress(1, 2)).toEqual({ done: 1, total: 3, pct: 33, complete: false });
    expect(progress(3, 0)).toEqual({ done: 3, total: 3, pct: 100, complete: true });
  });
});

describe("the decision log", () => {
  // A Wednesday, mid-afternoon, local time.
  const now = new Date(2026, 10, 25, 15, 0);
  const at = (daysBack: number, hour = 12) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack, hour).getTime();
  const d = (daysBack: number, waited = 60_000): Decision => ({
    at: at(daysBack),
    kind: "approval",
    waited,
  });

  it("lays 16 weeks out Sunday to Saturday, ending today, with each day's count", () => {
    const days = buildMatrix([d(0), d(0), d(1), d(30)], now);
    expect(days).toHaveLength((MATRIX_WEEKS - 1) * 7 + now.getDay() + 1);
    expect(days[0]!.date.getDay()).toBe(0);
    const today = days.at(-1)!;
    expect(today.isToday).toBe(true);
    expect(today.key).toBe(dayKey(now));
    expect(today.count).toBe(2);
    expect(days.at(-2)!.count).toBe(1);
    expect(days.at(-31)!.count).toBe(1);
    expect(days.filter((x) => x.isToday)).toHaveLength(1);
  });

  it("shades by count", () => {
    expect([0, 1, 2, 3, 5, 6, 8, 9, 40].map(levelOf)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("counts a streak of days in a row; a day without a decision yet does not break it", () => {
    expect(streakOf([], now)).toBe(0);
    expect(streakOf([d(0), d(1), d(2), d(4)], now)).toBe(3);
    expect(streakOf([d(1), d(2)], now)).toBe(2);
    expect(streakOf([d(2), d(3)], now)).toBe(0);
  });

  it("counts today and the last 7 days, and the average wait", () => {
    expect(recentCounts([d(0), d(0), d(3), d(6), d(7)], now)).toEqual({ today: 2, week: 4 });
    expect(averageWait([])).toBeNull();
    expect(averageWait([d(0, 60_000), d(0, 180_000)])).toBe(120_000);
    expect([20_000, 11 * 60_000, 5 * 3_600_000, 3 * 86_400_000].map(formatWait)).toEqual([
      "<1m",
      "11m",
      "5h",
      "3d",
    ]);
  });

  it("counts the server's log and what this browser has not sent yet, each decision once", () => {
    const server = {
      id: "11111111-1111-4111-8111-111111111111",
      decidedAt: new Date(at(1)).toISOString(),
      kind: "merge" as const,
      entryId: null,
      action: null,
      waitedMs: 5,
      source: "import" as const,
    };
    const sent = { ...server, id: "22222222-2222-4222-8222-222222222222", decidedAt: new Date(at(0)).toISOString() };
    const pending = (id: string, daysBack: number) => ({
      source: "review" as const,
      id,
      decidedAt: at(daysBack),
      action: "approve" as const,
      waitedMs: 7,
      entry: entry({ id: "approval:x" }),
    });
    expect(
      merge([sent, server], [pending(sent.id, 0), pending("33333333-3333-4333-8333-333333333333", 2)]),
    ).toEqual([
      { at: at(2), kind: "approval", waited: 7 },
      { at: at(1), kind: "merge", waited: 5 },
      { at: at(0), kind: "merge", waited: 5 },
    ]);
  });
});

describe("the sounds", () => {
  it("are on until muted, and muting is remembered", () => {
    expect(soundOn()).toBe(true);
    setSoundOn(false);
    expect(soundOn()).toBe(false);
    expect(localStorage.getItem("polvo.review.sound")).toBe("off");
  });

  it("play nothing without WebAudio, and only after the page was touched", () => {
    expect(() => playTone("zero")).not.toThrow();
    fakeAudio();
    setSoundOn(false);
    primeSound();
    playTone("decided");
    expect(started).toEqual([]);
    setSoundOn(true);
    primeSound();
    playTone("zero");
    expect(started).toHaveLength(4);
  });
});

describe("the Review page", () => {
  const waitingList = () => screen.findByRole("list", { name: "Waiting for your decision" });
  /** The entries that wait on the owner (what is under way is listed apart). */
  const entries = () =>
    within(screen.getByRole("list", { name: "Waiting for your decision" })).queryAllByTestId(
      "review-entry",
    );
  const entryOf = (t: string) => entries().find((e) => e.textContent?.includes(t));

  it("shows the rhythm, and a decision moves this visit's progress and today's count", async () => {
    const u = user();
    renderApp("/review", polvera);
    await waitingList();
    const total = entries().length;
    const rhythm = screen.getByRole("region", { name: "Your review rhythm" });
    expect(await within(rhythm).findByText("No streak yet")).toBeInTheDocument();
    expect(within(rhythm).getByRole("img", { name: /^Last 16 weeks: 0 decisions/ })).toBeVisible();
    expect(within(rhythm).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    expect(within(rhythm).getByText(`0 of ${total} decided`)).toBeInTheDocument();

    await u.click(
      within(entryOf("Apply Reviewer's notes")!).getByRole("button", { name: "Allow" }),
    );
    await waitFor(() => expect(entryOf("Apply Reviewer's notes")).toBeUndefined());
    expect(within(rhythm).getByText(`1 of ${total} decided`)).toBeInTheDocument();
    expect(within(rhythm).getByText("1 day in a row")).toBeInTheDocument();
    // Today and this week.
    expect(within(rhythm).getAllByText("1 decided", { selector: "strong" })).toHaveLength(2);
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total - 1} wait on you`);
  });

  it("the chips narrow the queue to one kind, and pressed again show everything", async () => {
    const u = user();
    renderApp("/review", polvera);
    await waitingList();
    const all = entries().length;
    const filters = screen.getByRole("group", { name: "Show only" });
    await u.click(within(filters).getByRole("button", { name: /^Approvals/ }));
    await waitFor(() => expect(entries().every((e) => e.dataset.kind === "approval")).toBe(true));
    expect(entries().length).toBeLessThan(all);
    await u.click(within(filters).getByRole("button", { name: /^Approvals/ }));
    await waitFor(() => expect(entries()).toHaveLength(all));
  });

  it("one by one: S and Skip move on without deciding, wrapping round", async () => {
    const u = user();
    renderApp("/review", polvera);
    await waitingList();
    const total = entries().length;
    await u.click(screen.getByRole("radio", { name: "One by one" }));
    await waitFor(() => expect(entries()).toHaveLength(1));
    const where = () => screen.getByText(/^\d+ of \d+$/);
    expect(where()).toHaveTextContent(`1 of ${total}`);
    await u.keyboard("s");
    expect(where()).toHaveTextContent(`2 of ${total}`);
    await u.click(within(entries()[0]!).getByRole("button", { name: /^Skip/ }));
    expect(where()).toHaveTextContent(`3 of ${total}`);
    await u.click(screen.getByRole("button", { name: new RegExp(`^${total}: `) }));
    expect(where()).toHaveTextContent(`${total} of ${total}`);
    await u.keyboard("s");
    expect(where()).toHaveTextContent(`1 of ${total}`);
    // Nothing was decided: the queue is as long as before.
    expect(screen.getByTestId("review-count")).toHaveTextContent(`${total} wait on you`);
  });

  it("the sound switch keeps its name, says whether it is on, remembers, and follows other tabs", async () => {
    const u = user();
    renderApp("/review", polvera);
    const sound = await screen.findByRole("button", { name: "Sound" });
    expect(sound).toHaveAttribute("aria-pressed", "true");
    expect(sound).not.toHaveAttribute("aria-label");
    await u.click(sound);
    expect(sound).toHaveAttribute("aria-pressed", "false");
    expect(sound).toHaveTextContent("Sound");
    expect(localStorage.getItem("polvo.review.sound")).toBe("off");

    // Unmuted in another tab: this one follows.
    localStorage.setItem("polvo.review.sound", "on");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "polvo.review.sound", newValue: "on" }),
      );
    });
    expect(sound).toHaveAttribute("aria-pressed", "true");
    expect(soundOn()).toBe(true);
  });
});

/*
 * The page on a queue the test owns: `fetch` answers as the API does, from `state`, which a
 * decision (or the test, playing another tab) changes.
 */
describe("the Review page, entry by entry", () => {
  const SPACE_ID = "00000000-0000-4000-8000-00000000aaaa";
  const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const approval = (n: number, title: string) =>
    entry({ id: `approval:${sid(n)}`, sourceId: sid(n), title });
  const merge = (n: number, title: string, over: Partial<QueueEntry> = {}) =>
    entry({
      id: `merge:${sid(n)}`,
      sourceId: sid(n),
      kind: "merge",
      title,
      actions: ["approve", "reject", "send_back", "open"],
      ...over,
    });
  const underWay = (n: number, title: string) =>
    merge(n, title, { actions: [], state: "in_progress" });

  /** Mounts the page on `list`. An approval's answer is `status`, and takes it off the queue. */
  function mount(list: QueueEntry[], path = "/", status = "approved") {
    const state = { list };
    setActiveSpaceId(SPACE_ID);
    vi.stubEnv("VITE_MOCK", "0");
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit = {}) => {
        const { pathname } = new URL(url, "http://polvo.test");
        let body: unknown = { error: { code: "not_found", message: "Not here." } };
        let code = 404;
        const decided = /^\/api\/approvals\/([^/]+)\/decision$/.exec(pathname);
        if (pathname === "/api/review") {
          const count = splitQueue(state.list).queue.length;
          body = { entries: state.list, count, items: [], ready: [], open: count };
          code = 200;
        } else if (pathname === "/api/agents" || pathname === "/api/threads") {
          body = { items: [] };
          code = 200;
        } else if (pathname === "/api/review/decisions") {
          // An empty log: nothing decided before. What is decided here is counted from the outbox.
          const n = init.method === "POST" ? (JSON.parse(init.body as string) as { decisions: unknown[] }).decisions.length : 0;
          body = init.method === "POST" ? { created: n, kept: 0 } : { decisions: [] };
          code = 200;
        } else if (decided && init.method === "POST") {
          state.list = state.list.filter((e) => e.sourceId !== decided[1]);
          body = { id: decided[1], status };
          code = 200;
        }
        return Promise.resolve(new Response(JSON.stringify(body), { status: code }));
      }),
    );
    const router = createMemoryRouter(
      [
        { path: "/", element: <ReviewPage /> },
        { path: "/office", element: <p>the office</p> },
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
    return { router, queryClient, state };
  }

  const waiting = () =>
    within(screen.getByRole("list", { name: "Waiting for your decision" })).getAllByTestId(
      "review-entry",
    );
  const pager = () => screen.queryByText(/^\d+ of \d+$/);
  const focusOf = (e: QueueEntry) => `?focus=${encodeURIComponent(e.id)}`;

  it("deciding the last entry that waits, with one under way: the empty state, no pager, and the one under way listed", async () => {
    fakeAudio();
    const u = user();
    const last = approval(1, "Apply the notes");
    mount([last, underWay(2, "Merge the glossary")], `/${focusOf(last)}`);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    // Only what waits is walked: one pip, "1 of 1", and no chip for the merge under way.
    expect(pager()).toHaveTextContent("1 of 1");
    expect(screen.getByTestId("review-count")).toHaveTextContent("1 waits on you");
    expect(screen.queryByRole("group", { name: "Show only" })).toHaveTextContent("Approvals");
    expect(screen.queryByRole("button", { name: /^Merges/ })).toBeNull();
    const below = screen.getByRole("region", { name: "Under way" });
    expect(within(below).getByTestId("review-entry")).toHaveTextContent("Merge the glossary");
    expect(started).toEqual([]);

    await u.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByText("Nothing waits on you")).toBeInTheDocument();
    expect(pager()).toBeNull();
    expect(screen.queryByRole("region", { name: "One by one" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Waiting for your decision" })).toBeNull();
    expect(screen.getByTestId("review-count")).toHaveTextContent("All clear");
    expect(screen.getByTestId("review-underway-count")).toHaveTextContent(
      "1 under way, listed below.",
    );
    const still = within(screen.getByRole("region", { name: "Under way" })).getAllByTestId(
      "review-entry",
    );
    expect(still).toHaveLength(1);
    expect(still[0]).toHaveTextContent("Merge the glossary");
    expect(within(still[0]!).queryByRole("button")).toBeNull();
    expect(screen.getByText("1 of 1 decided")).toBeInTheDocument();
    // The chime, once: its four notes, and no other sound.
    expect(started).toHaveLength(4);
    // Home is the office, not the chats.
    expect(screen.getByRole("link", { name: "Back to Home" })).toHaveAttribute("href", "/office");
  });

  it("an open pull request is under way, waiting for its merge, with Done still there (#499)", async () => {
    const pr = entry({
      id: `pr_tick:${sid(3)}`,
      sourceId: sid(3),
      kind: "pr_tick",
      title: "Pull request for Task 8",
      actions: ["done", "open"],
      state: "in_progress",
    });
    mount([approval(1, "Apply the notes"), pr]);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    expect(screen.getByTestId("review-count")).toHaveTextContent("1 waits on you");
    const below = within(screen.getByRole("region", { name: "Under way" })).getByTestId(
      "review-entry",
    );
    expect(below).toHaveTextContent("Pull request for Task 8");
    expect(below).toHaveTextContent("Open pull request");
    expect(below).toHaveTextContent("Waiting for a merge");
    expect(below).not.toHaveTextContent("Needs you");
    expect(within(below).getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("says how many pull requests wait on today's review limit, and nothing when none do (#451)", async () => {
    const capped = (n: number, title: string) =>
      entry({
        id: `github:${sid(n)}`,
        sourceId: sid(n),
        kind: "github",
        title: `In the loop: ${title}`,
        actions: ["open"],
        state: "in_progress",
        dailyCap: { until: "2026-11-11T03:00:00.000Z" },
      });
    mount([
      approval(1, "Apply the notes"),
      capped(2, "Bump the engine"),
      capped(3, "Fix the build"),
    ]);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    expect(screen.getByTestId("review-daily-cap")).toHaveTextContent(
      "2 pull requests wait on today's review limit for their repo. Polvo reviews them after midnight; to review more a day, raise Reviews a day in Settings › GitHub.",
    );
    // They are under way, not waiting on the owner.
    expect(screen.getByTestId("review-count")).toHaveTextContent("1 waits on you");
    cleanup();
    mount([capped(2, "Bump the engine")]);
    expect(await screen.findByTestId("review-daily-cap")).toHaveTextContent(
      "1 pull request waits on today's review limit for its repo. Polvo reviews it after midnight;",
    );
    cleanup();
    mount([approval(1, "Apply the notes"), underWay(2, "Merge the glossary")]);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    expect(screen.queryByTestId("review-daily-cap")).toBeNull();
  });

  it("the list puts what is under way after the queue, under its own heading", async () => {
    mount([underWay(2, "Merge the glossary"), approval(1, "Apply the notes")]);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    expect(waiting()[0]).toHaveTextContent("Apply the notes");
    expect(screen.getAllByTestId("review-entry").map((e) => e.textContent)).toEqual([
      expect.stringContaining("Apply the notes"),
      expect.stringContaining("Merge the glossary"),
    ]);
    expect(screen.getByRole("heading", { name: "Under way" })).toBeInTheDocument();
    expect(screen.getByTestId("review-count")).toHaveTextContent("1 waits on you");
  });

  it("nothing waits on a first read with one under way: no chime, and it says so", async () => {
    fakeAudio();
    mount([underWay(2, "Merge the glossary")]);
    expect(await screen.findByText("Nothing waits on you")).toBeInTheDocument();
    expect(screen.getByTestId("review-underway-count")).toHaveTextContent("1 under way");
    expect(screen.queryByRole("link", { name: "Back to Home" })).toBeNull();
    expect(started).toEqual([]);
  });

  it("one by one: an entry decided elsewhere while on screen gives way to the one after it, uncounted", async () => {
    const a = approval(1, "First");
    const b = approval(2, "Second");
    const c = approval(3, "Third");
    const { router, queryClient, state } = mount([a, b, c], `/${focusOf(b)}`);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    expect(waiting()[0]).toHaveTextContent("Second");
    expect(pager()).toHaveTextContent("2 of 3");

    // Another tab (or the clock) answered it: the next read no longer has it.
    state.list = [a, c];
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(waiting()[0]).toHaveTextContent("Third"));
    expect(pager()).toHaveTextContent("2 of 2");
    expect(router.state.location.search).toBe(focusOf(c));
    // Not decided on this page: nothing is counted.
    expect(screen.getByText("0 of 2 decided")).toBeInTheDocument();
    expect(screen.getByText("No streak yet")).toBeInTheDocument();
  });

  it("one by one under a filter: once the last match is decided, Show all goes on with the rest", async () => {
    const u = user();
    const only = approval(1, "Apply the notes");
    const other = merge(2, "Merge the glossary");
    const { router } = mount([other, only], `/${focusOf(other)}`);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    await u.click(screen.getByRole("button", { name: /^Approvals/ }));
    await waitFor(() => expect(waiting()[0]).toHaveTextContent("Apply the notes"));
    expect(pager()).toHaveTextContent("1 of 1");

    await u.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByText(/Nothing of this kind waits\./)).toBeInTheDocument();
    expect(pager()).toBeNull();
    await u.click(screen.getByRole("button", { name: "Show all 1" }));
    await waitFor(() => expect(waiting()[0]).toHaveTextContent("Merge the glossary"));
    expect(pager()).toHaveTextContent("1 of 1");
    expect(router.state.location.search).toBe(focusOf(other));
  });

  // The words are the engine's (`packages/engine/src/queue/github.ts`); the page shows them whole.
  it("a GitHub ready entry's checks: none ran, CI passed, and checks that could not be read", async () => {
    const READ_REFUSED =
      "GitHub CI passed. Could not read the check runs: the GitHub token has no access to them. Fine-grained tokens cannot be given access to check runs; a classic token needs the repo scope. Checks from apps other than GitHub Actions are not seen.";
    const ready = (n: number, title: string, checks: string) =>
      entry({
        id: `github:${sid(n)}`,
        sourceId: sid(n),
        kind: "github",
        title: `Ready to merge: ${title}`,
        asks: "Reviewed, nothing left to fix and no question open. Merge it on GitHub: Polvo never merges.",
        details: [{ label: "Checks", value: checks }],
        actions: ["open"],
        url: `https://github.com/acme/app/pull/${n}`,
      });
    mount([
      ready(1, "None", "None ran on this pull request"),
      ready(2, "Passed", "pnpm test passed. GitHub CI passed."),
      ready(3, "Unread", READ_REFUSED),
    ]);
    await waitFor(() => expect(waiting()).toHaveLength(3));
    const checksOf = (title: string) => {
      const e = waiting().find((x) => x.textContent?.includes(`Ready to merge: ${title}`))!;
      const term = within(e).getByText("Checks");
      return term.nextElementSibling?.textContent;
    };
    expect(checksOf("None")).toBe("None ran on this pull request");
    expect(checksOf("Passed")).toBe("pnpm test passed. GitHub CI passed.");
    expect(checksOf("Unread")).toBe(READ_REFUSED);
  });

  // #386: a sentence in the pill took the row's width and squeezed the title into one word.
  it("a long problem under a long title: a short pill beside the title, the sentence in the body", async () => {
    const PROBLEM =
      "This pull request used its 3 fix rounds with 1 finding left, and the last try could not push its fix because the branch moved under it.";
    const TITLE =
      "Answered, not started: feat: agents work without asking by default on every creation path";
    const answered = entry({
      id: `github:${sid(1)}`,
      sourceId: sid(1),
      kind: "github",
      title: TITLE,
      asks: "Your answers wait for a fix that will not start: the fix rounds of this pull request are used.",
      details: [{ label: "Answers", value: "1" }],
      actions: ["dismiss", "open"],
      problem: PROBLEM,
      url: "https://github.com/acme/app/pull/1",
    });
    const check = (e: HTMLElement) => {
      const head = e.querySelector(".review-item__head")!;
      const body = e.querySelector(".review-item__body")!;
      expect(within(e).getByRole("heading", { level: 2 })).toHaveTextContent(TITLE);
      expect(head).toHaveTextContent("Stuck");
      expect(head).not.toHaveTextContent(PROBLEM);
      // The sentence, whole, on its own line above what the entry asks.
      const line = within(body as HTMLElement)
        .getByText(PROBLEM)
        .closest("p");
      expect(line).toHaveClass("review-item__problem");
      expect(body.firstElementChild).toBe(line);
      expect(e.className).toContain("review-item--problem");
    };
    mount([answered, approval(2, "Apply the notes")]);
    await waitFor(() => expect(waiting()).toHaveLength(2));
    check(waiting().find((x) => x.textContent?.includes(TITLE))!);
    // The other entry, with no problem, has no problem line.
    const other = waiting().find((x) => x.textContent?.includes("Apply the notes"))!;
    expect(other.querySelector(".review-item__problem")).toBeNull();

    // One by one draws the same entry in the consent card.
    cleanup();
    mount([answered], `/${focusOf(answered)}`);
    await waitFor(() => expect(waiting()).toHaveLength(1));
    expect(waiting()[0]!.querySelector(".review-item__card")).not.toBeNull();
    check(waiting()[0]!);
  });

  it("an answer that came too late is not a decision: no count, no streak, no sound", async () => {
    fakeAudio();
    const u = user();
    mount([approval(1, "Apply the notes"), approval(2, "Send the letter")], "/", "expired");
    await waitFor(() => expect(waiting()).toHaveLength(2));
    await u.click(within(waiting()[0]!).getByRole("button", { name: "Allow" }));
    expect(await screen.findByText(/^Too late/)).toBeInTheDocument();
    await waitFor(() => expect(waiting()).toHaveLength(1));
    expect(screen.getByText("0 of 1 decided")).toBeInTheDocument();
    expect(screen.getByText("No streak yet")).toBeInTheDocument();
    expect(started).toEqual([]);
  });
});

describe("the rhythm", () => {
  const caption = () => screen.getByTestId("review-matrix-caption");
  const strong = (text: string) => screen.queryAllByText(text, { selector: "strong" });

  it("moves today on at midnight, and the arrow keys read each day out", () => {
    vi.useFakeTimers();
    // A Wednesday, half a minute before midnight, local time.
    vi.setSystemTime(new Date(2026, 10, 25, 23, 59, 30));
    const log: Decision[] = [{ at: Date.now() - 60_000, kind: "approval", waited: 60_000 }];
    render(<Rhythm log={log} count={0} decidedThisVisit={0} pulse={0} />);
    const grid = screen.getByRole("img", { name: /^Last 16 weeks: 1 decision on 1 day\./ });
    // Today and this week.
    expect(strong("1 decided")).toHaveLength(2);
    expect(grid.children).toHaveLength((MATRIX_WEEKS - 1) * 7 + 4);
    expect(grid.lastElementChild).toHaveAttribute("data-level", "1");

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    // Thursday now: the decision was yesterday.
    expect(strong("0 decided")).toHaveLength(1);
    expect(strong("1 decided")).toHaveLength(1);
    expect(grid.children).toHaveLength((MATRIX_WEEKS - 1) * 7 + 5);
    expect(grid.lastElementChild).toHaveAttribute("data-level", "0");
    expect(grid.lastElementChild).toHaveClass("review-matrix__cell--today");
    expect(grid.children[grid.children.length - 2]).toHaveAttribute("data-level", "1");
    expect(screen.getByText("1 day in a row")).toBeInTheDocument();

    // One tab stop; the focus starts on today, the arrow keys move the caption.
    expect(grid).toHaveAttribute("tabindex", "0");
    expect(caption()).toHaveTextContent("16 weeks of your decisions");
    fireEvent.focus(grid);
    expect(caption()).toHaveTextContent(/\(today\) · 0 decided$/);
    fireEvent.keyDown(grid, { key: "ArrowUp" });
    expect(caption()).toHaveTextContent(/· 1 decided$/);
    expect(caption()).not.toHaveTextContent("(today)");
    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    expect(caption()).toHaveTextContent(/· 0 decided$/);
    fireEvent.keyDown(grid, { key: "End" });
    expect(caption()).toHaveTextContent(/\(today\) · 0 decided$/);
    fireEvent.blur(grid);
    expect(caption()).toHaveTextContent("16 weeks of your decisions");
  });

  it("a tap on a square keeps its day in the caption once the finger lifts", () => {
    render(<Rhythm log={[]} count={0} decidedThisVisit={0} pulse={0} />);
    const grid = screen.getByRole("img", { name: /^Last 16 weeks/ });
    const today = grid.lastElementChild!;
    fireEvent.pointerDown(today, { pointerType: "touch" });
    fireEvent.pointerOut(grid, { pointerType: "touch" });
    expect(caption()).toHaveTextContent(/\(today\) · 0 decided$/);
  });
});

/** The queue card of the proposal with this title (the mock space has more than one). */
async function entryFor(title: RegExp) {
  return waitFor(() => {
    const found = screen
      .getAllByTestId("review-entry")
      .find((e) => within(e).queryByText(title) !== null);
    expect(found).toBeDefined();
    return found!;
  });
}

describe("a change proposal", () => {
  it.each(["Approve", "Reject", "Request changes…"])("is decided with %s", async (action) => {
    const u = user();
    renderApp("/review", { spaceId: SPACE.mavu });
    await u.click(await screen.findByRole("button", { name: /^Changes/ }));
    const entry = await entryFor(/^Ask for a test result with each review$/);
    expect(
      await within(entry).findByText(/Say which tests you ran and what they showed/),
    ).toBeVisible();
    await u.click(await within(entry).findByRole("button", { name: action }));
    if (action === "Request changes…") {
      const dialog = await screen.findByRole("dialog");
      const send = within(dialog).getByRole("button", { name: "Send note" });
      expect(send).toBeDisabled();
      await u.type(within(dialog).getByRole("textbox"), "Give an example.");
      await u.click(send);
    }
    await waitFor(() => expect(entry).not.toBeInTheDocument());
  });

  it("says why a decision was refused, even from the note dialog", async () => {
    const u = user();
    const { server } = renderApp("/review", { spaceId: SPACE.mavu });
    const rows = server.db.table<{ id: string; state: string; kind: string }>("change_proposals");
    await u.click(await screen.findByRole("button", { name: /^Changes/ }));
    const entry = await entryFor(/^Ask for a test result with each review$/);
    await u.click(await within(entry).findByRole("button", { name: "Request changes…" }));
    const dialog = await screen.findByRole("dialog");
    // Decided elsewhere while the dialog was open.
    const open = rows.all().find((r) => r.state === "open" && r.kind === "agent_prompt")!;
    rows.update(open.id, { state: "rejected" });
    await u.type(within(dialog).getByRole("textbox"), "Give an example.");
    await u.click(within(dialog).getByRole("button", { name: "Send note" }));
    expect(
      await screen.findByText(
        "Someone already decided this one. The list now shows where it stands.",
      ),
    ).toBeVisible();
  });

  it("closes the note dialog with Cancel, and keeps the proposal open", async () => {
    const u = user();
    const { server } = renderApp("/review", { spaceId: SPACE.mavu });
    const rows = server.db.table<{ id: string; state: string; kind: string }>("change_proposals");
    const open = rows.all().find((r) => r.state === "open" && r.kind === "agent_prompt")!;
    await u.click(await screen.findByRole("button", { name: /^Changes/ }));
    const entry = await entryFor(/^Ask for a test result with each review$/);
    await u.click(await within(entry).findByRole("button", { name: "Request changes…" }));
    const dialog = await screen.findByRole("dialog");
    await u.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(rows.get(open.id)?.state).toBe("open");
    expect(entry).toBeInTheDocument();
  });
});
