// Voice calls as sessions (voice design 7): `Sessions.createCall` makes a session of kind `call`
// outside any thread that no run can start in; its transcript is posted line by line with one
// idempotency key each; `Runs.start` with `parentSessionId` hands work off under it (no live
// parent run needed); the work is a child session, hidden from the session list, with session
// actions and proposals refused; a call reads with its tasks and deletes with them.
import { existsSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CALL_HARNESS, Sessions } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import {
  createAgent,
  createSession,
  deleteAgent,
  getSession,
  listAudit,
  listSessionMessages,
  listSessionRuns,
  listSessions,
  setAgentPaused,
} from "@polvo/db";

import { HELPER_SESSION_REFUSAL, createOrchestration, isEngineError } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** The engine error a promise rejects with. */
async function refusal(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error("expected a refusal");
    },
    (err: unknown) => err,
  );
}

describe.skipIf(!reachable)("calls as sessions", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({ space: await db.space(), harnesses: [fake] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const by = () => ({ userId: t.ownerId });
  const call = async (agentId: string) =>
    (await t.engine.sessions.createCall(t.space, { agentId, userId: t.ownerId })).sessionId;
  /** Work handed off from the call, run to its end. */
  async function handOff(agentId: string, callId: string, text = "done") {
    fake.script(fakeScripts.reply(text));
    const started = await t.engine.runs.start(t.space, {
      agentId,
      prompt: "look into it",
      origin: owner(t.ownerId),
      parentSessionId: callId,
    });
    await t.done(started.runId);
    return started;
  }

  it("makes a call session outside any thread, with the owner as its origin", async () => {
    const agent = await t.agent({ name: "Caller" });
    // Through the kernel's service key, as the plugin reaches it.
    const { sessionId } = await t.kernel.services
      .get(Sessions)
      .createCall(t.space, { agentId: agent.id, userId: t.ownerId });
    const s = await getSession(t.space, sessionId);
    expect(s).toMatchObject({
      kind: "call",
      harness: CALL_HARNESS,
      threadId: null,
      agentId: agent.id,
      workspaceId: null,
      parentSessionId: null,
      depth: 0,
      originKind: "owner",
      originRef: { kind: "owner", userId: t.ownerId },
      endedAt: null,
    });
  });

  it("keeps the chat a call was placed from in the session's origin, not as its thread", async () => {
    const agent = await t.agent();
    const chat = await t.engine.threads.create(t.space, agent.id, { title: "Trip" });
    const { sessionId } = await t.engine.sessions.createCall(t.space, {
      agentId: agent.id,
      userId: t.ownerId,
      threadId: chat.threadId,
    });
    const s = await getSession(t.space, sessionId);
    expect(s?.threadId).toBeNull();
    expect(s?.originRef).toEqual({ kind: "owner", userId: t.ownerId, threadId: chat.threadId });
  });

  it("refuses a call with an agent that is gone or paused", async () => {
    const gone = await t.agent();
    await deleteAgent(t.space, gone.id);
    expect(isEngineError(await refusal(call(gone.id)), "agent_unavailable")).toBe(true);
    expect(
      isEngineError(await refusal(call("00000000-0000-4000-8000-000000000000")), "agent_unavailable"),
    ).toBe(true);
    const paused = await t.agent();
    await setAgentPaused(t.space, paused.id, true);
    expect(isEngineError(await refusal(call(paused.id)), "agent_unavailable")).toBe(true);
  });

  it("starts no run inside a call session: polvo-voice is not a registered harness", async () => {
    const agent = await t.agent();
    const id = await call(agent.id);
    const err = await refusal(
      t.engine.runs.start(t.space, {
        agentId: agent.id,
        prompt: "talk",
        origin: owner(t.ownerId),
        sessionId: id,
      }),
    );
    expect(isEngineError(err, "harness_unavailable")).toBe(true);
    expect(await listSessionRuns(t.space, id)).toEqual([]);
    expect(await listSessionMessages(t.space, id)).toEqual([]);
  });

  it("writes each transcript line once, by its idempotency key", async () => {
    const agent = await t.agent();
    const id = await call(agent.id);
    const line = (n: number, text: string, author: "owner" | "agent") =>
      t.engine.sessions.post(t.space, id, {
        author: author === "owner" ? { kind: "owner", userId: t.ownerId } : { kind: "agent", agentId: agent.id },
        text,
        idempotencyKey: `call:${id}:line:${n}`,
      });
    const first = await line(1, "Can you check the site?", "owner");
    await line(2, "On it.", "agent");
    expect(await line(1, "Can you check the site?", "owner")).toEqual(first);
    const messages = await listSessionMessages(t.space, id);
    expect(messages.map((m) => [m.authorKind, m.text])).toEqual([
      ["owner", "Can you check the site?"],
      ["agent", "On it."],
    ]);
  });

  it("ends a call once; a session that is not a call is not ended", async () => {
    const agent = await t.agent();
    const id = await call(agent.id);
    await t.engine.sessions.endCall(t.space, id);
    const ended = (await getSession(t.space, id))!.endedAt;
    expect(ended).toBeInstanceOf(Date);
    await t.engine.sessions.endCall(t.space, id);
    expect((await getSession(t.space, id))!.endedAt).toEqual(ended);
    const ref = await t.engine.threads.open(t.space, agent.id);
    expect(isEngineError(await refusal(t.engine.sessions.endCall(t.space, ref.sessionId)), "not_found")).toBe(true);
  });

  it("hands work off under the call: a child session in a folder of its own, no live parent run", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ defaultWorkspaceId: ws.id });
    const id = await call(agent.id);
    const started = await handOff(agent.id, id, "checked");
    expect(started.threadId).toBeNull();
    const child = (await getSession(t.space, started.sessionId))!;
    expect(child).toMatchObject({
      kind: "chat",
      parentSessionId: id,
      rootSessionId: id,
      depth: 1,
      threadId: null,
      workspaceId: ws.id,
      harness: fake.id,
      originKind: "owner",
    });
    // Its own checkout: the call session has none to share.
    expect(child.checkoutPath).not.toBeNull();
    expect((await getSession(t.space, id))!.checkoutPath).toBeNull();
    const [run] = await listSessionRuns(t.space, child.id);
    expect(run).toMatchObject({ origin: "owner", parentRunId: null, depth: 0, status: "succeeded" });
  });

  it("refuses a parent that is not a call (a chat segment, a call's own child) or a call that ended", async () => {
    const agent = await t.agent();
    const id = await call(agent.id);
    const child = await handOff(agent.id, id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const before = (await listSessions(t.space, { includeArchived: true, limit: 1000 })).length;
    const start = (parentSessionId: string) =>
      refusal(
        t.engine.runs.start(t.space, {
          agentId: agent.id,
          prompt: "go",
          origin: owner(t.ownerId),
          parentSessionId,
        }),
      );
    const refused = (err: unknown, reason: string) => {
      expect(isEngineError(err, "invalid")).toBe(true);
      expect(err).toMatchObject({ detail: { reason } });
    };
    refused(await start(ref.sessionId), "not_a_call");
    refused(await start(child.sessionId), "not_a_call");

    // Hung up: the race the talker meets when a hand-off is asked as the call ends.
    await t.engine.sessions.endCall(t.space, id);
    const ended = await start(id);
    refused(ended, "call_ended");
    expect((ended as Error).message).toBe("Work can be handed off only from a call that is still going.");
    expect((await listSessions(t.space, { includeArchived: true, limit: 1000 })).length).toBe(before);
    // The work handed off before the hang-up is still the call's only child.
    expect((await t.engine.sessions.getCall(t.space, id))?.children).toHaveLength(1);
  });

  it("refuses a parent that is missing, another agent's or another space's, and leaves nothing behind", async () => {
    const agent = await t.agent();
    const other = await t.agent();
    const id = await call(other.id);
    const elsewhere = await db.space();
    // The same agent id cannot exist there, so the session names another space's own agent.
    const stranger = await createAgent(elsewhere, { name: "Stranger", slug: "stranger" });
    const foreign = await createSession(elsewhere, { agentId: stranger.id, originKind: "owner" });
    // Opened before the count: its first segment is a session too.
    const ref = await t.engine.threads.open(t.space, agent.id);
    const before = (await listSessions(t.space, { includeArchived: true, limit: 1000 })).length;
    const start = (parentSessionId: string, more: { threadId?: string; sessionId?: string } = {}) =>
      refusal(
        t.engine.runs.start(t.space, {
          agentId: agent.id,
          prompt: "go",
          origin: owner(t.ownerId),
          parentSessionId,
          ...more,
        }),
      );
    expect(isEngineError(await start("00000000-0000-4000-8000-000000000000"), "not_found")).toBe(true);
    expect(isEngineError(await start(foreign.id), "not_found")).toBe(true);
    expect(isEngineError(await start(id), "invalid")).toBe(true);
    expect(isEngineError(await start(id, { threadId: ref.threadId }), "invalid")).toBe(true);
    expect(isEngineError(await start(id, { sessionId: ref.sessionId }), "invalid")).toBe(true);
    expect((await listSessions(t.space, { includeArchived: true, limit: 1000 })).length).toBe(before);
    expect(await getSession(t.space, id)).toMatchObject({ kind: "call" });
  });

  it("a call's work is hidden from the session list; session actions and proposals are refused in it", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ defaultWorkspaceId: ws.id });
    const id = await call(agent.id);
    const started = await handOff(agent.id, id);
    const listed = (await listSessions(t.space, { excludeKinds: ["call"], limit: 1000 })).map((s) => s.id);
    expect(listed).not.toContain(id);
    expect(listed).not.toContain(started.sessionId);

    const helper = (err: unknown) => {
      expect(isEngineError(err, "refused")).toBe(true);
      expect(err).toMatchObject({ detail: { reason: HELPER_SESSION_REFUSAL, rootSessionId: id } });
    };
    helper(await refusal(t.engine.sessions.commit(t.space, started.sessionId, { message: "m", by: by() })));
    helper(await refusal(t.engine.sessions.discard(t.space, started.sessionId, { confirm: true, by: by() })));
    helper(await refusal(t.engine.sessions.requestPr(t.space, started.sessionId, { by: by() })));

    // A proposal is made from a chat; the call's work belongs to none.
    const orch = createOrchestration(t.engine);
    try {
      const ref = await t.engine.threads.open(t.space, agent.id);
      const err = await refusal(
        orch.proposals.propose(t.space, {
          sourceThreadId: ref.threadId,
          sessionId: started.sessionId,
          by: { kind: "owner", userId: t.ownerId },
        }),
      );
      expect(isEngineError(err)).toBe(true);
    } finally {
      orch.dispose();
    }
  });

  it("lists calls newest first and reads one with its transcript and its tasks", async () => {
    const agent = await t.agent();
    const older = await call(agent.id);
    const id = await call(agent.id);
    await t.engine.sessions.post(t.space, id, {
      author: { kind: "owner", userId: t.ownerId },
      text: "Find the numbers.",
      idempotencyKey: `call:${id}:line:1`,
    });
    const task = await handOff(agent.id, id, "found them");
    const listed = await t.engine.sessions.listCalls(t.space, { agentId: agent.id });
    expect(listed.map((s) => s.id)).toEqual([id, older]);
    const read = await t.engine.sessions.getCall(t.space, id);
    expect(read?.messages.map((m) => m.text)).toEqual(["Find the numbers."]);
    expect(read?.children).toHaveLength(1);
    expect(read?.children[0]?.session.id).toBe(task.sessionId);
    expect(read?.children[0]?.run).toMatchObject({ id: task.runId, status: "succeeded" });
    expect(await t.engine.sessions.getCall(t.space, task.sessionId)).toBeNull();
  });

  it("deletes a call with its work and their folders; refuses while the work is going", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ defaultWorkspaceId: ws.id });
    const id = await call(agent.id);
    const done = await handOff(agent.id, id);
    const folder = (await getSession(t.space, done.sessionId))!.checkoutPath!;
    expect(existsSync(folder)).toBe(true);

    fake.script([{ sleepMs: 1500 }, ...fakeScripts.reply("slow")]);
    const going = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "a slow one",
      origin: owner(t.ownerId),
      parentSessionId: id,
    });
    expect(isEngineError(await refusal(t.engine.sessions.deleteCall(t.space, id, { by: by() })), "busy")).toBe(true);
    expect(await getSession(t.space, id)).not.toBeNull();
    await t.done(going.runId);

    await t.engine.sessions.deleteCall(t.space, id, { by: by() });
    for (const s of [id, done.sessionId, going.sessionId]) expect(await getSession(t.space, s)).toBeNull();
    expect(existsSync(folder)).toBe(false);
    const [row] = await listAudit(t.space, { target: id, action: "call.delete" });
    expect(row).toMatchObject({ detail: { agentId: agent.id, sessions: 3, runs: 2 } });

    expect(isEngineError(await refusal(t.engine.sessions.deleteCall(t.space, id, { by: by() })), "not_found")).toBe(true);
    // A chat's segment is not a call.
    const ref = await t.engine.threads.open(t.space, agent.id);
    expect(
      isEngineError(await refusal(t.engine.sessions.deleteCall(t.space, ref.sessionId, { by: by() })), "not_found"),
    ).toBe(true);
    expect(await getSession(t.space, ref.sessionId)).not.toBeNull();
  });
});
