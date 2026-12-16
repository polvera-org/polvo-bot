import { describe, expect, it } from "vitest";

import { homeEntries, teamOf } from "../src/routes/chat/Home";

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

  it("shows an agent working in a chat other than its main one as working (#486)", () => {
    const team = teamOf([chat("a1", "a", "idle"), chat("a2", "a", "idle", false), chat("a3", "a", "working", false)], agents);
    expect(team.map((m) => [m.thread.id, m.thread.state])).toEqual([["a3", "working"]]);
  });

  it("leaves out routines' chats and agents without a direct chat", () => {
    const team = teamOf([{ ...chat("r", "a", "idle"), kind: "routine" as const }, chat("h", "hidden", "idle")], agents);
    expect(team).toEqual([]);
  });
});

describe("the home screen's order", () => {
  const team = [
    { thread: "t-a", agent: { id: "a" } },
    { thread: "t-b", agent: { id: "b" } },
  ];
  const newcomers = [{ id: "n" }];
  const ids = (s: readonly string[]) => homeEntries(team, newcomers, s).map((e) => e.agent.id);

  it("is today's order with nothing stored", () => {
    expect(ids([])).toEqual(["a", "b", "n"]);
  });

  it("follows the sidebar order, newcomers included", () => {
    expect(ids(["n", "b", "a"])).toEqual(["n", "b", "a"]);
  });

  it("puts agents the stored list does not name last, and ignores unknown ids", () => {
    expect(ids(["ghost", "b"])).toEqual(["b", "a", "n"]);
  });
});
