// The plugin as the kernel hosts it: the settings become the profile's options (the backend
// polvo's isolation unless chosen), the binary's path, billing before the first run, and what
// health says.
import { describe, expect, it } from "vitest";

import { FAKE_ACP_PATH } from "@polvo/acp/testing";
import { createTestHost, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import {
  CRABAGENT_API_KEY_SLOT,
  CRABAGENT_PLUGIN_ID,
  DOCKER_BACKEND_NOTE,
  LIBKRUN_BACKEND_NOTE,
  POLVO_BACKEND_NOTE,
  crabagentBins,
  CRABAGENT_FACTS,
  crabagentPlugin,
  createCrabagentPlugin,
  hostSettings,
  MAX_TURNS_DEFAULT,
  MAX_TURNS_KEY,
  profileOptions,
} from "../src/plugin.js";
import { CRABAGENT_MAX_TURNS_MAX } from "../src/profile.js";
import { CRABAGENT_DEFAULT_COMPACT_AT, CRABAGENT_PROVIDER_MODELS } from "../src/models.js";
import { NO_BACKEND, NO_RUN_USER, UNROUTABLE_PROVIDER, capabilitiesOf } from "../src/profile.js";
import { API_KEY } from "./support.js";

const hosted = (config: Record<string, unknown> = {}, secrets: Record<string, string> = {}, env: Record<string, string> = {}) =>
  createTestHost({
    plugins: [createCrabagentPlugin()],
    config: { [CRABAGENT_PLUGIN_ID]: config },
    secrets: { [CRABAGENT_PLUGIN_ID]: secrets },
    env,
  });

describe("settings", () => {
  it("defaults: OpenRouter, the ts-dev template, and polvo's isolation", () => {
    expect(profileOptions({})).toEqual({
      provider: "openrouter",
      baseUrl: null,
      backend: "polvo",
      template: "ts-dev",
      models: CRABAGENT_PROVIDER_MODELS.openrouter.map((m) => ({ ...m, compactAtPct: CRABAGENT_DEFAULT_COMPACT_AT })),
      sandcrabHome: null,
      crabd: null,
      templatesDir: null,
      contextWindow: null,
      compactAt: null,
      maxTurns: MAX_TURNS_DEFAULT,
    });
  });

  it("the plugin's compaction target is a whole percent from 1 to 100, or not used; it is every model's default", () => {
    expect(profileOptions({ compactAt: 55 }).compactAt).toBe(55);
    expect(profileOptions({ compactAt: " 100 " }).compactAt).toBe(100);
    for (const compactAt of [0, 101, 40.5, "", "half"]) expect(profileOptions({ compactAt }).compactAt).toBeNull();
    expect(profileOptions({ compactAt: 55 }).models.map((m) => m.compactAtPct)).toEqual([55, 55]);
  });

  it("the model context lines give a model its window and target, for the chosen provider's models", () => {
    const o = profileOptions({ provider: "subq", modelContext: "subq-savant-latest = 2000000 / 35%", compactAt: 60 });
    expect(o.models.map((m) => [m.id, m.contextWindowTokens, m.compactAtPct])).toEqual([
      ["subq-savant-1.4", 4_000_000, 60],
      ["subq-savant-latest", 2_000_000, 35],
    ]);
  });

  it("the most model requests per turn: a whole number from 1 to the agent's own limit, or the default", () => {
    expect(profileOptions({ maxTurns: 250 }).maxTurns).toBe(250);
    expect(profileOptions({ maxTurns: " 250 " }).maxTurns).toBe(250);
    for (const maxTurns of [0, -1, 1.5, CRABAGENT_MAX_TURNS_MAX + 1, "many", ""])
      expect(profileOptions({ maxTurns }).maxTurns).toBe(MAX_TURNS_DEFAULT);
  });

  it("a context window is a whole number of tokens, or not used", () => {
    expect(profileOptions({ contextWindow: " 400000 " }).contextWindow).toBe(400_000);
    expect(profileOptions({ contextWindow: 200_000 }).contextWindow).toBe(200_000);
    for (const contextWindow of ["400k", "12", "-1", 1.5, ""]) expect(profileOptions({ contextWindow }).contextWindow).toBeNull();
  });

  it("the backend is polvo's isolation when unset, one of the three when chosen, and nothing else", () => {
    expect(profileOptions({ backend: "docker" }).backend).toBe("docker");
    expect(profileOptions({ backend: "libkrun" }).backend).toBe("libkrun");
    expect(profileOptions({ backend: "polvo" }).backend).toBe("polvo");
    for (const backend of [undefined, null, "", "  "]) expect(profileOptions({ backend }).backend).toBe("polvo");
    // A value the owner did not get from the form is never read as another backend.
    for (const backend of ["firecracker", "Docker", 1]) expect(profileOptions({ backend }).backend).toBeNull();
  });

  it("the models are the owner's list, in order, each once", () => {
    const { models } = profileOptions({ provider: "openrouter", models: "x/one, anthropic/claude-haiku-5.5\nx/one, not a model" });
    expect(models.map((m) => m.id)).toEqual(["x/one", "anthropic/claude-haiku-5.5"]);
    expect(models[1]!.name).toBe("Claude Haiku 5.5 (OpenRouter)");
  });

  it("the owner's model prices reach the models, priced ones and typed ones (#359)", () => {
    const { models } = profileOptions({
      provider: "openai-compatible",
      baseUrl: "https://llm.example/v1",
      models: "local-a, local-b",
      modelPrices: "local-a = 0.5 / 2 / 0.05",
    });
    expect(models[0]!.price).toEqual({
      inputMicrousdPerMTok: 500_000,
      outputMicrousdPerMTok: 2_000_000,
      cacheReadMicrousdPerMTok: 50_000,
      pricedAt: "plugin setting",
    });
    // local-b has no price: the high stand-in, never local-a's cheaper one.
    expect(models[1]!.price).toEqual({
      inputMicrousdPerMTok: 15_000_000,
      outputMicrousdPerMTok: 75_000_000,
      pricedAt: "no price known",
    });
  });

  it("a base URL must be a URL, and Anthropic never takes one", () => {
    expect(profileOptions({ provider: "openai-compatible", baseUrl: " https://llm.example/v1 " }).baseUrl).toBe("https://llm.example/v1");
    expect(profileOptions({ provider: "openai-compatible", baseUrl: "llm.example" }).baseUrl).toBeNull();
    expect(profileOptions({ provider: "anthropic", baseUrl: "https://llm.example/v1" }).baseUrl).toBeNull();
    expect(profileOptions({ provider: "subq", baseUrl: "https://llm.example/v1" }).baseUrl).toBeNull();
  });

  it("paths must be absolute, and a template a template's name", () => {
    expect(profileOptions({ sandcrabHome: "/var/lib/sandcrab", crabdPath: "/opt/crabd", templatesDir: "/opt/sandcrab/templates", template: "base" })).toMatchObject({
      sandcrabHome: "/var/lib/sandcrab",
      crabd: "/opt/crabd",
      templatesDir: "/opt/sandcrab/templates",
      template: "base",
    });
    expect(profileOptions({ sandcrabHome: "state", crabdPath: "./crabd", templatesDir: "templates", template: "--network=open" })).toMatchObject({
      sandcrabHome: null,
      crabd: null,
      templatesDir: null,
      template: "ts-dev",
    });
  });

  it("the binary: the setting, else POLVO_CRABAGENT_BIN, else `crab`, a name the base refuses", () => {
    const host = hostSettings({ POLVO_CRABAGENT_BIN: "/opt/polvo-harness/crabagent/current/crab" });
    expect(crabagentBins({ binaryPath: "/x/crab" }, host)).toEqual({ crabagent: "/x/crab" });
    expect(crabagentBins({}, host)).toEqual({ crabagent: "/opt/polvo-harness/crabagent/current/crab" });
    expect(crabagentBins({}, hostSettings({}))).toEqual({ crabagent: "crab" });
  });
});

describe("the manifest", () => {
  it("is off until switched on, and names the fixed providers' hosts", () => {
    const { manifest } = crabagentPlugin;
    expect(manifest.defaultEnabled).toBe(false);
    expect(manifest.uses?.hosts).toEqual(["api.anthropic.com", "opencode.ai", "openrouter.ai", "api.openai.com", "api.subq.ai"]);
    expect(manifest.uses?.secrets).toEqual([
      CRABAGENT_API_KEY_SLOT, "apiKey_opencode_go", "apiKey_opencode", "apiKey_subq", "apiKey_openrouter",
      "apiKey_openai_compatible", "apiKey_openai", "apiKey_anthropic",
    ]);
  });

  it("offers OpenCode Go beside the OpenCode Console, each with its own key, models and base URL (#766)", () => {
    const fields = crabagentPlugin.manifest.settings!.fields;
    const provider = fields.find((f) => f.key === "provider") as { options: { value: string; label: string }[] };
    expect(provider.options.find((o) => o.value === "opencode-go")?.label).toBe("OpenCode Go (not verified)");
    expect(provider.options.find((o) => o.value === "opencode")?.label).toBe("OpenCode Console (not verified)");
    expect(fields.find((f) => f.key === "apiKey_opencode_go")).toMatchObject({ kind: "secret", label: "API key (OpenCode Go)" });
    expect(fields.find((f) => f.key === "models_opencode_go")).toMatchObject({ default: "kimi-k3.1-pro" });
    expect(fields.find((f) => f.key === "baseUrl_opencode_go")).toBeDefined();
    expect(profileOptions({ provider: "opencode-go" })).toMatchObject({ provider: "opencode-go", baseUrl: null });
  });

  it("the backend sits under Advanced, polvo's isolation by default; libkrun and docker are for a computer one person owns", () => {
    const backend = crabagentPlugin.manifest.settings!.fields.find((f) => f.key === "backend")!;
    expect(backend).toMatchObject({ kind: "select", default: "polvo", advanced: true });
    const options = (backend as { options: { value: string; label: string }[] }).options;
    expect(options.map((o) => o.value)).toEqual(["polvo", "libkrun", "docker"]);
    expect(options[0]!.label).toBe("Polvo's isolation (recommended)");
    for (const o of options.slice(1)) expect(o.label).toMatch(/POLVO_ISOLATION=none/);
  });

  it("the most model requests per turn is an Advanced number, 1000 by default, and its help names polvo's limits", () => {
    const field = crabagentPlugin.manifest.settings!.fields.find((f) => f.key === MAX_TURNS_KEY)!;
    expect(field).toMatchObject({ kind: "number", label: "Most model requests per turn", default: 1000, advanced: true });
    expect(field.help).toMatch(/SANDCRAB_AGENT_MAX_TURNS/);
    expect(field.help).toMatch(/Polvo's run limits still apply on top/);
    expect(field.help).toMatch(/320 turns or 2 hours/);
    expect(field.help).toMatch(/burn a lot of tokens in one turn/);
  });

  it("says crabagent's boundary is polvo's isolation, strongest under the Sandcrab one", () => {
    const { manifest } = crabagentPlugin;
    const text = [manifest.summary, manifest.description, ...CRABAGENT_FACTS.abilities, ...CRABAGENT_FACTS.needs].join(" ");
    expect(text).toMatch(/polvo's own isolation/);
    expect(text).toMatch(/strongest with Sandcrab isolation/);
    expect(text).not.toMatch(/A Sandcrab backend chosen below/);
  });

  it("says the pinned crabagent installs from its page; a path or POLVO_CRABAGENT_BIN still overrides it", () => {
    const { manifest } = crabagentPlugin;
    expect(CRABAGENT_FACTS.needs[0]).toBe(
      "crab 0.5.0, Sandcrab's agent, installed from this page (or its path below, or POLVO_CRABAGENT_BIN).",
    );
    expect(manifest.settings!.fields.find((f) => f.key === "binaryPath")!.help).toBe(
      "Absolute path of `crab`. Empty: POLVO_CRABAGENT_BIN, else the one installed from this page.",
    );
  });

  it("says while off what it says while on: the default provider (OpenRouter) reports its cost", () => {
    expect(capabilitiesOf("openrouter").cost).not.toBe("none");
    expect(CRABAGENT_FACTS.contributes!().harnesses[0]).toMatchObject({ id: "crabagent", reportsCost: true });
  });

  it("says where the key is: the model proxy for the presets, the process only off it", () => {
    const { manifest } = crabagentPlugin;
    const help = (key: string) => manifest.settings!.fields.find((f) => f.key === key)!.help!;
    expect(manifest.description).not.toMatch(/run user and holds the model key/);
    expect(manifest.description).toMatch(/holds the model key there only for an OpenAI-compatible server or a provider on a base URL of its own/);
    expect(manifest.description).toMatch(/per-run token from polvo's model proxy/);
    expect(help("provider")).toMatch(/OpenRouter, OpenAI, both OpenCode options, SubQ and Anthropic go through polvo's model proxy/);
    expect(help("baseUrl")).toMatch(/takes it off polvo's model proxy, and the key then sits in crabagent's process/);
  });

  it("says a key is always pay per use, and where the cost is billed, priced or estimated", () => {
    const help = (key: string) => crabagentPlugin.manifest.settings!.fields.find((f) => f.key === key)?.help ?? "";
    expect(help("billing")).toMatch(/An API key is always pay per use/);
    expect(help("billing")).toMatch(/Subscription changes nothing/);
    expect(help("billing")).toMatch(/With OpenRouter the cost is what OpenRouter says it billed/);
    expect(help("billing")).toMatch(/with Anthropic crabagent prices it itself/);
    expect(help("billing")).toMatch(/polvo estimates it/);
    expect(help("billing")).not.toMatch(/runs count \$0/);
    expect(help(CRABAGENT_API_KEY_SLOT)).toMatch(/always billed per use/);
  });
});

describe("the registered harness", () => {
  it("uses only the selected provider's models, prices and API key", async () => {
    const settings = {
      apiKeyProvider: "openrouter",
      models_openrouter: "vendor/new",
      modelPrices_openrouter: "vendor/new = 0.125 / 2",
      models_subq: "subq-custom",
    };
    const host = await hosted({ ...settings, provider: "openrouter" }, { apiKey: API_KEY });
    try {
      const offered = async () => host.registry.harness("crabagent")!.models();
      expect(await offered()).toMatchObject([{
        id: "vendor/new",
        price: { inputMicrousdPerMTok: 125_000, outputMicrousdPerMTok: 2_000_000 },
      }]);
      await host.kernel.reconfigure(host.space.id, CRABAGENT_PLUGIN_ID, { ...settings, provider: "subq" });
      expect(await offered()).toMatchObject([{ id: "subq-custom" }]);
      expect(await host.registry.harness("crabagent")!.withUpstreamAuth!(() => true)).toBeNull();
    } finally {
      await host.dispose();
    }
  });

  it("a settings change rebuilds it: reservedEnv follows the new provider and backend (#394)", async () => {
    const host = await hosted({ provider: "openrouter" }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    try {
      expect(host.registry.harness(CRABAGENT_PLUGIN_ID)!.reservedEnv).toEqual(["OPENROUTER_API_KEY"]);
      await host.kernel.reconfigure(host.space.id, CRABAGENT_PLUGIN_ID, { provider: "openai" });
      expect(host.registry.harness(CRABAGENT_PLUGIN_ID)!.reservedEnv).toEqual(["OPENAI_API_KEY"]);
      await host.kernel.reconfigure(host.space.id, CRABAGENT_PLUGIN_ID, { provider: "openai", backend: "libkrun" });
      expect(host.registry.harness(CRABAGENT_PLUGIN_ID)!.reservedEnv).toEqual(
        expect.arrayContaining(["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL"]),
      );
    } finally {
      await host.dispose();
    }
  });

  it("a stored key is metered from enable, and never part of what billing says", async () => {
    const host = await hosted({ backend: "libkrun" }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    try {
      const h = host.registry.harness(CRABAGENT_PLUGIN_ID)!;
      expect(h.billing?.mode).toBe("metered");
      expect(JSON.stringify(h.billing)).not.toContain(API_KEY);
    } finally {
      await host.dispose();
    }
  });

  it("a key bills per use even with Subscription chosen, as the help says", async () => {
    const host = await hosted({ backend: "libkrun", billing: "subscription" }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    try {
      expect(host.registry.harness(CRABAGENT_PLUGIN_ID)!.billing?.mode).toBe("metered");
    } finally {
      await host.dispose();
    }
  });

  it("a saved per-turn limit reaches the harness as SANDCRAB_AGENT_MAX_TURNS; empty, the default applies", async () => {
    const envOf = async (config: Record<string, unknown>) => {
      // A backend of crabagent's own, so the run is not refused for having no run user here.
      const host = await hosted({ binaryPath: FAKE_ACP_PATH, backend: "libkrun", ...config }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
      // A proxied run: no key is lent into the env (the proxy's token is), so the prepared env
      // can be read here without tripping the secret store's leak guard.
      const req = tempRunRequest({ modelProxy: { url: "http://127.0.0.1:4423", token: `polvo-run-${"p".repeat(64)}` } });
      try {
        const prepared = await host.registry.harness(CRABAGENT_PLUGIN_ID)!.prepare(req);
        // Only these two leave the loan: the env holds the lent key, and the guard refuses that.
        return { maxTurns: prepared.env.SANDCRAB_AGENT_MAX_TURNS, legacy: prepared.env.CRABAGENT_MAX_TURNS };
      } finally {
        removeRunDirs(req);
        await host.dispose();
      }
    };
    // Saved: the owner's number, under the modern name only.
    expect(await envOf({ maxTurns: 250 })).toEqual({ maxTurns: "250", legacy: undefined });
    // Empty: the field's default (1000) is what the plugin passes.
    expect(await envOf({})).toEqual({ maxTurns: String(MAX_TURNS_DEFAULT), legacy: undefined });
  });

  it("follows the provider: its model hosts, its models, and work without asking only off the model proxy", async () => {
    const open = await hosted({ provider: "openai-compatible", baseUrl: "https://llm.example/v1", models: "local-a" }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    const anthropic = await hosted({ provider: "anthropic" });
    const openrouter = await hosted({ provider: "openrouter" }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    try {
      const a = open.registry.harness(CRABAGENT_PLUGIN_ID)!;
      expect(a.modelHosts).toEqual(["llm.example"]);
      expect((await a.models()).map((m) => m.id)).toEqual(["local-a"]);
      expect(a.ownLoginAutonomy).toBe(true);
      const b = anthropic.registry.harness(CRABAGENT_PLUGIN_ID)!;
      expect(b.modelHosts).toEqual(["api.anthropic.com"]);
      expect(b).not.toHaveProperty("ownLoginAutonomy");
      expect(b.capabilities.cost).toBe("exact");
      // A routed preset: the engine grants the proxy, so its "Work without asking" is Claude's rule.
      const c = openrouter.registry.harness(CRABAGENT_PLUGIN_ID)!;
      expect(c).not.toHaveProperty("ownLoginAutonomy");
      expect(await c.withUpstreamAuth!((u) => u.baseUrl)).toBe("https://openrouter.ai/api");
      expect("withUpstreamAuth" in a).toBe(false);
    } finally {
      await openrouter.dispose();
      await open.dispose();
      await anthropic.dispose();
    }
  });
});

describe("health", () => {
  // The scripted agent has no script in a health check's env, so it leaves at once: what is
  // checked is that health runs the probe and adds the backend's note (test/host-sandbox.test.ts
  // probes the same profile with a script).
  it("probes with the default settings: polvo's isolation, no backend to choose", async () => {
    const host = await hosted({ binaryPath: FAKE_ACP_PATH }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    try {
      const health = await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID);
      expect(health.message).not.toContain(NO_BACKEND);
      expect(health.message.endsWith(` ${POLVO_BACKEND_NOTE}`)).toBe(true);
      expect(health.message).not.toContain(API_KEY);
    } finally {
      await host.dispose();
    }
  });

  it("with no run user (POLVO_ISOLATION=none), polvo's isolation is unavailable and says what to choose", async () => {
    const host = await hosted({ binaryPath: FAKE_ACP_PATH }, { [CRABAGENT_API_KEY_SLOT]: API_KEY }, { POLVO_ISOLATION: "none" });
    try {
      expect(await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID)).toEqual({ status: "unavailable", message: NO_RUN_USER });
    } finally {
      await host.dispose();
    }
  });

  it("with polvo's isolation, a provider the model proxy cannot reach is unavailable before the probe", async () => {
    const open = await hosted(
      { binaryPath: FAKE_ACP_PATH, provider: "openai-compatible", baseUrl: "https://llm.example/v1" },
      { [CRABAGENT_API_KEY_SLOT]: API_KEY },
    );
    const preset = await hosted(
      { binaryPath: FAKE_ACP_PATH, provider: "openrouter", baseUrl: "https://other.example/api/v1" },
      { [CRABAGENT_API_KEY_SLOT]: API_KEY },
    );
    try {
      expect(await open.kernel.health(open.space.id, CRABAGENT_PLUGIN_ID)).toEqual({ status: "unavailable", message: UNROUTABLE_PROVIDER });
      expect(await preset.kernel.health(preset.space.id, CRABAGENT_PLUGIN_ID)).toEqual({ status: "unavailable", message: UNROUTABLE_PROVIDER });
    } finally {
      await preset.dispose();
      await open.dispose();
    }
  });

  it("in crabagent's own sandbox, an unroutable provider still goes to the probe", async () => {
    const host = await hosted(
      { binaryPath: FAKE_ACP_PATH, backend: "docker", provider: "openai-compatible", baseUrl: "https://llm.example/v1" },
      { [CRABAGENT_API_KEY_SLOT]: API_KEY },
    );
    try {
      const health = await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID);
      expect(health.message).not.toContain(UNROUTABLE_PROVIDER);
      expect(health.message.endsWith(` ${DOCKER_BACKEND_NOTE}`)).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("says what the Docker backend asks of the host", async () => {
    const host = await hosted({ binaryPath: FAKE_ACP_PATH, backend: "docker" });
    try {
      const health = await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID);
      expect(health.status).toBe("unavailable");
      expect(health.message.endsWith(` ${DOCKER_BACKEND_NOTE}`)).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("says which model prices it could not use (#359)", async () => {
    const host = await hosted(
      { binaryPath: FAKE_ACP_PATH, backend: "docker", provider: "openai", models: "gpt-6-luna", modelPrices: "gpt-6-luna = 0.1\nother = 1 / 2" },
      { [CRABAGENT_API_KEY_SLOT]: API_KEY },
    );
    try {
      const health = await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID);
      expect(health.message).toContain(` ${DOCKER_BACKEND_NOTE} `);
      expect(health.message).toContain('Model prices: "gpt-6-luna = 0.1" is not "model = input / output" in USD per million tokens.');
      expect(health.message).toContain('Model prices: "other" is not one of the models, so its price is not used.');
    } finally {
      await host.dispose();
    }
  });

  it("says which model context lines it could not use (#644)", async () => {
    const host = await hosted(
      { binaryPath: FAKE_ACP_PATH, backend: "docker", provider: "subq", modelContext: "subq-savant-1.4 = 0%\nother = 40%" },
      { [CRABAGENT_API_KEY_SLOT]: API_KEY },
    );
    try {
      const health = await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID);
      expect(health.message).toContain('Model context: "subq-savant-1.4 = 0%" is not "model = window / target%"');
      expect(health.message).toContain('Model context: "other" is not one of the models, so its line is not used.');
    } finally {
      await host.dispose();
    }
  });

  it("a missing binary is unavailable", async () => {
    const host = await hosted({ backend: "libkrun" }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    try {
      const health = await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID);
      expect(health.status).toBe("unavailable");
      expect(health.message).toContain(LIBKRUN_BACKEND_NOTE);
      expect(health.message).not.toContain(API_KEY);
    } finally {
      await host.dispose();
    }
  });
});
