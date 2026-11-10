// Plugin conformance: the lifecycle checks every plugin runs once, whatever it contributes.
import assert from "node:assert/strict";

import type { Registry } from "../../kernel.js";
import { HOST_PLUGIN_ID, type Plugin } from "../../plugin.js";
import { checkBundle } from "../../points/bundle.js";
import type { SecretValue } from "../../points/secrets.js";
import { validateManifest } from "../../runtime/kernel.js";
import { createTestHost, type TestHost } from "../host.js";
import { check, type ConformanceCase } from "./core.js";

export interface PluginFixtures {
  /** Settings to enable the plugin with. */
  config?: Record<string, unknown>;
  /** Secret settings, by field key. */
  secrets?: Record<string, SecretValue | string>;
  /** Plugins this one `requires`, loaded and enabled alongside it. */
  with?: Plugin[];
}

const contributions = (registry: Registry, pluginId: string) => ({
  harnesses: registry
    .harnesses()
    .filter((r) => r.pluginId === pluginId)
    .map((r) => r.value.id),
  tools: registry
    .tools()
    .filter((r) => r.pluginId === pluginId)
    .map((r) => r.value.name),
  channels: registry
    .channels()
    .filter((r) => r.pluginId === pluginId)
    .map((r) => r.value.id),
  nodeTypes: registry
    .nodeTypes()
    .filter((r) => r.pluginId === pluginId)
    .map((r) => r.value.type),
  bundles: registry.bundles().filter((r) => r.pluginId === pluginId).length,
});

export function pluginConformance(
  plugin: Plugin,
  fixtures: PluginFixtures = {},
): ConformanceCase[] {
  const { id } = plugin.manifest;
  const label = `plugin ${id}`;
  const host = (): Promise<TestHost> =>
    createTestHost({
      plugins: [...(fixtures.with ?? []), plugin],
      config: { [id]: fixtures.config ?? {} },
      secrets: { [id]: fixtures.secrets ?? {} },
    });
  const statusOf = (h: TestHost, spaceId = h.space.id) =>
    h.kernel.status(spaceId).find((s) => s.pluginId === id)!;
  const using = async (fn: (h: TestHost) => Promise<void>) => {
    const h = await host();
    try {
      await fn(h);
    } finally {
      await h.dispose();
    }
  };

  return [
    check(`${label}: the manifest and bundle are valid`, () => {
      validateManifest(plugin.manifest);
      assert.notEqual(id, HOST_PLUGIN_ID);
      if (plugin.bundle) assert.deepEqual(checkBundle(plugin.bundle), []);
      if (plugin.manifest.settings)
        assert.ok(plugin.manifest.provides.includes("ui"), "a plugin with settings provides 'ui'");
      for (const a of plugin.manifest.settings?.actions ?? [])
        assert.equal(
          typeof plugin.action,
          "function",
          `settings action "${a.id}" needs plugin.action()`,
        );
      return Promise.resolve();
    }),

    check(`${label}: enable registers what the manifest says it provides`, () =>
      using((h) => {
        assert.equal(statusOf(h).error, undefined, `enable failed: ${statusOf(h).error}`);
        const got = contributions(h.registry, id);
        const provides = new Set(plugin.manifest.provides);
        assert.equal(
          got.harnesses.length > 0,
          provides.has("harness"),
          "provides 'harness' must match what enable registers",
        );
        assert.equal(
          got.tools.length > 0,
          provides.has("tool_provider"),
          "provides 'tool_provider' must match what enable registers",
        );
        assert.equal(
          got.channels.length > 0,
          provides.has("channel"),
          "provides 'channel' must match what enable registers",
        );
        assert.equal(
          got.nodeTypes.length > 0,
          provides.has("automation_node"),
          "provides 'automation_node' must match what enable registers",
        );
        assert.equal(
          got.bundles > 0,
          provides.has("bundled_content"),
          "provides 'bundled_content' must match plugin.bundle",
        );
        const prefix = id.replaceAll("-", "_");
        for (const name of got.tools)
          assert.ok(name.startsWith(`${prefix}_`), `tool "${name}" must start with "${prefix}_"`);
        for (const type of got.nodeTypes)
          assert.ok(type.startsWith(`${id}.`), `node type "${type}" must start with "${id}."`);
        return Promise.resolve();
      }),
    ),

    check(`${label}: disable removes every contribution and enable brings them back`, () =>
      using(async (h) => {
        const before = contributions(h.registry, id);
        await h.kernel.disable(h.space.id, id);
        assert.deepEqual(contributions(h.registry, id), {
          harnesses: [],
          tools: [],
          channels: [],
          nodeTypes: [],
          bundles: 0,
        });
        await h.kernel.enable(h.space.id, id);
        assert.equal(statusOf(h).error, undefined, `re-enable failed: ${statusOf(h).error}`);
        assert.deepEqual(contributions(h.registry, id), before);
      }),
    ),

    check(`${label}: two spaces do not share state`, () =>
      using(async (h) => {
        const other = await h.openSpace();
        assert.equal(
          statusOf(h, other.id).error,
          undefined,
          `enable in a second space failed: ${statusOf(h, other.id).error}`,
        );
        const there = contributions(h.kernel.registry(other.id), id);
        await h.kernel.disable(h.space.id, id);
        assert.deepEqual(
          contributions(h.kernel.registry(other.id), id),
          there,
          "disabling in one space changed another",
        );
      }),
    ),

    check(`${label}: health answers`, () =>
      using(async (h) => {
        const health = await h.kernel.health(h.space.id, id);
        assert.ok(["ok", "degraded", "unavailable"].includes(health.status));
        assert.equal(typeof health.message, "string");
      }),
    ),
  ];
}
