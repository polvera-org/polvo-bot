// The default team under the main agent, on the mock: the starters picked at setup, and Vero and
// Ayan when the GitHub plugin adds them. The same rules as the API (`market.bundleDeps`,
// `drawLeadLines`): only an agent the plugin added gets a line, once; a space with no main agent
// gets none; what the owner drew or removed stays.
import { GITHUB_NODE_TYPES, type StarterAgent } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { githubNote } from "../src/routes/auth/lead";
import { startMockServer } from "./helpers";

type Server = ReturnType<typeof startMockServer>;
type Agent = { id: string; name: string };
type Edge = { id: string; fromAgentId: string; toAgentId: string };
type Node = { type: string; config: { agentId?: string } };

const BOT = "polvera-org/polvo-bot";

async function call<T>(s: Server, space: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await s.fetch(`/api${path}`, {
    method,
    headers: { "x-space-id": space, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(res.status, `${method} ${path}`).toBeLessThan(300);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** A fresh install set up with the main agent Mara and `team`; returns its space. */
async function setUp(team: string[]): Promise<{ s: Server; space: string }> {
  const s = startMockServer();
  await s.fetch("/api/__mock/fresh-install", { method: "POST", body: "{}" });
  const res = await s.fetch("/api/setup", {
    method: "POST",
    body: JSON.stringify({
      name: "Ana",
      email: "ana@example.com",
      password: "correct horse",
      spaceName: "Padaria",
      lead: { name: "Mara", avatarSeed: "mara-7", traits: [] },
      team,
    }),
  });
  expect(res.status).toBe(201);
  return { s, space: ((await res.json()) as { spaceId: string }).spaceId };
}

const agentsOf = async (s: Server, space: string) => (await call<{ items: Agent[] }>(s, space, "GET", "/agents")).items;
const edgesOf = async (s: Server, space: string) => (await call<{ items: Edge[] }>(s, space, "GET", "/team/edges")).items;

/** The team as "From>To" names, sorted. */
async function lines(s: Server, space: string): Promise<string[]> {
  const name = new Map((await agentsOf(s, space)).map((a) => [a.id, a.name]));
  return (await edgesOf(s, space)).map((e) => `${name.get(e.fromAgentId)}>${name.get(e.toAgentId)}`).sort();
}

/** Connects GitHub (the mock's "ok" scenario) and has the plugin render a repo's automation. */
async function githubOn(s: Server, space: string, reviewsPerDay = 7): Promise<Node[]> {
  await call(s, space, "PATCH", "/plugins/github", { enabled: true });
  await call(s, space, "POST", "/plugins/github/demo", { scenario: "ok" });
  const repo = await call<{ automation: { automationId: string } }>(s, space, "PATCH", `/plugins/github/repos/${BOT}`, {
    reviewsPerDay,
  });
  return (await call<{ nodes: Node[] }>(s, space, "GET", `/automations/${repo.automation.automationId}`)).nodes;
}

describe("the main agent's team at setup", () => {
  it("draws a line to Vero and Ayan when both are picked", async () => {
    const { s, space } = await setUp(["core/bram", "core/wren"]);
    expect(await lines(s, space)).toEqual(["Mara>Ayan", "Mara>Vero"]);
  });

  it("draws one line when one is picked, and none when the team is empty", async () => {
    const one = await setUp(["core/wren"]);
    expect(await lines(one.s, one.space)).toEqual(["Mara>Vero"]);
    const none = await setUp([]);
    expect((await agentsOf(none.s, none.space)).map((a) => a.name)).toEqual(["Mara"]);
    expect(await lines(none.s, none.space)).toEqual([]);
  });
});

describe("Vero and Ayan added by the GitHub plugin", () => {
  it("adds both under the main agent, once, and its automation asks them", async () => {
    const { s, space } = await setUp([]);
    const nodes = await githubOn(s, space);
    const agents = await agentsOf(s, space);
    expect(agents.map((a) => a.name).sort()).toEqual(["Ayan", "Mara", "Vero"]);
    expect(await lines(s, space)).toEqual(["Mara>Ayan", "Mara>Vero"]);
    const id = (name: string) => agents.find((a) => a.name === name)!.id;
    expect(nodes.find((n) => n.type === GITHUB_NODE_TYPES.review)!.config.agentId).toBe(id("Vero"));
    for (const n of nodes.filter((x) => x.type === GITHUB_NODE_TYPES.fix)) expect(n.config.agentId).toBe(id("Ayan"));

    // Rendered again: the same two agents, no second line.
    await githubOn(s, space, 9);
    expect((await agentsOf(s, space)).map((a) => a.name).sort()).toEqual(["Ayan", "Mara", "Vero"]);
    expect(await lines(s, space)).toEqual(["Mara>Ayan", "Mara>Vero"]);
  });

  it("reuses the Vero picked at setup, and leaves a line the owner removed alone", async () => {
    const { s, space } = await setUp(["core/wren"]);
    const wren = (await agentsOf(s, space)).find((a) => a.name === "Vero")!.id;
    // The owner takes Vero out from under the main agent before connecting GitHub.
    const line = (await edgesOf(s, space)).find((e) => e.toAgentId === wren)!;
    await call(s, space, "DELETE", `/team/edges/${line.id}`);

    const nodes = await githubOn(s, space);
    const agents = await agentsOf(s, space);
    expect(agents.filter((a) => a.name === "Vero").map((a) => a.id)).toEqual([wren]);
    expect(nodes.find((n) => n.type === GITHUB_NODE_TYPES.review)!.config.agentId).toBe(wren);
    // Ayan is new, so it joins; Vero was there already, so its line is not drawn again.
    expect(await lines(s, space)).toEqual(["Mara>Ayan"]);
  });

  it("draws no line in a space with no main agent", async () => {
    const s = startMockServer();
    // The demo's only agent with Can lead would be the main agent: switch it off.
    await call(s, SPACE.polvera, "PATCH", `/agents/${AGENT.polLesson}`, { canLead: false });
    const before = await edgesOf(s, SPACE.polvera);
    await githubOn(s, SPACE.polvera);
    const names = (await agentsOf(s, SPACE.polvera)).map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(["Vero", "Ayan"]));
    expect(await edgesOf(s, SPACE.polvera)).toEqual(before);
  });
});

describe("the team step's line about GitHub", () => {
  const starter = (id: string, name: string): StarterAgent => ({ id, name, job: "", avatarSeed: name, firstMessage: "" });
  const wren = starter("core/wren", "Vero");
  const bram = starter("core/bram", "Ayan");
  const scout = starter("core/scout", "Mila");

  it("says what Vero and Ayan do on GitHub, for whichever is picked", () => {
    expect(githubNote([scout, bram, wren])).toBe(
      "Once GitHub is connected, Vero can review your pull requests and Ayan can fix what the review found.",
    );
    expect(githubNote([wren])).toBe("Once GitHub is connected, Vero can review your pull requests.");
    expect(githubNote([bram, scout])).toBe("Once GitHub is connected, Ayan can fix what a pull request review found.");
    expect(githubNote([scout])).toBeNull();
    expect(githubNote([])).toBeNull();
  });
});
