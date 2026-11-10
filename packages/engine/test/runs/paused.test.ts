// A paused agent takes no new work: a chat message, a run in a new session (an automation step,
// work handed over) and a run sent to its thread are all refused with the same reason, and no
// session is left behind. Resumed, it works again.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness } from "@polvo/kernel/testing";
import { listSessions, setAgentPaused } from "@polvo/db";

import { isEngineError } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const REASON = "Pia is paused, so it takes no new work. Resume it on its page first.";

async function refused(p: Promise<unknown>): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isEngineError(err, "agent_unavailable")).toBe(true);
  expect((err as Error).message).toBe(REASON);
  expect((err as { detail?: unknown }).detail).toEqual({ reason: "paused" });
}

describe.skipIf(!reachable)("a paused agent", () => {
  let db: TestDb;
  let t: TestEngine;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("refuses every way in, leaves nothing behind, and works again when resumed", async () => {
    const agent = await t.agent({ name: "Pia" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await t.db((d) => setAgentPaused(d, agent.id, true));
    const sessionsBefore = (await t.db((d) => listSessions(d))).length;

    await refused(t.engine.threads.send(t.space, ref.threadId, { text: "hi", origin: owner(t.ownerId) }));
    await refused(t.engine.runs.start(t.space, { agentId: agent.id, prompt: "go", origin: owner(t.ownerId) }));
    await refused(
      t.engine.runs.start(t.space, { agentId: agent.id, threadId: ref.threadId, prompt: "go", origin: owner(t.ownerId) }),
    );
    expect((await t.db((d) => listSessions(d))).length).toBe(sessionsBefore);

    await t.db((d) => setAgentPaused(d, agent.id, false));
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "hi", origin: owner(t.ownerId) });
    expect(sent.kind).toBe("started");
    if (sent.kind === "started") await t.done(sent.runId);
  });
});
