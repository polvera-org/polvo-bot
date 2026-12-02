import type { ApprovalDto, RunEvent } from "@polvo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APPROVALS, RunPlayer, type Step } from "../src/mock/player";
import { buildScript } from "../src/mock/scripts";
import { MockDb } from "../src/mock/store";
import { T, type RunRow, type SessionRow } from "../src/mock/types";

const SPACE = "space-1";
const RUN = "run-1";
const SESSION = "session-1";
const START = Date.parse("2026-01-01T00:00:00.000Z");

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
          endReason: null,
          error: null,
          lastSeq: 0,
          costUsd: null,
          memory: null,
          startedAt: null,
          finishedAt: null,
          createdAt: new Date(START).toISOString(),
        } satisfies RunRow,
      ],
      [T.sessions]: [
        { id: SESSION, spaceId: SPACE, status: "idle", changes: "none", threadId: null } as SessionRow,
      ],
    }),
  });
  // The player's clock is the (fake) system clock, so approvals expire when timers say so.
  const player = new RunPlayer(db, { pace: 0, now: () => new Date().toISOString() });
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

const ask = (branch: NonNullable<Step["branch"]>, expiresInMs?: number): Step =>
  step(
    {
      type: "approval.requested",
      approvalId: "ap1",
      action: "Run a command",
      summary: "Delete the build folder",
      details: [{ label: "Command", value: "rm -rf build" }],
      expiresAt: "",
    },
    { branch, ...(expiresInMs === undefined ? {} : { expiresInMs }) },
  );

/** Let the script's own timers run without also running the approval's expiry clock. */
const play = () => vi.advanceTimersByTime(1000);

