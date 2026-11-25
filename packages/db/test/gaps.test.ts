// The engine-gaps step: what the engine, delegation and API needed from this package.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Agent } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { createAgent } from "../src/repos/agents.js";
import { createApproval, decideApproval } from "../src/repos/approvals.js";
import { bindChannel, getChannelBinding, setChannelPlace } from "../src/repos/channels.js";
import { appendMessage, listQueuedMessages } from "../src/repos/messages.js";
import {
  addPermissionRule,
  listPermissionRules,
  removePermissionRule,
} from "../src/repos/permission-rules.js";
import {
  checkpointRunUsage,
  createRun,
  finishRun,
  getRun,
  markRunRunning,
  setRunHarness,
  setRunProcess,
} from "../src/repos/runs.js";
import { createSession } from "../src/repos/sessions.js";
import { agentSpendSince, recordSpend } from "../src/repos/spend.js";
import {
  clearThread,
  ensureCurrentSegment,
  getOrCreateAgentThread,
  getThread,
  newSegment,
  pageThread,
} from "../src/repos/threads.js";
import { createWorkspace } from "../src/repos/workspaces.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe.skipIf(!reachable)("engine gaps", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let ada: Agent;

  beforeAll(async () => {
    t = await openTestDb({ max: 12 });
    S = (await t.space("gaps")).ctx;
    ada = await withSpaceDb(S, (db) => createAgent(db, { name: "Ada", slug: "ada" }));
  });
  afterAll(async () => {
    await t.cleanup();
  });

  const newAgent = (slug: string) => withSpaceDb(S, (db) => createAgent(db, { name: slug, slug }));

  it("gap 1: concurrent callers on a thread with no segment get one segment", async () => {
    for (let round = 0; round < 5; round++) {
      const agent = await newAgent(`race-${round}`);
      const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, agent.id));
      // Each call on its own pooled connection, all at once.
      const got = await Promise.all(
        Array.from({ length: 10 }, () =>
          withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id)),
        ),
      );
      expect(new Set(got.map((s) => s.id)).size).toBe(1);
      expect(got[0]).toMatchObject({ segmentIndex: 0, startedReason: "first" });
      const after = await withSpaceDb(S, (db) => getThread(db, thread.id));
      expect(after).toMatchObject({ segmentCount: 1, currentSessionId: got[0]!.id });
    }
  });

  it("gap 2: permission rules, one per (scope, agent, workspace, tool, pattern)", async () => {
    const ws = await withSpaceDb(S, (db) =>
      createWorkspace(db, { name: "w", sourceKind: "path", sourcePath: "/tmp/w" }),
    );
    const rule = {
      scope: "agent" as const,
      agentId: ada.id,
      workspaceId: null,
      toolName: "Bash",
      pattern: "npm run *",
      createdBy: "u1",
    };
    const a = await withSpaceDb(S, (db) => addPermissionRule(db, rule));
    const b = await withSpaceDb(S, (db) => addPermissionRule(db, rule));
    expect(a.created).toBe(true);
    expect(b).toMatchObject({ created: false, rule: { id: a.rule.id } });
    const w = await withSpaceDb(S, (db) =>
      addPermissionRule(db, { ...rule, scope: "workspace", agentId: null, workspaceId: ws.id }),
    );
    // A kept id (an import) is idempotent too.
    const id = randomUUID();
    const imported = await withSpaceDb(S, (db) =>
      addPermissionRule(db, { ...rule, id, pattern: "ls", createdAt: new Date("2026-01-01") }),
    );
    expect(imported.rule).toMatchObject({ id, pattern: "ls" });
    expect(
      (await withSpaceDb(S, (db) => addPermissionRule(db, { ...rule, id, pattern: "ls" }))).created,
    ).toBe(false);
    expect((await withSpaceDb(S, (db) => listPermissionRules(db))).map((r) => r.id).sort()).toEqual(
      [a.rule.id, w.rule.id, id].sort(),
    );
    // A rule needs its target.
    await expect(
      withSpaceDb(S, (db) => addPermissionRule(db, { ...rule, agentId: null })),
    ).rejects.toThrow();
    expect(await withSpaceDb(S, (db) => removePermissionRule(db, a.rule.id))).toBe(true);
    expect(await withSpaceDb(S, (db) => removePermissionRule(db, a.rule.id))).toBe(false);
  });

  it("gaps 3, 4, 9, 10: run origin, harness after insert, process, checkpoints only while active", async () => {
    const session = await withSpaceDb(S, (db) => createSession(db, { agentId: ada.id }));
    const created = await withSpaceDb(S, (db) =>
      createRun(db, {
        sessionId: session.id,
        agentId: ada.id,
        harness: "fake",
        origin: "delegation",
      }),
    );
    if (!created.ok) throw new Error("not created");
    const run = created.run;
    expect(run.origin).toBe("delegation");

    const picked = await withSpaceDb(S, (db) =>
      setRunHarness(db, run.id, { harness: "claude", model: "sonnet" }),
    );
    expect(picked).toMatchObject({ harness: "claude", model: "sonnet" });
    await withSpaceDb(S, (db) => markRunRunning(db, run.id));
    // Running: the pick is fixed.
    expect(await withSpaceDb(S, (db) => setRunHarness(db, run.id, { harness: "x" }))).toBeNull();

    expect(
      await withSpaceDb(S, (db) =>
        setRunProcess(db, run.id, { pid: 4242, command: "/bin/claude" }),
      ),
    ).toMatchObject({ pid: 4242, harnessCommand: "/bin/claude" });

    expect((await withSpaceDb(S, (db) => getRun(db, run.id)))?.apiEquivMicrousd).toBeNull();
    await withSpaceDb(S, (db) =>
      checkpointRunUsage(db, run.id, { turns: 1, costMicrousd: 0, apiEquivMicrousd: 4_200.4 }),
    );
    expect(await withSpaceDb(S, (db) => getRun(db, run.id))).toMatchObject({
      costMicrousd: 0,
      apiEquivMicrousd: 4_200,
    });
    await withSpaceDb(S, (db) => checkpointRunUsage(db, run.id, { turns: 2, costMicrousd: 100 }));
    await withSpaceDb(S, (db) => finishRun(db, run.id, { status: "succeeded" }));
    await withSpaceDb(S, (db) => checkpointRunUsage(db, run.id, { turns: 9, costMicrousd: 999 }));
    expect(await withSpaceDb(S, (db) => getRun(db, run.id))).toMatchObject({
      turns: 2,
      costMicrousd: 100,
      pid: null,
    });
    expect(
      await withSpaceDb(S, (db) => setRunProcess(db, run.id, { pid: 1, command: null })),
    ).toBeNull();
  });

  it("gap 3: approvals carry their origin", async () => {
    const row = await withSpaceDb(S, (db) =>
      createApproval(db, {
        originKind: "run",
        origin: "channel",
        action: "Post",
        summary: "s",
        binding: {},
        expiresInMs: 60_000,
      }),
    );
    expect(row.origin).toBe("channel");
  });

  it("gap 5: queued messages follow the thread into a new segment, after its divider", async () => {
    const agent = await newAgent("queue");
    const thread = await withSpaceDb(S, (db) => getOrCreateAgentThread(db, agent.id));
    const first = await withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id));
    await withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: first.id, author: { kind: "owner", ref: "u" }, text: "sent" }),
    );
    const q1 = await withSpaceDb(S, (db) =>
      appendMessage(db, {
        sessionId: first.id,
        author: { kind: "owner", ref: "u" },
        text: "one",
        status: "queued",
      }),
    );
    const q2 = await withSpaceDb(S, (db) =>
      appendMessage(db, {
        sessionId: first.id,
        author: { kind: "owner", ref: "u" },
        text: "two",
        status: "queued",
      }),
    );
    const second = await withSpaceDb(S, (db) => newSegment(db, thread.id));
    const moved = await withSpaceDb(S, (db) => listQueuedMessages(db, second!.id));
    expect(moved.map((m) => m.text)).toEqual(["one", "two"]);
    expect(moved.map((m) => m.id)).toEqual([q1.message.id, q2.message.id]);
    expect(moved[0]!.seq).toBeGreaterThan(q2.message.seq);
    expect(await withSpaceDb(S, (db) => listQueuedMessages(db, first.id))).toEqual([]);

    // /clear hides what came before, but not what still waits.
    const third = await withSpaceDb(S, (db) => clearThread(db, thread.id));
    const page = await withSpaceDb(S, (db) => pageThread(db, thread.id));
    expect(page.items.map((i) => (i.kind === "message" ? i.message.text : "run"))).toEqual([
      "one",
      "two",
    ]);
    expect(page.items.every((i) => i.sessionId === third!.id)).toBe(true);
  });

  it("gap 6: a channel binding keeps where replies go", async () => {
    const session = await withSpaceDb(S, (db) => createSession(db, { agentId: ada.id }));
    await withSpaceDb(S, (db) =>
      bindChannel(db, { channelId: "slack", conversationKey: "k1", sessionId: session.id }),
    );
    expect(await withSpaceDb(S, (db) => getChannelBinding(db, "slack", "k1"))).toMatchObject({
      placeId: null,
    });
    await withSpaceDb(S, (db) => setChannelPlace(db, "slack", "k1", "C123"));
    // A re-bind without a place keeps it; with one, replaces it.
    await withSpaceDb(S, (db) =>
      bindChannel(db, { channelId: "slack", conversationKey: "k1", sessionId: session.id }),
    );
    expect((await withSpaceDb(S, (db) => getChannelBinding(db, "slack", "k1")))?.placeId).toBe(
      "C123",
    );
    await withSpaceDb(S, (db) =>
      bindChannel(db, {
        channelId: "slack",
        conversationKey: "k1",
        sessionId: session.id,
        placeId: "C9",
      }),
    );
    expect((await withSpaceDb(S, (db) => getChannelBinding(db, "slack", "k1")))?.placeId).toBe(
      "C9",
    );
    expect(await withSpaceDb(S, (db) => setChannelPlace(db, "slack", "none", "C1"))).toBeNull();
  });

  it("gap 7: spend rows name their agent and can count toward its week", async () => {
    const agent = await newAgent("spender");
    const since = new Date(Date.now() - 60_000);
    await withSpaceDb(S, (db) =>
      recordSpend(db, { kind: "assist", microusd: 700, agentId: agent.id, ref: "summary:x" }),
    );
    expect(await withSpaceDb(S, (db) => agentSpendSince(db, agent.id, since))).toBe(0);
    expect(
      await withSpaceDb(S, (db) => agentSpendSince(db, agent.id, since, { includeSpend: true })),
    ).toBe(700);
  });

  it("gap 8: decideApproval says when this very call expired the approval", async () => {
    const make = (ms: number) =>
      withSpaceDb(S, (db) =>
        createApproval(db, {
          originKind: "run",
          action: "a",
          summary: "s",
          binding: {},
          expiresInMs: ms,
        }),
      );
    const late = await make(0);
    await new Promise((r) => setTimeout(r, 10));
    const by = { userId: "u", via: "app" as const };
    const first = await withSpaceDb(S, (db) => decideApproval(db, late.id, "approve", by));
    expect(first).toMatchObject({
      changed: false,
      expiredNow: true,
      approval: { status: "expired" },
    });
    const again = await withSpaceDb(S, (db) => decideApproval(db, late.id, "approve", by));
    expect(again).toMatchObject({
      changed: false,
      expiredNow: false,
      approval: { status: "expired" },
    });

    const fine = await make(60_000);
    expect(await withSpaceDb(S, (db) => decideApproval(db, fine.id, "deny", by))).toMatchObject({
      changed: true,
      expiredNow: false,
    });
    expect(await withSpaceDb(S, (db) => decideApproval(db, randomUUID(), "deny", by))).toBeNull();
  });

  it("gap 12: an agent can author a message", async () => {
    const session = await withSpaceDb(S, (db) => createSession(db, { agentId: ada.id }));
    const { message } = await withSpaceDb(S, (db) =>
      appendMessage(db, {
        sessionId: session.id,
        author: { kind: "agent", ref: ada.id },
        text: "digest",
      }),
    );
    expect(message).toMatchObject({ authorKind: "agent", authorRef: ada.id });
  });
});
