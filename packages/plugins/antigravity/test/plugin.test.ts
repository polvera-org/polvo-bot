// The plugin as the kernel hosts it: what the registered harness bills by before its first run.
import { describe, expect, it } from "vitest";

import { createTestHost } from "@polvo/kernel/testing";

import { ANTIGRAVITY_PLUGIN_ID, createAntigravityPlugin } from "../src/plugin.js";
import { API_KEY } from "./support.js";

const hosted = (secrets: Record<string, string> = {}) =>
  createTestHost({ plugins: [createAntigravityPlugin()], secrets: { [ANTIGRAVITY_PLUGIN_ID]: secrets } });

describe("billing before the first run", () => {
  // The engine reads billing when a run starts, before the run lends the sign-in: after a restart
  // the first run was billed per use and stopped by its budget.
  it("the space's Google sign-in is subscription as soon as the plugin is enabled", async () => {
    const host = await hosted();
    try {
      expect(host.registry.harness(ANTIGRAVITY_PLUGIN_ID)!.billing?.mode).toBe("subscription");
    } finally {
      await host.dispose();
    }
  });

  it("a Gemini API key is metered from enable, and a key saved later is metered after the health check", async () => {
    const keyed = await hosted({ apiKey: API_KEY });
    try {
      const h = keyed.registry.harness(ANTIGRAVITY_PLUGIN_ID)!;
      expect(h.billing?.mode).toBe("metered");
      expect(JSON.stringify(h.billing)).not.toContain(API_KEY);
    } finally {
      await keyed.dispose();
    }
    const host = await hosted();
    try {
      host.secrets(ANTIGRAVITY_PLUGIN_ID).set("apiKey", API_KEY);
      await host.kernel.health(host.space.id, ANTIGRAVITY_PLUGIN_ID);
      expect(host.registry.harness(ANTIGRAVITY_PLUGIN_ID)!.billing?.mode).toBe("metered");
    } finally {
      await host.dispose();
    }
  });
});
