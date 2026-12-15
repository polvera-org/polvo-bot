// A child's grants (orchestration/grants.ts): what both its own agent and the lead may use, plus
// the tools its own job keeps (`helperKeeps`). Moved here with grants.ts from the removed
// `delegate` tool (#666); the behaviour is unchanged.
import { describe, expect, it } from "vitest";
import type { Registry } from "@polvo/kernel";

import { helperKeeps, intersectGrants, ownGrants } from "../../src/index.js";

describe("a child's grants", () => {
  it("are what both it and its caller may use", () => {
    expect(
      intersectGrants(
        { tools: ["read", "write"], credentials: ["c1", "c2"] },
        { tools: ["extra", "read", "read"], credentials: ["c2", "c3"] },
      ),
    ).toEqual({ tools: ["read"], credentials: ["c2"] });
    expect(
      intersectGrants({ tools: [], credentials: [] }, { tools: ["a"], credentials: ["c"] }),
    ).toEqual({ tools: [], credentials: [] });
    // A node's `plugin_slots` names no credential a helper could share.
    expect(
      intersectGrants(
        { tools: ["a"], credentials: "plugin_slots" },
        { tools: ["a"], credentials: ["c"] },
      ),
    ).toEqual({ tools: ["a"], credentials: [] });
    expect(
      intersectGrants(
        { tools: ["a"], credentials: ["c"] },
        { tools: ["a"], credentials: "plugin_slots" },
      ),
    ).toEqual({ tools: ["a"], credentials: [] });
  });

  it("keep the helper's own `helperKeeps` tools (the page tools) when the caller lacks them", () => {
    const tools = [
      { pluginId: "core", value: { name: "page_deploy", helperKeeps: true } },
      { pluginId: "p", value: { name: "slack_post" } },
    ];
    const registry = {
      tool: (name: string) => tools.find((t) => t.value.name === name),
      tools: () => tools,
    } as unknown as Registry;
    const keeps = helperKeeps(registry);
    // A main agent with only web search hands a page to its page maker.
    expect(
      intersectGrants(
        { tools: ["search_web"], credentials: [] },
        { tools: ["page_deploy", "slack_post", "search_web"], credentials: ["c"] },
        keeps,
      ),
    ).toEqual({ tools: ["page_deploy", "search_web"], credentials: [] });
    // Only the helper's own: a caller cannot hand a helper a page tool it does not list.
    expect(
      intersectGrants(
        { tools: ["page_deploy"], credentials: [] },
        { tools: [], credentials: [] },
        keeps,
      ).tools,
    ).toEqual([]);
  });

  it("leave out tools that are gone or not offered to agents", () => {
    const registry = {
      tool: (name: string) =>
        name === "gone"
          ? undefined
          : {
              pluginId: "p",
              value: { surface: name === "node_only" ? ["automation"] : undefined },
            },
      tools: () => [],
    } as unknown as Registry;
    expect(ownGrants({ allowedTools: ["read", "gone", "node_only"] }, ["c1"], registry)).toEqual({
      tools: ["read"],
      credentials: ["c1"],
    });
  });

  it("add every tool granted to every agent, so a helper keeps web search", () => {
    const tools = [
      { pluginId: "core", value: { name: "search_web", everyAgent: true } },
      { pluginId: "p", value: { name: "read" } },
    ];
    const registry = {
      tool: (name: string) => tools.find((t) => t.value.name === name),
      tools: () => tools,
    } as unknown as Registry;
    const own = ownGrants({ allowedTools: [] }, [], registry);
    expect(own.tools).toEqual(["search_web"]);
    expect(intersectGrants({ tools: ["search_web", "read"], credentials: [] }, own).tools).toEqual([
      "search_web",
    ]);
  });
});
