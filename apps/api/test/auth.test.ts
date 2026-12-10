// Auth and setup lifecycle (AUTH-1 to AUTH-7), the guard (401 on every protected route, the
// `x-space-id` rule, CSRF), and space isolation.
import { randomUUID } from "node:crypto";

import { addDelegationEdge, listAudit } from "@polvo/db";
import { agentSchema, setupResult, setupStatusSchema, spaceSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ConfigError, loadConfig } from "../src/config.js";
import { SKIP_MESSAGE, cookieOf, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe("loadConfig", () => {
  const base = {
    DATABASE_URL: "postgres://x@127.0.0.1/db",
    POLVO_DATA_DIR: "/tmp/x",
    POLVO_PUBLIC_URL: "http://127.0.0.1:4420/",
    BETTER_AUTH_SECRET: "a".repeat(32),
    POLVO_ISOLATION: "none",
    POLVO_UNSAFE_NO_ISOLATION: "1",
  };

  it("parses a development environment and asks for no setup token on loopback", () => {
    const c = loadConfig(base);
    expect(c.publicOrigin).toBe("http://127.0.0.1:4420");
    expect(c.port).toBe(4420);
    expect(c.setupTokenRequired).toBe(false);
  });

  it("wants a setup token off loopback or with isolation", () => {
    expect(loadConfig({ ...base, POLVO_HOST: "0.0.0.0" }).setupTokenRequired).toBe(true);
    expect(loadConfig({ ...base, POLVO_ISOLATION: "users", POLVO_AGENT_POOL: "61000-61009" }).setupTokenRequired).toBe(true);
  });

  it("lists every problem at once", () => {
    try {
      loadConfig({ POLVO_PORT: "nope", CREDENTIALS_MASTER_KEY: "short" });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const problems = (err as ConfigError).problems.join("\n");
      for (const name of ["DATABASE_URL", "POLVO_DATA_DIR", "POLVO_PUBLIC_URL", "BETTER_AUTH_SECRET", "POLVO_AGENT_POOL", "POLVO_PORT", "CREDENTIALS_MASTER_KEY"])
        expect(problems).toContain(name);
    }
  });
});

describe.skipIf(!reachable)("auth and setup", () => {
  let w: World;
  beforeAll(async () => {
    w = await startWorld();
  });
  afterAll(async () => {
    await w?.close();
  });

  it("runs the whole lifecycle exactly once", async () => {
    // A fresh install: setup is needed, no code on loopback, harnesses and starters listed.
    const status = await w.call("GET", "/api/setup?recheck=1");
    expect(status.statusCode).toBe(200);
    const s = setupStatusSchema.parse(status.json());
    expect(s).toMatchObject({ needed: true, tokenRequired: false });
    expect(s.harnesses[0]).toMatchObject({ id: "fake", ready: true });
    expect(s.starters.length).toBeGreaterThan(0);

    // Not signed in yet.
    expect((await w.call("GET", "/api/me")).statusCode).toBe(401);

    // Setup creates the owner, the first space and the starter agent, and signs in.
    const starter = s.starters[0]!;
    const res = await w.call("POST", "/api/setup", {
      body: { name: "Nic", email: "nic@test.invalid", password: "correct horse battery", spaceName: "My space", firstAgent: starter.id },
    });
    expect(res.statusCode).toBe(201);
    const result = setupResult.parse(res.json());
    expect(result.agentId).not.toBeNull();
    const cookie = cookieOf(res);
    expect(cookie).toContain("session_token");

    const me = await w.call("GET", "/api/me", { cookie });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({ user: { id: result.user.id, name: "Nic", email: "nic@test.invalid" } });

    // The space and the agent's thread exist from the start.
    const spaces = await w.call("GET", "/api/spaces", { cookie });
    expect(spaces.json<{ items: unknown[] }>().items.map((x) => spaceSchema.parse(x).id)).toEqual([result.spaceId]);
    const threads = await w.call("GET", "/api/threads", { cookie, space: result.spaceId });
    expect(threads.json<{ items: { agentId: string }[] }>().items.map((t) => t.agentId)).toContain(result.agentId);

    // Once only: setup answers 409, and sign-up is closed.
    expect((await w.call("GET", "/api/setup")).json()).toMatchObject({ needed: false, harnesses: [], starters: [] });
    const again = await w.call("POST", "/api/setup", {
      body: { name: "Eve", email: "eve@test.invalid", password: "another password", spaceName: "Hers" },
    });
    expect(again.statusCode).toBe(409);
    const signUp = await w.call("POST", "/api/auth/sign-up/email", {
      body: { name: "Eve", email: "eve@test.invalid", password: "another password" },
    });
    expect(signUp.statusCode).toBe(403);

    // Sign out, then the session no longer works.
    const out = await w.call("POST", "/api/auth/sign-out", { cookie });
    expect(out.statusCode).toBe(204);
    expect((await w.call("GET", "/api/me", { cookie })).statusCode).toBe(401);

    // Wrong password: the same 401 for both fields.
    const wrong = await w.call("POST", "/api/auth/sign-in", { body: { email: "nic@test.invalid", password: "nope nope" } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ error: { code: "unauthenticated", message: "That email and password don't match." } });
    const unknown = await w.call("POST", "/api/auth/sign-in", { body: { email: "who@test.invalid", password: "nope nope" } });
    expect(unknown.json()).toEqual(wrong.json());

    // Right password: a new session.
    const ok = await w.call("POST", "/api/auth/sign-in", { body: { email: "nic@test.invalid", password: "correct horse battery" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ user: { id: result.user.id, name: "Nic", email: "nic@test.invalid" } });
    const cookie2 = cookieOf(ok);
    expect((await w.call("GET", "/api/me", { cookie: cookie2 })).statusCode).toBe(200);
  });

  it("refuses a cross-site state change and answers a request id", async () => {
    const { cookie } = await signIn(w);
    const res = await w.app.inject({
      method: "POST",
      url: "/api/spaces",
      headers: { cookie, origin: "https://evil.example", "content-type": "application/json" },
      payload: JSON.stringify({ name: "x" }),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: "csrf_forbidden" } });
    expect(res.headers["x-request-id"]).toBeTruthy();
  });

  it("answers 401 on every protected route, generated from the route table", async () => {
    const routes = w.app.polvoRoutes.filter((r) => !r.public);
    expect(routes.length).toBeGreaterThan(60);
    const failures: string[] = [];
    for (const r of routes) {
      const url = r.url.replace(/:[A-Za-z]+/g, randomUUID()).replace(/\*$/, "x");
      const res = await w.app.inject({
        method: r.method as "GET",
        url,
        headers: { origin: "http://127.0.0.1:4420", "x-space-id": randomUUID(), "content-type": "application/json" },
        payload: r.method === "GET" || r.method === "DELETE" ? undefined : "{}",
      });
      // A browser navigation (the pages sign-in hand-off) goes to the web app's door instead.
      if (r.signedOutRedirect) {
        if (res.statusCode !== 302 || res.headers.location !== "/") failures.push(`${r.method} ${r.url} -> ${res.statusCode} ${String(res.headers.location)}`);
      } else if (res.statusCode !== 401) failures.push(`${r.method} ${r.url} -> ${res.statusCode}`);
      else expect(res.json()).toMatchObject({ error: { code: "unauthenticated" } });
    }
    expect(routes.filter((r) => r.signedOutRedirect).map((r) => r.url)).toEqual(["/api/pages/open/*"]);
    expect(failures).toEqual([]);
  });

  it("applies the x-space-id rule and keeps spaces apart", async () => {
    const { cookie, spaceId } = await signIn(w);
    // Missing, malformed and unknown spaces get the same 403.
    for (const space of [undefined, "not-a-uuid", randomUUID()]) {
      const res = await w.call("GET", "/api/agents", { cookie, ...(space ? { space } : {}) });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: { code: "space_forbidden", message: "No access to this space." } });
    }
    // Host-level routes need no space.
    expect((await w.call("GET", "/api/about", { cookie })).json()).toEqual({
      version: "0.0.0-test",
      build: null,
      isolation: "none",
      host: "The test runner",
      demo: false,
    });

    // A second space; an agent made in one is a 404 from the other.
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Second" } });
    expect(created.statusCode).toBe(201);
    const other = spaceSchema.parse(created.json());
    const agent = await w.call("POST", "/api/agents", { cookie, space: spaceId, body: { name: "Only here", harness: "fake" } });
    expect(agent.statusCode).toBe(201);
    const id = agent.json<{ id: string }>().id;
    expect((await w.call("GET", `/api/agents/${id}`, { cookie, space: spaceId })).statusCode).toBe(200);
    expect((await w.call("GET", `/api/agents/${id}`, { cookie, space: other.id })).statusCode).toBe(404);
    expect((await w.call("PATCH", `/api/agents/${id}`, { cookie, space: other.id, body: { name: "Mine now" } })).statusCode).toBe(404);
    const list = await w.call("GET", "/api/agents", { cookie, space: other.id });
    expect(list.json<{ items: { id: string }[] }>().items.map((a) => a.id)).not.toContain(id);

    // Renaming a space.
    const renamed = await w.call("PATCH", `/api/spaces/${other.id}`, { cookie, body: { name: "Renamed" } });
    expect(renamed.json()).toMatchObject({ id: other.id, name: "Renamed" });
  });

  it("refuses paths that are not in normal form", async () => {
    const enc = await w.app.inject({ method: "GET", url: "/api/threads%2F..%2Fme" });
    expect(enc.statusCode).toBe(400);
  });
});

