import type { RunEvent } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { applyRunEvent, newRunView } from "../src/routes/chat/run";
import { faceOf } from "../src/routes/chat/ThreadScreen";

/** The face in a thread's header follows the run being watched, not the last read of the thread. */

const ev = (seq: number, body: Record<string, unknown>) =>
  ({ runId: "r", seq, at: "2026-01-01T10:00:00.000Z", ...body }) as RunEvent;
const run = (...events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));
const rest = { cheering: false, paused: false };

describe("the face in the header", () => {
  it("notices your message before the work starts", () => {
    expect(faceOf({ thread: "idle", live: run(), ...rest })).toEqual({
      state: "idle",
      mood: "surprised",
    });
  });

  it("gets busy, then raises an arm when it needs your OK, whatever the thread last said", () => {
    const working = run(ev(1, { type: "run.status", status: "running" }));
    expect(faceOf({ thread: "idle", live: working, ...rest })).toEqual({ state: "working" });
    const asking = applyRunEvent(
      working,
      ev(2, {
        type: "approval.requested",
        approvalId: "a",
        action: "Install",
        summary: "Install the dependencies",
        expiresAt: "2026-01-01T11:00:00.000Z",
      }),
    );
    expect(faceOf({ thread: "working", live: asking, ...rest })).toEqual({ state: "waiting" });
  });

  it("looks pleased for a moment after finishing, and only when nothing is wrong", () => {
    const done = run(
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "run.status", status: "succeeded" }),
    );
    expect(faceOf({ thread: "idle", live: done, cheering: true, paused: false })).toEqual({
      state: "idle",
      mood: "happy",
    });
    expect(faceOf({ thread: "error", live: done, cheering: true, paused: false })).toEqual({
      state: "error",
    });
    expect(faceOf({ thread: "idle", live: null, ...rest })).toEqual({ state: "idle" });
  });

  it("rests while paused, and says so with the thread's own state otherwise", () => {
    expect(faceOf({ thread: "idle", live: null, cheering: false, paused: true })).toEqual({
      state: "idle",
      mood: "sleepy",
    });
    expect(faceOf({ thread: "waiting_approval", live: null, ...rest })).toEqual({
      state: "waiting",
    });
  });
});
