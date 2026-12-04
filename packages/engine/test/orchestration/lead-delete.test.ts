// Deleting a lead's chat (`EngineThreads.delete`) while it has open children. A live agent's chat
// refuses (`lead_chat`): its lead stops or merges them. Once the chat's agent is deleted nothing
// can, so the delete closes them itself, as `stop_child` with `discard` does: a running child is
// stopped, its work committed on its branch, its copy removed; then the chats go.
import { existsSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import type { FakeScript, FakeStep } from "@polvo/kernel/testing";
import { archiveAgentThreads, deleteAgent, getChild, getSession, getThread } from "@polvo/db";
import type { Agent } from "@polvo/db";

import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { owner, until } from "../support/engine.js";
import { gated, gitIn, reply, spawnStep, startCrew } from "./support.js";
import type { Crew } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("deleting a lead's chat with open children", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space() });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const del = (threadId: string) =>
    t.engine.threads.delete(t.space, threadId, { by: { userId: t.ownerId } });

  /** The checkout path and branch of a child chat's current segment. */
  async function copyOf(childThreadId: string) {
    const thread = await getThread(t.space, childThreadId);
    const session = await getSession(t.space, thread!.currentSessionId!);
    return { path: session!.checkoutPath!, branch: session!.branch!, sessionId: session!.id };
  }

  /**
   * A lead chat (not the main one) with two open children: "busy" wrote a file and works on,
   * "ready" wrote a file and reported.
   */
  async function leadWithChildren() {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    t.script(lead, [
      spawnStep({ agent: kid.name, task: "Start it.", title: "busy" }),
      spawnStep({ agent: kid.name, task: "Write it.", title: "ready" }),
      ...reply(),
    ]);
    const write = (file: string): FakeStep[] => [
      { writeFile: { path: file, content: "done\n" } },
      ...reply(`Wrote ${file}.`),
    ];
    // Each child's run plays by its task, whichever of the two starts first.
    const playKid: FakeScript = (req) =>
      write(req.prompt.includes("Start it.") ? "busy.txt" : "ready.txt");
    t.script(kid, playKid);
    t.script(kid, playKid);
    const chat = await t.engine.threads.create(t.space, lead.id, { title: "Team work" });
    const sent = await t.engine.threads.send(t.space, chat.threadId, {
      text: "go",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("expected the lead's run to start");
    await t.done(sent.runId);
    const busy = await t.childOf(chat.threadId, "busy");
    const ready = await t.childOf(chat.threadId, "ready");
    const reported = (id: string) => async () =>
      (await getChild(t.space, id))?.state === "reported" || undefined;
    await until(reported(busy.id), "the busy child's report");
    await until(reported(ready.id), "the ready child's report");
    await t.settle();
    // The owner writes to "busy": it changes its file again and works on.
    let wrote = false;
    t.script(
      kid,
      gated(
        [{ writeFile: { path: "busy.txt", content: "half done\n" } }],
        () => void (wrote = true),
        fakeScripts.hang(),
      ),
    );
    await t.engine.threads.send(t.space, busy.childThreadId, {
      text: "keep going",
      origin: owner(t.ownerId),
    });
    await until(() => wrote || undefined, "the busy child's second run");
    return { lead, chat: chat.threadId, busy, ready };
  }

  /** As the agent's delete route does it: the row, then its chats archived. */
  async function deleteTheAgent(agent: Agent) {
    await deleteAgent(t.space, agent.id);
    await archiveAgentThreads(t.space, agent.id);
  }

  it("a live agent's chat refuses while its children are open (lead_chat)", async () => {
    const { chat, busy } = await leadWithChildren();
    await expect(del(chat)).rejects.toMatchObject({ code: "lead_chat" });
    expect(await getThread(t.space, chat)).not.toBeNull();
    const still = (await getChild(t.space, busy.id))!;
    expect(still.closedAt).toBeNull();
    expect(t.engine.runs.isActive((await copyOf(busy.childThreadId)).sessionId)).toBe(true);
    await t.orch.stop(t.space, busy.id, { discard: true, by: { userId: t.ownerId } });
  });

  it("a deleted agent's chat goes: its children are stopped and closed, their copies removed", async () => {
    const { lead, chat, busy, ready } = await leadWithChildren();
    const copies = {
      busy: await copyOf(busy.childThreadId),
      ready: await copyOf(ready.childThreadId),
    };
    expect(existsSync(copies.busy.path)).toBe(true);
    expect(existsSync(copies.ready.path)).toBe(true);

    await deleteTheAgent(lead);
    await del(chat);
    await t.settle();

    expect(await getThread(t.space, chat)).toBeNull();
    expect(await getThread(t.space, busy.childThreadId)).toBeNull();
    expect(await getThread(t.space, ready.childThreadId)).toBeNull();
    expect(await getChild(t.space, busy.id)).toBeNull();
    expect(t.engine.runs.isActive(copies.busy.sessionId)).toBe(false);
    expect(existsSync(copies.busy.path)).toBe(false);
    expect(existsSync(copies.ready.path)).toBe(false);
    // The branches stay, with each child's work committed on them.
    const rt = await t.engine.internals.spaces.resolve(t.space);
    const mirror = t.engine.internals.spaces.paths(rt).mirror(t.ws.id);
    const tipOf = (branch: string) => gitIn(mirror, "rev-parse", `refs/heads/${branch}`);
    expect(gitIn(mirror, "show", `${tipOf(copies.busy.branch)}:busy.txt`)).toBe("half done");
    expect(gitIn(mirror, "show", `${tipOf(copies.ready.branch)}:ready.txt`)).toBe("done");
  });

  it("a deleted agent's chat stays while a child cannot be closed (child_busy); it goes once it can", async () => {
    const { lead, chat, busy, ready } = await leadWithChildren();
    // The children are closed oldest first: "busy" is dropped before "ready" refuses.
    expect((await t.children(chat)).map((c) => c.id)).toEqual([busy.id, ready.id]);
    const copies = {
      busy: await copyOf(busy.childThreadId),
      ready: await copyOf(ready.childThreadId),
    };
    // Something holds the "ready" child's copy, as a run does: its work cannot be committed.
    const release = await t.engine.internals.deps.workspaces.acquireRun(copies.ready.path);
    try {
      await deleteTheAgent(lead);
      await expect(del(chat)).rejects.toMatchObject({ code: "child_busy" });
      await t.settle();

      // Nothing of the lead chat went, nor the child that could not be closed.
      expect(await getThread(t.space, chat)).not.toBeNull();
      expect(await getThread(t.space, ready.childThreadId)).not.toBeNull();
      const stuck = (await getChild(t.space, ready.id))!;
      expect(stuck.closedAt).toBeNull();
      expect(existsSync(copies.ready.path)).toBe(true);
      // The child before it was already dropped: stopped, closed, its copy removed.
      const dropped = (await getChild(t.space, busy.id))!;
      expect(dropped.state).toBe("stopped");
      expect(dropped.closedAt).not.toBeNull();
      expect(t.engine.runs.isActive(copies.busy.sessionId)).toBe(false);
      expect(existsSync(copies.busy.path)).toBe(false);
    } finally {
      release();
    }

    // Once the copy is free, the delete goes through.
    await del(chat);
    await t.settle();
    expect(await getThread(t.space, chat)).toBeNull();
    expect(await getThread(t.space, busy.childThreadId)).toBeNull();
    expect(await getThread(t.space, ready.childThreadId)).toBeNull();
    expect(await getChild(t.space, busy.id)).toBeNull();
    expect(await getChild(t.space, ready.id)).toBeNull();
    expect(existsSync(copies.ready.path)).toBe(false);
    const rt = await t.engine.internals.spaces.resolve(t.space);
    const mirror = t.engine.internals.spaces.paths(rt).mirror(t.ws.id);
    const tipOf = (branch: string) => gitIn(mirror, "rev-parse", `refs/heads/${branch}`);
    expect(gitIn(mirror, "show", `${tipOf(copies.ready.branch)}:ready.txt`)).toBe("done");
  });
});