describe.skipIf(!reachable)("setup with a main agent and its team", () => {
  let w: World;
  beforeAll(async () => {
    w = await startWorld();
  });
  afterAll(async () => {
    await w?.close();
  });

  it("offers the main agent's template, opening with Hi and no blanks", async () => {
    const s = setupStatusSchema.parse((await w.call("GET", "/api/setup")).json());
    expect(s.lead).toMatchObject({ id: "core/lead", name: "Ori" });
    expect(s.lead!.firstMessage).toMatch(/^Hi\. Tell me in a few lines what you and your team can do/);
    expect(s.starters.map((x) => x.id)).not.toContain("core/lead");
  });

  it("refuses a main agent named like one of its team, and unknown team members", async () => {
    const base = { name: "Nic", email: "nic@test.invalid", password: "correct horse battery", spaceName: "Home" };
    const clash = await w.call("POST", "/api/setup", {
      body: { ...base, lead: { name: "pixel", avatarSeed: "a", traits: [] }, team: ["core/pixel"] },
    });
    expect(clash.statusCode).toBe(400);
    expect(clash.json()).toMatchObject({ error: { message: "Pixel is on the team already. Give your main agent another name." } });
    const unknown = await w.call("POST", "/api/setup", { body: { ...base, team: ["core/nope"] } });
    expect(unknown.statusCode).toBe(400);
    const badTrait = await w.call("POST", "/api/setup", {
      body: { ...base, lead: { name: "Mara", avatarSeed: "a", traits: ["grumpy"] } },
    });
    expect(badTrait.statusCode).toBe(400);
    // Nothing was made: setup is still open.
    expect(setupStatusSchema.parse((await w.call("GET", "/api/setup")).json()).needed).toBe(true);
  });

  it("makes the main agent as chosen, the team, a line to each, and opens the main agent's chat first", async () => {
    const res = await w.call("POST", "/api/setup", {
      body: {
        name: "Nic",
        email: "nic@test.invalid",
        password: "correct horse battery",
        spaceName: "Home",
        lead: { name: "Mara", avatarSeed: "mara-7", traits: ["warm", "steady", "keeps-posted"] },
        team: ["core/pixel", "core/scout"],
      },
    });
    expect(res.statusCode).toBe(201);
    const result = setupResult.parse(res.json());
    const cookie = cookieOf(res);
    const space = result.spaceId;

    const agents = (await w.call("GET", "/api/agents", { cookie, space })).json<{
      items: { id: string; name: string; avatarSeed: string | null; traits: string[]; instructions: string }[];
    }>().items;
    expect(agents.map((a) => a.name).sort()).toEqual(["Mara", "Mila", "Pixel"]);
    const lead = agents.find((a) => a.name === "Mara")!;
    expect(result.agentId).toBe(lead.id);
    expect(lead.avatarSeed).toBe("mara-7");
    // The personality is the editor's traits, kept in the instructions' style block.
    expect(lead.traits).toEqual(["warm", "steady", "keeps-posted"]);
    expect(lead.instructions).toContain("Keep a warm, encouraging tone.");
    expect(lead.instructions).toMatch(/`delegate`/);
    // Renamed: the template's own name is nowhere in what the agent is told.
    expect(lead.instructions).not.toContain("Ori");

    const edges = (await w.call("GET", "/api/team/edges", { cookie, space })).json<{
      items: { fromAgentId: string; toAgentId: string }[];
    }>().items;
    const byName = new Map(agents.map((a) => [a.id, a.name]));
    expect(edges.map((e) => `${byName.get(e.fromAgentId)}>${byName.get(e.toAgentId)}`).sort()).toEqual([
      "Mara>Mila",
      "Mara>Pixel",
    ]);

    // Every agent has its chat, the main agent's on top.
    const threads = (await w.call("GET", "/api/threads", { cookie, space })).json<{
      items: { agentId: string | null }[];
    }>().items;
    expect(threads.map((t) => t.agentId).sort()).toEqual(agents.map((a) => a.id).sort());
    expect(threads[0]!.agentId).toBe(lead.id);

    // Setup is the owner's own act: every agent it makes works without asking, audited as the
    // owner's (#372).
    const ref = await w.spaceRef(space);
    for (const a of agents) {
      expect(agentSchema.parse((await w.call("GET", `/api/agents/${a.id}`, { cookie, space })).json()).autonomy).toBe(true);
      expect(await listAudit(ref, { action: "agent.autonomy", target: a.id })).toEqual([
        expect.objectContaining({ actorKind: "owner", actorRef: result.user.id, detail: { on: true, harness: null } }),
      ]);
    }
  });
});

