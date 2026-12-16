// The default team under the main agent, on the mock: the starters picked at setup. Connecting
// GitHub adds nobody (#622): it installs no automation, so it brings no agent and draws no line.
import type { StarterAgent } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { githubNote } from "../src/routes/auth/lead";
import { startMockServer } from "./helpers";

type Server = ReturnType<typeof startMockServer>;
type Agent = { id: string; name: string };
type Edge = { id: string; fromAgentId: string; toAgentId: string };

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

describe("connecting GitHub adds nobody (#622)", () => {
  it("switching the plugin on and connecting a token adds no agent, no line and no automation", async () => {
    const { s, space } = await setUp([]);
    const automations = async () => (await call<{ items: { id: string }[] }>(s, space, "GET", "/automations")).items;
    const before = await automations();
    await call(s, space, "PATCH", "/plugins/github", { enabled: true });
    await call(s, space, "POST", "/plugins/github/demo", { scenario: "no_token" });
    await call(s, space, "POST", "/plugins/github/connection", { token: "github_pat_11ABCDEFG0123456789_x" });
    const repos = await call<{ items: { automations: unknown[] }[] }>(s, space, "GET", "/plugins/github/repos");
    expect(repos.items.length).toBeGreaterThan(0);
    expect((await agentsOf(s, space)).map((a) => a.name)).toEqual(["Mara"]);
    expect(await lines(s, space)).toEqual([]);
    expect(await automations()).toEqual(before);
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
