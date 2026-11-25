// An agent's main chat, made on first use (`POST /api/agents/:id/chat`): an instance whose chats
// were not carried over (the settings move left `threads` empty) still lets the owner message
// every agent with direct chat. Get or create: a repeat, or several at once, answer one chat.
import {
  createAgent,
  deleteAgent,
  getDefaultThread,
  listAgentThreads,
  setAgentPaused,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { threadSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("an agent's main chat, made on first use", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let ref: SpaceRef;
  let n = 0;

  const open = (agentId: string) => w.call("POST", `/api/agents/${agentId}/chat`, { cookie, space });
  /** An agent as the settings move leaves it: no chat at all. */
  const bare = (over: { directChat?: boolean } = {}) => {
    n += 1;
    return createAgent(ref, { name: `Bare ${n}`, slug: `bare-${n}`, ...over });
  };

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    ref = await w.spaceRef(space);
  });
  afterAll(async () => {
    await w?.close();
  });

  it("makes the main chat the first time, then answers the same one", async () => {
    const agent = await bare();
    expect(await getDefaultThread(ref, agent.id)).toBeNull();

    const first = await open(agent.id);
    expect(first.statusCode).toBe(200);
    const made = threadSchema.parse(first.json());
    expect(made).toMatchObject({ kind: "agent", agentId: agent.id, isDefault: true, title: agent.name });
    expect(made.lastMessage).toBeNull();

    const again = await open(agent.id);
    expect(again.statusCode).toBe(200);
    expect(threadSchema.parse(again.json()).id).toBe(made.id);
    expect((await listAgentThreads(ref, agent.id)).map((t) => t.id)).toEqual([made.id]);

    // It is in the chat list now, as every main chat is.
    const list = await w.call("GET", "/api/threads", { cookie, space });
    expect(list.json<{ items: { id: string }[] }>().items.map((t) => t.id)).toContain(made.id);
  });

  it("makes one chat when several open it at once", async () => {
    const agent = await bare();
    const all = await Promise.all(Array.from({ length: 6 }, () => open(agent.id)));
    expect(all.map((r) => r.statusCode)).toEqual(Array(6).fill(200));
    const ids = new Set(all.map((r) => threadSchema.parse(r.json()).id));
    expect(ids.size).toBe(1);
    expect(await listAgentThreads(ref, agent.id)).toHaveLength(1);
  });

  it("refuses an agent that only takes work from other agents", async () => {
    const helper = await bare({ directChat: false });
    const res = await open(helper.id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: "conflict", details: { reason: "no_direct_chat" } } });
    expect(await getDefaultThread(ref, helper.id)).toBeNull();
  });

  it("makes no chat for a paused agent, but opens the one it already has", async () => {
    const agent = await bare();
    await setAgentPaused(ref, agent.id, true);
    const refused = await open(agent.id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: "conflict", details: { reason: "paused" } } });
    expect(await getDefaultThread(ref, agent.id)).toBeNull();

    await setAgentPaused(ref, agent.id, false);
    const made = threadSchema.parse((await open(agent.id)).json());
    await setAgentPaused(ref, agent.id, true);
    const still = await open(agent.id);
    expect(still.statusCode).toBe(200);
    expect(threadSchema.parse(still.json()).id).toBe(made.id);
  });

  it("answers 404 for a deleted agent and one that does not exist", async () => {
    const agent = await bare();
    await deleteAgent(ref, agent.id);
    expect((await open(agent.id)).statusCode).toBe(404);
    expect((await open("00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
  });
});
