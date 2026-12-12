// The plugin as the kernel hosts it: its manifest, its settings, the harness it registers and its
// health, against the scripted fake CLI.
import { delimiter, dirname } from "node:path";
import { describe, expect, it } from "vitest";

import { RunPermissions } from "@polvo/kernel";
import { createTestHost } from "@polvo/kernel/testing";

import {
  PI_API_KEY_SLOT,
  PI_PLUGIN_ID,
  createPiPlugin,
  hostSettings,
  piBins,
  piPlugin,
  providerOf,
} from "../src/index.js";
import { API_KEY, FAKE_PI } from "./support.js";

async function hosted(
  o: { config?: Record<string, unknown>; secrets?: Record<string, string> } = {},
) {
  return createTestHost({
    plugins: [createPiPlugin()],
    config: { [PI_PLUGIN_ID]: { binaryPath: FAKE_PI, ...o.config } },
    secrets: { [PI_PLUGIN_ID]: o.secrets ?? {} },
  });
}

describe("pi plugin: manifest", () => {
  it("as the spec fixes it", () => {
    const m = piPlugin.manifest;
    expect(m).toMatchObject({
      id: "pi",
      apiVersion: 1,
      icon: "terminal-window",
      defaultEnabled: false,
      provides: ["harness", "ui"],
      uses: {
        services: [RunPermissions.id],
        secrets: [PI_API_KEY_SLOT],
        hosts: ["api.anthropic.com", "api.openai.com", "openrouter.ai"],
      },
    });
    const fields = m.settings!.fields;
    expect(fields.map((f) => f.key)).toEqual([
      "provider",
      "apiKey",
      "models",
      "modelPrices",
      "approvals",
      "binaryPath",
    ]);
    expect(fields[0]).toMatchObject({
      kind: "select",
      default: "anthropic",
      options: [
        { value: "anthropic", label: "Anthropic" },
        { value: "openai", label: "OpenAI" },
        { value: "openrouter", label: "OpenRouter" },
      ],
    });
    expect(fields[1]).toMatchObject({ kind: "secret", credentialType: "api_key" });
    expect(fields[4]).toMatchObject({ kind: "select", default: "ask" });
    expect(fields[5]).toMatchObject({ kind: "text", advanced: true });
  });
});

describe("pi plugin: settings", () => {
  it("the provider: the default when unset, null for one polvo does not know", () => {
    expect(providerOf({})).toBe("anthropic");
    expect(providerOf({ provider: "openrouter" })).toBe("openrouter");
    expect(providerOf({ provider: "gemini" })).toBeNull();
  });

  it("pi's entry: the setting, else the host's POLVO_PI_BIN; node from the build path first", () => {
    const host = hostSettings({
      POLVO_PI_BIN: "/opt/pi/cli.js",
      POLVO_BUILD_PATH: dirname(process.execPath),
      PATH: "/nowhere",
    });
    expect(piBins({}, host)).toEqual({
      bin: "/opt/pi/cli.js",
      node: process.execPath.replace(/\/[^/]+$/, "/node"),
    });
    expect(piBins({ binaryPath: "/mine/cli.js" }, host).bin).toBe("/mine/cli.js");
    expect(piBins({}, hostSettings({})).bin).toMatch(/not installed/);
    expect(
      piBins({}, hostSettings({ PATH: ["/nowhere", dirname(process.execPath)].join(delimiter) }))
        .node,
    ).toMatch(/node$/);
  });
});

describe("pi plugin: hosted", () => {
  it("registers the pi harness with the approvals the owner chose", async () => {
    const host = await hosted({ config: { approvals: "auto" } });
    try {
      const h = host.registry.harness("pi")!;
      expect(h).toMatchObject({ id: "pi", approvals: "auto", billing: { mode: "metered" } });
      expect(h.capabilities.hostPrompts).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("offers valid custom OpenRouter IDs and their prices in the harness picker", async () => {
    const host = await hosted({
      config: {
        provider: "openrouter",
        models: "vendor/new, bad id, vendor/new",
        modelPrices: "vendor/new = 0.125 / 2",
      },
    });
    try {
      const models = await host.registry.harness("pi")!.models();
      expect(models.filter(({ id }) => id === "vendor/new")).toMatchObject([
        {
          price: { inputMicrousdPerMTok: 125_000, outputMicrousdPerMTok: 2_000_000 },
        },
      ]);
      expect(models.map(({ id }) => id)).toContain("openai/gpt-6.2-sol");
      expect(models.map(({ id }) => id)).not.toContain("bad id");
    } finally {
      await host.dispose();
    }
  });

  it("the registered harness lends the stored key to the proxy, never returning it", async () => {
    const host = await hosted({ secrets: { [PI_API_KEY_SLOT]: API_KEY } });
    try {
      const h = host.registry.harness("pi")!;
      const r = await h.withUpstreamAuth!((u) => ({
        base: u.baseUrl,
        keyed: u.headers["x-api-key"] === API_KEY,
      }));
      expect(r).toEqual({ base: "https://api.anthropic.com", keyed: true });
    } finally {
      await host.dispose();
    }
  });

  it("no key: nothing to lend", async () => {
    const host = await hosted();
    try {
      expect(await host.registry.harness("pi")!.withUpstreamAuth!(() => 1)).toBeNull();
    } finally {
      await host.dispose();
    }
  });

  it("health: ok with the CLI and a key, unavailable without a key", async () => {
    const withKey = await hosted({ secrets: { [PI_API_KEY_SLOT]: API_KEY } });
    const noKey = await hosted();
    try {
      const ok = await withKey.kernel.health(withKey.space.id, PI_PLUGIN_ID);
      expect(ok).toMatchObject({ status: "ok", detail: { version: "1.8.0" } });
      expect(JSON.stringify(ok)).not.toContain(API_KEY);
      const down = await noKey.kernel.health(noKey.space.id, PI_PLUGIN_ID);
      expect(down.status).toBe("unavailable");
      expect(down.message).toMatch(/API key/);
    } finally {
      await withKey.dispose();
      await noKey.dispose();
    }
  });
});
