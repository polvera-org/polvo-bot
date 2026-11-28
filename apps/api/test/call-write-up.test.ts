// What the hang-up writes of the work started in a call (`call-write-up.ts`): each piece with its
// state, and work the call's end stopped said as "stopped when the call ended, not finished", both
// once its run was cancelled for that reason (`parent`) and while it is still ending (the plugin's
// `hangUp` named it), so the agent reading the call later does not take it for done. No database.
import type { CallDetail, Message, Run, Session } from "@polvo/db";
import { describe, expect, it } from "vitest";

import { STOPPED_AT_END, callCardFor, transcriptText } from "../src/call-write-up.js";

const at = new Date("2026-11-27T14:02:00.000Z");
const later = new Date("2026-11-27T14:03:30.000Z");

const child = (sessionId: string, title: string, run: Partial<Run> | null) => ({
  session: { id: sessionId, title } as Session,
  run: run ? ({ report: null, endReason: null, ...run } as Run) : null,
});

const detail = (children: CallDetail["children"]): CallDetail => ({
  session: { id: "call-1", createdAt: at, endedAt: later, lastActivityAt: later } as Session,
  messages: [
    { id: "m1", authorKind: "owner", text: "Draft the reply and book it.", createdAt: at, idempotencyKey: null } as Message,
  ],
  children,
});

const workLines = (text: string | null) => text!.split("\n").slice(text!.split("\n").indexOf("Work started in the call:") + 1);

describe("the work in a call's write-up", () => {
  const o = { agentName: "Caller", timezone: "UTC", now: later };

  it("says work the call's end stopped was not finished, apart from work stopped during the call", () => {
    const d = detail([
      child("s1", "Check the invoices", { status: "succeeded", report: { summary: "Four are open." } }),
      child("s2", "Draft the reply", { status: "cancelled", endReason: "parent" }),
      child("s3", "Book it", { status: "cancelled", endReason: "user" }),
      child("s4", "Order lunch", { status: "running" }),
    ]);
    expect(workLines(transcriptText(d, o))).toEqual([
      "- Check the invoices: done. Four are open.",
      `- Draft the reply: ${STOPPED_AT_END}`,
      "- Book it: stopped before it finished.",
      "- Order lunch: still running.",
    ]);
    expect(STOPPED_AT_END).toBe("stopped when the call ended, not finished.");
  });

  it("work the hang-up asked to stop and still ending is said stopped, on the card too", () => {
    const d = detail([
      child("s1", "Draft the reply", { status: "running" }),
      child("s2", "Order lunch", { status: "running" }),
    ]);
    const stopped = new Set(["s1"]);
    expect(workLines(transcriptText(d, { ...o, stopped }))).toEqual([
      `- Draft the reply: ${STOPPED_AT_END}`,
      "- Order lunch: still running.",
    ]);
    expect(callCardFor(d, later, null, stopped).tasks).toEqual([
      { title: "Draft the reply", state: "stopped", sessionId: "s1" },
      { title: "Order lunch", state: "running", sessionId: "s2" },
    ]);
  });
});
