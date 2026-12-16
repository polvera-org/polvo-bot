import { describe, expect, it } from "vitest";

import { validateGraph } from "../src/mock/domains/automations-validate";
import { bundledAutomations } from "../src/mock/fixtures/automations-bundled";
import { fullEditorCatalog as catalog } from "../src/mock/fixtures/automations-catalog";
import {
  addConnection,
  CARD_H,
  CARD_W,
  canMove,
  layout,
  moveStep,
  moveStepTo,
  readingOrder,
  removeStep,
  structure,
  type Graph,
} from "../src/routes/automations/editor/model/graph";
import {
  insertToken,
  segments,
  toDisplay,
  toStored,
  tokenAt,
} from "../src/routes/automations/editor/model/refs";
import {
  fromGrammar,
  humanFromState,
  humanSchedule,
  toGrammar,
  type ScheduleState,
} from "../src/routes/automations/editor/model/schedule";
import {
  addOptions,
  addStep,
  sentenceGraph,
  suggestName,
} from "../src/routes/automations/editor/model/steps";
import {
  asksFirst,
  autoLabel,
  isAutoLabel,
  referenceNamer,
  referenceOptions,
  stepSummary,
} from "../src/routes/automations/editor/model/words";

const agents = [
  { id: "agent_scout", name: "Scout" },
  { id: "agent_juno", name: "Juno" },
];
const env = {
  catalog,
  agentExists: (id: string) => agents.some((a) => a.id === id),
  workspaceExists: () => true,
};
const errors = (g: Graph) => validateGraph(g, env).filter((i) => i.severity === "error");
const option = (key: string) => addOptions(catalog).find((o) => o.key === key)!;
const edgesOf = (g: Graph) =>
  g.edges.map((e) => `${e.source}${e.sourcePort ? `:${e.sourcePort}` : ""}>${e.target}`).sort();

const morning = () =>
  sentenceGraph(
    {
      trigger: { type: "core.schedule", config: { at: "mon,tue,wed,thu,fri 08:00" } },
      agentId: "agent_scout",
      prompt: "Give me a digest of what changed overnight.",
      tellMe: true,
    },
    catalog,
    agents,
  );

describe("the sentence start", () => {
  it("makes a whole, valid automation: when, ask, tell me", () => {
    const g = morning();
    expect(g.nodes.map((n) => [n.id, n.type, n.label])).toEqual([
      ["when", "core.schedule", "Every weekday at 08:00"],
      ["ask", "core.prompt_agent", "Ask Scout"],
      ["tell", "core.send_message", "Send me the answer"],
    ]);
    expect(g.nodes.find((n) => n.id === "tell")?.config.text).toBe("{{nodes.ask.output.text}}");
    expect(validateGraph(g, env)).toEqual([]);
    expect(
      suggestName(
        {
          trigger: { type: "core.manual", config: {} },
          agentId: "agent_scout",
          prompt: "Give me a digest of what changed overnight.",
          tellMe: true,
        },
        agents,
      ),
    ).toBe("Give me a digest of what");
  });

  it("without 'tell me' it is two steps and still valid", () => {
    const g = sentenceGraph(
      {
        trigger: { type: "core.manual", config: {} },
        agentId: "agent_juno",
        prompt: "Plan my day",
        tellMe: false,
      },
      catalog,
      agents,
    );
    expect(g.nodes).toHaveLength(2);
    expect(errors(g)).toEqual([]);
  });
});

