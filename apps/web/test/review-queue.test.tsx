import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { QueueEntry } from "../src/api";
import { SPACE } from "../src/mock/fixtures/ids";
import {
  averageWait,
  buildMatrix,
  dayKey,
  formatWait,
  levelOf,
  MATRIX_WEEKS,
  recentCounts,
  recordDecision,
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
} from "../src/routes/review/queue";
import { playTone, primeSound, setSoundOn, soundOn } from "../src/routes/review/sound";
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
});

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
    entry({ id: "c", kind: "proposal", actions: [], state: "in_progress" }),
    entry({ id: "d", kind: "child_pr", actions: ["merge", "close"] }),
  ];

  it("filters by kind or by what holds a run, and leaves out the chips that keep nothing", () => {
    expect(queue.filter((e) => matches(e, null))).toHaveLength(4);
    expect(queue.filter((e) => matches(e, "blocking")).map((e) => e.id)).toEqual(["a"]);
    expect(queue.filter((e) => matches(e, "pull_requests")).map((e) => e.id)).toEqual(["c", "d"]);
    expect(filterCounts(queue)).toEqual([
      { value: "blocking", label: "Holding a run", count: 1 },
      { value: "approvals", label: "Approvals", count: 1 },
      { value: "merges", label: "Merges", count: 1 },
      { value: "pull_requests", label: "Pull requests", count: 2 },
    ]);
  });

  it("after a decision, goes to the next entry that waits, wrapping round, skipping what is under way", () => {
    expect(nextAfterDecision(queue, "b")?.id).toBe("d");
    expect(nextAfterDecision(queue, "d")?.id).toBe("a");
    expect(nextAfterDecision([queue[0]!], "a")).toBeUndefined();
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

  it("keeps the log per space in this browser, and in memory when storage fails", () => {
    recordDecision("space-1", { at: Date.now(), kind: "merge", waited: 5 });
    const saved = JSON.parse(localStorage.getItem("polvo.review.decided.v1:space-1")!) as unknown[];
    expect(saved).toHaveLength(1);
    expect(localStorage.getItem("polvo.review.decided.v1:space-2")).toBeNull();

    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(() =>
      recordDecision("space-1", { at: Date.now(), kind: "merge", waited: 5 }),
    ).not.toThrow();
    set.mockRestore();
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
    vi.stubGlobal("AudioContext", FakeContext);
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
  const entries = () => screen.getAllByTestId("review-entry");
  const entryOf = (t: string) => entries().find((e) => e.textContent?.includes(t));

  it("shows the rhythm, and a decision moves this visit's progress and today's count", async () => {
    const u = user();
    renderApp("/review", polvera);
    const list = await screen.findAllByTestId("review-entry");
    const total = list.length;
    const rhythm = screen.getByRole("region", { name: "Your review rhythm" });
    expect(within(rhythm).getByText("No streak yet")).toBeInTheDocument();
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
    const all = (await screen.findAllByTestId("review-entry")).length;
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
    const total = (await screen.findAllByTestId("review-entry")).length;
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

  it("the sound switch says whether it is on, and remembers", async () => {
    const u = user();
    renderApp("/review", polvera);
    const sound = await screen.findByRole("button", { name: "Sound" });
    expect(sound).toHaveAttribute("aria-pressed", "true");
    await u.click(sound);
    expect(sound).toHaveAttribute("aria-pressed", "false");
    expect(sound).toHaveTextContent("Muted");
    expect(localStorage.getItem("polvo.review.sound")).toBe("off");
  });
});
