import { describe, expect, it } from "vitest";

import { teamOf } from "../src/routes/chat/Home";

const agents = [
  { id: "a", directChat: true },
  { id: "b", directChat: true },
  { id: "hidden", directChat: false },
];
const chat = (id: string, agentId: string, state: "idle" | "working" | "waiting_approval", isDefault = true) => ({
  id,
  kind: "agent" as const,
  agentId,
  state,
  isDefault,
});

describe("the home screen's team", () => {
  it("shows one face per agent, however many chats it has", () => {
    const team = teamOf([chat("a1", "a", "idle"), chat("a2", "a", "idle", false), chat("b1", "b", "idle"), chat("b2", "b", "idle", false)], agents);
    expect(team.map((m) => m.thread.id)).toEqual(["a1", "b1"]);
  });

  it("opens the chat that most needs a look, and puts that agent first", () => {
    const team = teamOf([chat("a1", "a", "idle"), chat("b1", "b", "idle"), chat("b2", "b", "waiting_approval", false)], agents);
    expect(team.map((m) => m.thread.id)).toEqual(["b2", "a1"]);
  });

  it("leaves out routines' chats and agents without a direct chat", () => {
    const team = teamOf([{ ...chat("r", "a", "idle"), kind: "routine" as const }, chat("h", "hidden", "idle")], agents);
    expect(team).toEqual([]);
  });
});
