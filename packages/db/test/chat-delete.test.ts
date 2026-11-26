import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deleteChatThread, spaceSpendSince } from "../src/index.js";
import type { Agent, SpaceRef, Thread } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { createAgent } from "../src/repos/agents.js";
import { createApproval } from "../src/repos/approvals.js";
import { bindChannel } from "../src/repos/channels.js";
import { appendMessage } from "../src/repos/messages.js";
import { createChild, getChildByThread, setChildState } from "../src/repos/orchestration.js";
import { checkpointRunUsage, createRun, finishRun, getRun } from "../src/repos/runs.js";
import { createSession, getSession, upsertSessionWorkspace } from "../src/repos/sessions.js";
import {
  createThread,
  ensureCurrentSegment,
  getOrCreateDefaultThread,
  getThread,
} from "../src/repos/threads.js";
import { createWorkspace } from "../src/repos/workspaces.js";
import { sql } from "../src/sql.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const GRANTS = { tools: ["spawn"], credentials: [] as string[] };

describe.skipIf(!reachable)("chat delete: the protection mark and deleteChatThread", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let space: SpaceRef;
  let ada: Agent;
  let bob: Agent;

  const count = (table: string, where: string, id: string) =>
    withSpaceDb(S, async (db) =>
      Number(
        (
          await db.one<{ n: unknown }>(
            sql`SELECT count(*) AS n FROM ${sql.id(table)} WHERE ${sql.id(where)} = ${id}`,
          )
        )?.n ?? 0,
      ),
    );

  beforeAll(async () => {
    t = await openTestDb({ max: 6 });
    S = (await t.space("chatdel")).ctx;
    space = { id: S.spaceId, schemaName: S.schemaName };
    [ada, bob] = await withSpaceDb(S, async (db) => [
      await createAgent(db, { name: "Ada", slug: "ada", canLead: true }),
      await createAgent(db, { name: "Bob", slug: "bob" }),
    ]);
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("a default chat is protected by `default`; a plugin can protect a chat it makes", async () => {
    const main = await withSpaceDb(S, (db) => getOrCreateDefaultThread(db, ada.id));
    expect(main.protectedBy).toBe("default");
    const [plain, kept] = await withSpaceDb(S, async (db) => [
      await createThread(db, { agentId: ada.id, origin: "owner" }),
      await createThread(db, {
        agentId: ada.id,
        origin: "channel",
        originKey: "slack:dm:D1",
        protectedBy: "slack",
      }),
    ]);
    expect(plain.protectedBy).toBeNull();
    expect(kept.protectedBy).toBe("slack");
  });

  it("deletes the chat, its segments, transcript, runs, helpers, folders, bindings and children", async () => {
    const ws = await withSpaceDb(S, (db) =>
      createWorkspace(db, { name: "site", sourceKind: "path", sourcePath: "/tmp/site" }),
    );
    const before = await spaceSpendSince(space, new Date(0));
    const built = await withSpaceDb(S, async (db) => {
      const chat = await createThread(db, { agentId: ada.id, origin: "owner", title: "x" });
      const seg = await ensureCurrentSegment(db, chat.id);
      await appendMessage(db, { sessionId: seg.id, author: { kind: "owner" }, text: "hi" });
      const r = await createRun(db, { sessionId: seg.id, agentId: ada.id, harness: "claude" });
      if (!r.ok) throw new Error("run not created");
      await checkpointRunUsage(db, r.run.id, { costMicrousd: 1_500 });
      await finishRun(db, r.run.id, { status: "succeeded" });
      await createApproval(db, {
        originKind: "run",
        runId: r.run.id,
        sessionId: seg.id,
        action: "shell",
        summary: "ls",
        binding: {},
        expiresInMs: 60_000,
      });
      // A delegated helper: a session without a thread, working for the segment.
      const helper = await createSession(db, {
        agentId: bob.id,
        parentSessionId: seg.id,
        rootSessionId: seg.id,
        depth: 1,
        originKind: "delegation",
      });
      const hr = await createRun(db, {
        sessionId: helper.id,
        agentId: bob.id,
        harness: "claude",
        parentRunId: r.run.id,
      });
      if (!hr.ok) throw new Error("helper run not created");
      await checkpointRunUsage(db, hr.run.id, { costMicrousd: 500 });
      await finishRun(db, hr.run.id, { status: "succeeded" });
      await upsertSessionWorkspace(db, {
        sessionId: seg.id,
        workspaceId: ws.id,
        slug: "site",
        branch: "agent/x",
        baseSha: "a".repeat(40),
        checkoutPath: "/tmp/nowhere/x",
      });
      await bindChannel(db, { channelId: "slack", conversationKey: "C1:1", sessionId: seg.id });
      // A closed child chat of the lead, with a segment of its own.
      const kid = await createThread(db, {
        agentId: bob.id,
        origin: "child",
        parentThreadId: chat.id,
        title: "kid",
      });
      const kidSeg = await ensureCurrentSegment(db, kid.id);
      const row = await createChild(db, {
        parentThreadId: chat.id,
        childThreadId: kid.id,
        kind: "stacked",
        title: "kid",
        task: "do it",
        baseSha: "a".repeat(40),
        grants: GRANTS,
        spawnedByRunId: null,
      });
      await setChildState(db, row.id, "stopped", { patch: { closedAt: new Date() } });
      return { chat, seg, run: r.run, helper, hrun: hr.run, kid, kidSeg };
    });

    const deleted = await deleteChatThread(space, built.chat.id, (f) => {
      expect(f.thread.id).toBe(built.chat.id);
      expect(f.tree.map((x) => x.id)).toEqual([built.chat.id, built.kid.id]);
      expect(f.activeRunId).toBeNull();
      expect(f.openChildren).toBe(0);
    });
    expect(deleted?.tree.map((x) => x.id)).toEqual([built.chat.id, built.kid.id]);
    expect(deleted?.sessions.map((s) => s.id).sort()).toEqual(
      [built.seg.id, built.helper.id, built.kidSeg.id].sort(),
    );
    expect(deleted?.folders.map((f) => f.checkoutPath)).toEqual(["/tmp/nowhere/x"]);
    expect(deleted?.runIds.sort()).toEqual([built.run.id, built.hrun.id].sort());

    await withSpaceDb(S, async (db) => {
      expect(await getThread(db, built.chat.id)).toBeNull();
      expect(await getThread(db, built.kid.id)).toBeNull();
      expect(await getSession(db, built.seg.id)).toBeNull();
      expect(await getSession(db, built.helper.id)).toBeNull();
      expect(await getRun(db, built.run.id)).toBeNull();
      expect(await getRun(db, built.hrun.id)).toBeNull();
      expect(await getChildByThread(db, built.kid.id)).toBeNull();
    });
    expect(await count("messages", "session_id", built.seg.id)).toBe(0);
    expect(await count("approvals", "session_id", built.seg.id)).toBe(0);
    expect(await count("session_workspaces", "session_id", built.seg.id)).toBe(0);
    expect(await count("channel_bindings", "session_id", built.seg.id)).toBe(0);
    // The runs' cost stays in the week's spend.
    expect(await spaceSpendSince(space, new Date(0))).toBe(before + 2_000);
    expect(await count("spend", "kind", "deleted_chat")).toBe(2);
  });

  it("the guard refuses, and nothing is deleted", async () => {
    const { chat, seg } = await withSpaceDb(S, async (db) => {
      const chat = await createThread(db, { agentId: ada.id, origin: "owner" });
      const seg = await ensureCurrentSegment(db, chat.id);
      const r = await createRun(db, { sessionId: seg.id, agentId: ada.id, harness: "claude" });
      if (!r.ok) throw new Error("run not created");
      return { chat, seg };
    });
    let seen: string | null = null;
    await expect(
      deleteChatThread(space, chat.id, (f) => {
        seen = f.activeRunId;
        throw new Error("busy");
      }),
    ).rejects.toThrow("busy");
    expect(seen).not.toBeNull();
    await withSpaceDb(S, async (db) => {
      expect(await getThread(db, chat.id)).not.toBeNull();
      expect(await getSession(db, seg.id)).not.toBeNull();
    });
  });

  it("counts open children; null for a chat that does not exist", async () => {
    const lead: Thread = await withSpaceDb(S, async (db) => {
      const lead = await createThread(db, { agentId: ada.id, origin: "owner" });
      const kid = await createThread(db, {
        agentId: bob.id,
        origin: "child",
        parentThreadId: lead.id,
      });
      await createChild(db, {
        parentThreadId: lead.id,
        childThreadId: kid.id,
        kind: "scratch",
        title: "kid",
        task: "do it",
        baseSha: null,
        grants: GRANTS,
        spawnedByRunId: null,
      });
      return lead;
    });
    await expect(
      deleteChatThread(space, lead.id, (f) => {
        expect(f.openChildren).toBe(1);
        throw new Error("lead");
      }),
    ).rejects.toThrow("lead");
    expect(
      await deleteChatThread(space, "00000000-0000-4000-8000-000000000000", () => undefined),
    ).toBeNull();
  });
});
