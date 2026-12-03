// The notifier with a fake sender, an in-memory store and a hand-driven clock: which events
// notify and in which words, the switches, "only while away", collapsing, the rate limit and the
// cleanup of subscriptions the push service calls gone. No database, no push service.
import { createEventBus } from "@polvo/kernel";
import type { Logger } from "@polvo/kernel";
import { PUSH_PRESENCE_TTL_MS, pushPayloadSchema } from "@polvo/shared";
import type { PushPayload, PushPrefsDto } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { approvalNotice, runNotice } from "../src/push/notices.js";
import type { ApprovalFacts, Notice, NoticeSource } from "../src/push/notices.js";
import { createPushNotifier } from "../src/push/notifier.js";
import type { PushDevice, PushStore, Timers } from "../src/push/notifier.js";
import type { PushSender, SendResult } from "../src/push/webpush.js";

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const SPACE = "11111111-1111-4111-8111-111111111111";
const THREAD = "22222222-2222-4222-8222-222222222222";

function clock(): Timers & { advance(ms: number): void } {
  let t = 1_000_000;
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const id = next++;
      pending.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimeout(h) {
      pending.delete(h as number);
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, p]) => p.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = end;
    },
  };
}

function world(o: { answers?: Record<string, SendResult["status"]>; prefs?: Partial<PushPrefsDto> } = {}) {
  const events = createEventBus(quiet);
  const timers = clock();
  const devices: PushDevice[] = [
    { id: "d1", endpoint: "https://web.push.apple.com/one", p256dh: "k1", auth: "a1" },
    { id: "d2", endpoint: "https://fcm.googleapis.com/fcm/send/two", p256dh: "k2", auth: "a2" },
  ];
  const prefs: PushPrefsDto = { approvals: true, runs: true, ...o.prefs };
  const sentLog: { device: string; payload: PushPayload; topic?: string; urgency?: string }[] = [];
  const marked: string[] = [];
  const sender: PushSender = {
    send(target, payload, opts) {
      const id = devices.find((d) => d.endpoint === target.endpoint)?.id ?? "?";
      sentLog.push({ device: id, payload: pushPayloadSchema.parse(JSON.parse(payload)), topic: opts.topic, urgency: opts.urgency });
      const status = o.answers?.[id] ?? "sent";
      return Promise.resolve(
        status === "sent" ? { status } : status === "gone" ? { status, code: 410 } : { status, code: 500, reason: "boom" },
      );
    },
  };
  const store: PushStore = {
    devices: (u) => Promise.resolve(u === "owner" ? devices.map((d) => ({ ...d })) : []),
    prefs: () => Promise.resolve({ ...prefs }),
    sent: (ids) => {
      marked.push(...ids);
      return Promise.resolve();
    },
    gone: (ids) => {
      for (const id of ids) devices.splice(devices.findIndex((d) => d.id === id), 1);
      return Promise.resolve();
    },
  };
  const notice = (over: Partial<Notice> = {}): Notice => ({
    kind: "approvals",
    title: "Ada needs your OK",
    body: "Run a command",
    url: `/chat/${THREAD}?space=${SPACE}`,
    tag: `approval:${THREAD}`,
    urgency: "high",
    ttl: 600,
    onlyWhenAway: false,
    ...over,
  });
  const next: { approval: Notice | null; run: Notice | null } = { approval: notice(), run: null };
  const source: NoticeSource = {
    approval: () => Promise.resolve(next.approval ? { userIds: ["owner"], notice: next.approval } : null),
    run: () => Promise.resolve(next.run ? { userIds: ["owner"], notice: next.run } : null),
  };
  const notifier = createPushNotifier({ events, sender, store, source, log: quiet, timers, collapseMs: 60_000, perMinute: 4 });
  const settle = async () => {
    // Event handlers run on the next microtask; then the deliveries they start.
    await new Promise((r) => setTimeout(r, 0));
    await notifier.idle();
  };
  const approval = async () => {
    events.emit("approval.requested", { spaceId: SPACE, approvalId: "a" });
    await settle();
  };
  const finished = async () => {
    events.emit("run.finished", { spaceId: SPACE, sessionId: "s", threadId: THREAD, runId: "r", state: "succeeded", endReason: null });
    await settle();
  };
  return { events, timers, devices, prefs, sentLog, marked, notifier, next, notice, approval, finished, settle };
}

