// The one review queue (pr-proposals design 2.9): every source in one ordered list with one shape,
// blocking first, and one count of what waits on the owner. A child the old `ready` list missed
// (failed with changes, independent with a remote, a copy that could not be read) is listed too.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import {
  createAutomation,
  fireAutomation,
  getLiveReviewItem,
  getOrCreateRoutineThread,
  setChildState,
  updateWorkspace,
} from "@polvo/db";

import {
  approvalBlocks,
  approvalSource,
  childSource,
  compareEntries,
  createReviewQueue,
  proposalSource,
  reviewItemSource,
  waitingCount,
} from "../../src/index.js";
import type { QueueEntry, QueueSource } from "../../src/index.js";
import { childWait } from "../../src/orchestration/review.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import { family, leadRun, lines, put, startCrew, toolStep } from "../orchestration/support.js";
import type { Crew } from "../orchestration/support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));

function entry(over: Partial<QueueEntry> & { sourceId: string }): QueueEntry {
  return {
    id: `approval:${over.sourceId}`,
    kind: "approval",
    title: "t",
    from: { kind: "chat", threadId: null, agentId: null, label: "" },
    asks: "",
    details: [],
    actions: ["approve", "deny", "open"],
    link: "/review",
    blocking: false,
    problem: null,
    since: at(0),
    expiresAt: null,
    state: "waiting",
    ...over,
  };
}

describe("the queue's order and count", () => {
  it("lists blocking first, then the soonest expiry (none last), then the oldest", async () => {
    const sources: QueueSource[] = [
      {
        name: "a",
        entries: () =>
          Promise.resolve([
            entry({ sourceId: "old-none", since: at(1) }),
            entry({ sourceId: "late", since: at(9), expiresAt: at(50) }),
            entry({ sourceId: "blocking-late", blocking: true, expiresAt: at(40) }),
          ]),
      },
      {
        name: "b",
        entries: () =>
          Promise.resolve([
            entry({ sourceId: "soon", since: at(9), expiresAt: at(20) }),
            entry({ sourceId: "blocking-soon", blocking: true, expiresAt: at(30) }),
            entry({ sourceId: "older-none", since: at(0) }),
          ]),
      },
    ];
    const listed = await createReviewQueue(sources).list({ id: "s", schemaName: "s" } as never);
    expect(listed.map((e) => e.sourceId)).toEqual([
      "blocking-soon",
      "blocking-late",
      "soon",
      "late",
      "older-none",
      "old-none",
    ]);
    expect(compareEntries(listed[0]!, listed[0]!)).toBe(0);
  });

  it("counts what waits and has a decision; not what is in progress or only opens", () => {
    expect(
      waitingCount([
        entry({ sourceId: "a" }),
        entry({ sourceId: "b", state: "in_progress", actions: [] }),
        entry({ sourceId: "c", actions: ["open"] }),
        entry({ sourceId: "d", actions: ["close", "open"] }),
      ]),
    ).toBe(2);
    expect(waitingCount([])).toBe(0);
  });

  it("a run's approval and an automation step's block; a pull request card does not", () => {
    expect(approvalBlocks({ runId: "r", origin: { kind: "owner", userId: "u" } })).toBe(true);
    expect(
      approvalBlocks({
        runId: null,
        origin: { kind: "automation", automationId: "a", automationRunId: "r", nodeId: "n" },
      }),
    ).toBe(true);
    expect(
      approvalBlocks({
        runId: null,
        origin: { kind: "session_action", sessionId: "s", action: "pr" },
      }),
    ).toBe(false);
  });

  it("says why a child waits, or that it does not", () => {
    const v = {
      closed: false,
      kind: "stacked" as const,
      state: "reported" as const,
      files: 1,
      commits: 0,
      statusError: false,
      canOpenPr: false,
      prUrl: null,
    };
    expect(childWait(v)).toBe("merge");
    expect(childWait({ ...v, state: "stopped" })).toBe("merge");
    expect(childWait({ ...v, state: "failed" })).toBe("failed");
    expect(childWait({ ...v, files: 0 })).toBeNull();
    expect(childWait({ ...v, files: 0, statusError: true })).toBe("unreadable");
    expect(childWait({ ...v, state: "done", statusError: true })).toBeNull();
    expect(childWait({ ...v, closed: true })).toBeNull();
    expect(childWait({ ...v, state: "running" })).toBeNull();
    expect(childWait({ ...v, state: "in_review" })).toBeNull();
    expect(childWait({ ...v, kind: "scratch" })).toBeNull();
    const ind = { ...v, kind: "independent" as const };
    expect(childWait(ind)).toBeNull();
    expect(childWait({ ...ind, canOpenPr: true })).toBe("pr");
    expect(childWait({ ...ind, canOpenPr: true, prUrl: "https://x" })).toBeNull();
  });
});

