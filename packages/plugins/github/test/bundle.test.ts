// The bundled automations (contract §4): both graphs validate against the plugin's node types once
// the `$param` slots are filled with a repo's default settings, every slot is a known parameter,
// and nothing installs on enable.
import {
  createCoreNodes,
  createScheduleHub,
  renderParams,
  validateGraph,
  withAgentIds,
  type SpaceLookup,
} from "@polvo/automations";
import type { NodeType, Registered, ToolDef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { githubAutomationParams, githubRepoSettingsDefaults, paramsOf } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { bundle, fixer, KEYS, reviewer, reviewFixPrsGraph, reviewPrsGraph } from "../src/bundle.js";
import { buildNodes } from "../src/nodes.js";
import { buildTools } from "../src/tools.js";

const AGENT = "22222222-2222-4222-8222-222222222222";

function lookup(): SpaceLookup {
  const tools = buildTools(() => null);
  const nodes = new Map<string, Registered<NodeType>>();
  for (const n of createCoreNodes({ hub: createScheduleHub({ now: () => new Date(), log: createMemoryLogger() }) }))
    nodes.set(n.type, { pluginId: "core", value: n });
  for (const n of buildNodes(() => null, new Map(tools.map((t) => [t.name, t]))))
    nodes.set(n.type, { pluginId: "github", value: n });
  const byName = new Map<string, Registered<ToolDef>>(tools.map((t) => [t.name, { pluginId: "github", value: t }]));
  return {
    nodeType: (t) => nodes.get(t),
    tool: (n) => byName.get(n),
    pluginName: (id) => (id === "github" ? "GitHub" : undefined),
    agentExists: (id) => id === AGENT,
  };
}

describe("bundle", () => {
  const params = paramsOf("acme/app", githubRepoSettingsDefaults);

  it.each([
    ["review-prs", reviewPrsGraph],
    ["review-fix-prs", reviewFixPrsGraph],
  ])("%s validates once its parameters are filled", (_name, graph) => {
    expect(githubAutomationParams.safeParse(params).success).toBe(true);
    const { graph: filled, missing } = renderParams(graph, params);
    expect(missing).toEqual([]);
    const installed = withAgentIds(filled, { [KEYS.reviewer]: AGENT });
    const errors = validateGraph(installed, lookup()).filter((i) => i.severity === "error");
    expect(errors).toEqual([]);
  });

  it("uses only the shared parameter names", () => {
    const names = new Set<string>();
    const walk = (v: unknown): void => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        if (typeof o.$param === "string") names.add(o.$param);
        else Object.values(o).forEach(walk);
      } else if (Array.isArray(v)) v.forEach(walk);
    };
    for (const g of [reviewPrsGraph, reviewFixPrsGraph]) for (const n of g.nodes) walk(n.config);
    // `answerers` and `landFixes` are for the "Review and fix issues" graph, which is not built yet.
    const later = ["answerers", "landFixes"];
    expect([...names].sort()).toEqual(
      Object.keys(githubAutomationParams.shape)
        .filter((k) => !later.includes(k))
        .sort(),
    );
  });

  it("installs nothing on enable and keeps the Reviewer toolless and out of direct chat", () => {
    for (const a of bundle.automations ?? []) expect(a.installOnEnable).toBeFalsy();
    expect(reviewer).toMatchObject({ tools: [], skills: [], directChat: false });
    expect(reviewer.instructions).toContain("polvo-findings");
  });

  it("bundles the Fixer for the untrusted edit profile: no tools, no skills, no direct chat (R-09)", () => {
    expect(bundle.agents?.map((a) => a.key)).toEqual([KEYS.reviewer, KEYS.fixer]);
    expect(fixer).toMatchObject({ key: "github/fixer", version: 1, tools: [], skills: [], directChat: false });
    expect(fixer.avatarSeed).not.toBe(reviewer.avatarSeed);
    expect(fixer.instructions).toContain("You cannot run commands");
    expect(fixer.instructions).toContain("Never delete, skip or loosen a test");
    expect(fixer.instructions).toContain("Chose X over Y because Z");
  });
});
