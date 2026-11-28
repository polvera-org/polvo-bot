import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Approvals } from "@polvo/kernel";
import type { ApprovalDraft, Origin } from "@polvo/kernel";
import { createFakeHarness } from "@polvo/kernel/testing";
import { createAutomation, createRun, createSession, fireAutomation } from "@polvo/db";

import type { ApprovalView } from "../../src/index.js";
import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "sk-live-9f8e7d6c5b4a39281706f5e4d3c2b1a0";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!reachable)("approvals", () => {
  let db: TestDb;
  let t: TestEngine;
  let origin: Origin & { kind: "automation" };
  let resolved: ApprovalView[] = [];

  const draft = (over: Partial<ApprovalDraft> = {}): ApprovalDraft => ({
    origin,
    tool: "post",
    action: "Post",
    summary: "Post a thing",
    binding: { text: "a thing" },
    expiresInMs: 60_000,
    ...over,
  });
  const by = (via: "app" | "channel" = "app") => ({ userId: t.ownerId, via });

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({
      space: await db.space(),
      harnesses: [createFakeHarness()],
      secrets: [SECRET],
    });
    const automation = await createAutomation(t.space, { name: "Auto" });
    const fired = await fireAutomation(t.space, {
      automationId: automation.id,
      triggerType: "manual",
      triggerKey: "k",
    });
    origin = {
      kind: "automation",
      automationId: automation.id,
      automationRunId: fired!.run.id,
      nodeId: "n1",
    };
    t.engine.approvals.onResolved((_s, a) => void resolved.push(a));
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("is what the kernel's Approvals key provides", () => {
    expect(t.kernel.services.get(Approvals)).toBe(t.engine.approvals);
  });

  it("stores exactly what will be done, with secrets masked in what is shown", async () => {
    const { approvalId } = await t.engine.approvals.request(
      t.space,
      draft({
        summary: `Post with ${SECRET}`,
        details: [{ label: "Header", value: `Bearer ${SECRET}` }],
        binding: { text: "hello", to: "#launch" },
      }),
    );
    const a = await t.engine.approvals.get(t.space, approvalId);
    expect(a).toMatchObject({
      status: "pending",
      tool: "post",
      action: "Post",
      binding: { text: "hello", to: "#launch" },
      origin,
    });
    expect(JSON.stringify(a)).not.toContain(SECRET);
    expect(new Date(a.expiresAt).getTime()).toBeGreaterThan(Date.now() + 50_000);
    const listed = await t.engine.approvals.list(t.space, {
      status: "pending",
      automationRunId: origin.automationRunId,
    });
    expect(listed.map((x) => x.id)).toContain(approvalId);
    await t.engine.approvals.cancel(t.space, [approvalId]);
    expect((await t.engine.approvals.get(t.space, approvalId)).status).toBe("cancelled");
  });

  it("names the root of the run that asked: a helper's approval names its lead's run", async () => {
    const agent = await t.agent({ name: "Lead" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const insert = async (sessionId: string, parent: string | null) => {
      const r = await createRun(t.space, {
        sessionId,
        agentId: agent.id,
        harness: "fake",
        parentRunId: parent,
        rootRunId: parent,
        depth: parent ? 1 : 0,
      });
      if (!r.ok) throw new Error("could not insert the run");
      return r.run.id;
    };
    const lead = await insert(ref.sessionId, null);
    const child = await createSession(t.space, {
      agentId: agent.id,
      parentSessionId: ref.sessionId,
      rootSessionId: ref.sessionId,
      depth: 1,
      originKind: "delegation",
      originRef: { kind: "delegation", parentRunId: lead },
    });
    const helper = await insert(child.id, lead);
    const asked = (runId: string) =>
      t.engine.approvals.requestForRun(
        t.space,
        draft({ origin: { kind: "delegation", parentRunId: lead }, sessionId: child.id }),
        { runId, threadId: null },
      );
    const own = await asked(lead);
    const helpers = await asked(helper);
    expect(own).toMatchObject({ runId: lead, rootRunId: lead });
    expect(helpers).toMatchObject({ runId: helper, rootRunId: lead });
    // Read again (no cache once settled): the same root.
    await t.engine.approvals.cancel(t.space, [own.id, helpers.id]);
    expect((await t.engine.approvals.get(t.space, helpers.id)).rootRunId).toBe(lead);
    // An approval no run asked for has no root.
    const { approvalId } = await t.engine.approvals.request(t.space, draft());
    expect((await t.engine.approvals.get(t.space, approvalId)).rootRunId).toBeNull();
    await t.engine.approvals.cancel(t.space, [approvalId]);
  });

  it("idle() waits for the listeners of a decision, so what they write is there after it", async () => {
    let finished = false;
    const slow = t.engine.approvals.onResolved(async () => {
      await sleep(150);
      finished = true;
    });
    try {
      const { approvalId } = await t.engine.approvals.request(t.space, draft());
      await t.engine.approvals.decide(t.space, approvalId, "deny", by());
      await t.engine.idle();
      expect(finished).toBe(true);
    } finally {
      void slow.dispose();
    }
  });

  it("the first decision wins when many arrive at once", async () => {
    for (let round = 0; round < 5; round += 1) {
      resolved = [];
      const { approvalId } = await t.engine.approvals.request(t.space, draft());
      const waiters = [0, 1, 2].map(() =>
        t.engine.approvals.wait(t.space, approvalId, { timeoutMs: 5000 }),
      );
      const decisions = await Promise.all(
        Array.from({ length: 16 }, (_, i) =>
          t.engine.approvals.decide(
            t.space,
            approvalId,
            i % 2 === 0 ? "approve" : "deny",
            by(i % 3 === 0 ? "channel" : "app"),
          ),
        ),
      );
      const statuses = new Set(decisions.map((d) => d.status));
      expect(statuses.size).toBe(1);
      const [winner] = statuses;
      expect(["approved", "denied"]).toContain(winner);
      // Every caller is told the same thing, down to who and how.
      expect(new Set(decisions.map((d) => `${d.decidedVia}/${d.decidedAt}`)).size).toBe(1);
      expect((await Promise.all(waiters)).map((w) => w?.status)).toEqual([winner, winner, winner]);
      // The listeners have run (not a guessed sleep: a loaded machine can be slower).
      await t.engine.idle();
      // One change, so one notification.
      expect(resolved.filter((r) => r.id === approvalId)).toHaveLength(1);
      // A later decision changes nothing.
      const late = await t.engine.approvals.decide(
        t.space,
        approvalId,
        winner === "approved" ? "deny" : "approve",
        by(),
      );
      expect(late.status).toBe(winner);
      expect(resolved.filter((r) => r.id === approvalId)).toHaveLength(1);
    }
  });

  it("is used at most once, and only for the action it was given for", async () => {
    const { approvalId } = await t.engine.approvals.request(t.space, draft());
    const match = { tool: "post", automationRunId: origin.automationRunId, nodeId: "n1" };
    // Not approved yet.
    expect(await t.engine.approvals.consume(t.space, approvalId, match)).toBeNull();
    await t.engine.approvals.decide(t.space, approvalId, "approve", by());
    // For another tool, another node, another run.
    expect(
      await t.engine.approvals.consume(t.space, approvalId, { ...match, tool: "other" }),
    ).toBeNull();
    expect(
      await t.engine.approvals.consume(t.space, approvalId, { ...match, nodeId: "n2" }),
    ).toBeNull();
    expect(
      await t.engine.approvals.consume(t.space, approvalId, {
        tool: "post",
        runId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toBeNull();
    const used = await Promise.all(
      Array.from({ length: 12 }, () => t.engine.approvals.consume(t.space, approvalId, match)),
    );
    expect(used.filter(Boolean)).toHaveLength(1);
    expect((await t.engine.approvals.get(t.space, approvalId)).consumedAt).toBeTruthy();

    const denied = await t.engine.approvals.request(t.space, draft());
    await t.engine.approvals.decide(t.space, denied.approvalId, "deny", by());
    expect(await t.engine.approvals.consume(t.space, denied.approvalId, match)).toBeNull();
  });

  it("expires by itself, wakes whoever waits, and cannot be decided afterwards", async () => {
    resolved = [];
    const { approvalId } = await t.engine.approvals.request(t.space, draft({ expiresInMs: 120 }));
    const started = Date.now();
    const waited = await t.engine.approvals.wait(t.space, approvalId, { timeoutMs: 20_000 });
    expect(waited?.status).toBe("expired");
    // Woken by the expiry, not by the wait's own timeout (loose: a loaded machine is slow).
    expect(Date.now() - started).toBeLessThan(10_000);
    const late = await t.engine.approvals.decide(t.space, approvalId, "approve", by());
    expect(late.status).toBe("expired");
    expect(await t.engine.approvals.consume(t.space, approvalId, { tool: "post" })).toBeNull();
    await t.engine.idle();
    expect(resolved.filter((r) => r.id === approvalId)).toHaveLength(1);

    // Decided a moment after its time, before any sweep ran: still expired, never approved.
    const second = await t.engine.approvals.request(t.space, draft({ expiresInMs: 30 }));
    await sleep(60);
    const decided = await t.engine.approvals.decide(t.space, second.approvalId, "approve", by());
    expect(decided.status).toBe("expired");

    // The sweeper's own pass.
    const third = await t.engine.approvals.request(t.space, draft({ expiresInMs: 30 }));
    const keep = await t.engine.approvals.request(t.space, draft());
    await sleep(60);
    const swept = await t.engine.approvals.sweep(t.space);
    expect(swept.map((s) => s.id)).toContain(third.approvalId);
    expect(swept.map((s) => s.id)).not.toContain(keep.approvalId);
    expect((await t.engine.approvals.get(t.space, keep.approvalId)).status).toBe("pending");
    await t.engine.approvals.cancel(t.space, [keep.approvalId]);
  });

  it("a decision that lands while wait is still reading the row wakes it", async () => {
    // wait reads the row, then listens: a decision settled in between used to wake no one, and
    // the wait slept to its timeout (a run held on its approval, pipeline tests).
    // The window is about one database round trip wide: the decision is sent a varying number of
    // event-loop turns before the wait starts, so some rounds land in it.
    for (let round = 0; round < 60; round += 1) {
      const { approvalId } = await t.engine.approvals.request(t.space, draft());
      const deciding = t.engine.approvals.decide(t.space, approvalId, "deny", by());
      for (let turn = 0; turn < round % 12; turn += 1) await new Promise(setImmediate);
      const waiting = t.engine.approvals.wait(t.space, approvalId, { timeoutMs: 20_000 });
      await deciding;
      // Asleep: still waiting long after the decision, well short of the wait's 20 s timeout.
      const got = await Promise.race([waiting, sleep(10_000).then(() => "asleep" as const)]);
      expect(got === "asleep" ? got : got?.status, `round ${round}`).toBe("denied");
    }
  });

  it("wait gives up without touching the approval", async () => {
    const { approvalId } = await t.engine.approvals.request(t.space, draft());
    expect(await t.engine.approvals.wait(t.space, approvalId, { timeoutMs: 60 })).toBeNull();
    const ac = new AbortController();
    const waiting = t.engine.approvals.wait(t.space, approvalId, {
      timeoutMs: 5000,
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 30);
    expect(await waiting).toBeNull();
    expect((await t.engine.approvals.get(t.space, approvalId)).status).toBe("pending");
    await expect(
      t.engine.approvals.get(t.space, "00000000-0000-4000-8000-000000000000"),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      t.engine.approvals.decide(t.space, "00000000-0000-4000-8000-000000000000", "approve", by()),
    ).rejects.toMatchObject({ code: "not_found" });

    // It is a row: another engine over the same database sees it and can decide it.
    const again = await startEngine({
      space: t.space,
      harnesses: [createFakeHarness()],
      dataDir: t.dataDir,
    });
    try {
      const pending = await again.engine.approvals.list(t.space, { status: "pending" });
      expect(pending.map((p) => p.id)).toContain(approvalId);
      const d = await again.engine.approvals.decide(t.space, approvalId, "approve", by("channel"));
      expect(d).toMatchObject({ status: "approved", decidedVia: "channel" });
    } finally {
      await again.dispose();
    }
    expect((await t.engine.approvals.get(t.space, approvalId)).status).toBe("approved");
  });
});
