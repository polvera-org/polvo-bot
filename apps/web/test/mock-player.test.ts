import type { RunEvent } from "@polvo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RunPlayer, type Step } from "../src/mock/player";
import { MockDb } from "../src/mock/store";
import { T, type RunRow, type SessionRow } from "../src/mock/types";

const SPACE = "space-1";
const RUN = "run-1";
const SESSION = "session-1";
const NOW = "2026-01-01T00:00:00.000Z";

function setup() {
  const db = new MockDb({
    storage: null,
    seed: () => ({
      [T.runs]: [
        {
          id: RUN,
          spaceId: SPACE,
          sessionId: SESSION,
          agentId: "agent-1",
          status: "queued",
          error: null,
          lastSeq: 0,
          costUsd: null,
          startedAt: null,
          finishedAt: null,
          createdAt: NOW,
        } satisfies RunRow,
      ],
      [T.sessions]: [
        { id: SESSION, spaceId: SPACE, status: "idle", changes: "none" } as SessionRow,
      ],
    }),
  });
  const player = new RunPlayer(db, { pace: 0, now: () => NOW });
  return { db, player };
}

const step = (body: Step["body"], extra: Partial<Step> = {}): Step => ({
  delay: 10,
  body,
  ...extra,
});

const answer = (text: string): Step[] => [
  step({ type: "text.delta", messageId: "m", text }),
  step({ type: "text.done", messageId: "m" }),
];

describe("run player", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("plays a script in order, numbering seqs and tracking status", () => {
    const { db, player } = setup();
    const seen: RunEvent[] = [];
    player.subscribe(RUN, (e) => seen.push(e));
    player.start(SPACE, RUN, [
      step({ type: "run.status", status: "running" }),
      ...answer("hi"),
      step({ type: "usage", costUsd: 0.01 } as Step["body"]),
      step({ type: "run.status", status: "succeeded" }),
    ]);
    vi.runAllTimers();

    expect(seen.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(seen.map((e) => e.type)).toEqual([
      "run.status",
      "text.delta",
      "text.done",
      "usage",
      "run.status",
    ]);
    const run = db.table<RunRow>(T.runs).get(RUN)!;
    expect(run).toMatchObject({ status: "succeeded", lastSeq: 5, startedAt: NOW, finishedAt: NOW });
    expect(db.table<SessionRow>(T.sessions).get(SESSION)?.status).toBe("idle");
    expect(db.table(T.playback).all()).toHaveLength(0);
    expect(player.eventsAfter(RUN, 3).map((e) => e.seq)).toEqual([4, 5]);
  });

  it("pauses on an approval and continues down the chosen branch", () => {
    const { db, player } = setup();
    player.start(SPACE, RUN, [
      step({ type: "run.status", status: "running" }),
      step(
        { type: "approval.requested", approvalId: "ap1", action: "shell", summary: "rm -rf build" },
        {
          branch: {
            approve: answer("done"),
            deny: answer("skipped"),
          },
        },
      ),
      step({ type: "run.status", status: "succeeded" }),
    ]);
    vi.runAllTimers();
    expect(db.table<RunRow>(T.runs).get(RUN)?.status).toBe("awaiting_approval");
    expect(db.table<SessionRow>(T.sessions).get(SESSION)?.status).toBe("awaiting_approval");
    expect(player.isAwaiting(RUN, "ap1")).toBe(true);
    expect(player.decide(RUN, "wrong", "approve")).toBe(false);

    expect(player.decide(RUN, "ap1", "deny")).toBe(true);
    vi.runAllTimers();
    const events = player.eventsAfter(RUN, 0);
    expect(events.find((e) => e.type === "approval.resolved")).toMatchObject({ decision: "deny" });
    expect(events.find((e) => e.type === "text.delta")).toMatchObject({ text: "skipped" });
    expect(events.at(-1)).toMatchObject({ type: "run.status", status: "succeeded" });
  });

  it("cancel expires a pending approval and ends the run", () => {
    const { db, player } = setup();
    player.start(SPACE, RUN, [
      step(
        { type: "approval.requested", approvalId: "ap1", action: "shell", summary: "x" },
        { branch: { approve: [], deny: [] } },
      ),
    ]);
    vi.runAllTimers();
    expect(player.cancel(RUN)).toBe(true);
    const events = player.eventsAfter(RUN, 0);
    expect(events.find((e) => e.type === "approval.resolved")).toMatchObject({
      decision: "expired",
    });
    expect(db.table<RunRow>(T.runs).get(RUN)?.status).toBe("canceled");
    expect(player.cancel(RUN)).toBe(false);
  });

  it("resumes stored playback after a restart", () => {
    const { db, player } = setup();
    player.start(SPACE, RUN, [...answer("a"), step({ type: "run.status", status: "succeeded" })]);
    player.stopAll(); // the page reloads before anything plays
    const next = new RunPlayer(db, { pace: 0, now: () => NOW });
    next.resumeAll();
    vi.runAllTimers();
    expect(db.table<RunRow>(T.runs).get(RUN)?.status).toBe("succeeded");
  });
});
