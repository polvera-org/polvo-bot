import { describe, expect, it } from "vitest";

import { bundledAutomations } from "../src/mock/fixtures/automations-bundled";
import { fullEditorCatalog } from "../src/mock/fixtures/automations-catalog";
import { validateGraph } from "../src/mock/domains/automations-validate";
import { validationGolden } from "./automation-validation.golden";

/**
 * The mock validates graphs itself (the real one needs the server). It must answer exactly what
 * `validateGraph` of @polvo/automations answers: same codes, same step, connection and field, same
 * sentence. The golden file was made by running the real function on these graphs.
 */
describe("mock validateGraph matches @polvo/automations", () => {
  const { env, cases } = validationGolden;
  const lookup = {
    catalog: fullEditorCatalog,
    agentExists: (id: string) => env.agents.includes(id),
    workspaceExists: (id: string) => env.workspaces.includes(id),
    pluginName: (id: string) => ({ slack: "Slack", research: "Research" })[id],
  };

  for (const [name, { graph, issues }] of Object.entries(cases))
    it(name, () => {
      expect(validateGraph(graph, lookup)).toEqual(issues);
    });

  it("every ready-made automation has no issues", () => {
    const bundles = Object.entries(cases).filter(([k]) => k.startsWith("bundle_"));
    expect(bundles.map(([k]) => k).sort()).toEqual(
      bundledAutomations.map((b) => `bundle_${b.key.replace("core/", "")}`).sort(),
    );
    for (const [, c] of bundles) expect(validateGraph(c.graph, lookup)).toEqual([]);
  });
});
