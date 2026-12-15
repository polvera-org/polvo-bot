// The plugins contract, live: the real Claude, Cursor, Slack and Research plugins (Claude and
// Cursor on stand-in binaries, a PATH with no real CLI, no Slack token so nothing leaves the
// machine), driven by the web app's own client (`apps/web/src/api/plugins.ts`), every answer
// parsed with the shared schemas.
import { agentEditorOptions, harnessDtoSchema, marketEntrySchema, pluginActionResultSchema, pluginDtoSchema } from "@polvo/shared";
import type { PluginDto, PluginPatchInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, until } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface PluginsClient {
  listPlugins(): Promise<unknown[]>;
  updatePlugin(id: string, body: PluginPatchInput): Promise<unknown>;
  checkPluginHealth(id: string): Promise<unknown>;
  runPluginAction(id: string, action: string): Promise<unknown>;
  listHarnesses(): Promise<unknown[]>;
  pluginIssues(err: unknown): Record<string, string>;
  canPretendPluginStates(): boolean;
}

const plugin = (v: unknown) => pluginDtoSchema.parse(v) as PluginDto;

describe.skipIf(!reachable)("plugins contract (web client against the composed server, real plugins)", () => {
  let m: Manage;
  let web: PluginsClient;
  const byId = async (id: string) => z.array(pluginDtoSchema).parse(await web.listPlugins()).find((p) => p.id === id)! as PluginDto;

  beforeAll(async () => {
    m = await startManage({ mode: "real" });
    web = await m.web<PluginsClient>("api/plugins.ts");
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("listPlugins: the seven real manifests; Claude Code on and ready, signed in", async () => {
    const list = z.array(pluginDtoSchema).parse(await web.listPlugins());
    expect(list.map((p) => p.id).sort()).toEqual(["antigravity", "claude", "codex", "crabagent", "cursor", "elevenlabs", "github", "pi", "research", "slack"]);
    // Codex, Antigravity, crabagent and pi ship switched off.
    for (const id of ["codex", "antigravity", "crabagent", "pi"]) expect(list.find((p) => p.id === id)!.state.enabled).toBe(false);
    const claude = list.find((p) => p.id === "claude")!;
    expect(claude.state.enabled).toBe(true);
    expect(claude.status.health).toMatchObject({ status: "ok" });
    expect(claude.status.health!.message).toMatch(/signed in/);
    expect(claude.status.health!.checks.map((c) => c.state)).toEqual(["ok", "ok"]);
    expect(claude.contributes.harnesses[0]!.models.length).toBeGreaterThan(0);
    expect(web.canPretendPluginStates()).toBe(false);
  });

  it("a switched-off plugin still says what switching it on gives", async () => {
    const cursor = await byId("cursor");
    expect(cursor.state.enabled).toBe(false);
    expect(cursor.status.health).toBeNull();
    expect(cursor.abilities.length).toBeGreaterThan(0);
    expect(cursor.needs.join(" ")).toMatch(/cursor-agent login/);
    expect(cursor.contributes.harnesses[0]!.models.length).toBeGreaterThan(0);

    const research = await byId("research");
    expect(research.state.enabled).toBe(false);
    expect(research.contributes.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["research_stories", "research_read"]));
    expect(research.contributes.automationNodes.length).toBeGreaterThan(0);
    expect(research.contributes.bundles).toEqual(expect.arrayContaining(["research/digest", "research/editor"]));
    expect(research.settings.fields.filter((f) => f.kind === "secret").map((f) => f.key).sort()).toEqual(["deepapiKey", "openrouterKey"]);

    const slack = await byId("slack");
    expect(slack.contributes.channels).toEqual([{ id: "slack", name: "Slack" }]);
    expect(slack.contributes.tools.map((t) => t.name)).toEqual(["slack_post"]);
    expect(slack.setupGuide?.steps.length).toBeGreaterThan(2);
    expect(slack.setupGuide?.steps[0]!.copy).toContain("socket_mode_enabled");
    expect(slack.setupGuide?.manifest).toMatchObject({ settings: { socket_mode_enabled: true } });
    expect(slack.settings.actions.map((a) => a.label)).toEqual(["Test connection", "Send me a test message"]);
  });

  it("updatePlugin: Cursor on is installed but not signed in, with the command to run", async () => {
    const cursor = plugin(await web.updatePlugin("cursor", { enabled: true }));
    expect(cursor.state.enabled).toBe(true);
    const h = cursor.status.health!;
    expect(h.status).toBe("unavailable");
    expect(h.message).toBe("Cursor is not signed in.");
    expect(h.fix).toMatch(/^Run `cursor-agent login` in a terminal/);
    expect(h.checks).toEqual([
      { id: "installed", label: "Installed on this machine", state: "ok", note: expect.stringMatching(/^Version 2025\.09\.12/) },
      { id: "signed-in", label: "Signed in", state: "problem" },
    ]);
    const harnesses = z.array(harnessDtoSchema).parse(await web.listHarnesses());
    expect(harnesses.map((x) => x.id).sort()).toEqual(["claude", "cursor"]);
    // Back off, as it ships.
    expect(plugin(await web.updatePlugin("cursor", { enabled: false })).state.enabled).toBe(false);
    expect(z.array(harnessDtoSchema).parse(await web.listHarnesses()).map((x) => x.id)).toEqual(["claude"]);
  });

  it("checkPluginHealth: a fresh check with its time", async () => {
    const before = Date.now();
    const claude = plugin(await web.checkPluginHealth("claude"));
    expect(Date.parse(claude.status.health!.checkedAt)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("runPluginAction: Claude Code's Try it answers; Slack without keys says what to add", async () => {
    const tried = pluginActionResultSchema.parse(await web.runPluginAction("claude", "testPrompt"));
    expect(tried.ok).toBe(true);
    expect(tried.tookMs).toBeGreaterThanOrEqual(0);
    await web.updatePlugin("slack", { enabled: true });
    const slack = pluginActionResultSchema.parse(await web.runPluginAction("slack", "testMessage"));
    expect(slack.ok).toBe(false);
    expect(slack.message).toMatch(/^Add /);
    expect((await refusal(web.runPluginAction("claude", "no-such-button"))).status).toBe(404);
    await web.updatePlugin("slack", { enabled: false });
  });

  it("settings: field-level issues, then secrets write-only", async () => {
    const err = await refusal(web.updatePlugin("research", { config: { thoroughness: "extreme" } }));
    expect(err.code).toBe("validation_error");
    expect(Object.keys(web.pluginIssues(err))).toEqual(["thoroughness"]);
    const bad = await refusal(web.updatePlugin("research", { secrets: { nope: "x" } }));
    expect(web.pluginIssues(bad)).toHaveProperty("nope");

    const secret = "sk-or-test-NEVER-ECHOED-123";
    const saved = await m.c.patch<unknown>("/api/plugins/research", { secrets: { openrouterKey: secret } });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(secret);
    expect(plugin(saved.json).state.secretsSet).toEqual(["openrouterKey"]);
    const list = await m.c.get("/api/plugins");
    expect(list.text).not.toContain(secret);
    expect(plugin(await web.updatePlugin("research", { secrets: { openrouterKey: "" } })).state.secretsSet).toEqual([]);
  });

  it("switching a plugin off and on again keeps its settings and saved keys", async () => {
    // What the card's switch sends: `{ enabled }` and nothing else.
    await web.updatePlugin("research", { enabled: true });
    const secret = "sk-or-test-KEPT-ACROSS-SWITCH-456";
    await m.c.patch<unknown>("/api/plugins/research", {
      config: { thoroughness: "deep" },
      secrets: { openrouterKey: secret },
    });
    const saved = await byId("research");
    expect(saved.state.config).toMatchObject({ thoroughness: "deep" });
    expect(saved.state.secretsSet).toEqual(["openrouterKey"]);

    expect(plugin(await web.updatePlugin("research", { enabled: false })).state.enabled).toBe(false);
    const off = await byId("research");
    // Off is the one thing that changed: the settings and the key are still there.
    expect(off.state.config).toMatchObject({ thoroughness: "deep" });
    expect(off.state.secretsSet).toEqual(["openrouterKey"]);

    expect(plugin(await web.updatePlugin("research", { enabled: true })).state.enabled).toBe(true);
    const back = await byId("research");
    expect(back.state.config).toMatchObject({ thoroughness: "deep" });
    expect(back.state.secretsSet).toEqual(["openrouterKey"]);
    // What the key was saved for is still the plugin's, never the value.
    expect(JSON.stringify(back)).not.toContain(secret);
    // Leave it as it shipped.
    await m.c.patch<unknown>("/api/plugins/research", { secrets: { openrouterKey: "" } });
    await web.updatePlugin("research", { enabled: false });
  });

  it("switching Research on brings its entries into the marketplace, with the routine installed switched off", async () => {
    const on = plugin(await web.updatePlugin("research", { enabled: true }));
    expect(on.contributes.tools.length).toBeGreaterThan(0);
    // The plugin's bundle installs after the switch answers: wait for it, then read the marketplace.
    const marketNow = async () =>
      z.array(marketEntrySchema).parse((await m.c.get<{ items: unknown[] }>("/api/market")).json.items);
    await until(
      async () => (await marketNow()).some((e) => e.id === "research/digest" && e.installed),
      "the routine to be installed",
    );
    const market = await marketNow();
    const digest = market.find((e) => e.id === "research/digest")!;
    expect(digest).toMatchObject({ pluginId: "research", kind: "automation", installed: true });
    expect(digest.needs[0]).toMatchObject({ pluginId: "research", enabled: true, bringsIt: true });
    expect(market.find((e) => e.id === "research/editor")).toMatchObject({ pluginId: "research", installed: true });
    // The routine depends on the plugin: the screen asks before switching it off.
    await until(async () => (await byId("research")).status.requiredBy.length > 0, "the routine to count as relying on it");
    // Moved from the e2e product suite: the routine is installed switched off, its editor agent
    // (Iris) came with it, and the routine's agent step points at that real agent.
    const autos = await m.c.get<{ items: { name: string; enabled: boolean; issues?: { code: string; message: string }[] }[] }>("/api/automations");
    const routine = autos.json.items.find((a) => /research|digest/i.test(a.name))!;
    expect(routine.enabled).toBe(false);
    expect((routine.issues ?? []).filter((i) => /agent/i.test(i.message) && i.code === "invalid_config")).toEqual([]);
    const agents = await m.c.get<{ items: { name: string }[] }>("/api/agents");
    expect(agents.json.items.map((a) => a.name)).toContain("Iris");
    // Off again: its entries leave the marketplace.
    await web.updatePlugin("research", { enabled: false });
    const after = z.array(marketEntrySchema).parse((await m.c.get<{ items: unknown[] }>("/api/market")).json.items);
    expect(after.some((e) => e.pluginId === "research")).toBe(false);
  });
  it("offers added IDs and prices through the harness picker and keeps crabagent keys with their providers", async () => {
    const id = "vendor/new-model";
    const modelPrices = id + " = 0.125 / 2";
    for (const pluginId of ["crabagent", "pi"]) {
      const config = pluginId === "crabagent"
        ? {
          provider: "openrouter",
          models_openrouter: id,
          modelPrices_openrouter: modelPrices,
          models_subq: "subq-savant-1.4",
        }
        : { provider: "openrouter", models: id, modelPrices };
      const enabled = plugin(await web.updatePlugin(pluginId, { enabled: true, config }));
      expect(enabled.state.config).toMatchObject(config);
      const picker = z.array(harnessDtoSchema).parse(await web.listHarnesses());
      expect(picker.find((h) => h.id === pluginId)?.models).toEqual(expect.arrayContaining([
        expect.objectContaining({ id }),
      ]));
      if (pluginId === "crabagent") {
        const legacy = plugin(await web.updatePlugin(pluginId, { secrets: { apiKey: "mock-openrouter-key" } }));
        expect(legacy.state.secretsSet).toContain("apiKey");
        const subq = plugin(await web.updatePlugin(pluginId, {
          config: { ...config, provider: "subq", apiKeyProvider: "openrouter" },
          secrets: { apiKey_subq: "mock-subq-key" },
        }));
        expect(subq.state.config.apiKeyProvider).toBe("openrouter");
        expect(subq.state.secretsSet).toEqual(expect.arrayContaining(["apiKey", "apiKey_subq"]));
        const next = z.array(harnessDtoSchema).parse(await web.listHarnesses());
        expect(next.find((h) => h.id === pluginId)?.models.map((model) => model.id)).toEqual(["subq-savant-1.4"]);
        // The editor sees SubQ Savant's true window and the model's compaction target (#644).
        await web.updatePlugin(pluginId, { config: { ...config, provider: "subq", apiKeyProvider: "openrouter", compactAt: 55 } });
        const options = agentEditorOptions.parse((await m.c.get<unknown>("/api/agent-editor/options")).json);
        expect(options.programs.find((p) => p.id === pluginId)?.models).toEqual([
          { id: "subq-savant-1.4", name: "SubQ Savant 1.4", contextWindowTokens: 4_000_000, compactAtPct: 55 },
        ]);
      }
      await web.updatePlugin(pluginId, { enabled: false });
    }
  });

});
