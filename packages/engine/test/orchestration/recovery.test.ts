// After a restart (design 2.4, 11.6): busy children fail with a restart report the lead gets,
// a report message left in the lead's queue starts (an owner's waiting message does not), and
// what a crash inside `spawn` left behind is cleaned up.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import {
  appendMessage,
  createChild,
  ensureCurrentSegment,
  getChild,
  getMessage,
  getThread,
} from "@polvo/db";
import type { Message } from "@polvo/db";

import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import { reply, spawnStep, startCrew } from "./support.js";
import type { Crew } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const reportsIn = (messages: Message[]) =>
  messages.filter(
    (m) => m.authorKind === "system" && (m.card as { kind?: string } | null)?.kind === "child_note",
  );

describe.skipIf(!reachable)("orchestration after a restart", () => {
  let db: TestDb;
  let before: Crew;
  let t: Crew;
  let leadThreadId: string;
  let busyChildId: string;

  beforeAll(async () => {
    db = await openTestDb();
    const space = await db.space();
    before = await startCrew({ space });
    // A lead whose child is still working when the process dies.
    const lead = await before.lead("Restart lead");
    const kid = await before.member("Restart kid");
    await before.line(lead, kid);
    before.script(lead, [
      spawnStep({ agent: kid.name, task: "work forever", title: "forever" }),
      ...reply(),
    ]);
    before.script(kid, fakeScripts.hang());
    const sent = await before.ask(lead);
    leadThreadId = sent.threadId;
    // Not `done`: that waits for every run to end, and the child never does.
    await before.engine.runs.wait(space, sent.runId, { timeoutMs: 15_000 });
    const child = await before.childOf(leadThreadId, "forever");
    busyChildId = child.id;
    await until(
      async () => (await before.db((d) => getChild(d, child.id)))?.state === "running",
      "the child to run",
    );
    before.orch.dispose();
    before.crash();
    t = await startCrew({ space, dataDir: before.dataDir, ws: before.ws });
  });
  afterAll(async () => {
    await t?.dispose();
    await before?.dispose();
    await db?.cleanup();
  });

  it("fails a child that was working and delivers its restart report", async () => {
    await t.settle();
    const child = (await t.db((d) => getChild(d, busyChildId)))!;
    expect(child.state).toBe("failed");
    expect(child.deliveredAt).not.toBeNull();
    const delivered = reportsIn(await t.messages(leadThreadId));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain(
      "A restart stopped this child before it finished. What it did so far is in its copy. Use message_child to let it continue.",
    );
  });

  it("starts a report message left in the lead's queue, and leaves an older owner message waiting", async () => {
    const ids = await t.db(async (d) => {
      const s = await ensureCurrentSegment(d, leadThreadId);
      const ownerMsg = await appendMessage(d, {
        sessionId: s.id,
        author: { kind: "owner", ref: t.ownerId },
        text: "an owner's message from before the restart",
        status: "queued",
      });
      const hostMsg = await appendMessage(d, {
        sessionId: s.id,
        author: { kind: "system", ref: busyChildId },
        text: "Host message: news from your children. (left over)",
        card: { kind: "child_note", entries: [] },
        status: "queued",
      });
      return { owner: ownerMsg.message.id, host: hostMsg.message.id };
    });
    await t.engine.openSpace(t.space);
    await t.settle();
    const [owner, host] = await t.db(async (d) => [
      await getMessage(d, ids.owner),
      await getMessage(d, ids.host),
    ]);
    expect(host!.status).toBe("sent");
    expect(host!.runId).not.toBeNull();
    expect(owner!.status).toBe("queued");
  });

  it("archives a child chat a crash inside spawn left without a row, and tells the lead about a child that never got its task", async () => {
    const lead = await t.lead("Orphan lead");
    const kid = await t.member("Orphan kid");
    const leadRef = await t.engine.threads.open(t.space, lead.id);
    const orphan = await t.engine.threads.create(t.space, kid.id, {
      origin: "child",
      parentThreadId: leadRef.threadId,
      title: "orphan",
    });
    const untasked = await t.engine.threads.create(t.space, kid.id, {
      origin: "child",
      parentThreadId: leadRef.threadId,
      title: "untasked",
    });
    const row = await t.db((d) =>
      createChild(d, {
        parentThreadId: leadRef.threadId,
        childThreadId: untasked.threadId,
        kind: "stacked",
        title: "untasked",
        task: "never sent",
        baseSha: null,
        grants: { tools: [], credentials: [] },
        spawnedByRunId: null,
      }),
    );
    await t.engine.openSpace(t.space);
    await t.settle();
    const archived = await t.db((d) => getThread(d, orphan.threadId));
    expect(archived!.archivedAt).not.toBeNull();
    const child = (await t.db((d) => getChild(d, row.id)))!;
    expect(child.state).toBe("failed");
    expect(child.report).toBe(
      "A restart happened before this child got its task. Send the task again with message_child.",
    );
    const delivered = reportsIn(await t.messages(leadRef.threadId));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain("before this child got its task");
  });
});
