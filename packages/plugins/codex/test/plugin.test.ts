// The plugin as the kernel hosts it: what the registered harness bills by before its first run.
import { describe, expect, it } from "vitest";

import { createTestHost } from "@polvo/kernel/testing";

import { CODEX_API_KEY_SLOT, CODEX_PLUGIN_ID, createCodexPlugin } from "../src/plugin.js";
import { API_KEY } from "./support.js";

const hosted = (secrets: Record<string, string> = {}) =>
  createTestHost({
    plugins: [createCodexPlugin()],
    config: { [CODEX_PLUGIN_ID]: { billing: "subscription" } },
    secrets: { [CODEX_PLUGIN_ID]: secrets },
  });

describe("billing before the first run", () => {
  // The engine reads billing when a run starts, before the run lends the sign-in: after a restart
  // the first run was billed per use and stopped by its budget.
  it("the space's ChatGPT sign-in is subscription as soon as the plugin is enabled", async () => {
    const host = await hosted();
    try {
      expect(host.registry.harness(CODEX_PLUGIN_ID)!.billing?.mode).toBe("subscription");
    } finally {
      await host.dispose();
    }
  });

  it("an OpenAI API key is metered from enable", async () => {
    const host = await hosted({ [CODEX_API_KEY_SLOT]: API_KEY });
    try {
      const h = host.registry.harness(CODEX_PLUGIN_ID)!;
      expect(h.billing?.mode).toBe("metered");
      expect(JSON.stringify(h.billing)).not.toContain(API_KEY);
    } finally {
      await host.dispose();
    }
  });
});
