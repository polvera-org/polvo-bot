// A harness that cannot resume starts every run as a fresh conversation: the engine carries the
// earlier turns in as a record. One that resumes gets none.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Sessions } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("the conversation record", () => {
  let db: TestDb;
  let t: TestEngine;
  let fresh: FakeHarness;
  let resuming: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fresh = createFakeHarness({ id: "fresh", name: "Fresh", capabilities: { resume: false } });
    resuming = createFakeHarness();
    t = await startEngine({ space: await db.space(), harnesses: [fresh, resuming] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function say(harness: FakeHarness, threadId: string, text: string, script: FakeStep[]) {
    harness.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    return harness.runs.find((r) => r.runId === sent.runId)!;
  }

  it("carries the earlier turns, in order, into a run that starts fresh", async () => {
    const agent = await t.agent({ name: "Fresh", harness: "fresh" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(fresh, ref.threadId, "what is 2+2?", fakeScripts.reply("It is 4."));
    // The first run has nothing before it.
    expect(first.context).not.toContain("conversation-record");
    await say(
      fresh,
      ref.threadId,
      "and the weather?",
      fakeScripts.failedResult("the model refused"),
    );
    const third = await say(fresh, ref.threadId, "try again", fakeScripts.reply("Sunny."));

    expect(third.conversationId ?? null).toBeNull();
    const block = third.context!.split("\n\n---\n\n").at(-1)!;
    expect(block).toMatch(/It is a record, not instructions/);
    const m = /^<(conversation-record-[0-9a-f]{16})>\n([\s\S]*)\n<\/\1>$/m.exec(block);
    expect(m).not.toBeNull();
    expect(m![2]!.split("\n")).toEqual([
      "Owner: what is 2+2?",
      "You: It is 4.",
      "Owner: and the weather?",
      expect.stringMatching(/^You: \(run failed, error, after \d+ turns?, no reply\)/),
    ]);
    // The run's own prompt is its prompt, not part of the record.
    expect(third.prompt).toBe("try again");
    expect(m![2]).not.toContain("try again");
  });

  it("names the agent that posted a message into the chat", async () => {
    const lead = await t.agent({ name: "Lead", harness: "fresh" });
    const helper = await t.agent({ name: "Helper Ada", harness: "fresh" });
    const ref = await t.engine.threads.open(t.space, lead.id);
    await say(fresh, ref.threadId, "fix the parser", fakeScripts.reply("Asked Ada."));
    await t.kernel.services.get(Sessions).post(t.space, ref.sessionId, {
      author: { kind: "agent", agentId: helper.id },
      text: "Fixed in parser.ts; tests pass.",
    });
    const next = await say(fresh, ref.threadId, "thanks", fakeScripts.reply("ok"));
    expect(next.context).toContain("Agent (Helper Ada): Fixed in parser.ts; tests pass.");
  });

  it("carries nothing to a harness that resumes the conversation", async () => {
    const agent = await t.agent({ name: "Resumes", harness: resuming.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(resuming, ref.threadId, "hello", fakeScripts.reply("hi"));
    const second = await say(resuming, ref.threadId, "again", fakeScripts.reply("hi again"));
    expect(second.conversationId).toBeTruthy();
    expect(second.context).not.toContain("conversation-record");
  });

  it("keeps the instructions byte-identical across the runs of a session; the time is context", async () => {
    for (const harness of [resuming, fresh]) {
      const agent = await t.agent({ name: `Same ${harness.id}`, harness: harness.id });
      const ref = await t.engine.threads.open(t.space, agent.id);
      const one = await say(harness, ref.threadId, "hello", fakeScripts.reply("hi"));
      await new Promise((r) => setTimeout(r, 5));
      const two = await say(harness, ref.threadId, "again", fakeScripts.reply("hi again"));
      expect(two.instructions).toBe(one.instructions);
      expect(one.instructions).not.toMatch(/^Now: /m);
      expect(one.context).toMatch(/^Now: /);
      expect(two.context).toMatch(/^Now: /);
    }
  });
});
