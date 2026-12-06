// The marketplace contract, live: the core catalog through the web app's own client
// (`apps/web/src/api/market.ts`): browse, detail, add (one entry and a set), undo, update with
// keep-a-copy, remove, the team shape; ids with `/` travel percent-encoded. "Edited" is the source
// hash differing from the content hash; "update available" is a newer catalog version than the
// copy's (an older copy is made by lowering its stored version, as an old install would have it).
import { schemaNameForSpace } from "@polvo/db";
import { updateRows } from "@polvo/db/testing";
import {
  agentSchema,
  marketEntryDetail,
  marketEntrySchema,
  marketExtras,
  marketInstallResult,
  marketRemoveResult,
  marketUpdateResult,
} from "@polvo/shared";
import type { AgentCreateInput, AgentPatch } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface MarketClient {
  listMarket(): Promise<unknown[]>;
  getMarketEntry(id: string): Promise<unknown>;
  getMarketExtras(): Promise<unknown>;
  installMarketEntry(id: string): Promise<unknown>;
  undoMarketInstall(id: string, ids: string[]): Promise<void>;
  updateMarketEntry(id: string, body: { keepCopy?: boolean }): Promise<unknown>;
  removeMarketEntry(id: string): Promise<unknown>;
  applyMarketTeam(entryIds: string[]): Promise<unknown>;
  canPretendMarketStates(): boolean;
}
interface AgentsClient {
  getAgent(id: string): Promise<unknown>;
  updateAgent(id: string, body: AgentPatch): Promise<unknown>;
  listAgents(): Promise<unknown[]>;
  createAgent(body: AgentCreateInput): Promise<unknown>;
  deleteAgent(id: string): Promise<void>;
  makeMainAgent(id: string): Promise<unknown>;
}