describe("run player", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => void vi.useRealTimers());

  it("plays a script in order, numbering and stamping events and tracking status", () => {
    const { db, player } = setup();
    const seen: RunEvent[] = [];
    player.subscribe(RUN, (e) => seen.push(e));
    player.start(SPACE, RUN, [
      step({ type: "run.status", status: "running" }),
      ...answer("hi"),
      step({ type: "usage", turns: 1, costMicrousd: 12_000, estimated: false }),
      step({ type: "run.status", status: "succeeded" }),
    ]);
    play();

    expect(seen.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(seen.map((e) => e.type)).toEqual([
      "run.status",
      "text.delta",
      "text.done",
      "usage",
      "run.status",
    ]);
    expect(seen.every((e) => !Number.isNaN(Date.parse(e.at)))).toBe(true);
    const run = db.table<RunRow>(T.runs).get(RUN)!;
    expect(run).toMatchObject({ status: "succeeded", lastSeq: 5, endReason: null, costUsd: 0.012 });
    expect(run.startedAt).not.toBeNull();
    expect(run.finishedAt).not.toBeNull();
    expect(db.table<SessionRow>(T.sessions).get(SESSION)?.status).toBe("idle");
    expect(db.table(T.playback).all()).toHaveLength(0);
    expect(player.eventsAfter(RUN, 3).map((e) => e.seq)).toEqual([4, 5]);
  });

  it("tells the chat domain when a run is over", () => {
    const { player } = setup();
    const ended: string[] = [];
    player.onTerminal = (run) => ended.push(`${run.id}:${run.status}`);
    player.start(SPACE, RUN, [step({ type: "run.status", status: "succeeded" })]);
    play();
    expect(ended).toEqual([`${RUN}:succeeded`]);
  });

  it("pauses on an approval, which is a row of its own, and continues down the chosen branch", () => {
    const { db, player } = setup();
    player.start(SPACE, RUN, [
      step({ type: "run.status", status: "running" }),
      ask({ approve: answer("done"), deny: answer("skipped") }),
      step({ type: "run.status", status: "succeeded" }),
    ]);
    play();
    // The run keeps its state; waiting is the session's and the approval's business.
    expect(db.table<RunRow>(T.runs).get(RUN)?.status).toBe("running");
    expect(db.table<SessionRow>(T.sessions).get(SESSION)?.status).toBe("awaiting_approval");
    const row = db.table<ApprovalDto & { spaceId: string }>(APPROVALS).get("ap1");
    expect(row).toMatchObject({ kind: "tool", status: "pending", runId: RUN, sessionId: SESSION });
    expect(Date.parse(row!.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(player.isAwaiting(RUN, "ap1")).toBe(true);
    expect(player.decide(RUN, "wrong", "approve")).toBe(false);

    expect(player.decide(RUN, "ap1", "deny")).toBe(true);
    play();
    const events = player.eventsAfter(RUN, 0);
    expect(events.find((e) => e.type === "approval.resolved")).toMatchObject({ status: "denied" });
    expect(events.find((e) => e.type === "text.delta")).toMatchObject({ text: "skipped" });
    expect(events.at(-1)).toMatchObject({ type: "run.status", status: "succeeded" });
    expect(db.table<ApprovalDto & { spaceId: string }>(APPROVALS).get("ap1")).toMatchObject({
      status: "denied",
    });
    // The first answer wins.
    expect(player.decide(RUN, "ap1", "approve")).toBe(false);
  });

  it("an approval nobody answers expires, and the run carries on as if denied", () => {
    const { db, player } = setup();
    player.start(SPACE, RUN, [
      ask({ approve: answer("done"), deny: answer("skipped") }, 30_000),
      step({ type: "run.status", status: "succeeded" }),
    ]);
    play();
    expect(player.isAwaiting(RUN, "ap1")).toBe(true);
    vi.advanceTimersByTime(31_000);
    const events = player.eventsAfter(RUN, 0);
    expect(events.find((e) => e.type === "approval.resolved")).toMatchObject({ status: "expired" });
    expect(events.find((e) => e.type === "text.delta")).toMatchObject({ text: "skipped" });
    expect(db.table<RunRow>(T.runs).get(RUN)?.status).toBe("succeeded");
    expect(db.table<ApprovalDto & { spaceId: string }>(APPROVALS).get("ap1")?.status).toBe(
      "expired",
    );
  });

  it("stopping closes what is open, cancels a pending approval, reports and ends the run", () => {
    const { db, player } = setup();
    player.start(SPACE, RUN, [
      step({ type: "run.status", status: "running" }),
      step({
        type: "tool.started",
        toolCallId: "t1",
        name: "bash",
        origin: "harness",
        summary: "Running the tests",
      }),
      ask({ approve: [], deny: [] }),
    ]);
    play();
    expect(player.cancel(RUN)).toBe(true);
    const events = player.eventsAfter(RUN, 0);
    expect(events.find((e) => e.type === "approval.resolved")).toMatchObject({
      status: "cancelled",
    });
    expect(events.find((e) => e.type === "tool.finished")).toMatchObject({
      toolCallId: "t1",
      ok: false,
    });
    expect(events.find((e) => e.type === "report")).toMatchObject({
      report: { state: "cancelled", endReason: "user" },
    });
    expect(events.at(-1)).toMatchObject({
      type: "run.status",
      status: "cancelled",
      endReason: "user",
    });
    expect(db.table<RunRow>(T.runs).get(RUN)).toMatchObject({
      status: "cancelled",
      endReason: "user",
    });
    expect(player.cancel(RUN)).toBe(false);
  });

  it("plays the tool rows script: a late command, a diff, an output, an allowed call named by id", () => {
    const { player } = setup();
    let n = 0;
    const { steps } = buildScript({
      kind: "tools",
      prompt: "Show me the tools",
      seed: RUN,
      id: () => `id-${++n}`,
      agentName: "Scout",
    });
    player.start(SPACE, RUN, steps);
    play();
    const events = player.eventsAfter(RUN, 0);
    const at = (pred: (e: RunEvent) => boolean) => events.findIndex(pred);

    const late = events.find((e) => e.type === "tool.started" && e.kind === "terminal" && e.input === undefined);
    expect(late).toBeDefined();
    const id = late?.type === "tool.started" ? late.toolCallId : "";
    const update = at((e) => e.type === "tool.updated" && e.toolCallId === id);
    const finish = at((e) => e.type === "tool.finished" && e.toolCallId === id);
    expect(events[update]).toMatchObject({ input: { command: expect.any(String) } });
    expect(at((e) => e.type === "tool.started" && e.toolCallId === id)).toBeLessThan(update);
    expect(update).toBeLessThan(finish);
    expect(events[finish]).toMatchObject({ output: { text: expect.any(String), exitCode: 0 } });
    expect(events.find((e) => e.type === "notice" && e.code === "auto_approved")).toMatchObject({
      toolCallId: id,
    });
    expect(events.some((e) => e.type === "tool.finished" && !e.ok && e.output?.exitCode !== 0)).toBe(true);
    const edit = events.find((e) => e.type === "tool.started" && e.kind === "edit" && e.diff);
    expect(edit?.type === "tool.started" ? edit.diff : []).toEqual(
      expect.arrayContaining([expect.objectContaining({ oldText: expect.any(String), newText: expect.any(String) })]),
    );
    expect(events.at(-1)).toMatchObject({ type: "run.status", status: "succeeded" });
  });

  it("resumes stored playback after a restart", () => {
    const { db, player } = setup();
    player.start(SPACE, RUN, [...answer("a"), step({ type: "run.status", status: "succeeded" })]);
    player.stopAll(); // the page reloads before anything plays
    const next = new RunPlayer(db, { pace: 0, now: () => new Date().toISOString() });
    next.resumeAll();
    play();
    expect(db.table<RunRow>(T.runs).get(RUN)?.status).toBe("succeeded");
  });
});