describe.skipIf(!reachable)("the one review queue", () => {
  let db: TestDb;
  let t: Crew;

  const queue = () =>
    createReviewQueue([
      approvalSource(t.engine.approvals),
      reviewItemSource(t.orch.review),
      childSource(t.orch.review, undefined, t.engine.internals.actions.proposals),
      proposalSource(t.engine.internals.actions.proposals, t.engine.approvals),
    ]);
  const find = async (sourceId: string) =>
    (await queue().list(t.space)).find((e) => e.sourceId === sourceId);

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("lists a ready stacked child, linked to its lead's chat, and counts it", async () => {
    const f = await family(t);
    expect(await find(f.child.id)).toBeUndefined();
    put(f.childDir, "small.txt", lines(3));
    const e = (await find(f.child.id))!;
    expect(e).toMatchObject({
      id: `ready_child:${f.child.id}`,
      kind: "ready_child",
      from: {
        kind: "child",
        threadId: f.child.childThreadId,
        agentId: f.kid.id,
        label: f.child.title,
      },
      actions: ["merge", "close", "open"],
      link: `/chat/${f.leadThreadId}`,
      blocking: false,
      problem: null,
      expiresAt: null,
      state: "waiting",
    });
    expect(e.title).toMatch(new RegExp(`^Merge ${f.child.title} into `));
    expect(e.details).toContainEqual({ label: "Branch", value: f.childBranch });
    expect(waitingCount(await queue().list(t.space))).toBeGreaterThanOrEqual(1);

    await t.orch.merge(t.space, f.child.id, { by: { userId: t.ownerId } });
    expect(await find(f.child.id)).toBeUndefined();
  });

  it("lists a failed stacked child that changed files, saying it failed", async () => {
    const f = await family(t);
    put(f.childDir, "half.txt", lines(2));
    await t.db((d) => setChildState(d, f.child.id, "failed", { from: ["reported"] }));
    expect(await find(f.child.id)).toMatchObject({
      kind: "ready_child",
      problem: "Its run failed.",
      actions: ["merge", "close", "open"],
    });
    // Not in the old list: the web that reads `ready` offers no merge for it.
    expect((await t.orch.review.ready(t.space)).some((v) => v.id === f.child.id)).toBe(false);
  });

  it("says when a child's copy could not be read, instead of leaving it out", async () => {
    const f = await family(t);
    const sessions = t.engine.sessions;
    const real = sessions.status.bind(sessions);
    sessions.status = () => Promise.reject(new Error("unreadable"));
    try {
      const view = (await t.orch.child(t.space, f.child.id))!;
      expect(view).toMatchObject({ statusError: true, files: 0, commits: 0 });
      expect(await find(f.child.id)).toMatchObject({
        kind: "ready_child",
        problem: "Couldn't read its copy.",
        actions: ["close", "open"],
        state: "waiting",
      });
    } finally {
      sessions.status = real;
    }
    expect((await t.orch.child(t.space, f.child.id))!.statusError).toBe(false);
    expect(await find(f.child.id)).toBeUndefined();
  });

  it("lists a merge past a limit as approve, reject or send back, with the reasons in words", async () => {
    const f = await family(t);
    put(f.childDir, "big.txt", lines(1001));
    await leadRun(t, f.lead, [toolStep("merge_child", { child: f.child.id })]);
    const item = (await t.db((d) => getLiveReviewItem(d, f.child.id)))!;
    const e = (await find(item.id))!;
    expect(e).toMatchObject({
      id: `merge:${item.id}`,
      kind: "merge",
      actions: ["approve", "reject", "send_back", "open"],
      link: `/chat/${f.leadThreadId}`,
      state: "waiting",
    });
    expect(e.details).toContainEqual({ label: "Why", value: "too many changed lines" });
    // The child is in review: it is listed once, as the item.
    expect(await find(f.child.id)).toBeUndefined();
  });

  it("lists a running chat's tool permission first, as blocking, linked to its chat", async () => {
    const poster = await t.member("Poster", { allowedTools: ["test_post"] });
    t.script(poster, fakeScripts.approval("test_post", { text: "hello" }));
    const sent = await t.ask(poster);
    const [pending] = await until(async () => {
      const list = await t.engine.approvals.list(t.space, {
        status: "pending",
        threadId: sent.threadId,
      });
      return list.length > 0 ? list : null;
    }, "the approval");
    const listed = await queue().list(t.space);
    expect(listed[0]).toMatchObject({
      id: `approval:${pending!.id}`,
      kind: "approval",
      sourceId: pending!.id,
      title: "Post",
      asks: 'Post "hello"',
      from: { kind: "chat", threadId: sent.threadId, agentId: poster.id, label: poster.name },
      actions: ["approve", "deny", "open"],
      link: `/chat/${sent.threadId}`,
      blocking: true,
      state: "waiting",
    });
    expect(listed[0]!.expiresAt).toBeInstanceOf(Date);
    const before = waitingCount(listed);

    await t.engine.approvals.decide(t.space, pending!.id, "deny", {
      userId: t.ownerId,
      via: "app",
    });
    await t.done(sent.runId);
    const after = await queue().list(t.space);
    expect(after.some((e) => e.sourceId === pending!.id)).toBe(false);
    expect(waitingCount(after)).toBe(before - 1);
  });

  it("lists an automation step's approval as blocking, named after the automation, linked to its run", async () => {
    const { automation, run } = await t.db(async (d) => {
      const a = await createAutomation(d, { name: "Review and fix PRs" });
      await getOrCreateRoutineThread(d, a.id);
      const fired = await fireAutomation(d, {
        automationId: a.id,
        triggerType: "manual",
        triggerKey: "queue-test",
      });
      return { automation: a, run: fired!.run };
    });
    const { approvalId } = await t.engine.approvals.request(t.space, {
      origin: {
        kind: "automation",
        automationId: automation.id,
        automationRunId: run.id,
        nodeId: "escalate",
      },
      action: "Fix on acme/repo#45",
      summary: "Two findings need a person.",
      binding: {},
      expiresInMs: 3_600_000,
    });
    const e = (await find(approvalId))!;
    expect(e).toMatchObject({
      kind: "approval",
      title: "Fix on acme/repo#45",
      from: { kind: "automation", agentId: null, label: "Review and fix PRs" },
      link: `/automations/${automation.id}/runs/${run.id}`,
      blocking: true,
      state: "waiting",
    });
    expect(e.from.threadId).not.toBeNull();
    await t.engine.approvals.cancel(t.space, [approvalId]);
    expect(await find(approvalId)).toBeUndefined();
  });

  it("lists an independent child with changes and a remote as its own pull request", async () => {
    const remote = path.join(t.dataDir, "remotes", `${Math.random().toString(36).slice(2)}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await t.db((d) => updateWorkspace(d, t.ws.id, { remoteUrl: remote }));
    try {
      const f = await family(t, { base: "branch" });
      expect(f.child.kind).toBe("independent");
      expect(await find(f.child.id)).toBeUndefined();
      put(f.childDir, "feature.txt", "independent work\n");
      const e = (await find(f.child.id))!;
      expect(e).toMatchObject({
        id: `child_pr:${f.child.id}`,
        kind: "child_pr",
        title: `Pull request for ${f.child.title}`,
        actions: ["merge", "close", "open"],
        link: `/chat/${f.leadThreadId}`,
        state: "waiting",
      });
      // Asked for: the child is in review and its pull request proposal is the entry, from the
      // child, on its lead's chat, not holding any run.
      await t.orch.merge(t.space, f.child.id, { by: { userId: t.ownerId } });
      const proposals = t.engine.internals.actions.proposals;
      const [p] = await proposals.forThread(t.space, f.leadThreadId);
      expect(await find(f.child.id)).toBeUndefined();
      const e2 = (await find(p!.id))!;
      expect(e2).toMatchObject({
        id: `proposal:${p!.id}`,
        kind: "proposal",
        from: { kind: "child", threadId: f.child.childThreadId, label: f.child.title },
        link: `/chat/${f.leadThreadId}`,
        actions: ["approve", "reject", "open"],
        blocking: false,
        state: "waiting",
      });
      // The owner asked for it, but its text is the child's writeup: an agent's, unverified.
      expect(e2.details).toContainEqual({
        label: "Proposed by",
        value: expect.stringMatching(/^Written by .+\. Unverified\.$/),
      });
      expect(waitingCount(await queue().list(t.space))).toBeGreaterThan(0);
      await proposals.decide(t.space, p!.id, { decision: "reject", by: { userId: t.ownerId } });
      expect(await find(p!.id)).toBeUndefined();
      await until(
        async () => (await find(f.child.id))?.kind === "child_pr",
        "the child to wait again",
      );
      // Without a remote there is nowhere to push: not listed.
      await t.db((d) => updateWorkspace(d, t.ws.id, { remoteUrl: null }));
      expect(await find(f.child.id)).toBeUndefined();
    } finally {
      await t.db((d) => updateWorkspace(d, t.ws.id, { remoteUrl: null }));
    }
  });
});
