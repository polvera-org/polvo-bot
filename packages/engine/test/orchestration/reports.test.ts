// Reports (design 2.3, 11.5): stored on the child's row, delivered to the lead only when its chat
// is idle, in one host message per batch, and never lost to a report that lands mid-delivery.
import { existsSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import { getChild, getSession, getThread, listSessionRuns, storeChildReport } from "@polvo/db";
import type { Message } from "@polvo/db";

import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import {
  gated,
  gitIn,
  outputOf,
  refusalOf,
  reply,
  spawnStep,
  startCrew,
  toolStep,
} from "./support.js";
import type { Crew } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** The host's report messages in a chat (author `system` with a `child_note` card). */
const reportsIn = (messages: Message[]) =>
  messages.filter(
    (m) => m.authorKind === "system" && (m.card as { kind?: string } | null)?.kind === "child_note",
  );

describe.skipIf(!reachable)("reports", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 600 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("stores a report while the lead runs and delivers it once, when the lead is idle", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    // The lead keeps working until the test lets it end.
    let leadGo = false;
    t.script(
      lead,
      gated(
        [spawnStep({ agent: kid.name, task: "fix the bug", title: "bugfix" })],
        () => leadGo,
        fakeScripts.slow(200),
      ),
    );
    // It changes a file, so it has work to merge: `reported`.
    t.script(kid, [{ writeFile: { path: "a.ts", content: "fixed\n" } }, ...reply("Fixed the bug in a.ts.")]);
    const sent = await t.ask(lead);
    const child = await t.childOf(sent.threadId, "bugfix");
    // The child is done while the lead still works: stored, not delivered.
    await until(async () => (await t.db((d) => getChild(d, child.id)))?.reportedAt, "the report");
    const stored = (await t.db((d) => getChild(d, child.id)))!;
    expect(stored.state).toBe("reported");
    expect(stored.report).toBe("Fixed the bug in a.ts.");
    expect(stored.deliveredAt).toBeNull();
    expect(reportsIn(await t.messages(sent.threadId))).toHaveLength(0);

    leadGo = true;
    await t.done(sent.runId);
    await t.settle();
    const delivered = reportsIn(await t.messages(sent.threadId));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain("Host message: news from your children.");
    expect(delivered[0]!.text).toContain(
      `## bugfix (${child.id.slice(0, 8)}, ${kid.name}): reported`,
    );
    expect(delivered[0]!.text).toContain("Fixed the bug in a.ts.");
    expect(delivered[0]!.card).toMatchObject({
      kind: "child_note",
      entries: [
        {
          childId: child.id,
          childThreadId: child.childThreadId,
          agentId: kid.id,
          title: "bugfix",
          state: "reported",
          summary: "Fixed the bug in a.ts.",
        },
      ],
    });
    expect((await t.db((d) => getChild(d, child.id)))!.deliveredAt).not.toBeNull();
    // The message woke the lead: a run of its own (author system), which ended.
    const runs = await t.db((d) => listSessionRuns(d, sent.sessionId));
    expect(runs).toHaveLength(2);
    expect(runs[1]!.origin).toBe("delegation");
  });

  it("a child that answered without changing its copy is done; one with changes is reported", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    t.script(lead, [
      spawnStep({ agent: kid.name, task: "research only", title: "reader" }),
      spawnStep({ agent: kid.name, task: "write it down", title: "writer" }),
      ...reply(),
    ]);
    t.script(kid, reply("Here is what I found."));
    t.script(kid, [{ writeFile: { path: "notes.md", content: "found\n" } }, ...reply("Wrote notes.md.")]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const reader = await t.childOf(sent.threadId, "reader");
    const writer = await t.childOf(sent.threadId, "writer");
    const stateOf = async (id: string) => (await t.db((d) => getChild(d, id)))?.state;
    await until(async () => (await stateOf(reader.id)) === "done" || undefined, "reader done");
    await until(async () => (await stateOf(writer.id)) === "reported" || undefined, "writer reported");
    await t.settle();
    const read = (await t.db((d) => getChild(d, reader.id)))!;
    expect(read.report).toBe("Here is what I found.");
    expect(read.closedAt).toBeNull();
    // Nothing to merge: the lead's merge_child says so, and the views agree.
    const views = await t.orch.children(t.space, sent.threadId);
    expect(views.find((v) => v.id === reader.id)).toMatchObject({ state: "done", files: 0, commits: 0 });
    expect(views.find((v) => v.id === writer.id)).toMatchObject({ state: "reported", files: 1 });
    await expect(
      t.orch.merge(t.space, reader.id, { by: { userId: t.ownerId } }),
    ).rejects.toMatchObject({ detail: { reason: "nothing_to_merge" } });
  });

  it("keeps a report that lands while a delivery is being sent, and sends it next", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    t.script(lead, [spawnStep({ agent: kid.name, task: "first", title: "racy" }), ...reply()]);
    t.script(kid, reply("first news"));
    const threads = t.engine.threads;
    const real = threads.send.bind(threads);
    let raced = false;
    threads.send = async (space, threadId, msg) => {
      if (!raced && msg.card && (msg.card as { kind?: string }).kind === "child_note") {
        raced = true;
        const entry = (msg.card as { entries: { childId: string }[] }).entries[0]!;
        // Between `flush` reading the rows and marking them delivered.
        await t.db((d) => storeChildReport(d, entry.childId, "late news", { append: true }));
      }
      return real(space, threadId, msg);
    };
    try {
      const sent = await t.ask(lead);
      await t.done(sent.runId);
      await t.settle();
      const delivered = reportsIn(await t.messages(sent.threadId));
      expect(raced).toBe(true);
      expect(delivered).toHaveLength(2);
      expect(delivered[0]!.text).toContain("first news");
      expect(delivered[0]!.text).not.toContain("late news");
      expect(delivered[1]!.text).toContain("late news");
      const child = await t.childOf(sent.threadId, "racy");
      expect(child.deliveredAt).not.toBeNull();
    } finally {
      threads.send = real;
    }
  });

  it("message_child waits for a busy child, which then reports once, after its second run", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    t.script(lead, [
      spawnStep({ agent: kid.name, task: "long job", title: "long" }),
      toolStep("message_child", { child: "long", text: "Also update the README." }),
      ...reply(),
    ]);
    // The kid's first run is still working when the lead's message_child has answered.
    t.script(
      kid,
      gated(
        () => t.results("message_child", (i) => i.child === "long").length > 0,
        fakeScripts.slow(200, 50, "first part done"),
      ),
    );
    t.script(kid, reply("README updated too."));
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    expect(
      outputOf<{ queued: boolean }>(t.results("message_child", (i) => i.child === "long")[0])
        .queued,
    ).toBe(true);
    await t.settle();
    const child = await t.childOf(sent.threadId, "long");
    const childRuns = await t.db(async (d) => {
      const thread = await getThread(d, child.childThreadId);
      return listSessionRuns(d, thread!.currentSessionId!);
    });
    expect(childRuns).toHaveLength(2);
    expect(t.fake.runs.find((r) => r.runId === childRuns[1]!.id)!.prompt).toBe(
      "Also update the README.",
    );
    const delivered = reportsIn(await t.messages(sent.threadId));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain("README updated too.");
    expect(delivered[0]!.text).not.toContain("first part done");
  });

  it("stop_child stops a working child; with discard it leaves no copy and keeps the branch", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    // The lead stops them once both wrote their file and work on.
    let written = 0;
    t.script(
      lead,
      gated(
        [
          spawnStep({ agent: kid.name, task: "hang a", title: "keep" }),
          spawnStep({ agent: kid.name, task: "hang b", title: "drop" }),
        ],
        () => written === 2,
        [
          toolStep("stop_child", { child: "keep" }),
          toolStep("stop_child", { child: "drop", discard: true }),
          toolStep("stop_child", { child: "drop" }),
          toolStep("message_child", { child: "nobody", text: "hi" }),
          ...reply(),
        ],
      ),
    );
    for (let i = 0; i < 2; i++)
      t.script(
        kid,
        gated(
          [{ writeFile: { path: "work.txt", content: "half done\n" } }],
          () => void (written += 1),
          fakeScripts.hang(),
        ),
      );
    const sent = await t.ask(lead);
    await t.done(sent.runId, 40_000);
    await t.settle();

    expect(outputOf(t.results("stop_child", (i) => i.child === "keep")[0])).toEqual({
      state: "stopped",
      closed: false,
    });
    expect(
      outputOf(t.results("stop_child", (i) => i.child === "drop" && i.discard === true)[0]),
    ).toEqual({
      state: "stopped",
      closed: true,
    });
    expect(
      refusalOf(t.results("stop_child", (i) => i.child === "drop" && !i.discard)[0]).reason,
    ).toBe("closed");
    const unknown = refusalOf(t.results("message_child", (i) => i.child === "nobody")[0]);
    expect(unknown.reason).toBe("unknown_child");
    expect(unknown.message).toContain("keep");

    const dropped = await t.childOf(sent.threadId, "drop");
    expect(dropped.closedAt).not.toBeNull();
    const { thread, session } = await t.db(async (d) => {
      const th = await getThread(d, dropped.childThreadId);
      return { thread: th, session: await getSession(d, th!.currentSessionId!) };
    });
    expect(thread!.archivedAt).not.toBeNull();
    expect(session!.checkoutPath).toBeNull();
    // The branch stays, with the child's work committed on it.
    const rt = await t.engine.internals.spaces.resolve(t.space);
    const mirror = t.engine.internals.spaces.paths(rt).mirror(t.ws.id);
    const tip = gitIn(mirror, "rev-parse", `refs/heads/${session!.branch}`);
    expect(gitIn(mirror, "show", `${tip}:work.txt`)).toBe("half done");
    const kept = await t.childOf(sent.threadId, "keep");
    expect(kept.state).toBe("stopped");
    expect(kept.closedAt).toBeNull();
    const keptSession = await t.db(async (d) =>
      getSession(d, (await getThread(d, kept.childThreadId))!.currentSessionId!),
    );
    expect(existsSync(keptSession!.checkoutPath!)).toBe(true);
    // The lead stopped them itself: it is not woken with news about it.
    expect(reportsIn(await t.messages(sent.threadId))).toHaveLength(0);
  });
});

