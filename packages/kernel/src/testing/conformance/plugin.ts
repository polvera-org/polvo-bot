// Plugin conformance: the lifecycle checks every plugin runs once, whatever it contributes.
import assert from "node:assert/strict";

import { PLUGIN_DEADLINE_MS } from "../../guard.js";
import type { Registry } from "../../kernel.js";
import { HOST_PLUGIN_ID, KERNEL_API_VERSIONS, type Plugin } from "../../plugin.js";
import { checkBundle } from "../../points/bundle.js";
import type { SecretValue } from "../../points/secrets.js";
import { validateManifest } from "../../runtime/kernel.js";
import { createTestHost, type TestHost } from "../host.js";
import { check, until, type ConformanceCase } from "./core.js";

export interface PluginFixtures {
  /** Settings to enable the plugin with. */
  config?: Record<string, unknown>;
  /** Secret settings, by field key. */
  secrets?: Record<string, SecretValue | string>;
  /** Plugins this one `requires`, loaded and enabled alongside it. */
  with?: Plugin[];
  /**
   * Press every settings button (`manifest.settings.actions`) and check the answer. Off by
   * default: a button may reach a real program or API, so only fixtures that fake it opt in.
   */
  actions?: boolean;
  /**
   * How long the leak check waits for closing sockets to settle before it calls a leak (default
   * 6000 ms). Only a test that expects the leak (and so always waits the whole time) shortens it.
   */
  leakSettleMs?: number;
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

    check(`${label}: health answers within its deadline`, () =>
      using(async (h) => {
        const started = Date.now();
        const health = await h.kernel.health(h.space.id, id);
        const took = Date.now() - started;
        assert.ok(["ok", "degraded", "unavailable"].includes(health.status));
        assert.equal(typeof health.message, "string");
        assert.ok(!/timed out after/.test(health.message), `health hung: ${health.message}`);
        assert.ok(
          took <= (PLUGIN_DEADLINE_MS.health ?? 5_000) + SLACK_MS,
          `health took ${took} ms`,
        );
      }),
    ),

    check(`${label}: targets this kernel's contract and declares what it uses`, () => {
      assert.ok(
        (KERNEL_API_VERSIONS as readonly number[]).includes(plugin.manifest.apiVersion),
        `apiVersion ${plugin.manifest.apiVersion} is not one of ${KERNEL_API_VERSIONS.join(", ")}`,
      );
      assert.ok(
        plugin.manifest.uses,
        "manifest.uses is required: list the services, events and secrets the plugin reaches",
      );
      return Promise.resolve();
    }),

    check(`${label}: enable, health and its buttons use only the services it declares`, () =>
      using(async (h) => {
        await h.kernel.health(h.space.id, id);
        if (fixtures.actions)
          for (const a of plugin.manifest.settings?.actions ?? [])
            await h.kernel.action(h.space.id, id, a.id);
        const undeclared = h.fakes.audit.rows
          .filter((r) => r.action === "plugin.undeclared_service" && r.target === id)
          .map((r) => (typeof r.detail?.service === "string" ? r.detail.service : "?"));
        assert.deepEqual(undeclared, [], `undeclared services: ${undeclared.join(", ")}`);
      }),
    ),

    ...(fixtures.actions
      ? (plugin.manifest.settings?.actions ?? []).map((a) =>
          check(`${label}: button "${a.id}" answers { ok, message } within its deadline`, () =>
            using(async (h) => {
              const started = Date.now();
              const r = await h.kernel.action(h.space.id, id, a.id);
              const took = Date.now() - started;
              assert.equal(typeof r.ok, "boolean");
              assert.equal(typeof r.message, "string");
              assert.ok(r.message.length > 0, "an empty message tells the owner nothing");
              assert.ok(!/timed out after/.test(r.message), `the button hung: ${r.message}`);
              assert.ok(took <= (PLUGIN_DEADLINE_MS.action ?? 30_000) + SLACK_MS, `took ${took} ms`);
            }),
          ),
        )
      : []),

    check(`${label}: saving the same settings again rebuilds the same contributions`, () =>
      using(async (h) => {
        const before = contributions(h.registry, id);
        for (let i = 0; i < 2; i++) {
          await h.kernel.reconfigure(h.space.id, id, fixtures.config ?? {});
          assert.equal(statusOf(h).error, undefined, `reconfigure failed: ${statusOf(h).error}`);
          assert.deepEqual(contributions(h.registry, id), before);
        }
      }),
    ),

    check(`${label}: nothing leaks across ${CYCLES} disable, enable and reconfigure cycles`, () =>
      using(async (h) => {
        // One full cycle first, so lazily created process-wide things (pools, caches) exist.
        await cycle(h);
        const diag = h.kernel.diagnostics();
        const resources = process.getActiveResourcesInfo().length;
        for (let i = 0; i < CYCLES; i++) await cycle(h);
        assert.equal(statusOf(h).error, undefined, `after the cycles: ${statusOf(h).error}`);
        assert.deepEqual(h.kernel.diagnostics(), diag, "listeners, scopes, registrations or jobs grew");
        // Sockets close asynchronously (a WebSocket close handshake, HTTP keep-alive): give them
        // a few seconds. A real leak grows per cycle and never settles.
        const settled = await until(
          () => process.getActiveResourcesInfo().length <= resources,
          fixtures.leakSettleMs ?? 6_000,
          25,
        );
        assert.ok(
          settled,
          `active resources grew from ${resources} to ${process.getActiveResourcesInfo().length}: ${process.getActiveResourcesInfo().join(", ")}`,
        );
      }),
      30_000,
    ),
  ];

  async function cycle(h: TestHost) {
    await h.kernel.disable(h.space.id, id);
    await h.kernel.enable(h.space.id, id);
    await h.kernel.reconfigure(h.space.id, id, fixtures.config ?? {});
  }
}

/** Leak-check cycles (design K11). */
const CYCLES = 5;
/** Scheduling slack on top of a deadline. */
const SLACK_MS = 500;
