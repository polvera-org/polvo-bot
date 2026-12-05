// What a call's talker is told of the chat it was placed from (`modules/calls/call-context.ts`):
// which transcript items become lines, and that the chat is read only for a call from a chat, as a
// best-effort part like memory and team. The database reads are stubbed; the contract test
// (`contract/calls.test.ts`) reads a real chat.
import type { Message, Run, ThreadItem } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  listDelegates: vi.fn(),
  getCurrentSegment: vi.fn(),
  pageThread: vi.fn(),
}));
vi.mock("@polvo/db", async (original) => ({
  ...(await original<typeof import("@polvo/db")>()),
  ...db,
}));

const { CALL_CHAT_ITEMS, callContextOf, chatLinesOf } =
  await import("../src/modules/calls/call-context.js");

let seq = 0;
const message = (over: Partial<Message>): ThreadItem => ({
  kind: "message",
  seq: ++seq,
  sessionId: "s1",
  message: { authorKind: "owner", text: "", card: null, status: "sent", ...over } as Message,
});
const run = (over: Partial<Run>): ThreadItem => ({
  kind: "run",
  seq: ++seq,
  sessionId: "s1",
  run: { status: "succeeded", endReason: null, report: null, ...over } as Run,
});

describe("the chat's lines for the talker", () => {
  it("are the sent messages with text and the reports of runs that ended, in order", () => {
    expect(
      chatLinesOf([
        message({ authorKind: "owner", text: "Book the train to Porto." }),
        run({ report: { summary: "Booked, the 9:10." } }),
        message({ authorKind: "agent", text: "A note of my own." }),
        message({ authorKind: "automation", text: "Digest ready." }),
        message({ authorKind: "system", text: "Moved to a new segment." }),
        message({ authorKind: "channel", text: "From the channel." }),
        run({ status: "cancelled", report: { summary: "Stopped half way." } }),
        message({ authorKind: "owner", text: "  And a hotel?\n" }),
      ]),
    ).toEqual([
      { who: "owner", text: "Book the train to Porto." },
      { who: "agent", text: "Booked, the 9:10." },
      { who: "agent", text: "A note of my own." },
      { who: "other", text: "Digest ready." },
      { who: "other", text: "Moved to a new segment." },
      { who: "other", text: "From the channel." },
      // A cancelled run's summary is its last output, never its reply.
      { who: "agent", text: "(run cancelled, no reply) Its last output: Stopped half way." },
      // Neither cut nor masked nor trimmed: that is the plugin's.
      { who: "owner", text: "  And a hotel?\n" },
    ]);
  });

  it("only a succeeded run's summary is a reply: a timed-out or capped run's is marked as its last output", () => {
    // A run with no output stores its error as the summary: it is never the agent's words.
    expect(
      chatLinesOf([
        run({ status: "timed_out", endReason: "timeout", report: { summary: "Error: the run took too long." } }),
        run({ status: "capped", endReason: "budget", report: { summary: "Half a draft of the plan." } }),
        run({ status: "timed_out", report: { summary: "  Partial notes.\n" } }),
      ]),
    ).toEqual([
      { who: "agent", text: "(run timed out, timeout, no reply) Its last output: Error: the run took too long." },
      { who: "agent", text: "(run capped, budget, no reply) Its last output: Half a draft of the plan." },
      { who: "agent", text: "(run timed out, no reply) Its last output: Partial notes." },
    ]);
    for (const status of ["cancelled", "capped", "timed_out"])
      expect(chatLinesOf([run({ status, report: { summary: "Error: no." } })])[0]!.text).not.toBe("Error: no.");
  });

  it("leave out queued, cancelled, blank and card-only messages, failed runs and runs still going", () => {
    expect(
      chatLinesOf([
        message({ status: "queued", text: "Queued for later." }),
        message({ status: "cancelled", text: "Never mind." }),
        message({ text: " \n " }),
        message({ text: "", card: { kind: "call", summary: "An earlier call." } }),
        run({ status: "failed", report: { summary: "Error: the disk said no." } }),
        // A failed run with partial output stores that output as its summary: left out too.
        run({ status: "failed", report: { summary: "Half of the answer." } }),
        run({ status: "running", report: null }),
        run({ status: "running", report: { summary: "Not done yet." } }),
        run({ status: "queued", report: { summary: "Not started." } }),
        run({ status: "timed_out", report: { summary: " " } }),
        run({ report: { summary: "   " } }),
        run({ report: { summary: 42 } }),
        run({ report: "a string, not a report" }),
      ]),
    ).toEqual([]);
  });
});