describe.skipIf(!reachable)("setup when a step fails", () => {
  let w: World;
  beforeAll(async () => {
    w = await startWorld();
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await w?.close();
  });

  it("keeps going past a failed install, and leaves out a lead line that would make a loop", async () => {
    const market = w.app.polvoMarket;
    const real = market.install.bind(market);
    vi.spyOn(market, "install").mockImplementation(async (space, key, o) => {
      if (key === "core/pixel") throw new Error("disk full");
      if (key === "core/scout") {
        // Before the main agent is shaped: it exists already, and Mila (core/scout) can ask it for help.
        const scout = await real(space, key, o);
        const lead = await real(space, "core/lead", { ...o, allowExisting: true });
        await addDelegationEdge(space, scout.id, lead.id);
        return scout;
      }
      return real(space, key, o);
    });

    const res = await w.call("POST", "/api/setup", {
      body: {
        name: "Nic",
        email: "nic@test.invalid",
        password: "correct horse battery",
        spaceName: "Home",
        lead: { name: "Max", avatarSeed: "max-1", traits: [] },
        team: ["core/pixel", "core/scout", "core/quill"],
      },
    });
    expect(res.statusCode).toBe(201);
    const result = setupResult.parse(res.json());
    const cookie = cookieOf(res);
    const space = result.spaceId;

    const agents = (await w.call("GET", "/api/agents", { cookie, space })).json<{
      items: { id: string; name: string; instructions: string }[];
    }>().items;
    // Pixel failed; the rest was made, and the app opens the main agent.
    expect(agents.map((a) => a.name).sort()).toEqual(["Max", "Mila", "Pena"]);
    const max = agents.find((a) => a.name === "Max")!;
    expect(result.agentId).toBe(max.id);
    expect(max.instructions).not.toContain("Ori");

    // Max > Mila would close the loop Mila > Max: left out, as the team page would.
    const edges = (await w.call("GET", "/api/team/edges", { cookie, space })).json<{
      items: { fromAgentId: string; toAgentId: string }[];
    }>().items;
    const byName = new Map(agents.map((a) => [a.id, a.name]));
    expect(edges.map((e) => `${byName.get(e.fromAgentId)}>${byName.get(e.toAgentId)}`).sort()).toEqual([
      "Max>Pena",
      "Mila>Max",
    ]);

    // Setup is closed: the owner signs in to what was made.
    expect(setupStatusSchema.parse((await w.call("GET", "/api/setup")).json()).needed).toBe(false);
  });
});