describe("growing the flow", () => {
  it("adds a step on a connection, between its two ends, filled in from the step before", () => {
    const g = morning();
    const { graph, id } = addStep(
      g,
      { edgeId: g.edges[1]!.id },
      option("core.wait_approval"),
      catalog,
      agents,
    );
    expect(id).toBe("ok");
    expect(edgesOf(graph)).toEqual(["ask>ok", "ok>tell", "when>ask"]);
    expect(String(graph.nodes.find((n) => n.id === "ok")?.config.summary)).toContain(
      "{{nodes.ask.output.text}}",
    );
    expect(errors(graph)).toEqual([]);
  });

  it("adds at the end, and a second agent step gets its own id", () => {
    const { graph } = addStep(
      morning(),
      { after: "tell", port: "out" },
      option("core.prompt_agent"),
      catalog,
      agents,
    );
    expect(graph.nodes.map((n) => n.id)).toContain("ask_2");
    // A new "Ask an agent" still needs an agent and a prompt: validation says so on the step.
    expect(errors(graph).map((i) => [i.nodeId, i.field])).toEqual([
      ["ask_2", "agentId"],
      ["ask_2", "prompt"],
    ]);
  });

  it("removes a step and joins its neighbours", () => {
    const { graph, removed } = removeStep(morning(), "ask");
    expect(removed).toEqual(["ask"]);
    expect(edgesOf(graph)).toEqual(["when>tell"]);
    // "tell" pointed at Scout's answer, which is gone: validation places it on the field.
    expect(errors(graph)).toEqual([
      expect.objectContaining({ code: "not_upstream", nodeId: "tell", field: "text" }),
    ]);
  });

  it("never removes the trigger", () => {
    expect(removeStep(morning(), "when").removed).toEqual([]);
  });

  it("reorders steps in a chain, up and down", () => {
    let g = morning();
    g = addStep(
      g,
      { after: "tell", port: "out" },
      option("core.wait_approval"),
      catalog,
      agents,
    ).graph;
    expect(canMove(g, "ask", "up")).toBe(false); // the trigger stays first
    expect(canMove(g, "ok", "up")).toBe(true);
    g = moveStep(g, "ok", "up");
    expect(readingOrder(g)).toEqual(["when", "ask", "ok", "tell"]);
    g = moveStep(g, "ok", "down");
    expect(readingOrder(g)).toEqual(["when", "ask", "tell", "ok"]);
  });

  it("moves a step onto another connection (drag to rearrange)", () => {
    let g = morning();
    g = addStep(
      g,
      { after: "tell", port: "out" },
      option("core.wait_approval"),
      catalog,
      agents,
    ).graph;
    g = moveStepTo(g, "ok", { edgeId: g.edges.find((e) => e.source === "when")!.id });
    expect(readingOrder(g)).toEqual(["when", "ok", "ask", "tell"]);
  });

  it("branches: yes keeps what came after, otherwise starts empty", () => {
    const g0 = morning();
    const { graph: g, id } = addStep(
      g0,
      { edgeId: g0.edges[1]!.id },
      option("core.branch"),
      catalog,
      agents,
    );
    expect(id).toBe("check");
    expect(edgesOf(g)).toEqual(["ask>check", "check:true>tell", "when>ask"]);
    expect(g.nodes.find((n) => n.id === "check")?.config).toEqual({
      left: "{{nodes.ask.output.text}}",
      op: "not_empty",
    });
    expect(errors(g)).toEqual([]);
    const withNo = addStep(
      g,
      { after: "check", port: "false" },
      option("core.send_message"),
      catalog,
      agents,
    ).graph;
    expect(structure(withNo).blocks).toEqual([
      { kind: "step", id: "when" },
      { kind: "step", id: "ask" },
      {
        kind: "branch",
        id: "check",
        yes: [{ kind: "step", id: "tell" }],
        no: [{ kind: "step", id: "tell_2" }],
      },
    ]);
    // Removing the branch keeps "yes" and takes the "otherwise" steps with it.
    const { graph: back, removed } = removeStep(withNo, "check");
    expect(removed).toEqual(["check", "tell_2"]);
    expect(edgesOf(back)).toEqual(["ask>tell", "when>ask"]);
  });

  it("reads joins and parallel lanes, and lays everything out without overlaps", () => {
    let g = morning();
    g = addStep(g, { edgeId: g.edges[1]!.id }, option("core.branch"), catalog, agents).graph;
    g = addStep(
      g,
      { after: "check", port: "false" },
      option("core.send_message"),
      catalog,
      agents,
    ).graph;
    g = addConnection(g, "tell_2", "out", "tell");
    // "tell" is now a join: the "yes" path reaches it directly, "otherwise" through tell_2.
    const s = structure(g);
    expect(s.loose).toEqual([]);
    const laid = layout(g);
    expect(layoutFaults(laid)).toEqual([]);
    expect(laid.nodes.find((n) => n.id === "when")!.position.y).toBe(0);
  });

  it("lays a branch's two paths side by side, the yes path on the left", () => {
    let g = morning();
    g = addStep(g, { edgeId: g.edges[1]!.id }, option("core.branch"), catalog, agents).graph;
    g = addStep(
      g,
      { after: "check", port: "false" },
      option("core.send_message"),
      catalog,
      agents,
    ).graph;
    const laid = layout(g);
    const at = (id: string) => laid.nodes.find((n) => n.id === id)!.position;
    expect(at("tell").y).toBe(at("tell_2").y);
    expect(at("tell").x).toBeLessThan(at("tell_2").x);
    expect(layoutFaults(laid)).toEqual([]);
  });

  it("refuses a connection that would make a loop", () => {
    const g = morning();
    expect(addConnection(g, "tell", "out", "ask")).toBe(g);
    expect(addConnection(g, "tell", "out", "when")).toBe(g);
  });
});

