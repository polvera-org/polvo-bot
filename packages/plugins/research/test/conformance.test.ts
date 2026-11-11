// The kernel's conformance suites: the plugin's lifecycle, every tool and every step. With a
// database the tools and steps also run for real, against fakes for everything outside.
import { randomUUID } from "node:crypto";

import { SLOTS } from "../src/config.js";
import { afterAll, describe, expect, it } from "vitest";
import {
  createFakeServices,
  nodeConformance,
  pluginConformance,
  registerConformance,
  toolConformance,
} from "@polvo/kernel/testing";
import type { SpaceRef } from "@polvo/kernel";

import { createResearchPlugin } from "../src/plugin.js";
import { buildContributions } from "../src/tools.js";
import { spaceStore } from "../src/store/db.js";
import { parseConfig } from "../src/config.js";
import {
  bench,
  databaseAvailable,
  fixture,
  KEY_VALUE,
  openTestDb,
  secretsWith,
  SETTINGS,
  SKIP_MESSAGE,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const fx = fixture();
const plugin = createResearchPlugin({ clients: fx.clients });

describe("plugin conformance", () => {
  registerConformance(
    // `actions`: "Try the sources", pressed against the fixture clients (R-12).
    pluginConformance(plugin, { config: SETTINGS, secrets: { [SLOTS.openrouter]: KEY_VALUE }, actions: true }),
    it,
  );
  registerConformance(pluginConformance(createResearchPlugin({ clients: fx.clients })), it); // no settings, no keys
});

// A real space when there is a database: tools and steps then execute end to end.
const db = available ? await openTestDb() : null;
const space: SpaceRef | null = db ? await db.space() : null;
afterAll(async () => {
  await db?.cleanup();
});
let researchRunId = 1; // any valid id when there is no database: nothing executes then
if (space)
  researchRunId = (await bench(space).call("research_collect", {})).output.researchRunId as number;

const { tools, nodes } = buildContributions({
  config: parseConfig(SETTINGS),
  clients: fx.clients,
  store: spaceStore,
  now: () => new Date(),
});
const secrets = secretsWith({ openrouter: true });
const services = createFakeServices();
for (const t of tools) services.tools.add(t, { secrets });

const inputFor = (name: string): unknown =>
  name === "research_collect"
    ? { runKey: `conformance-${randomUUID()}` }
    : name === "research_stories"
      ? { limit: 3 }
      : name === "research_read"
        ? { url: "https://harbortimes.example/2031/03/lantern-editor-2-ships-offline-mode" }
        : name === "research_markets"
          ? {}
          : { researchRunId };

describe("tool conformance", () => {
  for (const tool of tools)
    registerConformance(
      toolConformance(tool, {
        input: inputFor(tool.name),
        invalidInput: { nope: true },
        pluginId: "research",
        execute: tool.name === "research_markets" || space !== null,
        context: { secrets, services: services.services, ...(space ? { space } : {}) },
        secrets: [KEY_VALUE],
      }),
      it,
    );
});

describe("node conformance", () => {
  for (const node of nodes) {
    const tool = node.type.replace("research.", "research_");
    registerConformance(
      nodeConformance(node, {
        config: inputFor(tool),
        invalidConfig: { nope: true },
        pluginId: "research",
        services: services.services,
        ...(space ? { space } : {}),
        run: node.type === "research.markets" || space !== null,
      }),
      it,
    );
  }
});

describe("health and the try action", () => {
  it("without sources the plugin says what to do; with them it names keys and skipped steps", async () => {
    const { createTestHost } = await import("@polvo/kernel/testing");
    const own = fixture();
    const plugin = createResearchPlugin({ clients: own.clients });
    const bare = await createTestHost({ plugins: [plugin] });
    expect(await bare.kernel.health(bare.space.id, "research")).toMatchObject({
      status: "unavailable",
      message: expect.stringMatching(/No sources/) as string,
    });
    await bare.dispose();

    const host = await createTestHost({
      plugins: [plugin],
      config: { research: { ...SETTINGS, webSearches: "what shipped | tools" } },
      ...(space ? { space } : {}),
    });
    const h = await host.kernel.health(host.space.id, "research");
    expect(h.detail).toMatchObject({
      "free sources": "2",
      "web searches": "1 (skipped: no OpenRouter key)",
      summaries: "basic (no OpenRouter key)",
    });
    expect(["ok", "degraded"]).toContain(h.status);

    const tried = await host.kernel.action(host.space.id, "research", "try");
    expect(tried.ok).toBe(true);
    expect(tried.message).toMatch(/rss:Harbor Times: reachable/);
    expect(own.chat.requests).toHaveLength(0); // the check never calls a model
    await host.dispose();
  });

  it("a dead feed makes the try action say so", async () => {
    const dead = fixture({ web: () => ({ status: 500, text: "" }) });
    const { createTestHost } = await import("@polvo/kernel/testing");
    const host = await createTestHost({
      plugins: [createResearchPlugin({ clients: dead.clients })],
      config: { research: SETTINGS },
    });
    const tried = await host.kernel.action(host.space.id, "research", "try");
    expect(tried).toMatchObject({
      ok: false,
      message: expect.stringMatching(/HTTP 500/) as string,
    });
    await host.dispose();
  });
});
