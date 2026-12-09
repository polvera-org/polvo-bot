// The GitHub plugin's agents and the main agent's team, live: the real plugin against the fake
// GitHub, driven by the web app's own clients. Switching a repository on installs Vero
// (`core/wren`) and Ayan (`core/bram`) from the core catalog when the space lacks them, and each
// one that install created gets a line from the main agent (`getMainAgent`, through
// `market.bundleDeps` and `drawLeadLines`). One that was in the space already is reused and its lines are the owner's.
import { createAgent, getSpace, schemaNameForSpace } from "@polvo/db";
import { BundledAgents } from "@polvo/kernel";
import { startFakeGithub, type FakeGithub } from "@polvo/plugin-github/testing";
import { GITHUB_AGENT_SOURCE, GITHUB_BUNDLE_KEYS, agentSchema, automationSchema, automationUpdatePreviewSchema, delegationEdgeSchema, githubRepoSchema, marketInstallResult, GITHUB_NODE_TYPES } from "@polvo/shared";
import type { AgentCreateInput, AgentPatch, GithubConnectInput, GithubRepoPatch, PluginPatchInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { spaceRefOf } from "../../src/spaces.js";
import { SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface GithubClient {
  connectGithub(body: GithubConnectInput): Promise<unknown>;
  updateGithubRepo(fullName: string, patch: GithubRepoPatch): Promise<unknown>;
}
interface PluginsClient {
  updatePlugin(id: string, body: PluginPatchInput): Promise<unknown>;
}
interface AgentsClient {
  listAgents(): Promise<unknown[]>;
  createAgent(body: AgentCreateInput): Promise<unknown>;
  updateAgent(id: string, body: AgentPatch): Promise<unknown>;
  deleteAgent(id: string): Promise<void>;
  makeMainAgent(id: string): Promise<unknown>;
}
interface TeamClient {
  listEdges(): Promise<unknown[]>;
  deleteEdge(id: string): Promise<void>;
}
interface MarketClient {
  installMarketEntry(id: string): Promise<unknown>;
}
interface AutomationsClient {
  getAutomation(id: string): Promise<unknown>;
  getAutomationUpdatePreview(id: string): Promise<unknown>;
}

const TOKEN = `github_pat_${"a".repeat(40)}`;
const APP = "acme/app";
const SITE = "acme/site";

/** A composed server with the GitHub plugin on and connected, and the web clients a test needs. */
async function start() {
  const gh: FakeGithub = await startFakeGithub();
  gh.state.tokens[TOKEN] = { user: { id: 1234567, login: "polvo-bot" } };
  gh.repo(APP);
  gh.repo(SITE);
  const m: Manage = await startManage({ mode: "fake", env: { POLVO_GITHUB_API_BASE: gh.url, POLVO_GITHUB_GIT_BASE: `${gh.url}/git` } });
  const github = await m.web<GithubClient>("api/github.ts");
  const agents = await m.web<AgentsClient>("api/agents.ts");
  const team = await m.web<TeamClient>("api/team.ts");
  const market = await m.web<MarketClient>("api/market.ts");
  const automations = await m.web<AutomationsClient>("api/automations.ts");
  await (await m.web<PluginsClient>("api/plugins.ts")).updatePlugin("github", { enabled: true });
  await github.connectGithub({ token: TOKEN });
  const listAgents = async () => z.array(agentSchema).parse(await agents.listAgents());
  const listEdges = async () => z.array(delegationEdgeSchema).parse(await team.listEdges());
  return {
    m,
    agents,
    team,
    automations,
    github,
    listAgents,
    listEdges,
    add: async (key: string) => marketInstallResult.parse(await market.installMarketEntry(key)).id,
    /** Switches a repository's review on; returns the nodes of the automation that installed. */
    async switchOn(repo: string) {
      const r = githubRepoSchema.parse(await github.updateGithubRepo(repo, { autoReview: true }));
      return automationSchema.parse(await automations.getAutomation(r.automation!.automationId)).nodes;
    },
    /** The team as "From>To" names, sorted. */
    async lines() {
      const name = new Map((await listAgents()).map((a) => [a.id, a.name]));
      return (await listEdges()).map((e) => `${name.get(e.fromAgentId)}>${name.get(e.toAgentId)}`).sort();
    },
    async stop() {
      await m.stop();
      await gh.close();
    },
  };
}

describe.skipIf(!reachable)("github's agents join the main agent's team (real plugin, fake GitHub)", () => {
  let w: Awaited<ReturnType<typeof start>>;
  let lead: string;
  let wren: string;

  beforeAll(async () => {
    w = await start();
    // The main agent, Vero added by hand before GitHub (as setup or the Market adds it), and a
    // second agent that may lead children: only the main agent gets the lines.
    lead = await w.add("core/lead");
    wren = await w.add("core/wren");
    const max = agentSchema.parse(await w.agents.createAgent({ name: "Max", job: "Runs releases", harness: "claude" }));
    await w.agents.updateAgent(max.id, { canLead: true });
  });
  afterAll(async () => {
    await w?.stop();
  });

  it("switching a repo on adds Ayan under the main agent and reuses the Vero that was there", async () => {
    // Added from the Market: no line on its own (the team screen suggests it).
    expect(await w.lines()).toEqual([]);
    const nodes = await w.switchOn(APP);
    const agents = await w.listAgents();
    expect(agents.filter((a) => a.name === "Vero").map((a) => a.id)).toEqual([wren]);
    const bram = agents.filter((a) => a.name === "Ayan");
    expect(bram).toHaveLength(1);
    // The automation asks the roster's own two agents.
    expect(nodes.find((n) => n.type === GITHUB_NODE_TYPES.review)!.config.agentId).toBe(wren);
    expect(nodes.find((n) => n.type === GITHUB_NODE_TYPES.fix)!.config.agentId).toBe(bram[0]!.id);
    // Ayan was created by the install: one line, from the main agent, not from Max. Vero was in
    // the space already: its lines are the owner's, none is drawn after the fact.
    expect(await w.lines()).toEqual(["Ori>Ayan"]);
    expect((await w.listEdges())[0]).toMatchObject({ fromAgentId: lead });
  });

  it("a second repo adds no agent and no line; a line the owner removed stays removed", async () => {
    const [line] = await w.listEdges();
    await w.team.deleteEdge(line!.id);
    await w.switchOn(SITE);
    const names = (await w.listAgents()).map((a) => a.name).sort();
    expect(names).toEqual(["Ayan", "Max", "Ori", "Vero"]);
    expect(await w.lines()).toEqual([]);
  });
});

describe.skipIf(!reachable)("github's agents the owner deleted", () => {
  let w: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    w = await start();
  });
  afterAll(async () => {
    await w?.stop();
  });

  it("opening the repo's automation in the editor does not add them back", async () => {
    const r = githubRepoSchema.parse(await w.github.updateGithubRepo(APP, { autoReview: true }));
    const automationId = r.automation!.automationId;
    for (const a of (await w.listAgents()).filter((x) => x.name === "Vero" || x.name === "Ayan"))
      await w.agents.deleteAgent(a.id);
    expect(await w.listAgents()).toEqual([]);
    // The editor asks what the plugin's version looks like as soon as it opens a bundled copy.
    await w.automations.getAutomationUpdatePreview(automationId);
    expect(await w.listAgents()).toEqual([]);
  });

  it("changing a setting of the repo says they were deleted and adds nothing", async () => {
    const err = await w.github.updateGithubRepo(APP, { reviewsPerDay: 7 }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/^Vero and Ayan were deleted from this space\. Add them again from the Market/);
    expect(await w.listAgents()).toEqual([]);
  });

  it("switching another repo on says so too, and adds nothing", async () => {
    const err = await w.github.updateGithubRepo(SITE, { autoReview: true }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/^Vero and Ayan were deleted from this space\. Add them again from the Market/);
    expect(await w.listAgents()).toEqual([]);
  });

  it("the review tool's reviewer is not added back: asking for it says so", async () => {
    const space = spaceRefOf((await getSpace(w.m.spaceId))!);
    const ensure = w.m.composed.kernel.services.get(BundledAgents).ensure(space, { pluginId: GITHUB_AGENT_SOURCE, key: GITHUB_BUNDLE_KEYS.reviewer });
    await expect(ensure).rejects.toThrow(/^Vero was deleted from this space\. Add it again from the Market/);
    expect(await w.listAgents()).toEqual([]);
  });

  it("switching the repo off still works", async () => {
    const r = githubRepoSchema.parse(await w.github.updateGithubRepo(APP, { autoReview: false }));
    expect(r.settings.autoReview).toBe(false);
    // Switching it back on is a write that needs them: refused, and nothing changes.
    const err = await w.github.updateGithubRepo(APP, { autoReview: true }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/cannot be switched on yet\. "Review it": The agent it should ask no longer exists/);
    expect(githubRepoSchema.parse(await w.github.updateGithubRepo(APP, { autoReview: false })).automation).toBeNull();
    expect(await w.listAgents()).toEqual([]);
  });

  it("once the owner adds them again from the Market, the repos switch on with them", async () => {
    const vero = await w.add(GITHUB_BUNDLE_KEYS.reviewer);
    const ayan = await w.add(GITHUB_BUNDLE_KEYS.fixer);
    const nodes = await w.switchOn(SITE);
    expect(nodes.find((n) => n.type === GITHUB_NODE_TYPES.review)!.config.agentId).toBe(vero);
    expect(nodes.find((n) => n.type === GITHUB_NODE_TYPES.fix)!.config.agentId).toBe(ayan);
    expect((await w.listAgents()).map((a) => a.id).sort()).toEqual([vero, ayan].sort());
  });
});

