// GET /api/office (plan "office", decisions 7, 8, 10): each agent's running and waiting runs and
// who it works for, in the caller's space only. And the /team line a child chat's run lights.
//
// The runs are rows written straight into the space's schema: the counts and the askers come from
// the database, so no harness has to be kept busy.
import { randomUUID } from "node:crypto";

import { insertRow, updateRows } from "@polvo/db/testing";
import { delegationEdgeSchema, officeSchema, spaceSchema } from "@polvo/shared";
import type { OfficeDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { askerOf, officeAgents } from "../src/modules/office/office.routes.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe("office grouping", () => {
  const row = (o: Partial<Parameters<typeof askerOf>[0]>) => ({
    agent_id: "a",
    status: "running",
    origin: "owner",
    asker_id: null,
    asker_name: null,
    ...o,
  });

  it("leaves routines, channels, deleted askers and the agent itself out of the list", () => {
    expect(askerOf(row({ origin: "automation" }))).toBeNull();
    expect(askerOf(row({ origin: "channel" }))).toBeNull();
    expect(askerOf(row({ origin: "delegation", asker_id: "b", asker_name: null }))).toBeNull();
    expect(askerOf(row({ asker_id: "a", asker_name: "Self" }))).toBeNull();
    expect(askerOf(row({ origin: null }))).toEqual({ kind: "owner", agentId: null, name: "you" });
  });

  it("dedupes the askers, the owner first, then by name, and counts a routine's run", () => {
    const agents = officeAgents([
      row({ asker_id: "z", asker_name: "Zed", origin: "delegation" }),
      row({ asker_id: "j", asker_name: "Juno", origin: "delegation", status: "queued" }),
      row({ asker_id: "z", asker_name: "Zed", origin: "delegation" }),
      row({}),
      row({ origin: "automation", status: "queued" }),
    ]);
    expect(agents).toEqual([
      {
        agentId: "a",
        running: 3,
        waiting: 2,
        workingFor: [
          { kind: "owner", agentId: null, name: "you" },
          { kind: "agent", agentId: "j", name: "Juno" },
          { kind: "agent", agentId: "z", name: "Zed" },
        ],
      },
    ]);
  });
});

