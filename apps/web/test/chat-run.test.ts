import type { RunEvent } from "@polvo/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  decideApproval,
  getThreadTranscript,
  listApprovals,
  sendThreadMessage,
  subscribeRun,
} from "../src/api";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { SCRIPT_KINDS, SCRIPT_TRIGGERS, pickScript, type ScriptKind } from "../src/mock/scripts";
import { buildTimeline, mergeTail } from "../src/routes/chat/history";
import {
  activityOf,
  applyRunEvent,
  costLine,
  formatCost,
  formatDuration,
  isRunning,
  newRunView,
  pendingApproval,
  replayRun,
  stoppedLine,
  workLine,
  type RunView,
} from "../src/routes/chat/run";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

afterEach(() => setActiveSpaceId(null));

const ev = (seq: number, body: Record<string, unknown>, at = "2026-01-01T10:00:00.000Z") =>
  ({ runId: "r", seq, at, ...body }) as RunEvent;
const reduce = (events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));
const t = (s: number) => new Date(Date.parse("2026-01-01T10:00:00.000Z") + s * 1000).toISOString();

describe("the run reducer", () => {
  it("is idempotent by seq, merges deltas, and ignores other runs", () => {
    const events = [
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "text.delta", messageId: "m", text: "Hel" }),
      ev(3, { type: "text.delta", messageId: "m", text: "lo" }),
      ev(4, { type: "text.done", messageId: "m" }),
    ];
    const once = reduce(events);
    expect(reduce([...events, ...events])).toEqual(once);
    expect(once.parts).toMatchObject([{ kind: "text", id: "m", text: "Hello", done: true }]);
    expect(replayRun("r", events)).toEqual(once);
    const other = applyRunEvent(once, { ...ev(9, { type: "text.done", messageId: "m" }), runId: "x" });
    expect(other).toBe(once);
  });

  it("keeps tool calls out of the answer: they are steps, and one line at a time", () => {
    const names = (id: string) => (id === "a2" ? "Researcher" : "a helper");
    let run = reduce([ev(1, { type: "run.status", status: "queued" })]);
    expect(activityOf(run)).toEqual({ tone: "starting", label: "Getting ready…" });

    run = applyRunEvent(run, ev(2, { type: "run.status", status: "running" }, t(0)));
    expect(activityOf(run)?.label).toBe("Thinking…");

    run = applyRunEvent(
      run,
      ev(3, { type: "tool.started", toolCallId: "t1", name: "read_file", origin: "harness", summary: "Reading the brief" }, t(1)),
    );
    expect(activityOf(run)).toEqual({ tone: "working", label: "Reading the brief" });
    run = applyRunEvent(run, ev(4, { type: "tool.progress", toolCallId: "t1", message: "Page 2 of 3" }, t(2)));
    expect(activityOf(run)?.label).toBe("Page 2 of 3");
    run = applyRunEvent(run, ev(5, { type: "tool.finished", toolCallId: "t1", name: "read_file", ok: true, summary: "3 pages" }, t(4)));
    expect(run.steps).toMatchObject([{ id: "t1", ok: true, result: "3 pages", durationMs: 3000 }]);
    expect(run.parts).toEqual([]);

    run = applyRunEvent(run, ev(6, { type: "text.delta", messageId: "m", text: "So" }, t(5)));
    expect(activityOf(run)).toEqual({ tone: "writing", label: "Writing…" });

    run = applyRunEvent(
      run,
      ev(7, { type: "delegation.started", delegationId: "d", toAgentId: "a2", childSessionId: "s2", childRunId: "r2", task: "Find sources" }, t(6)),
    );
    expect(activityOf(run, names)).toEqual({ tone: "waiting", label: "Waiting for Researcher" });
    run = applyRunEvent(run, ev(8, { type: "delegation.finished", delegationId: "d", state: "succeeded", summary: "3 sources", costMicrousd: 100 }, t(7)));

    run = applyRunEvent(
      run,
      ev(9, { type: "approval.requested", approvalId: "ap", action: "Run a command", summary: "Install", expiresAt: t(900) }, t(8)),
    );
    expect(pendingApproval(run)?.id).toBe("ap");
    expect(activityOf(run)).toEqual({ tone: "waiting", label: "Needs your OK" });
    // An approval card posted as a card is the same approval: never drawn twice.
    run = applyRunEvent(run, ev(10, { type: "card", card: { kind: "approval", approvalId: "ap" } }, t(8)));
    expect(run.parts.filter((p) => p.kind === "approval")).toHaveLength(1);
    expect(run.parts.filter((p) => p.kind === "card")).toHaveLength(0);
    run = applyRunEvent(run, ev(11, { type: "approval.resolved", approvalId: "ap", status: "expired" }, t(9)));
    expect(pendingApproval(run)).toBeNull();

    run = applyRunEvent(run, ev(12, { type: "run.status", status: "succeeded" }, t(42)));
    expect(isRunning(run)).toBe(false);
    expect(activityOf(run)).toBeNull();
    // Whatever was still streaming is closed with the run.
    expect(run.parts.find((p) => p.kind === "text")).toMatchObject({ done: true });
    expect(workLine(run)).toBe("Worked 42s · 1 step");
  });

  it("carries what a turn needs to explain itself: the pick, the new conversation, how it ended", () => {
    const run = reduce([
      ev(1, { type: "run.status", status: "queued" }),
      ev(2, { type: "segment.started", threadId: "th", segmentIndex: 2, reason: "compact", previousSessionId: "s1", summary: "So far" }),
      ev(3, { type: "router.picked", harness: "claude", model: "sonnet", source: "router", reason: "A short question" }),
      ev(4, { type: "run.status", status: "running" }, t(0)),
      ev(5, { type: "context.compacted", trigger: "auto", preTokens: 168000 }, t(1)),
      ev(6, { type: "notice", code: "budget_warning", message: "Close to the limit" }, t(2)),
      ev(7, { type: "usage", turns: 3, costMicrousd: 420_000, estimated: true }, t(3)),
      ev(8, {
        type: "report",
        report: { state: "capped", endReason: "budget", summary: "Stopped at $0.50", files: [], additions: 0, deletions: 0, costMicrousd: 420_000, estimated: true, turns: 3, durationMs: 3000 },
      }, t(3)),
      ev(9, { type: "run.status", status: "capped", endReason: "budget" }, t(3)),
    ]);
    expect(run.segment).toEqual({ reason: "compact", summary: "So far" });
    expect(run.pick).toMatchObject({ harness: "claude", model: "sonnet", source: "router" });
    expect(run.parts.map((p) => p.kind)).toEqual(["compacted", "notice"]);
    expect(run).toMatchObject({ status: "capped", endReason: "budget" });
    expect(run.report?.summary).toBe("Stopped at $0.50");
    expect(run.usage).toMatchObject({ turns: 3, costMicrousd: 420_000, estimated: true });
    // No steps, so no "Worked…" line.
    expect(workLine(run)).toBeNull();
  });

  it("says a restart ended the turn, not the owner's Stop", () => {
    const NOTICE = "The app restarted while this run was active. Files in the working folder are kept.";
    const start = [
      ev(1, { type: "run.status", status: "running" }, t(0)),
      ev(2, { type: "tool.started", toolCallId: "t1", name: "Bash", origin: "harness", summary: "Running the tests" }, t(1)),
    ];
    const restarted = reduce([
      ...start,
      ev(3, { type: "notice", code: "restart", message: NOTICE }, t(9)),
      ev(4, { type: "tool.finished", toolCallId: "t1", name: "Bash", ok: false, error: "The run ended before this call finished." }, t(9)),
      ev(5, { type: "run.status", status: "cancelled", endReason: "shutdown" }, t(9)),
    ]);
    expect(isRunning(restarted)).toBe(false);
    expect(restarted.steps).toMatchObject([{ ok: false }]);
    expect(restarted.parts).toMatchObject([{ kind: "notice", code: "restart", message: NOTICE }]);
    expect(workLine(restarted)).toBe("Ended by a restart after 9s · 1 step");
    expect(stoppedLine(restarted)).toBeNull();

    const stopped = reduce([
      ...start,
      ev(3, { type: "tool.finished", toolCallId: "t1", name: "Bash", ok: false }, t(9)),
      ev(4, { type: "run.status", status: "cancelled", endReason: "user" }, t(9)),
    ]);
    expect(workLine(stopped)).toBe("Stopped after 9s · 1 step");

    // No steps: the line under the turn says who stopped it.
    const quiet = (endReason: string, notice: boolean) =>
      reduce([
        ev(1, { type: "run.status", status: "running" }, t(0)),
        ...(notice ? [ev(2, { type: "notice", code: "restart", message: NOTICE }, t(3))] : []),
        ev(3, { type: "run.status", status: "cancelled", endReason }, t(3)),
      ]);
    expect(stoppedLine(quiet("user", false))).toBe("You stopped this.");
    expect(stoppedLine(quiet("shutdown", true))).toBeNull();
    // A turn stored before the engine wrote the notice still says what happened.
    expect(stoppedLine(quiet("shutdown", false))).toBe(
      "The app restarted while this run was active.",
    );
    expect(stoppedLine(reduce(start))).toBeNull();
  });

  it("a failed run keeps the plain-words reason", () => {
    const run = reduce([
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "error", message: "The search service did not answer." }),
      ev(3, { type: "run.status", status: "failed", endReason: "error", error: "Could not look this up." }),
    ]);
    expect(run).toMatchObject({ status: "failed", error: "Could not look this up." });
  });

  it("says durations and money the way a person would", () => {
    expect(formatDuration(400)).toBe("under a second");
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(3 * 60_000)).toBe("3 min");
    expect(formatDuration(65 * 60_000)).toBe("1 h 5 min");
    expect(formatCost(4_000)).toBe("less than 1¢");
    expect(formatCost(420_000, true)).toMatch(/^about .*0[.,]42$/);
  });

  it("calls a subscription run's figure API-equivalent, never spent; pay per use as before", () => {
    const usageOf = (e: Partial<Extract<RunEvent, { type: "usage" }>>) =>
      reduce([
        ev(1, { type: "run.status", status: "running" }),
        ev(2, { type: "usage", turns: 2, costMicrousd: 0, estimated: true, ...e }),
      ]).usage!;
    const metered = usageOf({ costMicrousd: 420_000 });
    expect(metered.apiEquivalentMicrousd).toBeNull();
    expect(costLine(metered)).toMatch(/^about .*0[.,]42$/);
    expect(costLine(usageOf({}))).toBeNull();

    const sub = usageOf({ apiEquivalentMicrousd: 1_200_000 });
    expect(sub.apiEquivalentMicrousd).toBe(1_200_000);
    expect(costLine(sub)).toMatch(/^Subscription · about .*1[.,]20 API-equivalent$/);
    const withTools = usageOf({ apiEquivalentMicrousd: 1_200_000, costMicrousd: 400_000 });
    expect(costLine(withTools)).toMatch(
      /^Subscription · about .*1[.,]20 API-equivalent · about .*0[.,]40 for paid tools and helpers$/,
    );
    expect(costLine(usageOf({ apiEquivalentMicrousd: 0 }))).toBe("Subscription");
    for (const u of [sub, withTools]) expect(costLine(u)).not.toMatch(/spent/i);
  });
});