describe.skipIf(!reachable)("github's agents when two share a catalog key", () => {
  let w: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    w = await start();
  });
  afterAll(async () => {
    await w?.stop();
  });

  it("the update preview and the update pick the same one, the oldest", async () => {
    const r = githubRepoSchema.parse(await w.github.updateGithubRepo(APP, { autoReview: true }));
    const automationId = r.automation!.automationId;
    const vero = (await w.listAgents()).find((a) => a.name === "Vero")!.id;
    // A second live agent under the same key, newer, whose name sorts first, recorded as the
    // GitHub plugin's own (a source key is unique per plugin only).
    const space = { id: w.m.spaceId, schemaName: schemaNameForSpace(w.m.spaceId) };
    await createAgent(space, { name: "Aaron", slug: "aaron", sourcePlugin: "github", sourceKey: GITHUB_BUNDLE_KEYS.reviewer, sourceVersion: "1" });
    const preview = automationUpdatePreviewSchema.parse(await w.automations.getAutomationUpdatePreview(automationId));
    expect(preview.incoming.nodes.find((n) => n.type === GITHUB_NODE_TYPES.review)!.config.agentId).toBe(vero);
    expect(preview.current.nodes.find((n) => n.type === GITHUB_NODE_TYPES.review)!.config.agentId).toBe(vero);
    // The install side: a changed setting renders the copy again, and it keeps the same agent.
    await w.github.updateGithubRepo(APP, { reviewsPerDay: 7 });
    const after = automationSchema.parse(await w.automations.getAutomation(automationId));
    expect(after.nodes.find((n) => n.type === GITHUB_NODE_TYPES.review)!.config.agentId).toBe(vero);
  });
});

