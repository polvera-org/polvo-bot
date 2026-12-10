// The settings contract, live: every function of the web app's settings client
// (`apps/web/src/api/settings.ts`) against the composed server, each answer parsed with the shared
// schemas. Workspaces use real folders under a throwaway HOME (so "A new empty folder" lands in
// `<tmp>/polvo-workspaces/…`, never in the real home); secrets are checked never to come back.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { getAgent, getCredential, listAudit, recordSpend, schemaNameForSpace, updateCredential } from "@polvo/db";
import {
  aboutSchema,
  agentSchema,
  budgetSchema,
  credentialSchema,
  harnessCheckSchema,
  pluginDtoSchema,
  spaceSchema,
  spaceSettingsSchema,
  workspaceCheckSchema,
  workspaceSchema,
} from "@polvo/shared";
import type {
  AgentCreateInput,
  AgentPatch,
  BudgetPatch,
  CredentialCreateInput,
  CredentialUpdateInput,
  SpaceSettingsPatch,
  WorkspaceCreateInput,
  WorkspacePatchInput,
} from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, gitRepo, removeDir, tempDir } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface SettingsClient {
  getBudget(): Promise<unknown>;
  updateBudget(body: BudgetPatch): Promise<unknown>;
  getSpaceSettings(): Promise<unknown>;
  updateSpaceSettings(body: SpaceSettingsPatch): Promise<unknown>;
  archiveSpace(id: string): Promise<void>;
  getAbout(): Promise<unknown>;
  getPrograms(opts?: { recheck?: boolean }): Promise<unknown[]>;
  listWorkspaces(): Promise<unknown[]>;
  createWorkspace(body: WorkspaceCreateInput): Promise<unknown>;
  updateWorkspace(id: string, body: WorkspacePatchInput): Promise<unknown>;
  deleteWorkspace(id: string): Promise<void>;
  checkWorkspace(id: string): Promise<unknown>;
  listCredentials(): Promise<unknown[]>;
  createCredential(body: CredentialCreateInput): Promise<unknown>;
  updateCredential(id: string, body: CredentialUpdateInput): Promise<unknown>;
  deleteCredential(id: string): Promise<void>;
  canResetDemoData(): boolean;
}
interface AgentsClient {
  createAgent(body: AgentCreateInput): Promise<unknown>;
  getAgent(id: string): Promise<unknown>;
  updateAgent(id: string, body: AgentPatch): Promise<unknown>;
}
interface SpacesClient {
  listSpaces(): Promise<unknown[]>;
  createSpace(name: string): Promise<unknown>;
}