describe.skipIf(!reachable)("setup off loopback", () => {
  let w: World;
  beforeAll(async () => {
    w = await startWorld({ env: { POLVO_HOST: "0.0.0.0", POLVO_SETUP_TOKEN: "the-setup-code" } });
  });
  afterAll(async () => {
    await w?.close();
  });

  it("asks for the setup token and refuses a wrong one", async () => {
    expect((await w.call("GET", "/api/setup")).json()).toMatchObject({ needed: true, tokenRequired: true });
    const body = { name: "Nic", email: "nic@test.invalid", password: "correct horse battery", spaceName: "Home" };
    const missing = await w.call("POST", "/api/setup", { body });
    expect(missing.statusCode).toBe(403);
    expect(missing.json()).toMatchObject({ error: { code: "forbidden" } });
    expect((await w.call("POST", "/api/setup", { body: { ...body, setupToken: "wrong" } })).statusCode).toBe(403);
    const ok = await w.call("POST", "/api/setup", { body: { ...body, setupToken: "the-setup-code" } });
    expect(ok.statusCode).toBe(201);
    expect(ok.json<{ agentId: string | null }>().agentId).toBeNull();
  });
});

async function signIn(w: World): Promise<{ cookie: string; spaceId: string }> {
  const res = await w.call("POST", "/api/auth/sign-in", { body: { email: "nic@test.invalid", password: "correct horse battery" } });
  const cookie = cookieOf(res);
  const spaces = await w.call("GET", "/api/spaces", { cookie });
  return { cookie, spaceId: spaces.json<{ items: { id: string }[] }>().items[0]!.id };
}