function follow(runId: string, onApproval: (approvalId: string) => void) {
  return new Promise<RunView>((resolve, reject) => {
    let view = newRunView(runId);
    subscribeRun(
      runId,
      {
        onEvent: (e) => {
          view = applyRunEvent(view, e);
          if (e.type === "approval.requested") onApproval(e.approvalId);
        },
        onEnd: (reason) => (reason === "terminal" ? resolve(view) : reject(new Error(reason))),
      },
      { retryDelayMs: 1, maxRetries: 1 },
    );
  });
}

/** One message per scripted run; the Shop Assistant has a folder and helpers, so all are reachable. */
const PROMPTS: Record<ScriptKind, string> = {
  default: "Hello there",
  long: "Write me a long essay about glazes",
  steps: "Do a thorough audit of the listings",
  approval: "Install the dependencies",
  expire: "This one expires",
  diff: "Fix the date format in the footer",
  page: "Build a landing page for the mugs",
  delegation: "Ask the stock checker what is left",
  budget: "This will be expensive",
  failure: "Make it crash",
  restart: "Run the tests, then restart",
  compact: "Tidy up what we know",
  image: "Draw a chart of sales",
  computer: "Check it from your own computer",
};

describe("what streams is what replays", () => {
  it("every keyword in the trigger table picks its script", () => {
    const all = { hasWorkspace: true, hasDelegate: true };
    for (const kind of SCRIPT_KINDS) expect(pickScript(PROMPTS[kind], all)).toBe(kind);
    for (const { kind, words } of SCRIPT_TRIGGERS)
      for (const word of words) expect(pickScript(`please ${word} now`, all)).toBe(kind);
    // Without a folder or a helper, those two fall back to a plain reply.
    const none = { hasWorkspace: false, hasDelegate: false };
    expect(pickScript(PROMPTS.diff, none)).toBe("default");
    expect(pickScript(PROMPTS.delegation, none)).toBe("default");
  });

  it.each(SCRIPT_KINDS.filter((k) => k !== "expire"))(
    "%s: the live view equals the replayed history",
    async (kind) => {
      startMockServer();
      setActiveSpaceId(SPACE.caci);
      const threadId = threadOf(AGENT.caciShop);
      const sent = await sendThreadMessage(threadId, PROMPTS[kind]);
      const run = sent.run!;
      const live = await follow(run.id, (id) => void decideApproval(id, "approve"));

      const page = await getThreadTranscript(threadId);
      const events = page.events.filter((e) => e.runId === run.id);
      const replayed = replayRun(run.id, events);
      expect(replayed).toEqual(live);

      // And the scroll draws that same turn right after the prompt.
      const rows = buildTimeline({ history: mergeTail(null, page), live: null });
      const at = rows.findIndex((r) => r.kind === "message" && r.message.id === sent.message.id);
      expect(rows[at + 1]).toMatchObject({ kind: "turn", live: false });
      const turn = rows[at + 1];
      expect(turn?.kind === "turn" ? turn.run : null).toEqual(live);

      const expected: Partial<Record<ScriptKind, Partial<RunView>>> = {
        budget: { status: "capped", endReason: "budget" },
        failure: { status: "failed", endReason: "error" },
        restart: { status: "cancelled", endReason: "shutdown" },
      };
      expect(live).toMatchObject(expected[kind] ?? { status: "succeeded" });
      if (kind === "steps") expect(live.steps.length).toBeGreaterThan(4);
      if (kind === "computer") expect(live).toMatchObject({ about: [{}, {}], allowed: [{}, {}], steps: [{}] });
      if (kind === "diff") expect(live.report?.files.length).toBeGreaterThan(0);
      if (kind === "page") expect(live.parts.some((p) => p.kind === "card" && p.card.kind === "page")).toBe(true);
      if (kind === "image") expect(live.parts.some((p) => p.kind === "card" && p.card.kind === "image")).toBe(true);
      if (kind === "delegation") expect(live.parts.find((p) => p.kind === "delegation")).toMatchObject({ state: "succeeded" });
      if (kind === "restart") {
        expect(live.parts.find((p) => p.kind === "notice")).toMatchObject({ code: "restart" });
        expect(live.steps).toMatchObject([{ ok: false }]);
      }
      if (kind === "compact") expect(live.parts.some((p) => p.kind === "compacted")).toBe(true);
      if (kind === "approval") expect(live.parts.find((p) => p.kind === "approval")).toMatchObject({ status: "approved" });
      if (kind === "long") expect(live.parts.filter((p) => p.kind === "text").map((p) => (p.kind === "text" ? p.text.length : 0)).reduce((a, b) => a + b, 0)).toBeGreaterThan(1500);
    },
  );

  it("an approval is a resource: listed while it waits, answered once", async () => {
    startMockServer();
    setActiveSpaceId(SPACE.caci);
    const sent = await sendThreadMessage(threadOf(AGENT.caciShop), PROMPTS.approval);
    const done = follow(sent.run!.id, (id) => {
      void (async () => {
        const waiting = await listApprovals("pending");
        expect(waiting.map((a) => a.id)).toContain(id);
        const answered = await decideApproval(id, "deny");
        expect(answered.status).toBe("denied");
        await expect(decideApproval(id, "approve")).rejects.toMatchObject({ status: 409 });
      })();
    });
    const view = await done;
    expect(view.parts.find((p) => p.kind === "approval")).toMatchObject({ status: "denied" });
  });
});
