// The plugin as the kernel hosts it: the settings become the profile's options (the backend never
// defaulted), the binary's path, billing before the first run, and what health says.
import { describe, expect, it } from "vitest";

import { FAKE_ACP_PATH } from "@polvo/acp/testing";
import { createTestHost } from "@polvo/kernel/testing";

import {
  CRABAGENT_API_KEY_SLOT,
  CRABAGENT_PLUGIN_ID,
  DOCKER_BACKEND_NOTE,
  LIBKRUN_BACKEND_NOTE,
  crabagentBins,
  crabagentPlugin,
  createCrabagentPlugin,
  hostSettings,
  profileOptions,
} from "../src/plugin.js";
import { NO_BACKEND } from "../src/profile.js";
import { API_KEY } from "./support.js";

const hosted = (config: Record<string, unknown> = {}, secrets: Record<string, string> = {}, env: Record<string, string> = {}) =>
  createTestHost({
    plugins: [createCrabagentPlugin()],
    config: { [CRABAGENT_PLUGIN_ID]: config },
    secrets: { [CRABAGENT_PLUGIN_ID]: secrets },
    env,
  });

describe("settings", () => {
  it("defaults: OpenRouter, the ts-dev template, and no backend", () => {
    expect(profileOptions({})).toEqual({
      provider: "openrouter",
      baseUrl: null,
      backend: null,
      template: "ts-dev",
      models: [
        { id: "openai/gpt-5.4-nano", name: "GPT-5.4 nano (OpenRouter)", tier: "fast" },
        { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5 (OpenRouter)", tier: "fast" },
      ],
      sandcrabHome: null,
      crabd: null,
      templatesDir: null,
      contextWindow: null,
    });
  });

  it("a context window is a whole number of tokens, or not used", () => {
    expect(profileOptions({ contextWindow: " 400000 " }).contextWindow).toBe(400_000);
    expect(profileOptions({ contextWindow: 200_000 }).contextWindow).toBe(200_000);
    for (const contextWindow of ["400k", "12", "-1", 1.5, ""]) expect(profileOptions({ contextWindow }).contextWindow).toBeNull();
  });

  it("the backend is one of the two or nothing: never a fallback", () => {
    expect(profileOptions({ backend: "docker" }).backend).toBe("docker");
    expect(profileOptions({ backend: "libkrun" }).backend).toBe("libkrun");
    for (const backend of ["firecracker", "", "Docker", 1, null]) expect(profileOptions({ backend }).backend).toBeNull();
  });

  it("the models are the owner's list, in order, each once", () => {
    const { models } = profileOptions({ provider: "openrouter", models: "x/one, anthropic/claude-haiku-5.5\nx/one, not a model" });
    expect(models.map((m) => m.id)).toEqual(["x/one", "anthropic/claude-haiku-5.5"]);
    expect(models[1]!.name).toBe("Claude Haiku 5.5 (OpenRouter)");
  });

  it("a base URL must be a URL, and Anthropic never takes one", () => {
    expect(profileOptions({ provider: "openai-compatible", baseUrl: " https://llm.example/v1 " }).baseUrl).toBe("https://llm.example/v1");
    expect(profileOptions({ provider: "openai-compatible", baseUrl: "llm.example" }).baseUrl).toBeNull();
    expect(profileOptions({ provider: "anthropic", baseUrl: "https://llm.example/v1" }).baseUrl).toBeNull();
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

  it("the binary: the setting, else POLVO_CRABAGENT_BIN, else a name the base refuses", () => {
    const host = hostSettings({ POLVO_CRABAGENT_BIN: "/opt/polvo-harness/crabagent/current/crabagent" });
    expect(crabagentBins({ binaryPath: "/x/crabagent" }, host)).toEqual({ crabagent: "/x/crabagent" });
    expect(crabagentBins({}, host)).toEqual({ crabagent: "/opt/polvo-harness/crabagent/current/crabagent" });
    expect(crabagentBins({}, hostSettings({}))).toEqual({ crabagent: "crabagent" });
  });
});

describe("the manifest", () => {
  it("is off until switched on, and names the fixed providers' hosts", () => {
    const { manifest } = crabagentPlugin;
    expect(manifest.defaultEnabled).toBe(false);
    expect(manifest.uses?.hosts).toEqual(["api.anthropic.com", "opencode.ai", "openrouter.ai", "api.openai.com"]);
    expect(manifest.uses?.secrets).toEqual([CRABAGENT_API_KEY_SLOT]);
    // The backend's field offers no default: the form shows "Not set" until the owner chooses.
    const backend = manifest.settings!.fields.find((f) => f.key === "backend")!;
    expect(backend).not.toHaveProperty("default");
  });

  it("says where the key is: the model proxy for the presets, the process only off it", () => {
    const { manifest } = crabagentPlugin;
    const help = (key: string) => manifest.settings!.fields.find((f) => f.key === key)!.help!;
    expect(manifest.description).not.toMatch(/run user and holds the model key/);
    expect(manifest.description).toMatch(/holds the model key only for an OpenAI-compatible server or a provider on a base URL of its own/);
    expect(manifest.description).toMatch(/per-run token from polvo's model proxy/);
    expect(help("provider")).toMatch(/OpenRouter, OpenAI, OpenCode and Anthropic go through polvo's model proxy/);
    expect(help("baseUrl")).toMatch(/takes it off polvo's model proxy, and the key then sits in crabagent's process/);
  });

  it("says a key is always pay per use, and the cost is exact only for Anthropic", () => {
    const help = (key: string) => crabagentPlugin.manifest.settings!.fields.find((f) => f.key === key)?.help ?? "";
    expect(help("billing")).toMatch(/An API key is always pay per use/);
    expect(help("billing")).toMatch(/Subscription changes nothing/);
    expect(help("billing")).toMatch(/exact only with Anthropic/);
    expect(help("billing")).toMatch(/polvo estimates it/);
    expect(help("billing")).not.toMatch(/runs count \$0/);
    expect(help(CRABAGENT_API_KEY_SLOT)).toMatch(/always billed per use/);
  });
});

describe("the registered harness", () => {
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
  it("without a backend it says to choose one, and starts nothing", async () => {
    const host = await hosted({ binaryPath: FAKE_ACP_PATH }, { [CRABAGENT_API_KEY_SLOT]: API_KEY });
    try {
      expect(await host.kernel.health(host.space.id, CRABAGENT_PLUGIN_ID)).toEqual({ status: "unavailable", message: NO_BACKEND });
    } finally {
      await host.dispose();
    }
  });

  // The scripted agent has no script in a health check's env, so it leaves at once: what is
  // checked is that health answers and adds what the backend asks of the host.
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
