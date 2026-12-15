import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MAIN_AGENT_REF } from "@polvo/shared";

import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { marketLead, marketStarters, marketTeam } from "../src/mock/fixtures/market";
import { startMockServer } from "./helpers";

const server = () => startMockServer();
type Server = ReturnType<typeof server>;

async function call<T = unknown>(
  s: Server,
  method: string,
  path: string,
  body?: unknown,
  space: string = SPACE.polvera,
): Promise<{ status: number; body: T }> {
  const res = await s.fetch(`/api${path}`, {
    method,
    headers: { "x-space-id": space, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}
const enc = encodeURIComponent;

interface Entry {
  id: string;
  kind: string;
  name: string;
  installed: boolean;
  installedId: string | null;
  edited: boolean;
  updateAvailable: boolean;
  version: string;
  avatarSeed: string | null;
  adds: { entryId: string; name: string; inSpace: boolean; avatarSeed: string | null }[];
  addsText: string;
  needs: { pluginId: string; enabled: boolean; bringsIt: boolean }[];
  whatChanged: string | null;
}
const list = async (s: Server) => (await call<{ items: Entry[] }>(s, "GET", "/market")).body.items;
const find = async (s: Server, id: string) => (await list(s)).find((e) => e.id === id) as Entry;
const names = async (s: Server, what: "agents" | "skills") =>
  (await call<{ items: { name: string }[] }>(s, "GET", `/${what}`)).body.items.map((i) => i.name);

afterEach(() => undefined);

describe("market mock: the catalog", () => {
  it("lists the real catalog: 8 agents (the main agent first), 20 skills, 6 automations, and what plugins ship", async () => {
    const s = server();
    const all = await list(s);
    const core = all.filter((e) => e.id.startsWith("core/"));
    expect(core.filter((e) => e.kind === "agent").map((e) => e.name)).toEqual([
      "Ori",
      "Iza",
      "Noor",
      "Ayan",
      "Vero",
      "Pena",
      "Mila",
      "Sweep",
    ]);
    expect(core.filter((e) => e.kind === "skill")).toHaveLength(20);
    expect(core.filter((e) => e.kind === "automation")).toHaveLength(6);
    expect(all.filter((e) => !e.id.startsWith("core/")).map((e) => e.id)).toEqual([
      "agent.researcher",
      "skill.research-digest",
      "automation.morning-digest",
      "agent.support-triage",
    ]);
  });

  it("says exactly what adding an entry puts in the space, like the bundle's listing", async () => {
    const s = server();
    const juno = await find(s, "core/juno");
    expect(juno.adds.map((a) => a.name)).toEqual([
      "Iza",
      "Design a change",
      "Break down a request",
      "Direct the design",
      "Keep memory tidy",
    ]);
    expect(juno.addsText).toBe(
      "Adds the agent Iza and 4 skills (Design a change, Break down a request, Direct the design, Keep memory tidy).",
    );
    const friday = await find(s, "core/friday-changelog");
    expect(friday.adds[0]?.name).toBe("Friday changelog");
    expect(friday.addsText).toMatch(
      /^Adds the automation Friday changelog \(switched off\) and 1 agent \(Pena\)/,
    );
  });

  it("serves a listing in full: instructions, skill body, graph, first message", async () => {
    const s = server();
    const bram = await call<{
      content: { kind: string; instructions: string; firstMessage: string };
    }>(s, "GET", `/market/${enc("core/bram")}`);
    expect(bram.body.content.kind).toBe("agent");
    expect(bram.body.content.instructions).toMatch(/^You are Ayan/);
    expect(bram.body.content.firstMessage).toMatch(/^Hi Ayan/);
    const skill = await call<{ content: { body: string; description: string } }>(
      s,
      "GET",
      `/market/${enc("core/define-done")}`,
    );
    expect(skill.body.content.description).toMatch(/^Use this when/);
    const routine = await call<{ content: { nodes: { type: string }[] } }>(
      s,
      "GET",
      `/market/${enc("core/morning-summary")}`,
    );
    expect(routine.body.content.nodes.map((n) => n.type)).toEqual([
      "core.schedule",
      "core.prompt_agent",
      "core.send_message",
    ]);
    expect((await call(s, "GET", `/market/${enc("core/nope")}`)).status).toBe(404);
  });

  it("mirrors packages/bundles (ids, titles, pitches, addsText, team, starters)", async () => {
    const dist = resolve(__dirname, "../../../packages/bundles/dist/index.js");
    if (!existsSync(dist)) {
      // CI builds it first (turbo.json: @polvo/web#test depends on @polvo/bundles#build), so a
      // missing build there is a broken pipeline, not a reason to pass. Locally: skipped.
      if (process.env.CI)
        throw new Error(`packages/bundles is not built (${dist}); CI must build it`);
      return;
    }
    // Read the catalog in a plain node process: it loads its content from disk.
    const json = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { catalog } from ${JSON.stringify(dist)};
         const { listings, team, starters, lead } = catalog;
         console.log(JSON.stringify({ listings, team, starters, lead }));`,
      ],
      { encoding: "utf8" },
    );
    const catalog = JSON.parse(json) as {
      listings: {
        key: string;
        title: string;
        pitch: string;
        addsText: string;
        version: number;
        needsPlugins: string[];
        tags: string[];
      }[];
      team: unknown[];
      starters: { agent: string }[];
      lead: { agent: string; blurb: string; firstMessage: string };
    };
    const s = server();
    const all = await list(s);
    const full = (await Promise.all(
      all.map(
        async (e) => (await call<Entry & { pitch: string }>(s, "GET", `/market/${enc(e.id)}`)).body,
      ),
    )) as (Entry & { pitch: string; tags: string[]; needsPlugins: string[] })[];
    for (const l of catalog.listings) {
      const mine = full.find((e) => e.id === l.key);
      expect(mine, l.key).toBeTruthy();
      expect(mine?.name).toBe(l.title);
      expect(mine?.pitch).toBe(l.pitch);
      expect(mine?.addsText).toBe(l.addsText);
      expect(mine?.version).toBe(String(l.version));
      expect(mine?.tags).toEqual(l.tags);
      expect(mine?.needsPlugins).toEqual(l.needsPlugins);
    }
    expect(marketTeam).toEqual(catalog.team);
    expect(catalog.listings).toHaveLength(34);
    expect({ ...marketLead }).toEqual({
      entryId: catalog.lead.agent,
      blurb: catalog.lead.blurb,
      firstMessage: catalog.lead.firstMessage,
    });
    expect(marketStarters.map((x) => x.entryId)).toEqual(catalog.starters.map((x) => x.agent));
  });
});

describe("market mock: adding, undoing, removing", () => {
  it("adds an agent with its skills as ordinary records, once", async () => {
    const s = server();
    const res = await call<{
      id: string;
      added: { name: string; alreadyHad: boolean; kind: string }[];
    }>(s, "POST", `/market/${enc("core/juno")}/install`);
    expect(res.status).toBe(201);
    expect(res.body.added.map((a) => a.name)).toEqual([
      "Iza",
      "Design a change",
      "Break down a request",
      "Direct the design",
      "Keep memory tidy",
    ]);
    expect(await names(s, "agents")).toContain("Iza");
    // skill records are named after the key: a slug
    expect(await names(s, "skills")).toEqual(
      expect.arrayContaining(["system-architect", "break-down-a-request", "keep-memory-tidy"]),
    );
    const agent = (
      await call<{
        skills: string[];
        isBundled: boolean;
        bundledVersion: string;
        traits: string[];
      }>(s, "GET", `/agents/${res.body.id}`)
    ).body;
    expect(agent.isBundled).toBe(true);
    expect(agent.bundledVersion).toBe("7");
    expect(agent.skills).toHaveLength(4);
    expect(agent.traits).toEqual(["plain", "quick", "asks-first"]);
    const again = await call(s, "POST", `/market/${enc("core/juno")}/install`);
    expect(again.status).toBe(409);
    const entry = await find(s, "core/juno");
    expect(entry).toMatchObject({ installed: true, edited: false, updateAvailable: false });
    expect(entry.adds.every((a) => a.inSpace)).toBe(true);
  });

  it("an agent the owner adds works without asking, as the API's default (#372)", async () => {
    const s = server();
    const res = await call<{ id: string }>(s, "POST", `/market/${enc("core/juno")}/install`);
    expect(res.status).toBe(201);
    const agent = await call<{ autonomy: boolean }>(s, "GET", `/agents/${res.body.id}`);
    expect(agent.body.autonomy).toBe(true);
  });

  // #329: as the API, the market draws an agent from the seed every other screen draws it from.
  it("draws an agent as the space's copy once added: the bundled seed first, then the owner's", async () => {
    const s = server();
    const seeds = async () => {
      const e = await find(s, "core/juno");
      const detail = (
        await call<{ avatarSeed: string | null }>(s, "GET", `/market/${enc("core/juno")}`)
      ).body;
      return { listed: e.avatarSeed, detail: detail.avatarSeed };
    };
    const before = await seeds();
    expect(before).toEqual({ listed: "juno-planner", detail: "juno-planner" });
    const res = await call<{ id: string }>(s, "POST", `/market/${enc("core/juno")}/install`);
    const own = async () =>
      (await call<{ avatarSeed: string }>(s, "GET", `/agents/${res.body.id}`)).body.avatarSeed;
    expect(await own()).toBe("juno-planner");
    expect(await seeds()).toEqual(before);

    await call(s, "PATCH", `/agents/${res.body.id}`, { avatarSeed: "My Own Look" });
    expect(await seeds()).toEqual({ listed: await own(), detail: await own() });
    expect(await own()).toBe("my-own-look");
  });

  it("names the lead a routine adds with the face it will have", async () => {
    const s = server();
    const listed = (
      await call<{ items: Entry[] }>(s, "GET", "/market", undefined, SPACE.mavu)
    ).body.items.find((e) => e.id === "core/morning-summary")!;
    expect(listed.adds.find((a) => a.entryId === "core/lead")?.avatarSeed).toBe("otto-lead");
  });

  it("brings only what is missing, and says what it already had", async () => {
    const s = server();
    await call(s, "POST", `/market/${enc("core/juno")}/install`);
    const scout = await call<{ added: { name: string; alreadyHad: boolean }[] }>(
      s,
      "POST",
      `/market/${enc("core/scout")}/install`,
    );
    expect(scout.body.added.map((a) => [a.name, a.alreadyHad])).toEqual([
      ["Mila", false],
      ["Research brief", false],
      ["Financial analysis", false],
      ["Update the docs", false],
      ["Keep memory tidy", true],
    ]);
    expect((await names(s, "skills")).filter((n) => n === "keep-memory-tidy")).toHaveLength(1);
  });

  it("adds a routine switched off, asking the main agent by reference: no agent added beside it", async () => {
    const s = server();
    const res = await call<{ id: string; added: { kind: string }[] }>(
      s,
      "POST",
      `/market/${enc("core/morning-summary")}/install`,
    );
    const auto = (
      await call<{
        enabled: boolean;
        nodes: { config: Record<string, unknown> }[];
        marketEntryId: string;
      }>(s, "GET", `/automations/${res.body.id}`)
    ).body;
    expect(auto.enabled).toBe(false);
    expect(auto.marketEntryId).toBe("core/morning-summary");
    // the routine runs as the main agent (Lesson Writer in Polvera), whoever it is when it runs
    expect(auto.nodes.find((n) => n.config.agentId)?.config.agentId).toBe(MAIN_AGENT_REF);
    expect(res.body.added.some((c) => c.kind === "agent")).toBe(false);
    const agents = (
      await call<{ items: { id: string; name: string; skills: string[] }[] }>(s, "GET", "/agents")
    ).body.items;
    expect(agents.find((a) => a.name === "Ori")).toBeUndefined();
    // the main agent has the routine's skill
    const skills = (await call<{ items: { id: string; name: string }[] }>(s, "GET", "/skills")).body
      .items;
    const skill = skills.find((x) => x.name === "break-down-a-request")!;
    expect(agents.find((a) => a.id === AGENT.polLesson)!.skills).toContain(skill.id);
  });

  it("a routine in a space with no main agent adds the lead once and makes it the main agent", async () => {
    const s = server();
    const first = await call<{
      added: { kind: string; entryId: string; id: string; alreadyHad: boolean }[];
    }>(s, "POST", `/market/${enc("core/morning-summary")}/install`, undefined, SPACE.mavu);
    const lead = first.body.added.find((c) => c.kind === "agent" && c.entryId === "core/lead")!;
    expect(lead).toMatchObject({ alreadyHad: false });
    const settings = await call<{ mainAgentId: string | null }>(
      s,
      "GET",
      "/space/settings",
      undefined,
      SPACE.mavu,
    );
    expect(settings.body.mainAgentId).toBe(lead.id);
    const second = await call<{ added: { kind: string }[] }>(
      s,
      "POST",
      `/market/${enc("core/plan-my-day")}/install`,
      undefined,
      SPACE.mavu,
    );
    expect(second.body.added.some((c) => c.kind === "agent")).toBe(false);
  });

  it("with no main agent, the listing names the lead it adds, and undo takes back the lead and its skills", async () => {
    const s = server();
    const listed = (
      await call<{ items: Entry[] }>(s, "GET", "/market", undefined, SPACE.mavu)
    ).body.items.find((e) => e.id === "core/morning-summary")!;
    expect(listed.adds).toContainEqual(
      expect.objectContaining({ entryId: "core/lead", inSpace: false }),
    );
    expect(listed.addsText).toMatch(/no main agent, so it also adds Ori as your main agent\./);
    const leadSkills = listed.adds
      .filter((a) => a.entryId !== "core/lead" && a.entryId !== "core/morning-summary")
      .map((a) => a.entryId)
      .filter((k) => k !== "core/break-down-a-request");
    expect(leadSkills.length).toBeGreaterThan(0);

    const added = await call<{
      added: { kind: string; entryId: string; id: string; alreadyHad: boolean }[];
    }>(s, "POST", `/market/${enc("core/morning-summary")}/install`, undefined, SPACE.mavu);
    for (const k of leadSkills)
      expect(added.body.added).toContainEqual(
        expect.objectContaining({ kind: "skill", entryId: k, alreadyHad: false }),
      );
    const ids = added.body.added.filter((a) => !a.alreadyHad).map((a) => a.id);
    expect(
      (await call(s, "POST", `/market/${enc("core/morning-summary")}/undo`, { ids }, SPACE.mavu))
        .status,
    ).toBe(204);
    const after = (await call<{ items: Entry[] }>(s, "GET", "/market", undefined, SPACE.mavu)).body
      .items;
    for (const k of ["core/lead", ...leadSkills])
      expect(
        after.find((e) => e.id === k),
        k,
      ).toMatchObject({ installed: false });

    // With a main agent (Polvera's), the same listing adds no agent.
    const polvera = await find(s, "core/morning-summary");
    expect(polvera.adds.some((a) => a.entryId === "core/lead")).toBe(false);
    expect(polvera.addsText).not.toMatch(/no main agent/);
  });

  it("a routine added outside the Market makes the lead the main agent, with Can lead and the routine's skill", async () => {
    const s = server();
    const made = await call<{ id: string; nodes: { config: Record<string, unknown> }[] }>(
      s,
      "POST",
      "/automations/bundled/install",
      { key: "core/morning-summary" },
      SPACE.mavu,
    );
    expect(made.status).toBe(201);
    const mainId = (
      await call<{ mainAgentId: string | null }>(s, "GET", "/space/settings", undefined, SPACE.mavu)
    ).body.mainAgentId;
    expect(mainId).toBeTruthy();
    const agents = (
      await call<{ items: { id: string; canLead: boolean; skills: string[] }[] }>(
        s,
        "GET",
        "/agents",
        undefined,
        SPACE.mavu,
      )
    ).body.items;
    const main = agents.find((a) => a.id === mainId)!;
    expect(main.canLead).toBe(true);
    const skill = (
      await call<{ items: { id: string; name: string }[] }>(
        s,
        "GET",
        "/skills",
        undefined,
        SPACE.mavu,
      )
    ).body.items.find((x) => x.name === "break-down-a-request")!;
    expect(main.skills).toContain(skill.id);
  });

  it("a lead the owner turned Can lead off is not made the main agent by adding a routine", async () => {
    const s = server();
    const lead = await call<{ id: string }>(
      s,
      "POST",
      `/market/${enc("core/lead")}/install`,
      undefined,
      SPACE.mavu,
    );
    await call(s, "PATCH", `/agents/${lead.body.id}`, { canLead: false }, SPACE.mavu);
    const settings = async () =>
      (
        await call<{ mainAgentId: string | null }>(
          s,
          "GET",
          "/space/settings",
          undefined,
          SPACE.mavu,
        )
      ).body.mainAgentId;
    expect(await settings()).toBeNull();
    const added = await call<{ added: { kind: string }[] }>(
      s,
      "POST",
      `/market/${enc("core/plan-my-day")}/install`,
      undefined,
      SPACE.mavu,
    );
    expect(added.status).toBe(201);
    expect(added.body.added.some((c) => c.kind === "agent")).toBe(false);
    expect(await settings()).toBeNull();
    const row = (
      await call<{ canLead: boolean }>(s, "GET", `/agents/${lead.body.id}`, undefined, SPACE.mavu)
    ).body;
    expect(row.canLead).toBe(false);
  });

  it("takes back exactly what an add created", async () => {
    const s = server();
    await call(s, "POST", `/market/${enc("core/juno")}/install`);
    const scout = await call<{ added: { id: string; alreadyHad: boolean }[] }>(
      s,
      "POST",
      `/market/${enc("core/scout")}/install`,
    );
    const ids = scout.body.added.filter((a) => !a.alreadyHad).map((a) => a.id);
    expect((await call(s, "POST", `/market/${enc("core/scout")}/undo`, { ids })).status).toBe(204);
    expect(await names(s, "agents")).toContain("Iza");
    expect(await names(s, "agents")).not.toContain("Mila");
    expect(await names(s, "skills")).toContain("keep-memory-tidy");
    expect((await find(s, "core/scout")).installed).toBe(false);
  });

  it("says what removing goes and stays, and does it", async () => {
    const s = server();
    await call(s, "POST", `/market/${enc("core/juno")}/install`);
    await call(s, "POST", `/market/${enc("core/scout")}/install`);
    const detail = await call<{ removal: { goes: string[]; stays: string[] } }>(
      s,
      "GET",
      `/market/${enc("core/juno")}`,
    );
    expect(detail.body.removal.goes[0]).toBe("Iza, and your conversation with it");
    expect(detail.body.removal.stays.join(" ")).toMatch(/keep-memory-tidy \(also used by Mila\)/);
    const res = await call(s, "DELETE", `/market/${enc("core/juno")}`);
    expect(res.status).toBe(200);
    expect(await names(s, "agents")).not.toContain("Iza");
    expect(await names(s, "skills")).toContain("break-down-a-request");
    expect((await call(s, "DELETE", `/market/${enc("core/juno")}`)).status).toBe(409);
  });

  it("lets the added agents hand work to each other, only when asked", async () => {
    const s = server();
    for (const k of ["core/lead", "core/juno", "core/scout"])
      await call(s, "POST", `/market/${enc(k)}/install`);
    const edges = async () =>
      (await call<{ items: unknown[] }>(s, "GET", "/team/edges")).body.items.length;
    const before = await edges();
    // Hub and spoke: the specialists alone get no line to each other.
    expect(
      (
        await call<{ added: number }>(s, "POST", "/market/team", {
          entryIds: ["core/juno", "core/scout"],
        })
      ).body.added,
    ).toBe(0);
    const res = await call<{ added: number }>(s, "POST", "/market/team", {
      entryIds: ["core/lead", "core/juno", "core/scout"],
    });
    // lead -> juno, lead -> scout
    expect(res.body.added).toBe(2);
    expect(await edges()).toBe(before + 2);
    expect(
      (await call<{ added: number }>(s, "POST", "/market/team", { entryIds: [] })).body.added,
    ).toBe(0);
  });

  it("fails an add once when asked, then works", async () => {
    const s = server();
    await call(s, "POST", "/market/demo", { scenario: "add-fails" });
    const first = await call<{ error: { message: string } }>(
      s,
      "POST",
      `/market/${enc("core/noor")}/install`,
    );
    expect(first.status).toBe(502);
    expect(first.body.error.message).toMatch(/Nothing was added/);
    expect(await names(s, "agents")).not.toContain("Noor");
    expect((await call(s, "POST", `/market/${enc("core/noor")}/install`)).status).toBe(201);
  });
});

describe("market mock: updates", () => {
  it("offers a newer version of an unedited entry and takes it", async () => {
    const s = server();
    await call(s, "POST", "/market/demo", { scenario: "update" });
    const before = await find(s, "core/scout");
    expect(before).toMatchObject({
      installed: true,
      edited: false,
      updateAvailable: true,
      version: "6",
    });
    expect(before.whatChanged).toMatch(/how sure/);
    const res = await call<{ copyId: string | null; entry: Entry }>(
      s,
      "POST",
      `/market/${enc("core/scout")}/update`,
      { keepCopy: true },
    );
    expect(res.body.copyId).toBeNull(); // nothing of the owner's to keep
    expect(res.body.entry).toMatchObject({ updateAvailable: false, installedVersion: "6" });
    const agent = (
      await call<{ instructions: string; bundledVersion: string }>(
        s,
        "GET",
        `/agents/${before.installedId}`,
      )
    ).body;
    expect(agent.bundledVersion).toBe("6");
    expect(agent.instructions).toMatch(/sure, probably, or unsure/);
    expect((await call(s, "POST", `/market/${enc("core/scout")}/update`, {})).status).toBe(409);
  });

  it("warns about an edited entry and keeps the owner's version as a copy on request", async () => {
    const s = server();
    await call(s, "POST", "/market/demo", { scenario: "edited-update" });
    const e = await find(s, "core/house-voice");
    expect(e).toMatchObject({ edited: true, updateAvailable: true });
    const res = await call<{ copyId: string }>(
      s,
      "POST",
      `/market/${enc("core/house-voice")}/update`,
      {
        keepCopy: true,
      },
    );
    expect(res.body.copyId).toBeTruthy();
    const skills = (
      await call<{ items: { name: string; body: string; isBundled: boolean }[] }>(
        s,
        "GET",
        "/skills",
      )
    ).body.items;
    const mine = skills.find((k) => k.name === "house-voice-my-version");
    expect(mine?.body).toMatch(/thank-you line/);
    expect(mine?.isBundled).toBe(false);
    const now = skills.find((k) => k.name === "house-voice");
    expect(now?.body).not.toMatch(/thank-you line/);
    expect(now?.body).toMatch(/A good opening line/);
    expect((await find(s, "core/house-voice")).edited).toBe(false);
  });

  it("replaces without a copy when asked not to", async () => {
    const s = server();
    await call(s, "POST", "/market/demo", { scenario: "edited-update" });
    const res = await call<{ copyId: string | null }>(
      s,
      "POST",
      `/market/${enc("core/house-voice")}/update`,
      {
        keepCopy: false,
      },
    );
    expect(res.body.copyId).toBeNull();
    expect(await names(s, "skills")).not.toContain("house-voice-my-version");
  });
});

describe("market mock: plugins and demo states", () => {
  it("knows a plugin is off, and that switching it on brings the entry", async () => {
    const s = server();
    const e = await find(s, "agent.support-triage");
    expect(e.needs).toEqual([
      expect.objectContaining({ pluginId: "slack", enabled: false, bringsIt: true }),
    ]);
    await call(s, "PATCH", "/plugins/slack", { enabled: true });
    const after = await find(s, "agent.support-triage");
    expect(after.needs[0]?.enabled).toBe(true);
    expect(after.installed).toBe(true);
  });

  it("reaches every state by hand", async () => {
    const s = server();
    await call(s, "POST", "/market/demo", { scenario: "empty" });
    expect((await list(s)).filter((e) => e.installed)).toHaveLength(0);
    await call(s, "POST", "/market/demo", { scenario: "some" });
    const some = (await list(s)).filter((e) => e.installed).map((e) => e.name);
    expect(some).toEqual(expect.arrayContaining(["Iza", "Mila", "Plan my day now"]));
    await call(s, "POST", "/market/demo", { scenario: "all" });
    const all = await list(s);
    // everything that works with the add-ons switched on right now
    expect(all.filter((e) => e.id.startsWith("core/")).every((e) => e.installed)).toBe(true);
    await call(s, "POST", "/market/demo", { scenario: "needs-plugin" });
    expect((await find(s, "agent.support-triage")).needs[0]?.enabled).toBe(false);
    expect((await call(s, "POST", "/market/demo", { scenario: "nope" })).status).toBe(409);
  });

  it("notices when an added record is deleted elsewhere", async () => {
    const s = server();
    const res = await call<{ id: string }>(s, "POST", `/market/${enc("core/wren")}/install`);
    await call(s, "DELETE", `/agents/${res.body.id}`);
    expect((await find(s, "core/wren")).installed).toBe(false);
  });
});
