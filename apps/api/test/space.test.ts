// Space-level resources: write-only credentials, plugin settings, the marketplace, automations,
// pages, budget and team, plus contract parsing of every list and detail route.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { agents as agentsTable, getPluginState, withSpaceDb } from "@polvo/db";
import {
  agentSchema,
  approvalSchema,
  automationNodeTypeSchema,
  automationRunSchema,
  automationSchema,
  budgetSchema,
  credentialSchema,
  delegationEdgeSchema,
  marketEntryDetail,
  marketEntrySchema,
  marketExtras,
  marketInstallResult,
  marketUpdateResult,
  pluginActionResultSchema,
  pluginManifestSchema,
  pluginStatusSchema,
  sessionSchema,
  skillSchema,
  threadSchema,
  workspaceSchema,
} from "@polvo/shared";
import type { MarketEntryDto } from "@polvo/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "sk-test-0123456789-VERY-SECRET";

describe.skipIf(!reachable)("space resources", () => {
  let w: World;
  let cookie: string;
  let space: string;
  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("keeps credentials write-only", async () => {
    const created = await call("POST", "/api/credentials", { name: "Example API", type: "api_key", allowedHosts: ["api.example.com"], secret: SECRET });
    expect(created.statusCode).toBe(201);
    expect(created.body).not.toContain(SECRET);
    const c = credentialSchema.parse(created.json());
    expect(c).toMatchObject({ name: "Example API", type: "api_key", allowedHosts: ["api.example.com"], pluginId: null });

    const list = await call("GET", "/api/credentials");
    expect(list.body).not.toContain(SECRET);
    expect(list.json<{ items: unknown[] }>().items.map((x) => credentialSchema.parse(x).id)).toContain(c.id);

    const rotated = await call("PATCH", `/api/credentials/${c.id}`, { secret: `${SECRET}-2`, name: "Renamed" });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.body).not.toContain(SECRET);
    expect(credentialSchema.parse(rotated.json()).name).toBe("Renamed");

    // The value went into the store: it decrypts to what was sent.
    const ref = await w.spaceRef(space);
    expect(await w.credentials.withSecret(ref, c.id, (s) => Promise.resolve("value" in s && s.value === `${SECRET}-2`))).toBe(true);

    const basic = await call("POST", "/api/credentials", { name: "Basic", type: "basic", allowedHosts: ["x.example.com"], secret: "no-colon" });
    expect(basic.statusCode).toBe(400);
    const dup = await call("POST", "/api/credentials", { name: "Renamed", type: "bearer", allowedHosts: ["api.example.com"], secret: "abcdefgh" });
    expect(dup.statusCode).toBe(409);

    expect((await call("DELETE", `/api/credentials/${c.id}`)).statusCode).toBe(204);
    expect((await call("DELETE", `/api/credentials/${c.id}`)).statusCode).toBe(404);
  });

  it("validates plugin settings field by field and keeps secrets write-only", async () => {
    const list = await call("GET", "/api/plugins");
    expect(list.statusCode).toBe(200);
    const plugins = list.json<{ items: Record<string, unknown>[] }>().items;
    for (const p of plugins) {
      pluginManifestSchema.parse(p);
      pluginStatusSchema.parse(p.status);
    }
    expect(plugins.map((p) => p.id)).toEqual(expect.arrayContaining(["testkit", "echo"]));
    // The core catalog plugin is the marketplace itself, not something the owner switches.
    expect(plugins.map((p) => p.id)).not.toContain("bundles");
    const testkit = plugins.find((p) => p.id === "testkit")!;
    expect(testkit).toMatchObject({ state: { enabled: true }, contributes: { harnesses: [{ id: "fake" }] } });

    const bad = await call("PATCH", "/api/plugins/echo", { config: { limit: "many" }, secrets: { nope: "x" } });
    expect(bad.statusCode).toBe(400);
    const body = bad.json<{ error: { code: string; message: string; details: { issues: { key: string }[] } } }>();
    expect(body.error.code).toBe("validation_error");
    expect(body.error.message).toBe("Some settings need another look.");
    expect(body.error.details.issues.map((i) => i.key).sort()).toEqual(["channel", "limit", "nope"]);
    z.object({ issues: z.array(z.object({ key: z.string(), message: z.string() })) }).parse(body.error.details);

    const ok = await call("PATCH", "/api/plugins/echo", { config: { channel: "#general", limit: 3 }, secrets: { token: SECRET }, enabled: true });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).not.toContain(SECRET);
    expect(ok.json()).toMatchObject({ state: { enabled: true, config: { channel: "#general", limit: 3 }, secretsSet: ["token"] } });

    const health = await call("POST", "/api/plugins/echo/health");
    expect(health.json()).toMatchObject({ status: { health: { status: "ok", message: "Echo is fine." } } });
    const action = await call("POST", "/api/plugins/echo/actions/ping");
    expect(pluginActionResultSchema.parse(action.json())).toMatchObject({ ok: true, message: "did ping" });
    expect((await call("POST", "/api/plugins/echo/actions/nope")).statusCode).toBe(404);

    const off = await call("PATCH", "/api/plugins/echo", { enabled: false, secrets: { token: "" } });
    expect(off.json()).toMatchObject({ state: { enabled: false, secretsSet: [] } });
    expect((await call("GET", "/api/plugins/nope")).statusCode).toBe(404);
  });

  it("a locked toggle is sent off with the reason, cannot be saved on, and is switched off when it goes stale", async () => {
    await call("PATCH", "/api/plugins/echo", { config: { channel: "#general" }, enabled: true });
    const ref = await w.spaceRef(space);
    const stored = () => withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) => getPluginState(db, "echo"));
    const state = async () => (await call("GET", "/api/plugins/echo")).json<{ state: { config: Record<string, unknown>; locked?: Record<string, string> } }>().state;
    expect(await state()).toMatchObject({ config: { loud: false }, locked: { loud: "Press Check first." } });

    const refused = await call("PATCH", "/api/plugins/echo", { config: { channel: "#general", loud: true } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json<{ error: { details: { issues: unknown[] } } }>().error.details.issues).toEqual([{ key: "loud", message: "Press Check first." }]);

    expect((await call("POST", "/api/plugins/echo/actions/check")).json()).toMatchObject({ ok: true });
    expect((await state()).locked).toBeUndefined();
    const on = await call("PATCH", "/api/plugins/echo", { config: { channel: "#general", loud: true } });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ state: { config: { loud: true } } });
    const row = await stored();
    expect(row).toMatchObject({ config: { loud: true }, data: { checked: true } });

    // The check goes stale: the stored setting is switched off, and the page says why.
    await call("POST", "/api/plugins/echo/actions/uncheck");
    expect(await state()).toMatchObject({ config: { loud: false }, locked: { loud: "Press Check first." } });
    const after = await stored();
    expect(after?.config).toMatchObject({ loud: false });
    await call("PATCH", "/api/plugins/echo", { enabled: false });
  });

  it("adds, undoes and updates marketplace entries", async () => {
    const market = await call("GET", "/api/market");
    const entries = market.json<{ items: unknown[] }>().items.map((x) => marketEntrySchema.parse(x));
    const bram = entries.find((e) => e.id === "core/bram")!;
    expect(bram).toMatchObject({ kind: "agent", installed: false });
    marketExtras.parse((await call("GET", "/api/market/extras")).json());

    // Add: the agent and its skills, with source keys and hashes.
    const added = await call("POST", `/api/market/${encodeURIComponent("core/bram")}/install`);
    expect(added.statusCode).toBe(201);
    const r = marketInstallResult.parse(added.json());
    expect(r.kind).toBe("agent");
    expect(r.added.map((a) => a.entryId)).toEqual(expect.arrayContaining(["core/bram", "core/make-a-code-change", "core/keep-memory-tidy"]));
    const row = await withSpaceDb(await tenant(w, space), async (db) => (await db.select().from(agentsTable).where(eq(agentsTable.id, r.id)))[0]!);
    expect(row).toMatchObject({ sourcePlugin: "bundles", sourceKey: "core/bram", sourceVersion: "2" });
    expect(row.sourceHash).toBe(row.contentHash);
    expect((await call("POST", `/api/market/${encodeURIComponent("core/bram")}/install`)).statusCode).toBe(409);

    // Undo takes back exactly what was created.
    const undo = await call("POST", `/api/market/${encodeURIComponent("core/bram")}/undo`, { ids: r.added.filter((a) => !a.alreadyHad).map((a) => a.id) });
    expect(undo.statusCode).toBe(204);
    const after = marketEntryDetail.parse((await call("GET", `/api/market/${encodeURIComponent("core/bram")}`)).json());
    expect(after.installed).toBe(false);
    const skills = (await call("GET", "/api/skills")).json<{ items: { name: string }[] }>().items.map((s) => s.name);
    expect(skills).not.toContain("make-a-code-change");

    // Update: an older copy, edited, replaced while keeping a copy.
    const again = marketInstallResult.parse((await call("POST", `/api/market/${encodeURIComponent("core/bram")}/install`)).json());
    await withSpaceDb(await tenant(w, space), (db) => db.update(agentsTable).set({ sourceVersion: "0" }).where(eq(agentsTable.id, again.id)));
    const edited = await call("PATCH", `/api/agents/${again.id}`, { instructions: "My own words." });
    expect(agentSchema.parse(edited.json())).toMatchObject({ isBundled: true, editedSinceInstall: true });
    const detail = marketEntryDetail.parse((await call("GET", `/api/market/${encodeURIComponent("core/bram")}`)).json());
    expect(detail).toMatchObject({ installed: true, edited: true, updateAvailable: true, installedVersion: "0" });
    expect(detail.yours).toMatchObject({ kind: "agent", instructions: "My own words." });
    const upd = await call("POST", `/api/market/${encodeURIComponent("core/bram")}/update`, { keepCopy: true });
    expect(upd.statusCode).toBe(200);
    const u = marketUpdateResult.parse(upd.json());
    expect(u.copyId).not.toBeNull();
    expect(u.entry).toMatchObject({ updateAvailable: false, edited: false, installedVersion: "2" });
    const copy = agentSchema.parse((await call("GET", `/api/agents/${u.copyId}`)).json());
    expect(copy).toMatchObject({ instructions: "My own words.", isBundled: false });
    expect((await call("POST", `/api/market/${encodeURIComponent("core/bram")}/update`, { keepCopy: false })).statusCode).toBe(409);

    // Team shape and removal.
    marketInstallResult.parse((await call("POST", `/api/market/${encodeURIComponent("core/wren")}/install`)).json());
    const team = await call("POST", "/api/market/team", { entryIds: ["core/bram", "core/wren"] });
    expect(team.statusCode).toBe(200);
    const edges = (await call("GET", "/api/team/edges")).json<{ items: unknown[] }>().items.map((e) => delegationEdgeSchema.parse(e));
    expect(edges.length).toBe(team.json<{ added: number }>().added);
    const removed = await call("DELETE", `/api/market/${encodeURIComponent("core/wren")}`);
    expect(removed.json()).toMatchObject({ entry: { installed: false }, removal: { goes: [expect.stringContaining("Wren")] } });
  });

  it("saves a broken automation while off and refuses to switch it on", async () => {
    const types = (await call("GET", "/api/automations/node-types")).json<{ items: unknown[] }>().items.map((t) => automationNodeTypeSchema.parse(t));
    expect(types.map((t) => t.type)).toContain("core.manual");
    const broken = {
      name: "Broken",
      nodes: [{ id: "start", type: "core.manual", kind: "trigger", label: "Start", config: {}, position: { x: 0, y: 0 } }, { id: "ask", type: "core.prompt_agent", kind: "action", label: "Ask", config: {}, position: { x: 200, y: 0 } }],
      edges: [{ id: "e1", source: "start", target: "ask" }],
    };
    const created = await call("POST", "/api/automations", broken);
    expect(created.statusCode).toBe(201);
    const a = automationSchema.parse(created.json());
    expect(a.enabled).toBe(false);
    expect(created.json<{ runnable: boolean; issues: unknown[] }>()).toMatchObject({ runnable: false });

    const on = await call("PATCH", `/api/automations/${a.id}`, { enabled: true });
    expect(on.statusCode).toBe(400);
    expect(on.json()).toMatchObject({ error: { code: "validation_error", details: { reason: "invalid_graph", issues: expect.any(Array) as unknown } } });

    // Edited while off: still saves.
    const renamed = await call("PATCH", `/api/automations/${a.id}`, { name: "Still broken" });
    expect(automationSchema.parse(renamed.json()).name).toBe("Still broken");
    expect((await call("POST", `/api/automations/${a.id}/run`)).statusCode).toBeGreaterThanOrEqual(400);

    // A valid one runs by hand.
    const ok = await call("POST", "/api/automations", { name: "Fine", nodes: [broken.nodes[0]], edges: [] });
    const fine = automationSchema.parse(ok.json());
    const run = await call("POST", `/api/automations/${fine.id}/run`);
    expect(run.statusCode).toBe(201);
    const r = automationRunSchema.parse(run.json());
    expect(r).toMatchObject({ automationId: fine.id, trigger: "manual" });
    const runs = (await call("GET", `/api/automations/${fine.id}/runs`)).json<{ items: unknown[] }>().items.map((x) => automationRunSchema.parse(x));
    expect(runs.map((x) => x.id)).toContain(r.id);
    automationRunSchema.parse((await call("GET", `/api/automation-runs/${r.id}`)).json());

    expect((await call("DELETE", `/api/automations/${a.id}`)).statusCode).toBe(204);
    expect((await call("GET", `/api/automations/${a.id}`)).statusCode).toBe(404);
  });

  it("asks for approval before a page goes live", async () => {
    const dir = path.join(w.dataDir, "site-src");
    mkdirSync(path.join(dir, "site"), { recursive: true });
    writeFileSync(path.join(dir, "site", "index.html"), "<!doctype html><html lang=en><head><title>Hi</title></head><body><h1>Hi</h1></body></html>");
    const ref = await w.spaceRef(space);
    await w.pages.service.deploy(ref, { name: "launch", source: { kind: "directory", base: dir, dir: "site" } });

    const list = await call("GET", "/api/pages");
    expect(list.json<{ pages: { name: string }[] }>().pages.map((p) => p.name)).toContain("launch");
    const publish = await call("POST", "/api/pages/launch/publish", {});
    expect(publish.statusCode).toBe(202);
    const { approvalId } = publish.json<{ status: string; approvalId: string }>();
    expect(publish.json()).toMatchObject({ status: "needs_approval" });
    const approval = approvalSchema.parse((await call("GET", `/api/approvals/${approvalId}`)).json());
    expect(approval).toMatchObject({ kind: "page_publish", status: "pending", runId: null });
    expect((await call("GET", "/api/pages/launch")).statusCode).toBe(200);
  });

  it("reads and writes the budget, workspaces and team lines", async () => {
    const b = budgetSchema.parse((await call("GET", "/api/budget")).json());
    expect(b.spentThisMonthUsd).toBeGreaterThanOrEqual(0);
    const set = budgetSchema.parse((await call("PATCH", "/api/budget", { monthlyLimitUsd: 130, perRunLimitUsd: null })).json());
    expect(set).toMatchObject({ monthlyLimitUsd: 130, perRunLimitUsd: null });

    const repo = w.gitRepo();
    const ws = workspaceSchema.parse((await call("POST", "/api/workspaces", { name: "Code", source: { kind: "path", path: repo } })).json());
    expect((await call("POST", "/api/workspaces", { name: "Code", source: { kind: "path", path: repo } })).statusCode).toBe(409);
    expect(workspaceSchema.parse((await call("PATCH", `/api/workspaces/${ws.id}`, { defaultBranch: "dev" })).json()).defaultBranch).toBe("dev");
    expect((await call("DELETE", `/api/workspaces/${ws.id}`)).statusCode).toBe(204);
    expect((await call("GET", "/api/workspaces")).json<{ items: { id: string }[] }>().items.map((x) => x.id)).not.toContain(ws.id);

    const a = agentSchema.parse((await call("POST", "/api/agents", { name: "Lead", harness: "fake" })).json());
    const c = agentSchema.parse((await call("POST", "/api/agents", { name: "Helper", harness: "fake" })).json());
    const edge = await call("POST", "/api/team/edges", { fromAgentId: a.id, toAgentId: c.id });
    expect(edge.statusCode).toBe(201);
    const e = delegationEdgeSchema.parse(edge.json());
    expect((await call("POST", "/api/team/edges", { fromAgentId: a.id, toAgentId: c.id })).statusCode).toBe(409);
    expect((await call("POST", "/api/team/edges", { fromAgentId: a.id, toAgentId: a.id })).statusCode).toBe(400);
    expect((await call("DELETE", `/api/team/edges/${e.id}`)).statusCode).toBe(204);
    expect((await call("DELETE", `/api/team/edges/${e.id}`)).statusCode).toBe(404);
  });

  it("answers 503 not_configured for the writing help without a key", async () => {
    const draft = await call("POST", "/api/agent-editor/draft", { name: "Ada", job: "Writes code" });
    expect(draft.statusCode).toBe(503);
    expect(draft.json()).toMatchObject({ error: { code: "not_configured" } });
    expect((await call("POST", "/api/agent-editor/revise", { name: "Ada", instructions: "x", request: "shorter" })).statusCode).toBe(503);
    expect((await call("POST", "/api/skill-editor/draft", { purpose: "Summarise a doc" })).statusCode).toBe(503);
    const opts = await call("GET", "/api/agent-editor/options");
    expect(opts.json<{ tools: { id: string }[] }>().tools.map((t) => t.id)).toContain("test_post");
  });

  it("parses every list and detail route with the shared schemas", async () => {
    const parseItems = async (url: string, schema: z.ZodType) => {
      const res = await call("GET", url);
      expect(res.statusCode, url).toBe(200);
      return res.json<{ items: unknown[] }>().items.map((x) => schema.parse(x));
    };
    const agents = (await parseItems("/api/agents", agentSchema)) as { id: string }[];
    for (const a of agents) agentSchema.parse((await call("GET", `/api/agents/${a.id}`)).json());
    const skills = (await parseItems("/api/skills", skillSchema)) as { id: string }[];
    for (const s of skills) skillSchema.parse((await call("GET", `/api/skills/${s.id}`)).json());
    const threads = (await parseItems("/api/threads", threadSchema)) as { id: string }[];
    for (const t of threads) threadSchema.parse((await call("GET", `/api/threads/${t.id}`)).json());
    await parseItems("/api/sessions", sessionSchema);
    await parseItems("/api/approvals", approvalSchema);
    await parseItems("/api/workspaces", workspaceSchema);
    await parseItems("/api/credentials", credentialSchema);
    await parseItems("/api/automations", automationSchema);
    await parseItems("/api/team/edges", delegationEdgeSchema);
    const entries = (await parseItems("/api/market", marketEntrySchema)) as MarketEntryDto[];
    for (const e of entries) marketEntryDetail.parse((await call("GET", `/api/market/${encodeURIComponent(e.id)}`)).json());
    const h = (await call("GET", "/api/harnesses")).json<{ items: unknown[] }>().items;
    expect(h).toEqual([{ id: "fake", name: expect.any(String) as unknown, models: expect.any(Array) as unknown, reportsCost: true, pluginId: "testkit" }]);
    budgetSchema.parse((await call("GET", "/api/budget")).json());
  });
});

async function tenant(w: World, spaceId: string) {
  const ref = await w.spaceRef(spaceId);
  return { spaceId: ref.id, schemaName: ref.schemaName };
}
