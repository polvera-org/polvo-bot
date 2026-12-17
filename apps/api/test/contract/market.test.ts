// The marketplace contract, live: the core catalog through the web app's own client
// (`apps/web/src/api/market.ts`): browse, detail, add (one entry and a set), undo, update with
// keep-a-copy, remove, the team shape; ids with `/` travel percent-encoded. "Edited" is the source
// hash differing from the content hash; "update available" is a newer catalog version than the
// copy's (an older copy is made by lowering its stored version, as an old install would have it).
import { schemaNameForSpace } from "@polvo/db";
import { selectRows, updateRows } from "@polvo/db/testing";
import {
  MAIN_AGENT_REF,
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

  // #686: Pixel 5 built pages with the page tools and build-a-page; Pixel 6 is a designer with no
  // tools and design-direction (7 sends its mockups to the chat). An unedited Pixel 5 install is
  // offered the current version, and taking it swaps both.
  it("updateMarketEntry: an installed Pixel 5 is offered 7, which drops the page tools and swaps build-a-page for design-direction", async () => {
    const e = (await list()).find((x) => x.id === "core/pixel")!;
    expect(e).toMatchObject({ installed: false, version: "7" });
    const r = marketInstallResult.parse(await web.installMarketEntry(e.id));
    const skillRows = () => selectRows<{ id: string; source_key: string | null }>(space(), "skills");
    const keyOf = async (ids: string[]) => {
      const rows = new Map((await skillRows()).map((x) => [x.id, x.source_key]));
      return ids.map((id) => rows.get(id)).sort();
    };

    // Pixel 5, as an install from that catalog would have it: the page tools, build-a-page in the
    // place of design-direction, version 5, and unedited (the source hash is the content hash).
    const design = (await skillRows()).find((x) => x.source_key === "core/design-direction")!;
    await updateRows(space(), "skills", { id: design.id }, { source_key: "core/build-a-page", name: "build-a-page", source_version: "1" });
    await agents.updateAgent(r.id, { allowedTools: ["page_deploy", "page_publish", "page_list"] });
    const [row] = await selectRows<{ content_hash: string }>(space(), "agents", { id: r.id });
    await updateRows(space(), "agents", { id: r.id }, { source_version: "5", source_hash: row!.content_hash });
    const old = agentSchema.parse(await agents.getAgent(r.id));
    expect(old).toMatchObject({ allowedTools: ["page_deploy", "page_publish", "page_list"], editedSinceInstall: false, updateAvailable: true });
    expect(await keyOf(old.skills)).toEqual(["core/build-a-page", "core/house-voice", "core/keep-memory-tidy"]);
    expect((await list()).find((x) => x.id === e.id)).toMatchObject({ updateAvailable: true, edited: false, installedVersion: "5" });

    const u = marketUpdateResult.parse(await web.updateMarketEntry(e.id, { keepCopy: false }));
    expect(u.entry).toMatchObject({ updateAvailable: false, edited: false, installedVersion: "7" });
    expect(u.copyId).toBeNull();
    const now = agentSchema.parse(await agents.getAgent(r.id));
    expect(now).toMatchObject({ allowedTools: [], editedSinceInstall: false, updateAvailable: false });
    expect(await keyOf(now.skills)).toEqual(["core/design-direction", "core/house-voice", "core/keep-memory-tidy"]);
  });

  // #329: the market draws an agent from the seed every other screen draws it from.
  it("an agent's look in the market is the look of the agent the add gives the space", async () => {
    const e = (await list()).find((x) => x.kind === "agent" && !x.installed && x.id !== "core/lead")!;
    const r = marketInstallResult.parse(await web.installMarketEntry(e.id));
    const seedNow = async () => agentSchema.parse(await agents.getAgent(r.id)).avatarSeed;
    const shown = async () => ({
      listed: (await list()).find((x) => x.id === e.id)!.avatarSeed,
      detail: marketEntryDetail.parse(await web.getMarketEntry(e.id)).avatarSeed,
    });
    // Before and after the add: one face.
    expect(e.avatarSeed).toBe(await seedNow());

    // A copy saved before seeds defaulted has none: it is drawn from its slug, here as in chat.
    await updateRows(space(), "agents", { id: r.id }, { avatar_seed: null });
    const slug = await seedNow();
    expect(slug).not.toBe(e.avatarSeed);
    expect(await shown()).toEqual({ listed: slug, detail: slug });

    // The owner's own seed.
    await agents.updateAgent(r.id, { avatarSeed: "my-own-look" });
    expect(await shown()).toEqual({ listed: "my-own-look", detail: "my-own-look" });
  });

  it("a routine's agents in the market are drawn as the space's copies once added", async () => {
    // The core routine that names its agent (the rest ask the main agent by reference).
    const routine = "core/friday-changelog";
    const seedsOf = async () => {
      const d = marketEntryDetail.parse(await web.getMarketEntry(routine));
      if (d.content.kind !== "automation") throw new Error(`${routine} is not a routine`);
      return new Map(d.content.agents.map((a) => [a.entryId, a.avatarSeed]));
    };
    // Its agents not in the space yet, whatever the tests before added.
    for (const x of await list())
      if (x.installed && (x.id === routine || (await seedsOf()).has(x.id))) await web.removeMarketEntry(x.id);
    const before = await seedsOf();
    expect(before.size).toBeGreaterThan(0);

    const r = marketInstallResult.parse(await web.installMarketEntry(routine));
    const added = r.added.filter((a) => a.kind === "agent" && before.has(a.entryId));
    expect(added.map((a) => a.entryId).sort()).toEqual([...before.keys()].sort());
    for (const a of added) {
      // Before the add, the face the add gives it; then a copy with no seed of its own.
      expect(before.get(a.entryId)).toBe(agentSchema.parse(await agents.getAgent(a.id)).avatarSeed);
      await updateRows(space(), "agents", { id: a.id }, { avatar_seed: null });
    }
    const after = await seedsOf();
    for (const a of added) {
      const slug = agentSchema.parse(await agents.getAgent(a.id)).avatarSeed;
      expect(slug).not.toBe(before.get(a.entryId));
      expect(after.get(a.entryId)).toBe(slug);
    }
    await web.removeMarketEntry(routine);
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
  const list = async () => z.array(marketEntrySchema).parse(await web.listMarket());
  const allAgents = async () => z.array(agentSchema).parse(await agents.listAgents());

  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
    web = await m.web<MarketClient>("api/market.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
  });
  afterAll(async () => {
    await m?.stop();
  });

  const promptAgentOf = async (automationId: string) =>
    (await m.c.get<{ nodes: { type: string; config: Record<string, unknown> }[] }>(`/api/automations/${automationId}`)).json.nodes.find(
      (n) => n.type === "core.prompt_agent",
    )!.config.agentId;
  const mainAgentId = async () => (await m.c.get<{ mainAgentId: string | null }>("/api/space/settings")).json.mainAgentId;

  it("a routine in a space with no main agent installs the lead once, beside the owner's own Ori, and makes it the main agent", async () => {
    // The owner's own "Ori" cannot lead: the space has no main agent.
    const mine = agentSchema.parse(await agents.createAgent({ name: "Ori", job: "My own main agent" }));
    expect(await mainAgentId()).toBeNull();
    // The listing says so before the add: it adds the lead, as the main agent, with its skills.
    const listed = (await list()).find((x) => x.id === "core/hourly-work-loop")!;
    expect(listed.adds).toContainEqual(expect.objectContaining({ kind: "agent", entryId: "core/lead", inSpace: false }));
    expect(listed.addsText).toMatch(/no main agent, so it also adds .+ as your main agent\./);
    const leadSkills = listed.adds.filter((a) => a.kind === "skill" && a.entryId !== "core/work-loop").map((a) => a.entryId);
    expect(leadSkills.length).toBeGreaterThan(0);
    const r = marketInstallResult.parse(await web.installMarketEntry("core/hourly-work-loop"));
    const lead = r.added.find((a) => a.kind === "agent" && a.entryId === "core/lead")!;
    // The lead's skills the add created are reported, so undo can take them back.
    for (const k of leadSkills) expect(r.added).toContainEqual(expect.objectContaining({ kind: "skill", entryId: k, alreadyHad: false }));
    // The install result names it as added, under a free name.
    expect(lead).toMatchObject({ name: "Ori 2", alreadyHad: false });
    expect(lead.id).not.toBe(mine.id);
    expect(await mainAgentId()).toBe(lead.id);
    const names = (await allAgents()).map((a) => a.name.toLowerCase());
    expect(names.filter((n) => n === "ori")).toHaveLength(1);
    expect(agentSchema.parse(await agents.getAgent(mine.id))).toMatchObject({ name: "Ori", canLead: false, isBundled: false });
    // The new one reads as unedited, leads, and has the routine's skill.
    const made = agentSchema.parse(await agents.getAgent(lead.id));
    expect(made).toMatchObject({ editedSinceInstall: false, canLead: true });
    const workLoop = (await m.c.get<{ items: { id: string; name: string }[] }>("/api/skills")).json.items.find((s) => s.name === "work-loop")!;
    expect(made.skills).toContain(workLoop.id);
    // The routine holds the reference, not the lead's id.
    const auto = r.added.find((a) => a.kind === "automation")!;
    expect(await promptAgentOf(auto.id)).toBe(MAIN_AGENT_REF);

    // A second routine installs no further agent: the lead is the main agent now.
    const second = marketInstallResult.parse(await web.installMarketEntry("core/morning-summary"));
    expect(second.added.some((a) => a.kind === "agent")).toBe(false);
    expect((await allAgents()).filter((a) => /^ori 2$/i.test(a.name))).toHaveLength(1);
    expect(await promptAgentOf(second.added.find((a) => a.kind === "automation")!.id)).toBe(MAIN_AGENT_REF);

    // Undo takes back what each add created, the lead too.
    await web.undoMarketInstall("core/morning-summary", second.added.map((a) => a.id));
    await web.undoMarketInstall("core/hourly-work-loop", r.added.map((a) => a.id));
    expect((await refusal(agents.getAgent(lead.id))).status).toBe(404);
    // None of the lead's skills stays behind.
    const after = await list();
    for (const k of leadSkills) expect(after.find((x) => x.id === k), k).toMatchObject({ installed: false });
    await agents.deleteAgent(mine.id);
  });

  it("routines in a space whose main agent was made by hand ask it by reference, add no agent and give it their skills", async () => {
    const chief = agentSchema.parse(await agents.createAgent({ name: "Chief", job: "Runs the team" }));
    await agents.makeMainAgent(chief.id);
    // With a main agent, the listing adds the routine and its skill: no agent.
    const listed = (await list()).find((x) => x.id === "core/hourly-work-loop")!;
    expect(listed.adds.some((a) => a.kind === "agent")).toBe(false);
    expect(listed.addsText).not.toMatch(/no main agent/);
    const before = (await allAgents()).length;
    const loop = marketInstallResult.parse(await web.installMarketEntry("core/hourly-work-loop"));
    const brief = marketInstallResult.parse(await web.installMarketEntry("core/morning-brief"));
    for (const r of [loop, brief]) {
      expect(r.added.some((a) => a.kind === "agent")).toBe(false);
      expect(await promptAgentOf(r.added.find((a) => a.kind === "automation")!.id)).toBe(MAIN_AGENT_REF);
    }
    expect((await allAgents()).length).toBe(before);
    expect((await allAgents()).filter((a) => /^ori\b/i.test(a.name))).toEqual([]);
    const skills = (await m.c.get<{ items: { id: string; name: string }[] }>("/api/skills")).json.items;
    const workLoop = skills.find((s) => s.name === "work-loop")!;
    expect(agentSchema.parse(await agents.getAgent(chief.id)).skills).toContain(workLoop.id);

    // A fresh copy is not edited and has no update; one at the older version shows the update.
    const entry = async () => (await list()).find((x) => x.id === "core/hourly-work-loop")!;
    expect(await entry()).toMatchObject({ installed: true, edited: false, updateAvailable: false });
    await updateRows(space(), "automations", { id: loop.id }, { source_version: "4" });
    expect(await entry()).toMatchObject({ updateAvailable: true });

    await web.undoMarketInstall("core/morning-brief", brief.added.map((a) => a.id));
    await web.undoMarketInstall("core/hourly-work-loop", loop.added.map((a) => a.id));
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

  it("a routine in a space whose bundled lead is not the main agent adds fine and leaves that agent as the owner set it", async () => {
    const leadId = (await list()).find((x) => x.id === "core/lead")!.installedId!;
    expect(leadId).toBeTruthy();
    const routineOnly = async (key: string) => {
      const listed = (await list()).find((x) => x.id === key)!;
      expect(listed.adds.some((a) => a.kind === "agent")).toBe(false);
      const r = marketInstallResult.parse(await web.installMarketEntry(key));
      expect(r.added.some((a) => a.kind === "agent")).toBe(false);
      expect(await promptAgentOf(r.added.find((a) => a.kind === "automation")!.id)).toBe(MAIN_AGENT_REF);
      return r;
    };

    // Can lead turned off by the owner: no main agent, and adding a routine does not turn it on.
    await agents.updateAgent(leadId, { canLead: false });
    expect(await mainAgentId()).toBeNull();
    const off = await routineOnly("core/morning-summary");
    expect(agentSchema.parse(await agents.getAgent(leadId))).toMatchObject({ canLead: false });
    expect(await mainAgentId()).toBeNull();
    await web.undoMarketInstall("core/morning-summary", off.added.map((a) => a.id));
    expect(agentSchema.parse(await agents.getAgent(leadId)).id).toBe(leadId);

    // Direct chat turned off (Can lead on): still no main agent, and the add does not fail.
    await agents.updateAgent(leadId, { directChat: false, canLead: true });
    expect(await mainAgentId()).toBeNull();
    const quiet = await routineOnly("core/plan-my-day");
    expect(agentSchema.parse(await agents.getAgent(leadId))).toMatchObject({ directChat: false, canLead: true });
    expect(await mainAgentId()).toBeNull();
    await web.undoMarketInstall("core/plan-my-day", quiet.added.map((a) => a.id));
    expect(agentSchema.parse(await agents.getAgent(leadId)).id).toBe(leadId);
  });
});