describe.skipIf(!reachable)("GET /api/office", () => {
  let w: World;
  let cookie: string;
  let space: string;
  const ids: Record<string, string> = {};
  let planted = 0;

  const agent = async (name: string, inSpace = space): Promise<string> => {
    const res = await w.call("POST", "/api/agents", { cookie, space: inSpace, body: { name, harness: "fake", model: "fake-1" } });
    expect(res.statusCode).toBe(201);
    return res.json<{ id: string }>().id;
  };

  /**
   * Plants a row in a space; returns its id (made here when the row has none). A run gets a `seq`:
   * Postgres would take one from its sequence, SQLite has no default.
   */
  const plant = async (spaceId: string, table: string, row: Record<string, unknown>): Promise<string> => {
    const id = (row.id as string | undefined) ?? randomUUID();
    const seq = table === "runs" && row.seq === undefined ? { seq: ++planted } : {};
    await insertRow(await w.spaceRef(spaceId), table, { id, ...seq, ...row });
    return id;
  };
  const patch = async (spaceId: string, table: string, id: string, fields: Record<string, unknown>) =>
    updateRows(await w.spaceRef(spaceId), table, { id }, fields);

  /** A chat thread of `agentId`; a child chat when `parentThreadId` is given. */
  const thread = (spaceId: string, agentId: string, parentThreadId: string | null = null) =>
    plant(spaceId, "threads", {
      kind: "agent",
      agent_id: agentId,
      origin: parentThreadId ? "child" : "owner",
      parent_thread_id: parentThreadId,
    });

  /** One run of `agentId` in a session of its own (one active run per session). */
  const run = async (
    spaceId: string,
    agentId: string,
    o: { status?: "queued" | "running"; origin?: string; parentRunId?: string; threadId?: string } = {},
  ) => {
    const origin = o.origin ?? "owner";
    const sessionId = await plant(spaceId, "sessions", { kind: "chat", agent_id: agentId, origin_kind: origin });
    return plant(spaceId, "runs", {
      session_id: sessionId,
      thread_id: o.threadId ?? null,
      agent_id: agentId,
      harness: "fake",
      status: o.status ?? "running",
      origin,
      parent_run_id: o.parentRunId ?? null,
    });
  };

  const office = async (): Promise<OfficeDto> => {
    const res = await w.call("GET", "/api/office", { cookie, space });
    expect(res.statusCode).toBe(200);
    return officeSchema.parse(res.json());
  };

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    for (const n of ["Polvo", "Juno", "Quill", "Scout", "Gone", "Idle"]) ids[n] = await agent(n);
  });
  afterAll(async () => {
    await w?.close();
  });

  it("needs a signed-in user", async () => {
    expect((await w.call("GET", "/api/office", { space })).statusCode).toBe(401);
  });

  it("is empty with nothing running", async () => {
    const o = await office();
    expect(o.agents).toEqual([]);
    expect(o.capacity).toEqual({ max: 4, running: 0, queued: 0 });
  });

  it("counts running and waiting runs and lists everyone each agent works for", async () => {
    const { Polvo, Juno, Quill, Scout, Gone } = ids;
    // Polvo: the owner's run. Juno: the owner's run, waiting.
    const polvoRun = await run(space, Polvo!);
    const junoRun = await run(space, Juno!, { status: "queued" });
    // Quill works for Polvo twice (handed off), for Juno once (waiting), and in a child chat of
    // Juno's chat (counted for Juno, the lead).
    await run(space, Quill!, { origin: "delegation", parentRunId: polvoRun });
    await run(space, Quill!, { origin: "delegation", parentRunId: polvoRun });
    await run(space, Quill!, { origin: "delegation", parentRunId: junoRun, status: "queued" });
    const junoChat = await thread(space, Juno!);
    const childChat = await thread(space, Quill!, junoChat);
    await run(space, Quill!, { origin: "delegation", threadId: childChat });
    // Scout: a routine's run (counted, works for nobody listed) and a child chat of Polvo's.
    await run(space, Scout!, { origin: "automation", status: "queued" });
    const polvoChat = await thread(space, Polvo!);
    await run(space, Scout!, { origin: "delegation", threadId: await thread(space, Scout!, polvoChat) });
    // A deleted agent's run is not shown.
    await run(space, Gone!);
    await patch(space, "agents", Gone!, { deleted_at: new Date() });

    const o = await office();
    const by = new Map(o.agents.map((a) => [a.agentId, a]));
    expect(by.size).toBe(4);
    expect(by.has(ids.Idle!)).toBe(false);
    expect(by.has(Gone!)).toBe(false);
    const you = { kind: "owner", agentId: null, name: "you" };
    expect(by.get(Polvo!)).toEqual({ agentId: Polvo, running: 1, waiting: 0, workingFor: [you] });
    expect(by.get(Juno!)).toEqual({ agentId: Juno, running: 0, waiting: 1, workingFor: [you] });
    expect(by.get(Quill!)).toEqual({
      agentId: Quill,
      running: 3,
      waiting: 1,
      workingFor: [
        { kind: "agent", agentId: Juno, name: "Juno" },
        { kind: "agent", agentId: Polvo, name: "Polvo" },
      ],
    });
    expect(by.get(Scout!)).toEqual({
      agentId: Scout,
      running: 1,
      waiting: 1,
      workingFor: [{ kind: "agent", agentId: Polvo, name: "Polvo" }],
    });
  });

  it("lights the line from a lead to the agent of its child chat on /team", async () => {
    const { Polvo, Scout } = ids;
    const add = await w.call("POST", "/api/team/edges", { cookie, space, body: { fromAgentId: Polvo, toAgentId: Scout } });
    expect(add.statusCode).toBe(201);
    const edges = (await w.call("GET", "/api/team/edges", { cookie, space }))
      .json<{ items: unknown[] }>()
      .items.map((e) => delegationEdgeSchema.parse(e));
    expect(edges.find((e) => e.fromAgentId === Polvo && e.toAgentId === Scout)?.inUse).toBe(true);
  });

  // The owner's live case: Polvo spawned Scout as an independent child; Scout's first run in its
  // child chat waits for a slot, handed over by the lead's run (and, after a restart, without it).
  it("counts an independent child's first queued run for the lead, and lights the lead's line", async () => {
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Child case" } });
    expect(created.statusCode).toBe(201);
    const sp = spaceSchema.parse(created.json()).id;
    const polvo = await agent("Polvo", sp);
    const scout = await agent("Scout", sp);
    expect((await w.call("POST", "/api/team/edges", { cookie, space: sp, body: { fromAgentId: polvo, toAgentId: scout } })).statusCode).toBe(201);

    const leadChat = await thread(sp, polvo);
    const childChat = await thread(sp, scout, leadChat);
    const segment = (threadId: string, agentId: string, origin: string) =>
      plant(sp, "sessions", {
        kind: "chat",
        agent_id: agentId,
        origin_kind: origin,
        thread_id: threadId,
        segment_index: 0,
        started_reason: "first",
      });
    const leadRun = await plant(sp, "runs", {
      session_id: await segment(leadChat, polvo, "owner"),
      thread_id: leadChat,
      agent_id: polvo,
      harness: "fake",
      status: "running",
      origin: "owner",
    });
    await plant(sp, "children", {
      parent_thread_id: leadChat,
      child_thread_id: childChat,
      kind: "independent",
      task: "look around",
      state: "queued",
      grants: { tools: [], credentials: [] },
      spawned_by_run_id: leadRun,
    });
    const childRun = await plant(sp, "runs", {
      session_id: await segment(childChat, scout, "delegation"),
      thread_id: childChat,
      agent_id: scout,
      harness: "fake",
      status: "queued",
      origin: "delegation",
      parent_run_id: leadRun,
    });
    expect(leadRun).not.toBe(childRun);

    const check = async () => {
      const o = officeSchema.parse((await w.call("GET", "/api/office", { cookie, space: sp })).json());
      expect(o.agents.find((a) => a.agentId === scout)).toEqual({
        agentId: scout,
        running: 0,
        waiting: 1,
        workingFor: [{ kind: "agent", agentId: polvo, name: "Polvo" }],
      });
      const edges = (await w.call("GET", "/api/team/edges", { cookie, space: sp }))
        .json<{ items: unknown[] }>()
        .items.map((e) => delegationEdgeSchema.parse(e));
      expect(edges.find((e) => e.fromAgentId === polvo && e.toAgentId === scout)?.inUse).toBe(true);
    };
    // With parent_run_id pointing at the lead's run.
    await check();
    // Without it (the thread path alone), and with the lead's run ended.
    await patch(sp, "runs", childRun, { parent_run_id: null });
    await patch(sp, "runs", leadRun, { status: "succeeded" });
    await check();
  });

  it("shows only the caller's space", async () => {
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Second" } });
    expect(created.statusCode).toBe(201);
    const other = spaceSchema.parse(created.json()).id;
    const there = await agent("Elsewhere", other);
    await run(other, there);

    const here = await office();
    expect(here.agents.some((a) => a.agentId === there)).toBe(false);
    const res = await w.call("GET", "/api/office", { cookie, space: other });
    expect(officeSchema.parse(res.json()).agents).toEqual([
      { agentId: there, running: 1, waiting: 0, workingFor: [{ kind: "owner", agentId: null, name: "you" }] },
    ]);
  });
});