// The batch window without wall time (review m10): the test holds the batch timer and fires it
// itself, once both reports are stored. The children start their reply only after the lead's own
// idle delivery has run, so that delivery cannot take one report alone.
describe.skipIf(!reachable)("reports: the batch window", () => {
  let db: TestDb;
  let t: Crew;
  const fired: (() => void)[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({
      space: await db.space(),
      orchestration: {
        timer: (fn) => {
          fired.push(fn);
          return {
            cancel: () => {
              const i = fired.indexOf(fn);
              if (i >= 0) fired.splice(i, 1);
            },
          };
        },
      },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("puts two reports that arrive within the batch window into one message", async () => {
    const lead = await t.lead();
    const a = await t.member("Ann");
    const b = await t.member("Bob");
    await t.line(lead, a, b);
    t.script(lead, [
      spawnStep({ agent: a.name, task: "part a", title: "part a" }),
      spawnStep({ agent: b.name, task: "part b", title: "part b" }),
      ...reply("both started"),
    ]);
    let go = false;
    t.script(a, gated(() => go, reply("a is done")));
    t.script(b, gated(() => go, reply("b is done")));

    // Notice the lead's own idle delivery (it reads the lead's queue on its way).
    const threads = t.engine.threads;
    const realQueued = threads.queued.bind(threads);
    let leadFlushed = false;
    let leadThreadId = "";
    threads.queued = async (space, threadId) => {
      if (threadId === leadThreadId) leadFlushed = true;
      return realQueued(space, threadId);
    };
    try {
      const sent = await t.ask(lead);
      leadThreadId = sent.threadId;
      await t.engine.runs.wait(t.space, sent.runId, { timeoutMs: 15_000 });
      await until(() => leadFlushed || undefined, "the lead's own idle delivery");
      await t.orch.idle();
      expect(reportsIn(await t.messages(sent.threadId))).toHaveLength(0);

      go = true;
      const ca = await t.childOf(sent.threadId, "part a");
      const cb = await t.childOf(sent.threadId, "part b");
      for (const c of [ca, cb])
        await until(async () => (await t.db((d) => getChild(d, c.id)))?.reportedAt, "a report");
      expect(fired).toHaveLength(1);
      expect(reportsIn(await t.messages(sent.threadId))).toHaveLength(0);

      fired.shift()!();
      await t.settle();
      const delivered = reportsIn(await t.messages(sent.threadId));
      expect(delivered).toHaveLength(1);
      expect(delivered[0]!.text).toContain("a is done");
      expect(delivered[0]!.text).toContain("b is done");
      expect((delivered[0]!.card as { entries: unknown[] }).entries).toHaveLength(2);
    } finally {
      threads.queued = realQueued;
    }
  });
});