describe("which events notify, and in which words", () => {
  const facts = (over: Partial<ApprovalFacts> = {}): ApprovalFacts => ({
    spaceId: SPACE,
    approvalId: "ap",
    status: "pending",
    originKind: "owner",
    automationId: null,
    automationRunId: null,
    threadId: THREAD,
    action: "Run a command",
    agentName: "Ada",
    automationName: null,
    expiresAt: new Date(1_000_000 + 3_600_000).toISOString(),
    now: 1_000_000,
    ...over,
  });

  it("an agent's approval opens its conversation, urgent, kept until it expires", () => {
    expect(approvalNotice(facts())).toEqual({
      kind: "approvals",
      title: "Ada needs your OK",
      body: "Run a command",
      url: `/chat/${THREAD}?space=${SPACE}`,
      tag: `approval:${THREAD}`,
      urgency: "high",
      ttl: 3600,
      onlyWhenAway: false,
    });
  });

  it("an escalation (an automation's approval) opens the automation run", () => {
    const n = approvalNotice(
      facts({ originKind: "automation", threadId: null, agentName: null, automationId: "au", automationRunId: "ar", automationName: "Review acme/web", action: "Fix these findings?" }),
    );
    expect(n?.title).toBe("Review acme/web needs your OK");
    expect(n?.url).toBe(`/automations/au/runs/ar?space=${SPACE}`);
    expect(n?.tag).toBe("approval:ar");
  });

  it("nothing for a decided approval or one the owner just asked for in the app", () => {
    expect(approvalNotice(facts({ status: "approved" }))).toBeNull();
    expect(approvalNotice(facts({ originKind: "session_action" }))).toBeNull();
  });

  it("long words are clipped; an expired question still gets a minute", () => {
    const n = approvalNotice(facts({ agentName: "A".repeat(200), action: "x ".repeat(100), expiresAt: new Date(0).toISOString() }));
    expect(n!.title.length).toBeLessThanOrEqual(80);
    expect(n!.body.length).toBeLessThanOrEqual(80);
    expect(n!.ttl).toBe(60);
  });

  it("runs: done, failed, capped notify; cancelled, stopped by you, helpers and threadless runs do not", () => {
    const base = { spaceId: SPACE, threadId: THREAD, endReason: null, delegated: false, fromRoutine: false, notify: false, name: "Ada" };
    expect(runNotice({ ...base, state: "succeeded" })).toMatchObject({ kind: "runs", title: "Ada is done", onlyWhenAway: true, tag: `run:${THREAD}` });
    expect(runNotice({ ...base, state: "failed", endReason: "error" })?.title).toBe("Ada couldn't finish");
    expect(runNotice({ ...base, state: "timed_out", endReason: "timeout" })?.body).toMatch(/out of time/);
    expect(runNotice({ ...base, state: "capped", endReason: "budget" })?.title).toBe("Ada stopped at a limit");
    expect(runNotice({ ...base, state: "cancelled", endReason: "user" })).toBeNull();
    expect(runNotice({ ...base, state: "failed", endReason: "user" })).toBeNull();
    expect(runNotice({ ...base, state: "failed", endReason: "shutdown" })).toBeNull();
    expect(runNotice({ ...base, state: "succeeded", delegated: true })).toBeNull();
    expect(runNotice({ ...base, state: "succeeded", threadId: null })).toBeNull();
  });

  it("a routine's turn in the owner's chat: pushes when it ends well unless its step turns notify off; a failure always pushes", () => {
    const base = { spaceId: SPACE, threadId: THREAD, endReason: null, delegated: false, fromRoutine: true, name: "Ori" };
    expect(runNotice({ ...base, state: "succeeded", notify: false })).toBeNull();
    expect(runNotice({ ...base, state: "succeeded", notify: true })).toMatchObject({ kind: "runs", title: "Ori is done" });
    expect(runNotice({ ...base, state: "failed", endReason: "error", notify: false })?.title).toBe("Ori couldn't finish");
    expect(runNotice({ ...base, state: "timed_out", endReason: "timeout", notify: false })?.body).toMatch(/out of time/);
    expect(runNotice({ ...base, state: "capped", endReason: "budget", notify: false })?.title).toBe("Ori stopped at a limit");
    // The owner's own turn in the same chat still pushes.
    expect(runNotice({ ...base, fromRoutine: false, state: "succeeded", notify: false })).not.toBeNull();
  });
});

