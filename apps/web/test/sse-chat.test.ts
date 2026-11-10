import type { RunEvent } from "@polvo/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  createSession,
  getSession,
  listAgents,
  listSpaces,
  sendMessage,
  subscribeRun,
} from "../src/api";
import { applyRunEvent, newLiveRun, replayRun } from "../src/routes/chat/liveRun";
import { buildTranscript } from "../src/routes/chat/transcript";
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
  return { session, run: sent.run };
}

describe("subscribeRun on the mock", () => {
  it("streams a whole run, in seq order, and ends on the terminal status", async () => {
    const { run } = await startChat("Hello there");
    const { events, reason } = await collect(run.id);
    expect(reason).toBe("terminal");
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.some((e) => e.type === "text.delta")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "run.status", status: "succeeded" });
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

  it("history replays to exactly what the live view drew", async () => {
    const { session, run } = await startChat("Hello there");
    const { events } = await collect(run.id);
    const live = events.reduce(applyRunEvent, newLiveRun(run.id));

    const detail = await getSession(session.id);
    const transcript = buildTranscript(detail, null);
    expect(transcript.map((t) => t.kind)).toEqual(["user", "assistant"]);
    const replayed = transcript[1]!.kind === "assistant" ? transcript[1]!.run : null;
    expect(replayed).toEqual(live);
    // While live, the run is left out of history so it is not drawn twice.
    expect(buildTranscript(detail, run.id).map((t) => t.kind)).toEqual(["user"]);
  });
});

describe("liveRun reducer", () => {
  const ev = (seq: number, body: Record<string, unknown>) =>
    ({ runId: "r", seq, ...body }) as RunEvent;

  it("is idempotent by seq and merges deltas", () => {
    const events = [
      ev(1, { type: "run.status", status: "running" }),
      ev(2, { type: "text.delta", messageId: "m", text: "Hel" }),
      ev(3, { type: "text.delta", messageId: "m", text: "lo" }),
      ev(4, { type: "text.done", messageId: "m" }),
    ];
    const once = events.reduce(applyRunEvent, newLiveRun("r"));
    const twice = [...events, ...events].reduce(applyRunEvent, newLiveRun("r"));
    expect(twice).toEqual(once);
    expect(once.blocks).toEqual([{ kind: "text", id: "m", text: "Hello", done: true }]);
    expect(replayRun("r", events)).toEqual(once);
  });

  it("ignores events for another run", () => {
    const r = applyRunEvent(newLiveRun("r"), {
      ...ev(1, { type: "text.done", messageId: "m" }),
      runId: "x",
    });
    expect(r.lastSeq).toBe(0);
  });
});