describe.skipIf(!reachable)("market contract (web client against the composed server)", () => {
  let m: Manage;
  let web: MarketClient;
  let agents: AgentsClient;
  const list = async () => z.array(marketEntrySchema).parse(await web.listMarket());
  const space = () => ({ id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) });

  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
    web = await m.web<MarketClient>("api/market.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("listMarket: the catalog, nothing added yet; the demo control is mock-only", async () => {
    const all = await list();
    expect(all.length).toBeGreaterThan(5);
    expect(new Set(all.map((e) => e.kind))).toEqual(new Set(["agent", "skill", "automation"]));
    expect(all.every((e) => !e.installed && e.id.includes("/"))).toBe(true);
    expect(web.canPretendMarketStates()).toBe(false);
  });

  it("getMarketEntry: an id with a slash, percent-encoded; content and no copy yet", async () => {
    const agent = (await list()).find((e) => e.kind === "agent" && e.adds.some((a) => a.kind === "skill"))!;
    const d = marketEntryDetail.parse(await web.getMarketEntry(agent.id));
    expect(d.id).toBe(agent.id);
    expect(d.content.kind).toBe("agent");
    expect(d.yours).toBeNull();
    expect(d.removal).toBeNull();
    expect((await refusal(web.getMarketEntry("core/no-such-thing"))).status).toBe(404);
  });

  it("getMarketExtras: starters and the team shape", async () => {
    const x = marketExtras.parse(await web.getMarketExtras());
    expect(x.starters.length).toBeGreaterThan(0);
    expect(x.team.length).toBeGreaterThan(0);
  });

  it("installMarketEntry then undoMarketInstall: an agent with its skills, and back", async () => {
    const e = (await list()).find((x) => x.kind === "agent" && x.adds.some((a) => a.kind === "skill"))!;
    const r = marketInstallResult.parse(await web.installMarketEntry(e.id));
    expect(r.kind).toBe("agent");
    expect(r.added[0]).toMatchObject({ kind: "agent", entryId: e.id, alreadyHad: false });
    expect(r.added.some((a) => a.kind === "skill")).toBe(true);
    expect(r.entry).toMatchObject({ installed: true, installedId: r.id, edited: false, updateAvailable: false });
    // The agent is a chat agent with its thread.
    const threads = await m.c.get<{ items: { agentId: string | null }[] }>("/api/threads");
    expect(threads.json.items.some((t) => t.agentId === r.id)).toBe(true);
    expect((await refusal(web.installMarketEntry(e.id))).status).toBe(409);

    await web.undoMarketInstall(e.id, r.added.map((a) => a.id));
    const after = (await list()).find((x) => x.id === e.id)!;
    expect(after.installed).toBe(false);
    expect((await refusal(agents.getAgent(r.id))).status).toBe(404);
  });

  it("an automation adds its agent too (a set)", async () => {
    const auto = (await list()).find((x) => x.kind === "automation" && x.needsPlugins.length === 0 && x.adds.some((a) => a.kind === "agent"));
    if (!auto) return;
    const r = marketInstallResult.parse(await web.installMarketEntry(auto.id));
    expect(r.kind).toBe("automation");
    expect(r.added.some((a) => a.kind === "agent")).toBe(true);
    const removed = marketRemoveResult.parse(await web.removeMarketEntry(auto.id));
    expect(removed.entry.installed).toBe(false);
  });

  // Moved from the e2e product suite: the morning summary set, by its id.
  it("a set by id (core/morning-summary): the routine switched off, with its agent and skills", async () => {
    const r = marketInstallResult.parse(await web.installMarketEntry("core/morning-summary"));
    expect(r.added.map((a) => a.kind)).toEqual(expect.arrayContaining(["automation", "agent", "skill"]));
    const autos = (await m.c.get<{ items: { name: string; enabled: boolean }[] }>("/api/automations")).json.items;
    const installed = autos.filter((a) => /morning/i.test(a.name));
    expect(installed).toHaveLength(1);
    expect(installed[0]!.enabled).toBe(false);
    expect(z.array(agentSchema).parse(await agents.listAgents()).map((a) => a.name)).toContain("Ori");
    // Undone whole (agent and skills too), so the later tests see the catalog as before.
    await web.undoMarketInstall("core/morning-summary", r.added.map((a) => a.id));
    expect((await list()).find((x) => x.id === "core/morning-summary")!.installed).toBe(false);
  });

  it("updateMarketEntry: update available on an older copy; keep a copy of mine, then take the new one", async () => {
    const e = (await list()).find((x) => x.kind === "agent")!;
    const r = marketInstallResult.parse(await web.installMarketEntry(e.id));
    // An older copy, as an install from an earlier catalog would have it.
    await updateRows(space(), "agents", { id: r.id }, { source_version: "0" });
    expect((await list()).find((x) => x.id === e.id)).toMatchObject({ updateAvailable: true, edited: false, installedVersion: "0" });
    expect(agentSchema.parse(await agents.getAgent(r.id)).updateAvailable).toBe(true);

    // The owner changed theirs: "edited", and the agent no longer offers the update itself.
    await agents.updateAgent(r.id, { instructions: "My own words." });
    expect((await list()).find((x) => x.id === e.id)).toMatchObject({ updateAvailable: true, edited: true });
    expect(agentSchema.parse(await agents.getAgent(r.id))).toMatchObject({ editedSinceInstall: true, updateAvailable: false });
    const d = marketEntryDetail.parse(await web.getMarketEntry(e.id));
    expect(d.yours).toMatchObject({ kind: "agent", instructions: "My own words." });

    const u = marketUpdateResult.parse(await web.updateMarketEntry(e.id, { keepCopy: true }));
    expect(u.entry).toMatchObject({ updateAvailable: false, edited: false, installedVersion: e.version });
    expect(u.copyId).not.toBeNull();
    const copy = agentSchema.parse(await agents.getAgent(u.copyId!));
    expect(copy.instructions).toBe("My own words.");
    expect(copy.isBundled).toBe(false);
    expect((await refusal(web.updateMarketEntry(e.id, {}))).status).toBe(409);
  });

  it("updateMarketEntry: the main agent keeps the name and look the owner chose", async () => {
    const e = (await list()).find((x) => x.id === "core/lead")!;
    expect(e).toBeDefined();
    const r = marketInstallResult.parse(await web.installMarketEntry(e.id));
    // Named and dressed at setup, then an older copy, as an install from an earlier catalog.
    await agents.updateAgent(r.id, { name: "Juniper", avatarSeed: "juniper-look" });
    await updateRows(space(), "agents", { id: r.id }, { source_version: "0" });
    expect((await list()).find((x) => x.id === e.id)).toMatchObject({ updateAvailable: true });

    const u = marketUpdateResult.parse(await web.updateMarketEntry(e.id, { keepCopy: false }));
    expect(u.entry).toMatchObject({ updateAvailable: false, edited: false, installedVersion: e.version });
    expect(agentSchema.parse(await agents.getAgent(r.id))).toMatchObject({
      name: "Juniper",
      avatarSeed: "juniper-look",
      editedSinceInstall: false,
    });
  });

  it("removeMarketEntry: says what goes and what stays", async () => {
    const e = (await list()).find((x) => x.kind === "agent" && x.installed)!;
    const d = marketEntryDetail.parse(await web.getMarketEntry(e.id));
    expect(d.removal?.goes.length).toBeGreaterThan(0);
    const r = marketRemoveResult.parse(await web.removeMarketEntry(e.id));
    expect(r.entry.installed).toBe(false);
    expect(r.removal).toEqual(d.removal);
    expect((await refusal(web.removeMarketEntry(e.id))).status).toBe(404);
  });

  it("applyMarketTeam: the suggested lines between the agents added", async () => {
    const x = marketExtras.parse(await web.getMarketExtras());
    // A line to an agent this space does not have yet. The catalog's team is hub and spoke, so the
    // line starts at the main agent, which may be in the space already.
    const have = new Set((await list()).filter((e) => e.installed).map((e) => e.id));
    const pick = x.team.find((t) => !have.has(t.to))!;
    if (!have.has(pick.from)) await web.installMarketEntry(pick.from);
    await web.installMarketEntry(pick.to);
    const r = z.object({ added: z.number() }).parse(await web.applyMarketTeam([pick.from, pick.to]));
    expect(r.added).toBeGreaterThan(0);
    // Again: nothing new.
    expect(z.object({ added: z.number() }).parse(await web.applyMarketTeam([pick.from, pick.to])).added).toBe(0);
  });
});