describe("the chat part of a call's context", () => {
  const space = { id: "space-1", slug: "space-1" } as SpaceRef;
  const warn = vi.fn();
  const index = vi.fn();
  const deps = { engine: { memory: { index } }, log: { warn } } as unknown as Parameters<
    typeof callContextOf
  >[0];
  const items = [
    message({ text: "Book the train to Porto." }),
    run({ report: { summary: "Booked." } }),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    index.mockResolvedValue({ text: "- tea", truncated: false });
    db.listDelegates.mockResolvedValue([{ id: "scout", name: "Scout", description: "Web" }]);
    db.getCurrentSegment.mockResolvedValue({ summary: "We planned the trip." });
    db.pageThread.mockResolvedValue({ items, nextBefore: null, segments: [] });
  });

  it(`reads the segment's summary and the newest ${CALL_CHAT_ITEMS} items of the chat the call was placed from`, async () => {
    const context = await callContextOf(deps, space, "agent-1", "thread-1");
    expect(db.getCurrentSegment).toHaveBeenCalledWith(space, "thread-1");
    expect(db.pageThread).toHaveBeenCalledWith(space, "thread-1", { limit: CALL_CHAT_ITEMS });
    expect(CALL_CHAT_ITEMS).toBe(30);
    expect(context).toEqual({
      memory: { text: "- tea", cut: false },
      team: [{ name: "Scout", description: "Web" }],
      chat: {
        summary: "We planned the trip.",
        lines: [
          { who: "owner", text: "Book the train to Porto." },
          { who: "agent", text: "Booked." },
        ],
      },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("has no summary when the segment has none, and lines all the same", async () => {
    db.getCurrentSegment.mockResolvedValueOnce({ summary: null });
    expect((await callContextOf(deps, space, "agent-1", "thread-1")).chat).toEqual({
      summary: null,
      lines: [
        { who: "owner", text: "Book the train to Porto." },
        { who: "agent", text: "Booked." },
      ],
    });
    db.getCurrentSegment.mockResolvedValueOnce({ summary: "  " });
    expect((await callContextOf(deps, space, "agent-1", "thread-1")).chat?.summary).toBeNull();
  });

  it("says the chat has more when the read stopped short of its oldest item, and not otherwise", async () => {
    db.pageThread.mockResolvedValueOnce({ items, nextBefore: 7, segments: [] });
    expect((await callContextOf(deps, space, "agent-1", "thread-1")).chat).toEqual({
      summary: "We planned the trip.",
      lines: [
        { who: "owner", text: "Book the train to Porto." },
        { who: "agent", text: "Booked." },
      ],
      more: true,
    });
    expect((await callContextOf(deps, space, "agent-1", "thread-1")).chat).not.toHaveProperty("more");
  });

  it("leaves the chat out for a call with no chat, reading nothing of it", async () => {
    const context = await callContextOf(deps, space, "agent-1", null);
    expect(context).not.toHaveProperty("chat");
    expect(db.getCurrentSegment).not.toHaveBeenCalled();
    expect(db.pageThread).not.toHaveBeenCalled();
  });

  it("leaves the chat out when it has no summary and no lines", async () => {
    db.getCurrentSegment.mockResolvedValueOnce(null);
    db.pageThread.mockResolvedValueOnce({
      items: [message({ status: "queued", text: "Later." })],
      nextBefore: null,
      segments: [],
    });
    expect(await callContextOf(deps, space, "agent-1", "thread-1")).not.toHaveProperty("chat");
  });

  it.each([
    ["the transcript", () => db.pageThread.mockRejectedValueOnce(new Error("connection reset"))],
    [
      "the segment",
      () => db.getCurrentSegment.mockRejectedValueOnce(new Error("connection reset")),
    ],
  ])(
    "starts without the chat when %s cannot be read, logged as the chat part; memory and team stay",
    async (_, fail) => {
      fail();
      const context = await callContextOf(deps, space, "agent-1", "thread-1");
      expect(context).not.toHaveProperty("chat");
      expect(context.memory).toEqual({ text: "- tea", cut: false });
      expect(context.team).toEqual([{ name: "Scout", description: "Web" }]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatchObject({
        part: "chat",
        spaceId: "space-1",
        agentId: "agent-1",
      });
    },
  );
});