/**
 * What is wrong with a laid-out graph, in words (empty when tidy): two cards overlap, a connection
 * does not lead down to a later row, or a branch's two paths start on one row but the "yes" one is
 * not left of the "otherwise" one (a path that leads straight into a join starts lower).
 */
function layoutFaults(g: Graph): string[] {
  const at = new Map(g.nodes.map((n) => [n.id, n.position]));
  const faults: string[] = [];
  g.nodes.forEach((a, i) =>
    g.nodes.slice(i + 1).forEach((b) => {
      const overlap =
        Math.abs(a.position.x - b.position.x) < CARD_W &&
        Math.abs(a.position.y - b.position.y) < CARD_H;
      if (overlap) faults.push(`${a.id} overlaps ${b.id}`);
    }),
  );
  for (const e of g.edges) {
    const from = at.get(e.source);
    const to = at.get(e.target);
    if (from && to && to.y < from.y + CARD_H) faults.push(`${e.source} > ${e.target} goes up`);
  }
  for (const n of g.nodes.filter((x) => x.type === "core.branch")) {
    const arm = (port: string) => {
      const e = g.edges.find((x) => x.source === n.id && x.sourcePort === port);
      return e && at.get(e.target);
    };
    const yes = arm("true");
    const no = arm("false");
    if (yes && no && yes.y === no.y && yes.x + CARD_W > no.x)
      faults.push(`${n.id}: its paths are not side by side`);
  }
  return faults;
}

describe("words", () => {
  it("names steps and results the owner's way", () => {
    const g = morning();
    const names = referenceNamer(g, catalog, agents);
    expect(names("{{nodes.ask.output.text}}")).toBe("Scout's answer");
    expect(names("{{ask.output.text}}")).toBe("Scout's answer");
    expect(names("{{now}}")).toBe("The current time");
    const tell = g.nodes.find((n) => n.id === "tell")!;
    expect(stepSummary(tell, catalog, agents, names)).toBe("Scout's answer");
    expect(stepSummary(g.nodes[0]!, catalog, agents, names)).toBe(
      "Every weekday at 08:00, your time",
    );
  });

  it("offers only results of steps that come before", () => {
    const g = morning();
    const { main } = referenceOptions(g, "ask", new Set(["when"]), catalog, agents);
    expect(main.map((o) => o.label)).toEqual(["The scheduled time", "The current time"]);
    const later = referenceOptions(g, "tell", new Set(["when", "ask"]), catalog, agents);
    expect(later.main.map((o) => o.label)).toContain("Scout's answer");
  });

  it("says a step asks first only when its tool needs approval", () => {
    const call = (tool: string) => ({ type: "core.call_tool", config: { tool, input: {} } });
    expect(asksFirst(call("slack_post"), catalog)).toBe(true);
    expect(asksFirst(call("research_read"), catalog)).toBe(false);
    expect(asksFirst(call("page_publish"), catalog)).toBe(false);
  });

  it("keeps a name the owner gave, and follows the agent otherwise", () => {
    const node = {
      type: "core.prompt_agent",
      config: { agentId: "agent_juno" },
      label: "Ask Scout",
    };
    expect(isAutoLabel(node, catalog, agents)).toBe(true);
    expect(autoLabel(node, catalog, agents)).toBe("Ask Juno");
    expect(isAutoLabel({ ...node, label: "Morning check" }, catalog, agents)).toBe(false);
  });
});