// 0.2.2: the main agent installs able to lead, and a routine's bundled main agent never lands as
// a second agent with the name of one the owner has (0.2.1 added a second "Ori"). A space of its
// own: these tests need it without a copy of the core lead.
describe.skipIf(!reachable)("market contract: the main agent", () => {
  let m: Manage;
  let web: MarketClient;
  let agents: AgentsClient;
  const space = () => ({ id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) });
  const allAgents = async () => z.array(agentSchema).parse(await agents.listAgents());

  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
    web = await m.web<MarketClient>("api/market.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("a routine's main agent beside the owner's own of that name: added as \"Ori 2\", the owner's untouched", async () => {
    const mine = agentSchema.parse(await agents.createAgent({ name: "Ori", job: "My own main agent" }));
    const r = marketInstallResult.parse(await web.installMarketEntry("core/morning-summary"));
    const lead = r.added.find((a) => a.kind === "agent" && a.entryId === "core/lead")!;
    // The install result names it as added.
    expect(lead).toMatchObject({ name: "Ori 2", alreadyHad: false });
    expect(lead.id).not.toBe(mine.id);
    const names = (await allAgents()).map((a) => a.name.toLowerCase());
    expect(names.filter((n) => n === "ori")).toHaveLength(1);
    expect(agentSchema.parse(await agents.getAgent(mine.id))).toMatchObject({ name: "Ori", canLead: false, isBundled: false });
    // The new one reads as unedited, leads, and is who the routine asks.
    expect(agentSchema.parse(await agents.getAgent(lead.id))).toMatchObject({ editedSinceInstall: false, canLead: true });
    const auto = r.added.find((a) => a.kind === "automation")!;
    const graph = (await m.c.get<{ nodes: { type: string; config: Record<string, unknown> }[] }>(`/api/automations/${auto.id}`)).json;
    expect(graph.nodes.find((n) => n.type === "core.prompt_agent")!.config.agentId).toBe(lead.id);
    await web.undoMarketInstall("core/morning-summary", r.added.map((a) => a.id));
    await agents.deleteAgent(mine.id);
  });

  it("a routine in a space whose main agent was made by hand asks that agent, and adds no Ori", async () => {
    const chief = agentSchema.parse(await agents.createAgent({ name: "Chief", job: "Runs the team" }));
    await agents.makeMainAgent(chief.id);
    const r = marketInstallResult.parse(await web.installMarketEntry("core/morning-summary"));
    expect(r.added.some((a) => a.kind === "agent")).toBe(false);
    expect((await allAgents()).filter((a) => /^ori\b/i.test(a.name))).toEqual([]);
    const auto = r.added.find((a) => a.kind === "automation")!;
    const graph = (await m.c.get<{ nodes: { type: string; config: Record<string, unknown> }[] }>(`/api/automations/${auto.id}`)).json;
    expect(graph.nodes.find((n) => n.type === "core.prompt_agent")!.config.agentId).toBe(chief.id);
    await web.undoMarketInstall("core/morning-summary", r.added.map((a) => a.id));
    await agents.deleteAgent(chief.id);
  });

  it("installs the core lead with Can lead on; an update leaves the owner's choice alone", async () => {
    const r = marketInstallResult.parse(await web.installMarketEntry("core/lead"));
    expect(agentSchema.parse(await agents.getAgent(r.id))).toMatchObject({ name: "Ori", canLead: true });

    // The owner turned it off; then an update from an older copy.
    await agents.updateAgent(r.id, { canLead: false });
    await updateRows(space(), "agents", { id: r.id }, { source_version: "0" });
    marketUpdateResult.parse(await web.updateMarketEntry("core/lead", { keepCopy: false }));
    expect(agentSchema.parse(await agents.getAgent(r.id)).canLead).toBe(false);
  });
});
