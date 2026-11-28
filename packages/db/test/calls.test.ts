// Voice calls as sessions (voice design 7): a call session is kind `call` outside any thread; the
// session list leaves calls out and has no children; the calls list is newest first; a call reads
// with its transcript and the sessions handed off from it; ending is compare-and-set; deleting a
// call walks `root_session_id` from it, as chat deletion does from a chat's segments.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteCallSession,
  listSessions,
  readCallSession,
  spaceSpendSince,
} from "../src/index.js";
import type { Agent, Session, SpaceRef } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { createAgent } from "../src/repos/agents.js";
import { createApproval } from "../src/repos/approvals.js";
import { appendMessage } from "../src/repos/messages.js";
import { checkpointRunUsage, createRun, finishRun, getRun } from "../src/repos/runs.js";
import {
  createSession,
  endOpenCallSessions,
  endSession,
  listCallSessionsWithout,
  getSession,
  listCallSessions,
  listSessionTree,
  upsertSessionWorkspace,
} from "../src/repos/sessions.js";
import { createThread, ensureCurrentSegment } from "../src/repos/threads.js";
import { createWorkspace } from "../src/repos/workspaces.js";
import { ts } from "../src/codec.js";
import { sql } from "../src/sql.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe.skipIf(!reachable)("calls: sessions of kind call", () => {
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

  /** A call session, as the engine makes one. */
  const call = (agentId: string) =>
    withSpaceDb(S, (db) =>
      createSession(db, {
        kind: "call",
        agentId,
        title: "Call",
        harness: "polvo-voice",
        originKind: "owner",
        originRef: { kind: "owner", userId: "u1" },
      }),
    );

  /** A session handed off from `parent`, as `Runs.start` with `parentSessionId` makes one. */
  const child = (parent: Session, agentId = parent.agentId!) =>
    withSpaceDb(S, (db) =>
      createSession(db, {
        agentId,
        title: "task",
        parentSessionId: parent.id,
        rootSessionId: parent.rootSessionId ?? parent.id,
        depth: parent.depth + 1,
        originKind: "owner",
      }),
    );

  beforeAll(async () => {
    t = await openTestDb({ max: 6 });
    S = (await t.space("calls")).ctx;
    space = { id: S.spaceId, schemaName: S.schemaName };
    [ada, bob] = await withSpaceDb(S, async (db) => [
      await createAgent(db, { name: "Ada", slug: "ada" }),
      await createAgent(db, { name: "Bob", slug: "bob" }),
    ]);
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("the session list leaves out calls and the work handed off from them", async () => {
    const c = await call(ada.id);
    const task = await child(c);
    const chat = await withSpaceDb(S, async (db) =>
      ensureCurrentSegment(db, (await createThread(db, { agentId: ada.id, origin: "owner" })).id),
    );
    const ids = (await listSessions(space, { excludeKinds: ["call"] })).map((s) => s.id);
    expect(ids).toContain(chat.id);
    expect(ids).not.toContain(c.id);
    expect(ids).not.toContain(task.id);
    // Without the filter the call is a top-level session like any other.
    expect((await listSessions(space)).map((s) => s.id)).toContain(c.id);
  });

  it("lists calls newest first, per agent, paged by start time", async () => {
    const a1 = await call(ada.id);
    const b1 = await call(bob.id);
    const a2 = await call(ada.id);
    const all = await withSpaceDb(S, (db) => listCallSessions(db));
    expect(all.every((s) => s.kind === "call")).toBe(true);
    const mine = all.map((s) => s.id);
    expect(mine.indexOf(a2.id)).toBeLessThan(mine.indexOf(b1.id));
    expect(mine.indexOf(b1.id)).toBeLessThan(mine.indexOf(a1.id));
    const adas = await withSpaceDb(S, (db) => listCallSessions(db, { agentId: ada.id }));
    expect(adas.every((s) => s.agentId === ada.id)).toBe(true);
    expect(adas.map((s) => s.id)).toEqual(expect.arrayContaining([a1.id, a2.id]));
    const older = await withSpaceDb(S, (db) =>
      listCallSessions(db, { agentId: ada.id, before: a2.createdAt, limit: 1 }),
    );
    expect(older.map((s) => s.id)).toEqual([a1.id]);
  });

  it("pages by start time and id, so calls begun in the same millisecond are not lost at a page edge", async () => {
    const x = await call(ada.id);
    const y = await call(ada.id);
    const same = new Date(Date.now() + 60_000);
    await withSpaceDb(S, (db) =>
      db.run(sql`UPDATE sessions SET created_at = ${ts.enc(same, db.kind)} WHERE id IN (${x.id}, ${y.id})`),
    );
    const [first] = await withSpaceDb(S, (db) => listCallSessions(db, { agentId: ada.id, limit: 1 }));
    expect([x.id, y.id]).toContain(first!.id);
    const next = await withSpaceDb(S, (db) =>
      listCallSessions(db, { agentId: ada.id, before: first!.createdAt, beforeId: first!.id, limit: 1 }),
    );
    expect(next.map((r) => r.id)).toEqual([first!.id === x.id ? y.id : x.id]);
  });

  it("lists each call with its first line said and its task count, in the one query", async () => {
    const c = await call(ada.id);
    const quiet = await call(ada.id);
    await child(c);
    await child(c);
    await withSpaceDb(S, async (db) => {
      await appendMessage(db, { sessionId: c.id, author: { kind: "system" }, text: "not a line" });
      await appendMessage(db, { sessionId: c.id, author: { kind: "owner", ref: "u" }, text: "First words", idempotencyKey: `call:${c.id}:line:1` });
      await appendMessage(db, { sessionId: c.id, author: { kind: "agent", ref: ada.id }, text: "Second", idempotencyKey: `call:${c.id}:line:2` });
    });
    // A call with only the hang-up's transcript has no line.
    await withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: quiet.id, author: { kind: "agent", ref: ada.id }, text: "the transcript", idempotencyKey: `call:${quiet.id}:transcript` }),
    );
    const rows = await withSpaceDb(S, (db) => listCallSessions(db, { agentId: ada.id }));
    expect(rows.find((r) => r.id === c.id)).toMatchObject({ firstLine: "First words", taskCount: 2 });
    expect(rows.find((r) => r.id === quiet.id)).toMatchObject({ firstLine: null, taskCount: 0 });
  });

  it("ends a call once: a second end changes nothing", async () => {
    const c = await call(ada.id);
    const ended = await withSpaceDb(S, (db) => endSession(db, c.id));
    expect(ended?.endedAt).toBeInstanceOf(Date);
    expect(await withSpaceDb(S, (db) => endSession(db, c.id))).toBeNull();
    expect((await withSpaceDb(S, (db) => getSession(db, c.id)))?.endedAt).toEqual(ended?.endedAt);
  });

  it("ends every open call at once, and leaves ended calls and other sessions as they were", async () => {
    const open = await call(ada.id);
    const ended = await call(bob.id);
    const was = await withSpaceDb(S, (db) => endSession(db, ended.id));
    const task = await child(open);
    const closed = await withSpaceDb(S, (db) => endOpenCallSessions(db));
    expect(closed.map((s) => s.id)).toContain(open.id);
    expect(closed.map((s) => s.id)).not.toContain(ended.id);
    expect(closed.every((s) => s.kind === "call" && s.endedAt instanceof Date)).toBe(true);
    expect((await withSpaceDb(S, (db) => getSession(db, ended.id)))?.endedAt).toEqual(was?.endedAt);
    expect((await withSpaceDb(S, (db) => getSession(db, task.id)))?.endedAt).toBeNull();
    expect(await withSpaceDb(S, (db) => endOpenCallSessions(db))).toEqual([]);
  });

  it("ends an open call at its last line, or at its start when nobody spoke", async () => {
    const quiet = await call(ada.id);
    const spoke = await call(ada.id);
    await new Promise((r) => setTimeout(r, 15));
    await withSpaceDb(S, (db) =>
      appendMessage(db, { sessionId: spoke.id, author: { kind: "owner", ref: "u" }, text: "Hello" }),
    );
    const lastLine = (await withSpaceDb(S, (db) => getSession(db, spoke.id)))!.lastActivityAt;
    await new Promise((r) => setTimeout(r, 15));
    await withSpaceDb(S, (db) => endOpenCallSessions(db));
    const q = (await withSpaceDb(S, (db) => getSession(db, quiet.id)))!;
    const s = (await withSpaceDb(S, (db) => getSession(db, spoke.id)))!;
    expect(q.endedAt).toEqual(q.lastActivityAt);
    expect(q.endedAt).toEqual(quiet.createdAt);
    expect(s.endedAt).toEqual(lastLine);
    expect(s.endedAt!.getTime()).toBeGreaterThan(spoke.createdAt.getTime());
  });

  it("finds the calls active since a time that have no message with the key given, oldest first", async () => {
    const since = new Date(Date.now() - 60_000);
    const without = await call(bob.id);
    const withKey = await call(bob.id);
    const old = await call(bob.id);
    await withSpaceDb(S, async (db) => {
      await appendMessage(db, {
        sessionId: withKey.id,
        author: { kind: "agent", ref: bob.id },
        text: "the transcript",
        idempotencyKey: `call:${withKey.id}:transcript`,
      });
      // Another call's key, or a line's, is not this call's transcript.
      await appendMessage(db, {
        sessionId: without.id,
        author: { kind: "owner", ref: "u" },
        text: "a line",
        idempotencyKey: `call:${without.id}:line:1`,
      });
    });
    const longAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await withSpaceDb(S, (db) =>
      db.run(sql`UPDATE sessions SET last_activity_at = ${ts.enc(longAgo, db.kind)} WHERE id = ${old.id}`),
    );
    const found = await withSpaceDb(S, (db) =>
      listCallSessionsWithout(db, { keyPrefix: "call:", keySuffix: ":transcript", activeSince: since }),
    );
    const ids = found.map((x) => x.id);
    expect(ids).toContain(without.id);
    expect(ids).not.toContain(withKey.id);
    expect(ids).not.toContain(old.id);
    expect(found.every((x) => x.kind === "call")).toBe(true);
    const times = found.map((x) => x.createdAt.getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("reads a call with its transcript and its tasks with their latest run", async () => {
    const c = await call(ada.id);
    const task = await child(c);
    const idle = await child(c);
    const run = await withSpaceDb(S, async (db) => {
      await appendMessage(db, {
        sessionId: c.id,
        author: { kind: "owner", ref: "u1" },
        text: "hello",
        idempotencyKey: `call:${c.id}:1`,
      });
      // The same line again: nothing is written.
      await appendMessage(db, {
        sessionId: c.id,
        author: { kind: "owner", ref: "u1" },
        text: "hello",
        idempotencyKey: `call:${c.id}:1`,
      });
      await appendMessage(db, {
        sessionId: c.id,
        author: { kind: "agent", ref: ada.id },
        text: "hi",
        idempotencyKey: `call:${c.id}:2`,
      });
      const r = await createRun(db, { sessionId: task.id, agentId: ada.id, harness: "claude" });
      if (!r.ok) throw new Error("run not created");
      return r.run;
    });
    const read = await readCallSession(space, c.id);
    expect(read?.session.id).toBe(c.id);
    expect(read?.messages.map((m) => m.text)).toEqual(["hello", "hi"]);
    expect(read?.children.map((x) => x.session.id)).toEqual([task.id, idle.id]);
    expect(read?.children[0]?.run?.id).toBe(run.id);
    expect(read?.children[0]?.run?.status).toBe("queued");
    expect(read?.children[1]?.run).toBeNull();
    // Not a call (a task's session), or no session at all: null.
    expect(await readCallSession(space, task.id)).toBeNull();
    expect(await readCallSession(space, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("deletes a call with its tasks at any depth, their runs, approvals and folders; cost stays", async () => {
    const ws = await withSpaceDb(S, (db) =>
      createWorkspace(db, { name: "calls-site", sourceKind: "path", sourcePath: "/tmp/calls-site" }),
    );
    const before = await spaceSpendSince(space, new Date(0));
    const c = await call(ada.id);
    const task = await child(c);
    // A helper the task's run delegated to: root is still the call.
    const helper = await child(task, bob.id);
    const other = await call(ada.id);
    const runs = await withSpaceDb(S, async (db) => {
      await appendMessage(db, { sessionId: c.id, author: { kind: "owner" }, text: "do it" });
      const r = await createRun(db, { sessionId: task.id, agentId: ada.id, harness: "claude" });
      if (!r.ok) throw new Error("run not created");
      await checkpointRunUsage(db, r.run.id, { costMicrousd: 1_200 });
      await finishRun(db, r.run.id, { status: "succeeded" });
      await createApproval(db, {
        originKind: "run",
        runId: r.run.id,
        sessionId: task.id,
        action: "shell",
        summary: "ls",
        binding: {},
        expiresInMs: 60_000,
      });
      const hr = await createRun(db, {
        sessionId: helper.id,
        agentId: bob.id,
        harness: "claude",
        parentRunId: r.run.id,
      });
      if (!hr.ok) throw new Error("helper run not created");
      await checkpointRunUsage(db, hr.run.id, { costMicrousd: 300 });
      await finishRun(db, hr.run.id, { status: "succeeded" });
      await upsertSessionWorkspace(db, {
        sessionId: task.id,
        workspaceId: ws.id,
        slug: "calls-site",
        branch: "agent/calls",
        baseSha: "b".repeat(40),
        checkoutPath: "/tmp/nowhere/call",
      });
      return { run: r.run, hrun: hr.run };
    });
    expect(
      (await withSpaceDb(S, (db) => listSessionTree(db, c.id))).map((s) => s.id),
    ).toEqual([c.id, task.id, helper.id]);

    const deleted = await deleteCallSession(space, c.id, (f) => {
      expect(f.call.id).toBe(c.id);
      expect(f.sessions.map((s) => s.id)).toEqual([c.id, task.id, helper.id]);
      expect(f.activeRunId).toBeNull();
    });
    expect(deleted?.sessions.map((s) => s.id)).toEqual([c.id, task.id, helper.id]);
    expect(deleted?.folders.map((f) => f.checkoutPath)).toEqual(["/tmp/nowhere/call"]);
    expect(deleted?.runIds.sort()).toEqual([runs.run.id, runs.hrun.id].sort());

    await withSpaceDb(S, async (db) => {
      for (const id of [c.id, task.id, helper.id]) expect(await getSession(db, id)).toBeNull();
      expect(await getRun(db, runs.run.id)).toBeNull();
      expect(await getRun(db, runs.hrun.id)).toBeNull();
      // Another call is untouched.
      expect(await getSession(db, other.id)).not.toBeNull();
    });
    expect(await count("messages", "session_id", c.id)).toBe(0);
    expect(await count("approvals", "session_id", task.id)).toBe(0);
    expect(await count("session_workspaces", "session_id", task.id)).toBe(0);
    expect(await spaceSpendSince(space, new Date(0))).toBe(before + 1_500);
    expect(await count("spend", "ref", `call:${c.id}`)).toBe(2);
  });

  it("the guard refuses and nothing is deleted; a session that is not a call is not deleted", async () => {
    const c = await call(ada.id);
    const task = await child(c);
    await withSpaceDb(S, async (db) => {
      const r = await createRun(db, { sessionId: task.id, agentId: ada.id, harness: "claude" });
      if (!r.ok) throw new Error("run not created");
    });
    let seen: string | null = null;
    await expect(
      deleteCallSession(space, c.id, (f) => {
        seen = f.activeRunId;
        throw new Error("busy");
      }),
    ).rejects.toThrow("busy");
    expect(seen).not.toBeNull();
    await withSpaceDb(S, async (db) => {
      expect(await getSession(db, c.id)).not.toBeNull();
      expect(await getSession(db, task.id)).not.toBeNull();
    });
    let guarded = false;
    expect(
      await deleteCallSession(space, task.id, () => {
        guarded = true;
      }),
    ).toBeNull();
    expect(guarded).toBe(false);
    expect(await withSpaceDb(S, (db) => getSession(db, task.id))).not.toBeNull();
    expect(
      await deleteCallSession(space, "00000000-0000-4000-8000-000000000000", () => undefined),
    ).toBeNull();
  });
});
