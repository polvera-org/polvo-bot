import type { RunEvent } from "@polvo/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createSession, listAgents, listSpaces, sendMessage, subscribeRun } from "../src/api";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

afterEach(() => setActiveSpaceId(null));

function collect(runId: string, after = 0) {
  return new Promise<{ events: RunEvent[]; reason: string }>((resolve) => {
    const events: RunEvent[] = [];
    subscribeRun(
      runId,
      { onEvent: (e) => events.push(e), onEnd: (reason) => resolve({ events, reason }) },
      { after, retryDelayMs: 1, maxRetries: 1 },
    );
  });
}

async function startChat(text: string) {
  startMockServer();
  const spaces = await listSpaces();
  setActiveSpaceId(spaces[0]!.id);
  const agents = await listAgents();
  const agent = agents.find((a) => a.directChat) ?? agents[0]!;
  const session = await createSession({ agentId: agent.id });
  const sent = await sendMessage(session.id, text);
  return { session, run: sent.run! };
}

describe("subscribeRun on the mock", () => {
  it("streams a whole run, in seq order, and ends on the terminal status", async () => {
    const { run } = await startChat("Hello there");
    const { events, reason } = await collect(run.id);
    expect(reason).toBe("terminal");
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.some((e) => e.type === "text.delta")).toBe(true);
    // The kernel's order: usage, then the report, then the terminal status.
    expect(events.slice(-3).map((e) => e.type)).toEqual(["usage", "report", "run.status"]);
    expect(events.at(-1)).toMatchObject({ type: "run.status", status: "succeeded" });
    expect(events.every((e) => typeof e.at === "string")).toBe(true);
  });

  it("resumes after a seq without repeating events", async () => {
    const { run } = await startChat("Hello there");
    const all = (await collect(run.id)).events;
    const tail = (await collect(run.id, 3)).events;
    expect(tail.map((e) => e.seq)).toEqual(all.slice(3).map((e) => e.seq));
  });

  it("gives up on an unknown run", async () => {
    startMockServer();
    const spaces = await listSpaces();
    setActiveSpaceId(spaces[0]!.id);
    const { reason } = await collect("00000000-0000-4000-8000-000000000000");
    expect(reason).toBe("lost");
  });
});