describe.skipIf(!reachable)("settings contract (web client against the composed server)", () => {
  let m: Manage;
  let web: SettingsClient;
  let agents: AgentsClient;
  let spaces: SpacesClient;
  let home: string;
  let folders: string;
  const realHome = process.env.HOME;
  const space = () => ({ id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) });

  beforeAll(async () => {
    home = tempDir("polvo-settings-home-");
    folders = tempDir("polvo-settings-folders-");
    process.env.HOME = home;
    m = await startManage({ mode: "fake" });
    web = await m.web<SettingsClient>("api/settings.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
    spaces = await m.web<SpacesClient>("api/spaces.ts");
  });
  afterAll(async () => {
    await m?.stop();
    process.env.HOME = realHome;
    if (home) removeDir(home);
    if (folders) removeDir(folders);
  });

  it("getSpaceSettings / updateSpaceSettings: the zone schedules read in, the same one the space list shows", async () => {
    const before = spaceSettingsSchema.parse(await web.getSpaceSettings());
    expect(before.timezone.length).toBeGreaterThan(0);
    const after = spaceSettingsSchema.parse(await web.updateSpaceSettings({ timezone: "America/Sao_Paulo" }));
    expect(after.timezone).toBe("America/Sao_Paulo");
    expect(spaceSettingsSchema.parse(await web.getSpaceSettings()).timezone).toBe("America/Sao_Paulo");
    const listed = z.array(spaceSchema).parse(await spaces.listSpaces()).find((s) => s.id === m.spaceId)!;
    expect(listed.timeZone).toBe("America/Sao_Paulo");
    const bad = await refusal(web.updateSpaceSettings({ timezone: "Mars/Olympus_Mons" }));
    expect(bad).toMatchObject({ status: 400, code: "validation_error" });
    expect(spaceSettingsSchema.parse(await web.getSpaceSettings()).timezone).toBe("America/Sao_Paulo");
  });

  it("getSpaceSettings: mainAgentId is the resolved main agent, and a PATCH cannot set it", async () => {
    expect(spaceSettingsSchema.parse(await web.getSpaceSettings()).mainAgentId).toBeNull();
    // None stored: the oldest agent with Can lead and direct chat.
    const lead = agentSchema.parse(await agents.createAgent({ name: "Lead", job: "Leads", canLead: true }));
    expect(spaceSettingsSchema.parse(await web.getSpaceSettings()).mainAgentId).toBe(lead.id);
    const other = agentSchema.parse(await agents.createAgent({ name: "Other", job: "Helps" }));
    await m.c.patch("/api/space/settings", { mainAgentId: other.id });
    expect(spaceSettingsSchema.parse(await web.getSpaceSettings()).mainAgentId).toBe(lead.id);
  });

  it("archiveSpace: a second space goes; the last one cannot", async () => {
    const second = spaceSchema.parse(await spaces.createSpace("Spare"));
    await web.archiveSpace(second.id);
    expect(z.array(spaceSchema).parse(await spaces.listSpaces()).some((s) => s.id === second.id)).toBe(false);
    expect((await refusal(web.archiveSpace(m.spaceId))).status).toBe(409);
  });

  it("getAbout and getPrograms: facts about the install and the programs, for the signed-in owner", async () => {
    const about = aboutSchema.parse(await web.getAbout());
    expect(about).toMatchObject({ version: "0.0.0-contract", demo: false });
    const programs = z.array(harnessCheckSchema).parse(await web.getPrograms());
    expect(programs.map((p) => p.id)).toEqual(["claude"]);
    expect(z.array(harnessCheckSchema).parse(await web.getPrograms({ recheck: true }))[0]!.ready).toBe(true);
    expect(web.canResetDemoData()).toBe(false);
    const anon = await fetch(new URL("/api/programs", m.api));
    expect(anon.status).toBe(401);
  });

  it("getBudget / updateBudget: limits round-trip; the month splits by agent, largest first", async () => {
    const a = agentSchema.parse(await agents.createAgent({ name: "Spender", job: "Spends" }));
    const b = agentSchema.parse(await agents.createAgent({ name: "Saver", job: "Saves" }));
    const empty = budgetSchema.parse(await web.getBudget());
    expect(empty.byAgent).toEqual([]);
    // Spend as the engine records it: router calls and summaries, per agent.
    await recordSpend(space(), { agentId: a.id, microusd: 1_500_000, kind: "router" });
    await recordSpend(space(), { agentId: b.id, microusd: 250_000, kind: "assist" });
    const budget = budgetSchema.parse(await web.getBudget());
    expect(budget.byAgent).toEqual([
      { agentId: a.id, spentUsd: 1.5 },
      { agentId: b.id, spentUsd: 0.25 },
    ]);
    expect(budget.spentThisMonthUsd).toBeCloseTo(1.75);

    const set = budgetSchema.parse(await web.updateBudget({ monthlyLimitUsd: 40, perRunLimitUsd: 2 }));
    expect(set).toMatchObject({ monthlyLimitUsd: 40, perRunLimitUsd: 2 });
    expect(budgetSchema.parse(await web.updateBudget({ monthlyLimitUsd: null })).monthlyLimitUsd).toBeNull();

    // Each agent's own weekly limit is stored on the agent (the engine's budget reads it).
    expect(agentSchema.parse(await agents.updateAgent(a.id, { weeklyLimitUsd: 3 })).weeklyLimitUsd).toBe(3);
    expect((await getAgent(space(), a.id))!.weekCapMicrousd).toBe(3_000_000);
  });

  it("workspaces: a folder of your own; check; a missing folder says so; removing clears agents' default", async () => {
    const repo = gitRepo(path.join(folders, "site"));
    const w = workspaceSchema.parse(await web.createWorkspace({ name: "site", source: { kind: "path", path: repo } }));
    expect(w.status).toBe("ready");
    expect(workspaceCheckSchema.parse(await web.checkWorkspace(w.id))).toEqual({ ok: true, message: null, fix: null });
    expect((await refusal(web.createWorkspace({ name: "site", source: { kind: "path", path: repo } }))).status).toBe(409);
    expect(workspaceSchema.parse(await web.updateWorkspace(w.id, { name: "website" })).name).toBe("website");

    const agent = agentSchema.parse(await agents.createAgent({ name: "Builder", job: "Builds", defaultWorkspaceId: w.id }));
    expect(agent.defaultWorkspaceId).toBe(w.id);

    removeDir(repo);
    const gone = workspaceCheckSchema.parse(await web.checkWorkspace(w.id));
    expect(gone.ok).toBe(false);
    expect(gone.message).toMatch(/not there any more/);
    expect(gone.fix).toMatch(/remove this workspace/);

    await web.deleteWorkspace(w.id);
    expect(z.array(workspaceSchema).parse(await web.listWorkspaces()).some((x) => x.id === w.id)).toBe(false);
    expect(agentSchema.parse(await agents.getAgent(agent.id)).defaultWorkspaceId).toBeNull();
    expect((await refusal(web.checkWorkspace(w.id))).status).toBe(404);
  });

  it('workspaces: "A new empty folder" becomes a git project polvo can open', async () => {
    const w = workspaceSchema.parse(
      await web.createWorkspace({ name: "Notes", source: { kind: "path", path: "~/polvo-workspaces/notes" } }),
    );
    const dir = path.join(home, "polvo-workspaces", "notes");
    expect(w.status).toBe("ready");
    expect(w.source).toEqual({ kind: "path", path: dir });
    expect(existsSync(path.join(dir, ".git"))).toBe(true);
    expect(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: dir }).toString().trim()).toBe("1");
    expect(workspaceCheckSchema.parse(await web.checkWorkspace(w.id)).ok).toBe(true);
  });

  it("workspaces: a folder that is not a git project says what to do", async () => {
    const plain = path.join(folders, "plain");
    mkdirSync(plain);
    writeFileSync(path.join(plain, "notes.txt"), "hello\n");
    const w = workspaceSchema.parse(await web.createWorkspace({ name: "plain", source: { kind: "path", path: plain } }));
    expect(w.status).toBe("error");
    const c = workspaceCheckSchema.parse(await web.checkWorkspace(w.id));
    expect(c).toMatchObject({ ok: false, message: "That folder is not a git project." });
    expect(c.fix).toMatch(/git init/);
    // Fixed by the owner: the next check prepares it again and says it is fine.
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: plain });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "add", "."], { cwd: plain });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"], { cwd: plain });
    expect(workspaceCheckSchema.parse(await web.checkWorkspace(w.id)).ok).toBe(true);
    expect(z.array(workspaceSchema).parse(await web.listWorkspaces()).find((x) => x.id === w.id)!.status).toBe("ready");
  });

  it("credentials: write-only; granted to agents; replace and remove; bad input refused", async () => {
    const secret = "sk-test-NEVER-ECHOED-456";
    const made = await m.c.post<unknown>("/api/credentials", {
      name: "Weather",
      type: "api_key",
      allowedHosts: ["api.weather.example"],
      secret,
    });
    expect(made.status).toBe(201);
    expect(made.text).not.toContain(secret);
    const cred = credentialSchema.parse(made.json);
    expect(cred).toMatchObject({ name: "Weather", type: "api_key", pluginId: null, lastUsedAt: null, allowedHosts: ["api.weather.example"] });

    const list = await m.c.get<{ items: unknown[] }>("/api/credentials");
    expect(list.text).not.toContain(secret);
    expect(z.array(credentialSchema).parse(await web.listCredentials()).map((c) => c.id)).toContain(cred.id);

    // Granted to an agent: stored on the agent (the engine's tool pipeline checks it).
    const a = agentSchema.parse(await agents.createAgent({ name: "Forecaster", job: "Weather", credentialIds: [cred.id] }));
    expect(agentSchema.parse(await agents.getAgent(a.id)).credentialIds).toEqual([cred.id]);

    const renamed = credentialSchema.parse(await web.updateCredential(cred.id, { name: "Weather API", secret: "sk-new-NEVER-ECHOED-789" }));
    expect(renamed.name).toBe("Weather API");
    expect(JSON.stringify(renamed)).not.toContain("NEVER-ECHOED");

    expect((await refusal(web.createCredential({ name: "Router", type: "basic", allowedHosts: ["git.example.com"], secret: "nocolon" }))).status).toBe(400);
    expect((await refusal(web.createCredential({ name: "Weather API", type: "api_key", allowedHosts: ["x.example.com"], secret: "s" }))).status).toBe(409);

    await web.deleteCredential(cred.id);
    expect(z.array(credentialSchema).parse(await web.listCredentials()).some((c) => c.id === cred.id)).toBe(false);
    expect(agentSchema.parse(await agents.getAgent(a.id)).credentialIds).toEqual([]);
    expect((await refusal(web.deleteCredential(cred.id))).status).toBe(404);
  });

  it("credentials: proxy settings persist in config beside other fields, and come back on the DTO", async () => {
    const made = credentialSchema.parse(
      await web.createCredential({
        name: "OpenRouter proxied",
        type: "api_key",
        allowedHosts: ["openrouter.ai"],
        secret: "sk-or-NEVER-ECHOED-1",
        proxy: { allowedRoutes: ["POST /v1/chat/completions"], maxRequestsPerRun: 50 },
      }),
    );
    expect(made.proxy).toEqual({ allowedRoutes: ["POST /v1/chat/completions"], maxRequestsPerRun: 50 });
    const plain = credentialSchema.parse(
      await web.createCredential({ name: "OpenAI plain", type: "api_key", allowedHosts: ["api.openai.com"], secret: "sk-NEVER-ECHOED-2" }),
    );
    expect(plain.proxy).toBeNull();
    expect((await getCredential(space(), plain.id))!.config).toEqual({});

    // Another config field (a git user name, set by host code) survives every proxy change.
    await updateCredential(space(), made.id, { config: { username: "bot", proxy: { maxRequestsPerRun: 50 } } });
    const changed = credentialSchema.parse(
      await web.updateCredential(made.id, { proxy: { maxRequestsPerMinute: 30, maxRunSpendMicrousd: null } }),
    );
    expect(changed.proxy).toEqual({ maxRequestsPerMinute: 30, maxRunSpendMicrousd: null });
    expect((await getCredential(space(), made.id))!.config).toEqual({
      username: "bot",
      proxy: { maxRequestsPerMinute: 30, maxRunSpendMicrousd: null },
    });
    // Leaving proxy out leaves it; null removes it and only it.
    expect(credentialSchema.parse(await web.updateCredential(made.id, { name: "OpenRouter key" })).proxy).toEqual({
      maxRequestsPerMinute: 30,
      maxRunSpendMicrousd: null,
    });
    const hosts = credentialSchema.parse(await web.updateCredential(made.id, { allowedHosts: ["openrouter.ai", "*.openrouter.ai"] }));
    expect(hosts).toMatchObject({ allowedHosts: ["openrouter.ai", "*.openrouter.ai"], proxy: { maxRequestsPerMinute: 30 } });
    expect(credentialSchema.parse(await web.updateCredential(made.id, { proxy: null })).proxy).toBeNull();
    expect((await getCredential(space(), made.id))!.config).toEqual({ username: "bot" });
    expect(z.array(credentialSchema).parse(await web.listCredentials()).find((c) => c.id === made.id)!.proxy).toBeNull();

    // A stored value the schema no longer takes reads as no settings, not as a broken list.
    await updateCredential(space(), plain.id, { config: { proxy: { maxRequestsPerRun: 999_999 } } });
    expect(z.array(credentialSchema).parse(await web.listCredentials()).find((c) => c.id === plain.id)!.proxy).toBeNull();
  });

  it("credentials: account and billing paths cannot be enabled on a proxied key", async () => {
    const blocked = async (p: Promise<unknown>) => {
      const err = await refusal(p);
      expect(err.status).toBe(400);
      expect(err.message).toMatch(/manage the account or its billing/);
      expect(err.message).toContain("/v1/keys");
    };
    await blocked(
      web.createCredential({
        name: "Router blocked",
        type: "api_key",
        allowedHosts: ["openrouter.ai"],
        secret: "sk-or-NEVER-ECHOED-3",
        proxy: { allowedRoutes: ["POST /v1/chat/completions", "GET /v1/keys"] },
      }),
    );
    expect(z.array(credentialSchema).parse(await web.listCredentials()).some((c) => c.name === "Router blocked")).toBe(false);

    const key = credentialSchema.parse(
      await web.createCredential({ name: "Router ok", type: "api_key", allowedHosts: ["openrouter.ai"], secret: "sk-or-NEVER-ECHOED-4" }),
    );
    await blocked(web.updateCredential(key.id, { proxy: { allowedRoutes: ["GET /api/v1/keys/*", "GET /v1/keys"] } }));
    expect((await refusal(web.updateCredential(key.id, { proxy: { allowedRoutes: ["GET /v1/Credits"] } }))).status).toBe(400);
    // A wildcard below two segments is fine: the proxy itself never forwards a blocked path.
    expect(credentialSchema.parse(await web.updateCredential(key.id, { proxy: { allowedRoutes: ["GET /v1/models/*"] } })).proxy).toEqual({
      allowedRoutes: ["GET /v1/models/*"],
    });
    // A wildcard over a whole API version would reach account paths no list names.
    expect((await refusal(web.updateCredential(key.id, { proxy: { allowedRoutes: ["GET /v1/*"] } }))).status).toBe(400);
    // OpenAI's account paths, on an OpenAI key.
    const openai = credentialSchema.parse(
      await web.createCredential({ name: "OpenAI ok", type: "bearer", allowedHosts: ["api.openai.com"], secret: "sk-NEVER-ECHOED-5" }),
    );
    expect(
      (await refusal(web.updateCredential(openai.id, { proxy: { allowedRoutes: ["GET /v1/organization/costs"] } }))).status,
    ).toBe(400);
    // Moving a key onto a provider's hosts checks the routes it already has (stored before #406, when
    // a key for no provider still took them) against that provider.
    const other = credentialSchema.parse(
      await web.createCredential({ name: "Elsewhere", type: "api_key", allowedHosts: ["api.elsewhere.example"], secret: "sk-NEVER-ECHOED-6" }),
    );
    await updateCredential(space(), other.id, { config: { proxy: { allowedRoutes: ["GET /v1/keys"] } } });
    expect((await refusal(web.updateCredential(other.id, { allowedHosts: ["openrouter.ai"] }))).status).toBe(400);
    expect((await getCredential(space(), other.id))!.allowedHosts).toEqual(["api.elsewhere.example"]);
    // Bad routes are refused by the schema.
    expect((await refusal(web.updateCredential(key.id, { proxy: { allowedRoutes: ["GET /v1/../keys"] } }))).status).toBe(400);
    expect((await refusal(web.updateCredential(key.id, { proxy: { maxRequestsPerRun: 2001 } }))).status).toBe(400);
  });

  it("credentials: proxy settings only on a key of a provider the proxy serves (#406)", async () => {
    const providers = /OpenRouter or OpenAI/;
    const made = await refusal(
      web.createCredential({
        name: "Nowhere",
        type: "api_key",
        allowedHosts: ["api.nowhere.example"],
        secret: "sk-NEVER-ECHOED-10",
        proxy: { maxRequestsPerRun: 5 },
      }),
    );
    expect(made.status).toBe(400);
    expect(made.message).toMatch(providers);
    expect(z.array(credentialSchema).parse(await web.listCredentials()).some((c) => c.name === "Nowhere")).toBe(false);

    const key = credentialSchema.parse(
      await web.createCredential({ name: "Nowhere", type: "api_key", allowedHosts: ["api.nowhere.example"], secret: "sk-NEVER-ECHOED-11" }),
    );
    const patched = await refusal(web.updateCredential(key.id, { proxy: { maxRequestsPerRun: 5 } }));
    expect(patched.status).toBe(400);
    expect(patched.message).toMatch(providers);
    expect((await getCredential(space(), key.id))!.config).toEqual({});
    expect(credentialSchema.parse(await web.updateCredential(key.id, { proxy: null })).proxy).toBeNull();

    // A provider's key with settings keeps a provider's domains, or drops its settings in the same PATCH.
    const router = credentialSchema.parse(
      await web.createCredential({
        name: "Router capped",
        type: "api_key",
        allowedHosts: ["openrouter.ai"],
        secret: "sk-or-NEVER-ECHOED-12",
        proxy: { maxRequestsPerRun: 5 },
      }),
    );
    const moved = await refusal(web.updateCredential(router.id, { allowedHosts: ["api.nowhere.example"] }));
    expect(moved.status).toBe(400);
    expect(moved.message).toMatch(/remove its proxy settings/);
    expect((await getCredential(space(), router.id))!.allowedHosts).toEqual(["openrouter.ai"]);
    const both = credentialSchema.parse(await web.updateCredential(router.id, { allowedHosts: ["api.nowhere.example"], proxy: null }));
    expect(both).toMatchObject({ allowedHosts: ["api.nowhere.example"], proxy: null });
  });

  it("credentials: a new secret, domains or proxy settings are audited, without the secret", async () => {
    const key = credentialSchema.parse(
      await web.createCredential({ name: "Audited", type: "api_key", allowedHosts: ["openrouter.ai"], secret: "sk-or-NEVER-ECHOED-7" }),
    );
    const audits = () => listAudit(space(), { action: "credential.updated", target: key.id });
    await web.updateCredential(key.id, { name: "Audited key" });
    expect(await audits()).toEqual([]);
    await web.updateCredential(key.id, { allowedHosts: ["openrouter.ai"] });
    expect(await audits()).toEqual([]);

    await web.updateCredential(key.id, { name: "Audited key 2", secret: "sk-or-NEVER-ECHOED-8" });
    await web.updateCredential(key.id, { allowedHosts: ["openrouter.ai", "eu.openrouter.ai"], secret: "sk-or-NEVER-ECHOED-9" });
    await web.updateCredential(key.id, { proxy: { maxRequestsPerRun: 10 } });
    await web.updateCredential(key.id, { proxy: { maxRequestsPerRun: 10 } });
    await web.updateCredential(key.id, { proxy: null });
    const rows = await audits();
    expect(rows).toHaveLength(4);
    expect(JSON.stringify(rows)).not.toContain("NEVER-ECHOED");
    // Two PATCHes can share a timestamp: the order of the rows is not the point.
    expect(rows.map((r) => r.detail)).toEqual(expect.arrayContaining([
      { credentialId: key.id, changedFields: ["name", "secret"], allowedHosts: ["openrouter.ai"] },
      { credentialId: key.id, changedFields: ["proxy"], allowedHosts: ["openrouter.ai", "eu.openrouter.ai"] },
      { credentialId: key.id, changedFields: ["proxy"], allowedHosts: ["openrouter.ai", "eu.openrouter.ai"] },
      { credentialId: key.id, changedFields: ["allowedHosts", "secret"], allowedHosts: ["openrouter.ai", "eu.openrouter.ai"] },
    ]));
    expect(rows.every((r) => r.actorKind === "owner")).toBe(true);
  });

  it("credentials: the Slack preset fills the Slack plugin's bot token", async () => {
    const cred = credentialSchema.parse(
      await web.createCredential({ name: "Slack", type: "bearer", allowedHosts: ["slack.com"], pluginId: "slack", secret: "xoxb-NEVER-ECHOED" }),
    );
    expect(cred).toMatchObject({ name: "Slack", pluginId: "slack", allowedHosts: ["slack.com"] });
    const slack = pluginDtoSchema.parse(
      (await m.c.get<{ items: unknown[] }>("/api/plugins")).json.items.find((p) => (p as { id: string }).id === "slack"),
    );
    expect(slack.state.secretsSet).toEqual(["botToken"]);
    expect((await refusal(web.createCredential({ name: "R", type: "api_key", allowedHosts: ["x.example.com"], pluginId: "research", secret: "s" }))).status).toBe(400);
    // A plugin's key is never proxied to agents, so it takes no proxy settings.
    const plugged = refusal(
      web.createCredential({ name: "Slack 2", type: "bearer", allowedHosts: ["slack.com"], pluginId: "slack", secret: "xoxb-NEVER-ECHOED-2", proxy: {} }),
    );
    expect((await plugged).status).toBe(400);
    expect((await refusal(web.updateCredential(cred.id, { proxy: { maxRequestsPerRun: 5 } }))).status).toBe(400);
    expect(credentialSchema.parse(await web.updateCredential(cred.id, { proxy: null })).proxy).toBeNull();
  });
});