describe("schedule builder model", () => {
  const cases: [string, string][] = [
    ["mon,tue,wed,thu,fri 08:00", "Every weekday at 08:00"],
    ["daily 07:30", "Every day at 07:30"],
    ["fri 16:00", "Every Friday at 16:00"],
    ["sun 18:00", "Every Sunday at 18:00"],
    ["mon,thu 09:05", "Mondays and Thursdays at 09:05"],
    ["mon,wed,fri 09:30", "Mondays, Wednesdays and Fridays at 09:30"],
    ["sat,sun 10:00", "Weekends at 10:00"],
    ["every 6h", "Every 6 hours"],
    ["every 1h", "Every hour"],
  ];
  for (const [grammar, human] of cases)
    it(`${grammar} ⇄ "${human}"`, () => {
      const state = fromGrammar(grammar)!;
      expect(humanFromState(state)).toBe(human);
      expect(toGrammar(state)).toBe(grammar);
      expect(humanSchedule(grammar)).toBe(human);
    });

  it("human choices write the grammar", () => {
    const s: ScheduleState = {
      mode: "days",
      days: [0, 1, 2, 3, 4, 5, 6],
      hour: 6,
      minute: 15,
      everyHours: 6,
    };
    expect(toGrammar(s)).toBe("daily 06:15");
    expect(toGrammar({ ...s, days: [3, 1] })).toBe("mon,wed 06:15");
    expect(toGrammar({ ...s, days: [] })).toBe("");
    expect(toGrammar({ ...s, mode: "hours", everyHours: 12 })).toBe("every 12h");
    expect(fromGrammar("every morning")).toBeNull();
  });

  it("the ready-made schedules read well", () => {
    const at = bundledAutomations
      .map((b) => b.graph.nodes.find((n) => n.type === "core.schedule")?.config.at)
      .filter((a): a is string => typeof a === "string")
      .map(humanSchedule);
    expect(at.sort()).toEqual([
      "Every Friday at 16:00",
      "Every Sunday at 18:00",
      "Every day at 08:00",
      "Every hour",
      "Every weekday at 08:00",
    ]);
  });
});

describe("references as chips", () => {
  const names: Record<string, string> = { "{{nodes.ask.output.text}}": "Scout's answer" };
  const nameOf = (raw: string) => names[raw];
  const rawOf = (name: string) => Object.keys(names).find((k) => names[k] === name);

  it("shows a stored reference as a named token and stores it back exactly", () => {
    const stored = "Summary: {{nodes.ask.output.text}} (raw {{trigger.x}})";
    const shown = toDisplay(stored, nameOf);
    expect(shown).toBe("Summary: ⟨Scout's answer⟩ (raw {{trigger.x}})");
    expect(toStored(shown, rawOf)).toBe(stored);
    expect(segments(shown, (n) => rawOf(n) !== undefined)).toEqual([
      { text: "Summary: " },
      { text: "⟨Scout's answer⟩", chip: true },
      { text: " (raw {{trigger.x}})" },
    ]);
  });

  it("inserts at the caret with spacing, and finds the whole chip to delete", () => {
    const { text, caret } = insertToken("Send it:", 8, 8, "Scout's answer");
    expect(text).toBe("Send it: ⟨Scout's answer⟩");
    expect(caret).toBe(text.length);
    expect(tokenAt(text, text.length, "before")).toEqual({ start: 9, end: text.length });
    expect(toStored(text, rawOf)).toBe("Send it: {{nodes.ask.output.text}}");
  });

  it("an unknown token stays plain text", () => {
    expect(toStored("⟨Nobody⟩ said", rawOf)).toBe("⟨Nobody⟩ said");
  });
});

describe("the ready-made automations", () => {
  // Three steps in a row, but the Work loop and the Morning brief: three read steps, then the
  // brief's prompt, or the loop's chain of branches, each going on by its true arm alone (#643).
  const rows = (n: number) => Array.from({ length: n }, (_, i) => i * 156);
  const shapes: Record<string, { kinds: string[]; ys: number[] }> = {
    "core/hourly-work-loop": { kinds: ["step", "step", "step", "step", "branch"], ys: rows(10) },
    "core/morning-brief": { kinds: ["step", "step", "step", "step", "step"], ys: rows(5) },
  };
  const straight = { kinds: ["step", "step", "step"], ys: [0, 156, 312] };
  for (const b of bundledAutomations)
    it(`${b.name} reads as a tidy flow`, () => {
      const shape = shapes[b.key] ?? straight;
      const g: Graph = { nodes: b.graph.nodes, edges: b.graph.edges };
      const s = structure(g);
      expect(s.loose).toEqual([]);
      expect(s.blocks.map((x) => x.kind)).toEqual(shape.kinds);
      const laid = layout(g);
      expect(laid.nodes.map((n) => n.position.y)).toEqual(shape.ys);
      expect(layoutFaults(laid)).toEqual([]);
    });

  it("includes a flow with a branch, so the checks above cover one", () => {
    expect(
      bundledAutomations.some((b) => b.graph.nodes.some((n) => n.type === "core.branch")),
    ).toBe(true);
  });
});
