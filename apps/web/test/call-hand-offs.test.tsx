// The call screen's hand-off rows (`CallHandOffs`) against a fake call: a finished hand-off's row
// leaves the live area after a minute of being seen, and only then; the call ending stops every
// clock.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CallTask, CallView } from "../src/routes/call/controller";
import {
  CallHandOffs,
  HAND_OFF_SEEN_MS,
  useCallHandOffs,
  type HandOffsCall,
} from "../src/routes/call/useHandOffs";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A call whose tasks and phase the test sets. */
function fakeCall(tasks: CallTask[] = []) {
  let view: Pick<CallView, "tasks" | "phase"> = { tasks, phase: "live" };
  const fns = new Set<() => void>();
  const call: HandOffsCall & { set: (v: Partial<typeof view>) => void } = {
    view: () => view,
    subscribe: (fn) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
    set: (v) => {
      view = { ...view, ...v };
      for (const fn of fns) fn();
    },
  };
  return call;
}

const running = (...ids: string[]): CallTask[] =>
  ids.map((id) => ({ id, title: id, state: "running" }));
const done = (...ids: string[]): CallTask[] => ids.map((id) => ({ id, title: id, state: "done" }));

describe("a finished hand-off's own row in the live area", () => {
  it("leaves after a minute of being seen once its task is done or failed; a running one never does", () => {
    const call = fakeCall(running("run-1", "run-2"));
    const t = new CallHandOffs(call);
    t.setSeen(true);
    expect(t.gone().size).toBe(0);
    call.set({ tasks: [...done("run-1"), ...running("run-2")] });
    vi.advanceTimersByTime(HAND_OFF_SEEN_MS - 1);
    expect([...t.gone()]).toEqual([]);
    vi.advanceTimersByTime(1);
    expect([...t.gone()]).toEqual(["run-1"]);
    vi.advanceTimersByTime(10 * HAND_OFF_SEEN_MS);
    expect([...t.gone()]).toEqual(["run-1"]);
    // Failed counts as finished too; a second update of the same state starts no new clock.
    call.set({ tasks: [...done("run-1"), { id: "run-2", title: "run-2", state: "failed" }] });
    call.set({ tasks: [...done("run-1"), { id: "run-2", title: "run-2 again", state: "failed" }] });
    vi.advanceTimersByTime(HAND_OFF_SEEN_MS);
    expect([...t.gone()].sort()).toEqual(["run-1", "run-2"]);
  });

  it("time not seen does not count, and a hand-off first seen finished gets its full minute", () => {
    const t = new CallHandOffs(fakeCall(done("run-1")));
    vi.advanceTimersByTime(5 * HAND_OFF_SEEN_MS);
    expect(t.gone().size).toBe(0);
    t.setSeen(true);
    vi.advanceTimersByTime(HAND_OFF_SEEN_MS / 2);
    t.setSeen(false);
    vi.advanceTimersByTime(5 * HAND_OFF_SEEN_MS);
    expect(t.gone().size).toBe(0);
    t.setSeen(true);
    vi.advanceTimersByTime(HAND_OFF_SEEN_MS / 2 - 1);
    expect(t.gone().size).toBe(0);
    vi.advanceTimersByTime(1);
    expect(t.gone().has("run-1")).toBe(true);
  });

  it("the hook hands the screen which hand-offs' rows are gone", () => {
    const call = fakeCall(running("run-1"));
    const { result, unmount } = renderHook(() => useCallHandOffs(call));
    act(() => call.set({ tasks: done("run-1") }));
    act(() => {
      vi.advanceTimersByTime(HAND_OFF_SEEN_MS);
    });
    expect([...result.current.gone]).toEqual(["run-1"]);
    unmount();
  });
});

describe("the call ending", () => {
  it("stops every clock: a row due to leave stays where it was", () => {
    const call = fakeCall(running("run-1"));
    const t = new CallHandOffs(call);
    t.setSeen(true);
    call.set({ tasks: done("run-1") });
    call.set({ phase: "over" });
    vi.advanceTimersByTime(10 * HAND_OFF_SEEN_MS);
    expect(t.gone().size).toBe(0);
  });
});
