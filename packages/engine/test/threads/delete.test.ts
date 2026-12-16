// Deleting a chat (`EngineThreads.delete`): what is refused (the default chat, a chat a plugin
// keeps, a child chat, a lead with open children, a busy chat; the first two not once the agent
// is deleted, and a deleted agent's open children are closed first where orchestration runs:
// test/orchestration/lead-delete.test.ts), and what goes (the rows, child chats, the chat's
// folders), with an audit row.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import {
  createChild,
  deleteAgent,
  getRun,
  getSession,
  getThread,
  listAudit,
  setChildState,
} from "@polvo/db";

import { enginePaths } from "../../src/core/context.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const GRANTS = { tools: [], credentials: [] };

describe.skipIf(!reachable)("deleting a chat", () => {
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
  const del = (threadId: string) => t.engine.threads.delete(t.space, threadId, { by: by() });
  async function say(threadId: string, text: string, script: FakeStep[]) {
    fake.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    return { ...sent, req: fake.runs.find((r) => r.runId === sent.runId)! };
  }

  it("refuses the default chat, a chat a plugin keeps and a child chat", async () => {
    const agent = await t.agent({ name: "Keeper" });
    const main = await t.engine.threads.open(t.space, agent.id);
    await expect(del(main.threadId)).rejects.toMatchObject({ code: "default_chat" });
    const kept = await t.engine.threads.create(t.space, agent.id, {
      origin: "channel",
      originKey: "slack:dm:D1",
      protectedBy: "slack",
    });
    await expect(del(kept.threadId)).rejects.toMatchObject({
      code: "refused",
      detail: { reason: "protected", by: "slack" },
    });
    const child = await t.engine.threads.create(t.space, agent.id, {
      origin: "child",
      parentThreadId: main.threadId,
    });
    await expect(del(child.threadId)).rejects.toMatchObject({ code: "child_chat" });
    expect(await getThread(t.space, kept.threadId)).not.toBeNull();
    await expect(del("00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("a deleted agent's chat goes even when it is the main chat or a plugin keeps it", async () => {
    const agent = await t.agent({ name: "Gone" });
    const main = await t.engine.threads.open(t.space, agent.id);
    const kept = await t.engine.threads.create(t.space, agent.id, {
      origin: "channel",
      originKey: "slack:dm:D2",
      protectedBy: "slack",
    });
    const child = await t.engine.threads.create(t.space, agent.id, {
      origin: "child",
      parentThreadId: main.threadId,
    });
    await deleteAgent(t.space, agent.id);
    // A child chat still goes with its lead's chat, not on its own.
    await expect(del(child.threadId)).rejects.toMatchObject({ code: "child_chat" });
    await del(kept.threadId);
    await del(main.threadId);
    expect(await getThread(t.space, kept.threadId)).toBeNull();
    expect(await getThread(t.space, main.threadId)).toBeNull();
    expect(await getThread(t.space, child.threadId)).toBeNull();
  });

  it("refuses while a run is going; deletes once it is stopped", async () => {
    const agent = await t.agent({ name: "Busy" });
    const chat = await t.engine.threads.create(t.space, agent.id);
    fake.script(fakeScripts.hang());
    const sent = await t.engine.threads.send(t.space, chat.threadId, {
      text: "a long job",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    await until(() => fake.runs.some((r) => r.runId === sent.runId), "the run");
    await expect(del(chat.threadId)).rejects.toMatchObject({ code: "busy" });
    await t.engine.runs.stop(t.space, sent.runId, by());
    await t.done(sent.runId);
    await del(chat.threadId);
    expect(await getThread(t.space, chat.threadId)).toBeNull();
    expect(await getRun(t.space, sent.runId)).toBeNull();
  });

  it("removes the rows and the chat's checkout, and writes an audit row", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Coder", defaultWorkspaceId: ws.id });
    const chat = await t.engine.threads.create(t.space, agent.id, { title: "Fix it" });
    const done = await say(chat.threadId, "hello", fakeScripts.reply("hi"));
    const folder = done.req.workdir;
    expect(existsSync(folder)).toBe(true);

    await del(chat.threadId);
    expect(await getThread(t.space, chat.threadId)).toBeNull();
    expect(await getSession(t.space, done.sessionId)).toBeNull();
    expect(await getRun(t.space, done.runId)).toBeNull();
    expect(existsSync(folder)).toBe(false);
    const [row] = await listAudit(t.space, { target: chat.threadId, action: "thread.delete" });
    expect(row).toMatchObject({ actorKind: "owner", detail: { title: "Fix it", chats: 1, runs: 1 } });
  });

  it("removes a scratch chat's folder", async () => {
    const agent = await t.agent({ name: "Scratcher" });
    const chat = await t.engine.threads.create(t.space, agent.id, { workspaceId: null });
    const done = await say(chat.threadId, "hello", fakeScripts.reply("hi"));
    expect(existsSync(done.req.workdir)).toBe(true);
    await del(chat.threadId);
    expect(existsSync(done.req.workdir)).toBe(false);
  });

  it("removes the files delivered to the chat and to the chats under it, and no other chat's", async () => {
    const agent = await t.agent({ name: "Deliverer" });
    const lead = await t.engine.threads.create(t.space, agent.id, { title: "Lead" });
    const child = await t.engine.threads.create(t.space, agent.id, {
      origin: "child",
      parentThreadId: lead.threadId,
    });
    const other = await t.engine.threads.create(t.space, agent.id, { title: "Other" });
    const paths = enginePaths(t.dataDir, t.space.schemaName.slice("space_".length));
    const plant = (threadId: string) => {
      const dir = paths.attachments(threadId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(`${dir}/00000000-0000-4000-8000-000000000001`, "bytes");
      return dir;
    };
    const [leadDir, childDir, otherDir] = [plant(lead.threadId), plant(child.threadId), plant(other.threadId)];
    await createChild(t.space, {
      parentThreadId: lead.threadId,
      childThreadId: child.threadId,
      kind: "scratch",
      title: "",
      task: "x",
      baseSha: null,
      grants: GRANTS,
      spawnedByRunId: null,
    }).then((row) => setChildState(t.space, row.id, "stopped", { patch: { closedAt: new Date() } }));
    await del(lead.threadId);
    expect(existsSync(leadDir)).toBe(false);
    expect(existsSync(childDir)).toBe(false);
    expect(existsSync(otherDir)).toBe(true);
  });

  it("a lead waits for its open children, then takes its closed child chats with it", async () => {
    const agent = await t.agent({ name: "Lead" });
    const lead = await t.engine.threads.create(t.space, agent.id, { title: "Lead" });
    const child = await t.engine.threads.create(t.space, agent.id, {
      origin: "child",
      parentThreadId: lead.threadId,
    });
    const row = await createChild(t.space, {
      parentThreadId: lead.threadId,
      childThreadId: child.threadId,
      kind: "scratch",
      title: "",
      task: "x",
      baseSha: null,
      grants: GRANTS,
      spawnedByRunId: null,
    });
    await expect(del(lead.threadId)).rejects.toMatchObject({ code: "lead_chat" });
    await setChildState(t.space, row.id, "stopped", { patch: { closedAt: new Date() } });
    await del(lead.threadId);
    expect(await getThread(t.space, lead.threadId)).toBeNull();
    expect(await getThread(t.space, child.threadId)).toBeNull();
  });

  it("a deleted agent's lead still refuses a child nothing could close (no orchestration)", async () => {
    // Orchestration closes them (test/orchestration/lead-delete.test.ts); this engine has none.
    const agent = await t.agent({ name: "Orphan lead" });
    const lead = await t.engine.threads.create(t.space, agent.id, { title: "Lead" });
    const child = await t.engine.threads.create(t.space, agent.id, {
      origin: "child",
      parentThreadId: lead.threadId,
    });
    await createChild(t.space, {
      parentThreadId: lead.threadId,
      childThreadId: child.threadId,
      kind: "scratch",
      title: "",
      task: "x",
      baseSha: null,
      grants: GRANTS,
      spawnedByRunId: null,
    });
    await deleteAgent(t.space, agent.id);
    await expect(del(lead.threadId)).rejects.toMatchObject({ code: "lead_chat" });
    expect(await getThread(t.space, child.threadId)).not.toBeNull();
  });
});
