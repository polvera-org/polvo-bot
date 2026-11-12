// Many chats per agent (orchestration design, section 6.1): the default chat, New chat, rename,
// archive, `/clear` without `/new`, child chats keeping their copy, cards on messages, `onIdle`
// and `sendQueued` with a message id.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import {
  appendMessage,
  createChild,
  getCurrentSegment,
  getDefaultThread,
  getMessage,
  getRun,
  getSession,
  getThread,
  listAgentThreads,
  listThreadSegments,
  setAgentPaused,
  setChildState,
} from "@polvo/db";

import type { FinishedRun } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const GRANTS = { tools: [], credentials: [] };

describe.skipIf(!reachable)("many chats per agent", () => {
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
  const thread = (id: string) => t.db((d) => getThread(d, id));
  async function say(threadId: string, text: string, script?: FakeStep[]) {
    if (script) fake.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    return { ...sent, req: fake.runs.find((r) => r.runId === sent.runId)! };
  }
  /** A lead chat with one open child chat of the same agent. */
  async function leadWithChild(name: string, workspaceId?: string) {
    const agent = await t.agent({ name, ...(workspaceId ? { defaultWorkspaceId: workspaceId } : {}) });
    const lead = await t.engine.threads.open(t.space, agent.id);
    const child = await t.engine.threads.create(t.space, agent.id, {
      origin: "child",
      parentThreadId: lead.threadId,
      title: "Child",
    });
    const row = await t.db((d) =>
      createChild(d, {
        parentThreadId: lead.threadId,
        childThreadId: child.threadId,
        kind: "stacked",
        title: "Child",
        task: "Do the thing.",
        baseSha: null,
        grants: GRANTS,
        spawnedByRunId: null,
      }),
    );
    return { agent, lead, child, row };
  }

  it("creates the default chat once per agent, whoever asks and however many at once", async () => {
    const agent = await t.agent({ name: "Once" });
    const refs = await Promise.all(
      Array.from({ length: 8 }, () => t.engine.threads.open(t.space, agent.id)),
    );
    for (const r of refs) expect(r).toEqual(refs[0]);
    const row = await t.db((d) => getDefaultThread(d, agent.id));
    expect(row).toMatchObject({ id: refs[0]!.threadId, isDefault: true, origin: "owner" });
    expect(await t.db((d) => listAgentThreads(d, agent.id))).toHaveLength(1);
  });

  it("New chat opens another chat with its first segment, in the agent's folder or the one given", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Many", defaultWorkspaceId: ws.id });
    const main = await t.engine.threads.open(t.space, agent.id);
    const other = await t.engine.threads.create(t.space, agent.id, { title: "  Side quest  " });
    expect(other.threadId).not.toBe(main.threadId);
    expect(other.segmentIndex).toBe(0);
    expect(await thread(other.threadId)).toMatchObject({
      kind: "agent",
      agentId: agent.id,
      isDefault: false,
      origin: "owner",
      title: "Side quest",
      currentSessionId: other.sessionId,
    });
    expect((await t.db((d) => getSession(d, other.sessionId)))?.workspaceId).toBe(ws.id);
    const scratch = await t.engine.threads.create(t.space, agent.id, { workspaceId: null });
    expect((await t.db((d) => getSession(d, scratch.sessionId)))?.workspaceId).toBeNull();
    expect((await thread(scratch.threadId))?.title).toBe("");
    // The default chat is still the default.
    expect((await t.engine.threads.open(t.space, agent.id)).threadId).toBe(main.threadId);
    expect(await t.db((d) => listAgentThreads(d, agent.id))).toHaveLength(3);

    await expect(
      t.engine.threads.create(t.space, agent.id, { origin: "channel" }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      t.engine.threads.create(t.space, agent.id, { origin: "child" }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      t.engine.threads.create(t.space, "00000000-0000-4000-8000-000000000000"),
    ).rejects.toMatchObject({ code: "not_found" });
    const paused = await t.agent({ name: "Napping" });
    await t.db((d) => setAgentPaused(d, paused.id, true));
    await expect(t.engine.threads.create(t.space, paused.id)).rejects.toMatchObject({
      code: "agent_unavailable",
    });
  });

  it("renames a chat, but not the default one", async () => {
    const agent = await t.agent({ name: "Namer" });
    const main = await t.engine.threads.open(t.space, agent.id);
    const other = await t.engine.threads.create(t.space, agent.id);
    await t.engine.threads.rename(t.space, other.threadId, " Release notes ");
    expect((await thread(other.threadId))?.title).toBe("Release notes");
    await expect(t.engine.threads.rename(t.space, main.threadId, "Mine")).rejects.toMatchObject({
      code: "default_chat",
    });
    await expect(t.engine.threads.rename(t.space, other.threadId, "   ")).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("archives a chat: never the default one, never while it runs; an archived chat takes no message", async () => {
    const agent = await t.agent({ name: "Archivist" });
    const main = await t.engine.threads.open(t.space, agent.id);
    const other = await t.engine.threads.create(t.space, agent.id);
    await expect(t.engine.threads.archive(t.space, main.threadId)).rejects.toMatchObject({
      code: "default_chat",
    });

    fake.script(fakeScripts.hang());
    const sent = await t.engine.threads.send(t.space, other.threadId, {
      text: "a long job",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    await until(() => fake.runs.some((r) => r.runId === sent.runId), "the run");
    await expect(t.engine.threads.archive(t.space, other.threadId)).rejects.toMatchObject({
      code: "busy",
    });
    await t.engine.runs.stop(t.space, sent.runId, by());
    await t.done(sent.runId);

    await t.engine.threads.archive(t.space, other.threadId);
    await t.engine.threads.archive(t.space, other.threadId); // again: nothing happens
    expect((await thread(other.threadId))?.archivedAt).not.toBeNull();
    await expect(
      t.engine.threads.send(t.space, other.threadId, { text: "hi", origin: owner(t.ownerId) }),
    ).rejects.toMatchObject({ code: "archived" });
    expect(await t.db((d) => listAgentThreads(d, agent.id))).toHaveLength(1);

    await t.engine.threads.unarchive(t.space, other.threadId);
    expect((await thread(other.threadId))?.archivedAt).toBeNull();
    await say(other.threadId, "back again", fakeScripts.reply("welcome back"));
  });

  it("a child chat is archived only by the host, and a lead chat only once its children are closed", async () => {
    const { lead, child, row } = await leadWithChild("Lead");
    await expect(t.engine.threads.archive(t.space, child.threadId)).rejects.toMatchObject({
      code: "child_chat",
    });
    const leadOther = await t.engine.threads.create(t.space, (await thread(lead.threadId))!.agentId!);
    // A lead that is not the default chat: its open children block the archive.
    const second = await t.engine.threads.create(t.space, (await thread(lead.threadId))!.agentId!, {
      origin: "child",
      parentThreadId: leadOther.threadId,
    });
    await t.db((d) =>
      createChild(d, {
        parentThreadId: leadOther.threadId,
        childThreadId: second.threadId,
        kind: "independent",
        title: "",
        task: "x",
        baseSha: null,
        grants: GRANTS,
        spawnedByRunId: null,
      }),
    );
    await expect(t.engine.threads.archive(t.space, leadOther.threadId)).rejects.toMatchObject({
      code: "lead_chat",
    });

    await t.engine.threads.archive(t.space, child.threadId, { host: true });
    expect((await thread(child.threadId))?.archivedAt).not.toBeNull();
    await expect(t.engine.threads.unarchive(t.space, child.threadId)).rejects.toMatchObject({
      code: "child_chat",
    });
    await t.db((d) => setChildState(d, row.id, "merged", { patch: { closedAt: new Date() } }));
  });

  it("runs two chats of one agent at the same time, each in its own copy; /clear in one leaves the other alone", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Twins", defaultWorkspaceId: ws.id });
    const a = await t.engine.threads.open(t.space, agent.id);
    const b = await t.engine.threads.create(t.space, agent.id, { title: "B" });
    fake.script(fakeScripts.slow(400, 40, "a done"));
    fake.script(fakeScripts.slow(400, 40, "b done"));
    const [ra, rb] = await Promise.all([
      t.engine.threads.send(t.space, a.threadId, { text: "job a", origin: owner(t.ownerId) }),
      t.engine.threads.send(t.space, b.threadId, { text: "job b", origin: owner(t.ownerId) }),
    ]);
    if (ra.kind !== "started" || rb.kind !== "started") throw new Error("not both started");
    await until(() => {
      const active = t.engine.runs.activeRunIds();
      return active.includes(ra.runId) && active.includes(rb.runId);
    }, "both runs at once");
    await t.done(ra.runId);
    await t.done(rb.runId);
    const wa = fake.runs.find((r) => r.runId === ra.runId)!.workdir;
    const wb = fake.runs.find((r) => r.runId === rb.runId)!.workdir;
    expect(wa).not.toBe(wb);

    const bSegment = await t.db((d) => getCurrentSegment(d, b.threadId));
    const cleared = await t.engine.threads.command(t.space, a.threadId, { kind: "clear", by: by() });
    if (!cleared.ok) throw new Error(`refused: ${cleared.reason}`);
    expect(cleared.ref.segmentIndex).toBe(1);
    expect(await t.db((d) => getCurrentSegment(d, b.threadId))).toEqual(bSegment);
    expect(await t.db((d) => listThreadSegments(d, b.threadId))).toHaveLength(1);
    const next = await say(b.threadId, "still here?", fakeScripts.reply("yes"));
    expect(next.req.workdir).toBe(wb);
    expect(fake.calls.at(-1)).toMatchObject({ mode: "resume" });
  });

  it("/clear in a child chat keeps its copy, and its folder cannot change", async () => {
    const ws = await t.workspace();
    const { child, row } = await leadWithChild("Keeper", ws.id);
    const first = await say(child.threadId, "work", [
      { writeFile: { path: "wip.md", content: "half\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    const before = (await t.db((d) => getSession(d, child.sessionId)))!;
    expect(before.branch).toBeTruthy();
    expect(before.checkoutPath).toBe(first.req.workdir);
    // Unsaved work is no question for a child: it is carried.
    const cleared = await t.engine.threads.command(t.space, child.threadId, {
      kind: "clear",
      by: by(),
    });
    if (!cleared.ok) throw new Error(`refused: ${cleared.reason}`);
    const after = (await t.db((d) => getSession(d, cleared.ref.sessionId)))!;
    expect(after).toMatchObject({ branch: before.branch, checkoutPath: before.checkoutPath });
    const other = await t.workspace();
    await expect(
      t.engine.threads.changeWorkspace(t.space, child.threadId, other.id, { by: by() }),
    ).rejects.toMatchObject({ code: "child_chat" });
    await t.db((d) => setChildState(d, row.id, "merged", { patch: { closedAt: new Date() } }));
  });

  it("stores a card on the message, whether the run starts at once or the message waits", async () => {
    const agent = await t.agent({ name: "Cards" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const card = { kind: "child_note", entries: [] };
    fake.script(fakeScripts.slow(250, 40, "one"));
    const now = await t.engine.threads.send(t.space, ref.threadId, {
      text: "news",
      origin: { kind: "delegation", parentRunId: "00000000-0000-4000-8000-000000000001" },
      card,
      idempotencyKey: "note-1",
    });
    if (now.kind !== "started") throw new Error("not started");
    fake.script(fakeScripts.reply("two"));
    const later = await t.engine.threads.send(t.space, ref.threadId, {
      text: "more news",
      origin: { kind: "delegation", parentRunId: "00000000-0000-4000-8000-000000000001" },
      card,
    });
    expect(later.kind).toBe("queued");
    // A retry of the first does not write a second message.
    const retry = await t.engine.threads.send(t.space, ref.threadId, {
      text: "news",
      origin: { kind: "delegation", parentRunId: "00000000-0000-4000-8000-000000000001" },
      card,
      idempotencyKey: "note-1",
    });
    expect(retry).toMatchObject({ kind: "started", runId: now.runId });
    await t.done(now.runId);
    await until(async () => (await t.engine.threads.queued(t.space, ref.threadId)).length === 0, "drain");
    await t.engine.idle();
    const m1 = await t.db((d) => getMessage(d, now.messageId));
    const m2 = await t.db((d) => getMessage(d, later.messageId));
    expect(m1).toMatchObject({ card, authorKind: "system", runId: now.runId });
    expect(m2).toMatchObject({ card, authorKind: "system", status: "sent" });
  });

  it("onIdle fires once, after the run of the last waiting message", async () => {
    const agent = await t.agent({ name: "Idler" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const seen: FinishedRun[] = [];
    const sub = t.engine.threads.onIdle((run) => {
      if (run.threadId === ref.threadId) seen.push(run);
    });
    fake.script(fakeScripts.slow(250, 40, "one"));
    fake.script(fakeScripts.reply("two"));
    const first = await t.engine.threads.send(t.space, ref.threadId, {
      text: "1",
      origin: owner(t.ownerId),
    });
    const second = await t.engine.threads.send(t.space, ref.threadId, {
      text: "2",
      origin: owner(t.ownerId),
    });
    if (first.kind !== "started" || second.kind !== "queued") throw new Error("unexpected");
    await t.done(first.runId);
    await until(() => seen.length > 0, "the idle call");
    await t.engine.idle();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.run.id).not.toBe(first.runId);
    expect((await t.db((d) => getRun(d, seen[0]!.run.id)))?.status).toBe("succeeded");
    void sub.dispose();
  });

  it("sendQueued with a message id starts that message and no other; a host message stays the host's", async () => {
    const agent = await t.agent({ name: "Picker" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    // Waiting messages left by a restart: nothing starts them by itself.
    const [owners, hosts] = await t.db(async (d) => [
      (
        await appendMessage(d, {
          sessionId: ref.sessionId,
          author: { kind: "owner", ref: t.ownerId },
          text: "the owner's",
          status: "queued",
        })
      ).message,
      (
        await appendMessage(d, {
          sessionId: ref.sessionId,
          author: { kind: "system", ref: "00000000-0000-4000-8000-000000000002" },
          text: "the host's",
          status: "queued",
        })
      ).message,
    ]);
    expect(
      await t.engine.threads.sendQueued(t.space, ref.threadId, {
        messageId: "00000000-0000-4000-8000-000000000009",
      }),
    ).toBeNull();
    fake.script(fakeScripts.reply("for the host"));
    const started = await t.engine.threads.sendQueued(t.space, ref.threadId, {
      messageId: hosts.id,
    });
    if (started?.kind !== "started") throw new Error("not started");
    expect(started.messageId).toBe(hosts.id);
    await t.done(started.runId);
    expect((await t.db((d) => getRun(d, started.runId)))?.origin).toBe("delegation");
    expect(fake.runs.at(-1)!.prompt).toBe("the host's");
    expect((await t.engine.threads.queued(t.space, ref.threadId)).map((m) => m.id)).toEqual([
      owners.id,
    ]);
  });

  it("a folder written in one chat is not seen by the other chat's copy", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Apart", defaultWorkspaceId: ws.id });
    const a = await t.engine.threads.open(t.space, agent.id);
    const b = await t.engine.threads.create(t.space, agent.id);
    const ra = await say(a.threadId, "write", fakeScripts.reply("ok"));
    writeFileSync(path.join(ra.req.workdir, "only-a.md"), "a\n");
    const rb = await say(b.threadId, "look", fakeScripts.reply("ok"));
    expect(rb.req.workdir).not.toBe(ra.req.workdir);
    expect(existsSync(path.join(rb.req.workdir, "only-a.md"))).toBe(false);
  });
});