describe.skipIf(!reachable)("github's agents in a space with no main agent", () => {
  let w: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    w = await start();
  });
  afterAll(async () => {
    await w?.stop();
  });

  it("adds Vero and Ayan and draws no line, also when the main agent comes later", async () => {
    await w.switchOn(APP);
    expect((await w.listAgents()).map((a) => a.name).sort()).toEqual(["Ayan", "Vero"]);
    expect(await w.lines()).toEqual([]);
    await w.add("core/lead");
    await w.switchOn(SITE);
    expect(await w.lines()).toEqual([]);
  });
});

describe.skipIf(!reachable)("github's agents under a hand-made main agent", () => {
  let w: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    w = await start();
  });
  afterAll(async () => {
    await w?.stop();
  });

  it("joins them under it, with no agent from the core lead in the space", async () => {
    const chief = agentSchema.parse(await w.agents.createAgent({ name: "Chief", job: "Runs the team", harness: "claude" }));
    await w.agents.makeMainAgent(chief.id);
    await w.switchOn(APP);
    const agents = await w.listAgents();
    expect(agents.map((a) => a.name).sort()).toEqual(["Ayan", "Chief", "Vero"]);
    expect(agents.some((a) => a.name === "Ori")).toBe(false);
    expect(await w.lines()).toEqual(["Chief>Ayan", "Chief>Vero"]);
  });
});
