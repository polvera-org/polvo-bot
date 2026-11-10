import type { RunEvent } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { askingElsewhere, faceOfThread } from "../src/layout/status";
import { tabTitle } from "../src/lib/title";
import { applyRunEvent, newRunView } from "../src/routes/chat/run";
import { faceOf, statusTone } from "../src/routes/chat/ThreadScreen";

/** The face in a thread's header follows the run being watched, not the last read of the thread. */

const ev = (seq: number, body: Record<string, unknown>) =>
  ({ runId: "r", seq, at: "2026-01-01T10:00:00.000Z", ...body }) as RunEvent;
const run = (...events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));
const rest = { cheering: false, paused: false };
const asked = (view: ReturnType<typeof run>) =>
  applyRunEvent(
    view,
    ev(2, {
      type: "approval.requested",
      approvalId: "a",
      action: "Install",
      summary: "Install the dependencies",
      expiresAt: "2026-01-01T11:00:00.000Z",
    }),
  );

describe("the face in the header", () => {
  it("notices your message before the work starts", () => {
    expect(faceOf({ thread: "idle", live: run(), ...rest })).toBe("thinking");
  });

  it("gets busy, then raises an arm when it needs your OK, whatever the thread last said", () => {
    const working = run(ev(1, { type: "run.status", status: "running" }));
    expect(faceOf({ thread: "idle", live: working, ...rest })).toBe("working");
    expect(faceOf({ thread: "working", live: asked(working), ...rest })).toBe("needs-you");
  });

  it("wears done for a moment after finishing, and only when nothing is wrong", () => {
    const done = run(
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "run.status", status: "succeeded" }),
    );
    expect(faceOf({ thread: "idle", live: done, cheering: true, paused: false })).toBe("done");
    expect(faceOf({ thread: "error", live: done, cheering: true, paused: false })).toBe("failed");
    expect(faceOf({ thread: "idle", live: null, ...rest })).toBe("idle");
  });

  it("sleeps while paused, and says so with the thread's own state otherwise", () => {
    expect(faceOf({ thread: "idle", live: null, cheering: false, paused: true })).toBe("sleeping");
    expect(faceOf({ thread: "waiting_approval", live: null, ...rest })).toBe("needs-you");
    expect(faceOf({ thread: "error", live: null, ...rest })).toBe("failed");
  });
});

describe("the colour of the status line under the name", () => {
  it("is sky while it works and lime the moment it is your turn", () => {
    const working = run(ev(1, { type: "run.status", status: "running" }));
    expect(statusTone({ thread: "idle", live: working, quiet: false })).toBe("working");
    expect(statusTone({ thread: "working", live: asked(working), quiet: false })).toBe("needs");
    expect(statusTone({ thread: "waiting_approval", live: null, quiet: false })).toBe("needs");
  });

  it("is flame when it broke, and plain ink when there is nothing to say", () => {
    expect(statusTone({ thread: "error", live: null, quiet: false })).toBe("failed");
    expect(statusTone({ thread: "idle", live: null, quiet: false })).toBe("plain");
    // Deleted, reconnecting or paused: the words carry it, not a colour.
    expect(statusTone({ thread: "waiting_approval", live: null, quiet: true })).toBe("plain");
  });
});

describe("the face next to a chat in the list", () => {
  const thread = (state: "idle" | "working" | "waiting_approval" | "error", unreadCount = 0) => ({
    state,
    unreadCount,
    agentDeleted: false,
  });

  it("says working, needs you and failed from the thread's own state", () => {
    expect(faceOfThread(thread("working"))).toBe("working");
    expect(faceOfThread(thread("waiting_approval"))).toBe("needs-you");
    expect(faceOfThread(thread("error"))).toBe("failed");
  });

  it("wears done when it left something unread, and sleeps when paused", () => {
    expect(faceOfThread(thread("idle"))).toBe("idle");
    expect(faceOfThread(thread("idle", 2))).toBe("done");
    expect(faceOfThread(thread("idle", 2), true)).toBe("sleeping");
    // A question outranks the pause: it still needs you.
    expect(faceOfThread(thread("waiting_approval"), true)).toBe("needs-you");
  });

  it("says nothing for an agent that was deleted", () => {
    expect(faceOfThread({ state: "error", unreadCount: 3, agentDeleted: true })).toBe("idle");
  });
});

describe("who needs you", () => {
  const threads = [
    { id: "a", state: "waiting_approval" as const },
    { id: "b", state: "working" as const },
    { id: "c", state: "waiting_approval" as const },
    { id: "d", state: "error" as const },
  ];

  it("lists the chats that stopped at a question, leaving out the one on screen", () => {
    expect(askingElsewhere(threads, undefined).map((t) => t.id)).toEqual(["a", "c"]);
    expect(askingElsewhere(threads, "a").map((t) => t.id)).toEqual(["c"]);
    expect(askingElsewhere(threads.slice(1, 2), undefined)).toEqual([]);
  });
});

describe("the browser tab's title", () => {
  it("ends with the product's name", () => {
    expect(tabTitle("Skills")).toBe("Skills · Polvo");
    expect(tabTitle("  ")).toBe("Polvo");
    expect(tabTitle()).toBe("Polvo");
  });
});
