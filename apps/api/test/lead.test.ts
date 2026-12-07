// "Can lead" (design 13.1, 12.5): `can_lead` gives an agent tools that start background work, so
// only the owner writes it, through setup (the main agent) and the agent routes. An agent added
// from the market never leads until the owner says so.
import { agentSchema, marketInstallResult, setupResult, setupStatusSchema, spaceSettingsSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, cookieOf, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("can lead", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let leadId: string;
  let teamIds: string[];

  beforeAll(async () => {
    w = await startWorld();
    const status = setupStatusSchema.parse((await w.call("GET", "/api/setup?recheck=1")).json());
    expect(status.lead).not.toBeNull();
    const team = status.starters.slice(0, 1).map((s) => s.id);
    const res = await w.call("POST", "/api/setup", {
      body: {
        name: "Owner",
        email: "owner@test.invalid",
        password: "correct horse battery",
        spaceName: "Home",
        lead: { name: "Octo", avatarSeed: "octo", traits: [] },
        team,
      },
    });
    expect(res.statusCode).toBe(201);
    const result = setupResult.parse(res.json());
    cookie = cookieOf(res);
    space = result.spaceId;
    leadId = result.agentId!;
    const all = await agents();
    teamIds = all.filter((a) => a.id !== leadId).map((a) => a.id);
    expect(teamIds.length).toBe(team.length);
  });
  afterAll(async () => {
    await w?.close();
  });

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const agents = async () =>
    (await call("GET", "/api/agents")).json<{ items: unknown[] }>().items.map((x) => agentSchema.parse(x));
  const agent = async (id: string) => agentSchema.parse((await call("GET", `/api/agents/${id}`)).json());

  it("setup makes the main agent a lead, and nobody else", async () => {
    expect((await agent(leadId)).canLead).toBe(true);
    for (const id of teamIds) expect((await agent(id)).canLead).toBe(false);
  });

  it("setup stores its lead as the space's main agent", async () => {
    const settings = spaceSettingsSchema.parse((await call("GET", "/api/space/settings")).json());
    expect(settings.mainAgentId).toBe(leadId);
  });

  it("an agent added from the market does not lead", async () => {
    const added = await call("POST", `/api/market/${encodeURIComponent("core/bram")}/install`);
    expect(added.statusCode).toBe(201);
    const r = marketInstallResult.parse(added.json());
    expect((await agent(r.id)).canLead).toBe(false);
  });

  it("the owner switches it with PATCH, and it is returned", async () => {
    const id = teamIds[0]!;
    const on = await call("PATCH", `/api/agents/${id}`, { canLead: true });
    expect(on.statusCode).toBe(200);
    expect(agentSchema.parse(on.json()).canLead).toBe(true);
    expect((await agent(id)).canLead).toBe(true);
    // Other edits leave it alone.
    const renamed = await call("PATCH", `/api/agents/${id}`, { name: "Renamed helper" });
    expect(agentSchema.parse(renamed.json()).canLead).toBe(true);
    const off = await call("PATCH", `/api/agents/${id}`, { canLead: false });
    expect(agentSchema.parse(off.json()).canLead).toBe(false);
  });

  it("is not changed without a signed-in owner", async () => {
    const res = await w.call("PATCH", `/api/agents/${teamIds[0]!}`, { space, body: { canLead: true } });
    expect(res.statusCode).toBe(401);
    expect((await agent(teamIds[0]!)).canLead).toBe(false);
  });

  it("is taken on create, and false when left out", async () => {
    const made = await call("POST", "/api/agents", { name: "Planner", job: "Plans.", canLead: true });
    expect(made.statusCode).toBe(201);
    expect(agentSchema.parse(made.json()).canLead).toBe(true);
    const plain = await call("POST", "/api/agents", { name: "Doer", job: "Does." });
    expect(agentSchema.parse(plain.json()).canLead).toBe(false);
  });
});