describe("the notifier", () => {
  it("sends an approval to every device, with the payload the service worker reads", async () => {
    const w = world();
    await w.approval();
    expect(w.sentLog.map((s) => s.device)).toEqual(["d1", "d2"]);
    expect(w.sentLog[0]!.payload).toEqual({
      title: "Ada needs your OK",
      body: "Run a command",
      url: `/chat/${THREAD}?space=${SPACE}`,
      tag: `approval:${THREAD}`,
      kind: "approvals",
    });
    expect(w.sentLog[0]!.urgency).toBe("high");
    expect(w.sentLog[0]!.topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(w.marked).toEqual(["d1", "d2"]);
  });

  it("respects the switches", async () => {
    const w = world({ prefs: { approvals: false } });
    await w.approval();
    expect(w.sentLog).toEqual([]);
    w.next.run = w.notice({ kind: "runs", tag: `run:${THREAD}`, onlyWhenAway: true });
    await w.finished();
    expect(w.sentLog).toHaveLength(2);
  });

  it("a finished run notifies only while no window is in view", async () => {
    const w = world();
    w.next.run = w.notice({ kind: "runs", title: "Ada is done", tag: `run:${THREAD}`, onlyWhenAway: true });
    w.notifier.presence("owner", true);
    expect(w.notifier.away("owner")).toBe(false);
    await w.finished();
    expect(w.sentLog).toEqual([]);
    // The window stopped saying it is there: after the TTL the owner counts as away.
    w.timers.advance(PUSH_PRESENCE_TTL_MS);
    expect(w.notifier.away("owner")).toBe(true);
    await w.finished();
    expect(w.sentLog.map((s) => s.payload.title)).toEqual(["Ada is done", "Ada is done"]);
    // A window that says it left counts at once.
    w.notifier.presence("owner", true);
    w.notifier.presence("owner", false);
    expect(w.notifier.away("owner")).toBe(true);
  });

  it("collapses a burst of one tag into the first and one trailing line", async () => {
    const w = world();
    await w.approval();
    await w.approval();
    await w.approval();
    await w.approval();
    expect(w.sentLog).toHaveLength(2); // the first, on both devices
    w.timers.advance(60_000);
    await w.settle();
    expect(w.sentLog).toHaveLength(4);
    expect(w.sentLog[2]!.payload.body).toBe("Run a command 2 more wait for you.");
    expect(w.sentLog[2]!.payload.tag).toBe(`approval:${THREAD}`);
    // The trailing send opened a window of its own; a quiet one closes without sending.
    w.timers.advance(60_000);
    await w.settle();
    expect(w.sentLog).toHaveLength(4);
    await w.approval();
    expect(w.sentLog).toHaveLength(6);
  });

  it("different tags are not collapsed, but the per-user rate limit holds", async () => {
    const w = world();
    for (let i = 0; i < 6; i++) {
      w.next.approval = w.notice({ tag: `approval:t${i}` });
      await w.approval();
    }
    // perMinute 4: four notifications, each to two devices.
    expect(w.sentLog).toHaveLength(8);
    w.timers.advance(60_001);
    w.next.approval = w.notice({ tag: "approval:later" });
    await w.approval();
    expect(w.sentLog).toHaveLength(10);
  });

  it("removes a device the push service calls gone, keeps one that merely failed", async () => {
    const w = world({ answers: { d1: "gone", d2: "failed" } });
    await w.approval();
    expect(w.devices.map((d) => d.id)).toEqual(["d2"]);
    expect(w.marked).toEqual([]);
    const res = await w.notifier.test("owner");
    expect(res).toEqual({ sent: 0, removed: 0, failed: 1 });
  });

  it("the test goes past switches and windows, to one device or all", async () => {
    const w = world({ prefs: { approvals: false, runs: false } });
    expect(await w.notifier.test("owner")).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(await w.notifier.test("owner", "d2")).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(w.sentLog.at(-1)!.payload).toMatchObject({ kind: "test", url: "/settings/notifications", tag: "test" });
    expect(await w.notifier.test("nobody")).toEqual({ sent: 0, removed: 0, failed: 0 });
  });

  it("without a sender it is unavailable and listens to nothing", async () => {
    const events = createEventBus(quiet);
    let asked = 0;
    const n = createPushNotifier({
      events,
      sender: null,
      store: { devices: () => Promise.resolve([]), prefs: () => Promise.resolve({ approvals: true, runs: true }), sent: () => Promise.resolve(), gone: () => Promise.resolve() },
      source: {
        approval: () => {
          asked++;
          return Promise.resolve(null);
        },
        run: () => Promise.resolve(null),
      },
      log: quiet,
    });
    expect(n.available).toBe(false);
    events.emit("approval.requested", { spaceId: SPACE, approvalId: "a" });
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toBe(0);
  });

  it("a source that throws is logged, not thrown", async () => {
    const w = world();
    w.next.approval = null;
    const events = w.events;
    const n = createPushNotifier({
      events,
      sender: { send: () => Promise.resolve({ status: "sent" }) },
      store: { devices: () => Promise.resolve([]), prefs: () => Promise.resolve({ approvals: true, runs: true }), sent: () => Promise.resolve(), gone: () => Promise.resolve() },
      source: { approval: () => Promise.reject(new Error("db down")), run: () => Promise.resolve(null) },
      log: quiet,
    });
    events.emit("approval.requested", { spaceId: SPACE, approvalId: "a" });
    await new Promise((r) => setTimeout(r, 0));
    await expect(n.idle()).resolves.toBeUndefined();
    n.dispose();
  });
});
