// Every problem a graph can have is reported in words a newcomer can act on, pointing at a step.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { graphFacts, isRunnable, validateGraph, type GraphIssue } from "../src/index.js";
import { lookupOf, lookupTool, publishTool } from "./support/env.js";
import { chain, edge, graph, manual, node } from "./support/graphs.js";

const agentId = randomUUID();
const env = lookupOf({ tools: [lookupTool, publishTool], agents: [agentId] });
const codes = (issues: GraphIssue[]) =>
  issues.map((i) => `${i.severity}:${i.code}:${i.nodeId ?? ""}`);
const errors = (issues: GraphIssue[]) => issues.filter((i) => i.severity === "error");
const say = (id: string, text = "hi") => node(id, "core.send_message", { text });

describe("validateGraph", () => {
  it("accepts a sound graph", () => {
    const g = graph(
      [
        node("every_day", "core.schedule", { at: "daily 08:00" }),
        node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "octopus" } }),
        node("check", "core.branch", { left: "{{find.output.count}}", op: "gt", right: "0" }),
        node("write", "core.prompt_agent", {
          agentId,
          prompt: "Write about {{nodes.find.output.items}} for {{trigger.scheduledFor}}",
        }),
        say("tell", "Nothing today"),
      ],
      [
        edge("every_day", "find"),
        edge("find", "check"),
        edge("check:true", "write"),
        edge("check:false", "tell"),
      ],
    );
    expect(validateGraph(g, env)).toEqual([]);
    expect(graphFacts(g, env)).toMatchObject({
      triggerType: "core.schedule",
      triggerSummary: "Every day at 08:00",
      requiresPlugins: ["sample"],
    });
  });

  it("a graph that cannot be read is one problem, not a crash", () => {
    for (const bad of [null, 7, "x", {}, { nodes: "no", edges: [] }])
      expect(codes(validateGraph(bad, env))).toEqual(["error:malformed:"]);
    expect(codes(validateGraph({ nodes: [{ id: 5 }, null], edges: [{}] }, env))).toContain(
      "error:malformed:",
    );
  });

  it("an empty graph says it has no trigger", () => {
    const issues = validateGraph({ nodes: [], edges: [] }, env);
    expect(codes(issues)).toEqual(["error:no_trigger:"]);
    expect(issues[0]!.message).toMatch(/trigger/i);
  });

  it("two triggers, and a trigger with something leading in", () => {
    const g = graph([manual("a"), manual("b"), say("s")], [edge("a", "s"), edge("s", "b")]);
    const got = codes(validateGraph(g, env));
    expect(got).toContain("error:many_triggers:b");
    expect(got).toContain("error:trigger_has_input:b");
  });

  it("a loop is named step by step", () => {
    const g = graph(
      [manual(), say("a"), say("b"), say("c")],
      [edge("trigger", "a"), edge("a", "b"), edge("b", "c"), edge("c", "a")],
    );
    const cycle = validateGraph(g, env).find((i) => i.code === "cycle")!;
    expect(cycle.message).toMatch(/loop/);
    expect(cycle.message).toMatch(/→/);
    expect(cycle.nodeId).toBeDefined();
  });

  it("an unconnected step, a self connection, a double connection, an edge to nowhere", () => {
    const g = graph(
      [manual(), say("a"), say("lost")],
      [
        edge("trigger", "a"),
        { id: "dup", source: "trigger", target: "a" },
        { id: "self", source: "a", target: "a" },
        { id: "void", source: "a", target: "ghost" },
      ],
    );
    const issues = validateGraph(g, env);
    expect(codes(issues)).toContain("error:unreachable:lost");
    expect(
      issues
        .filter((i) => i.code === "bad_edge")
        .map((i) => i.edgeId)
        .sort(),
    ).toEqual(["dup", "void"]);
    expect(issues.find((i) => i.edgeId === "self")).toMatchObject({ code: "cycle", nodeId: "a" });
    expect(issues.find((i) => i.edgeId === "void")!.message).toMatch(/"ghost"/);
  });

  it("a port the step does not have", () => {
    const g = graph(
      [manual(), node("check", "core.branch", { left: "a", op: "eq", right: "a" }), say("s")],
      [edge("trigger", "check"), edge("check:maybe", "s")],
    );
    const issue = validateGraph(g, env).find((i) => i.code === "bad_edge")!;
    expect(issue.message).toMatch(/"maybe"/);
    expect(issue.message).toMatch(/"true" and "false"/);
  });

  it("an unknown step type names the plugin that would bring it", () => {
    const g = chain([manual(), node("post", "slack.send", { place: "x", text: "y" })]);
    const issue = validateGraph(g, env).find((i) => i.code === "unknown_type")!;
    expect(issue.nodeId).toBe("post");
    expect(issue.message).toMatch(/slack/);
  });

  it("settings are checked against the step type, field by field", () => {
    const g = chain([
      node("when", "core.schedule", { at: "at dawn" }),
      node("find", "core.call_tool", { tool: "sample_lookup", input: { limit: "many" } }),
      node("ask", "core.prompt_agent", { agentId: randomUUID(), prompt: "" }),
      node("check", "core.branch", { left: "a", op: "roughly" }),
      node("gone", "core.call_tool", { tool: "nope_tool" }),
      node("extra", "core.send_message", { text: "x", colour: "red" }),
    ]);
    const issues = errors(validateGraph(g, env)).filter((i) => i.code === "invalid_config");
    const by = (id: string) => issues.filter((i) => i.nodeId === id);
    expect(by("when")[0]!.message).toMatch(/daily 08:00/);
    expect(by("when")[0]!.field).toBe("at");
    expect(
      by("find")
        .map((i) => i.field)
        .sort(),
    ).toEqual(["input.limit", "input.q"]);
    expect(by("ask").some((i) => /agent/i.test(i.message))).toBe(true);
    expect(by("ask").some((i) => i.field === "prompt")).toBe(true);
    expect(by("check")[0]!.field).toBe("op");
    expect(by("gone")[0]!.message).toMatch(/nope_tool/);
    expect(by("extra")[0]!.message).toMatch(/colour/);
    for (const i of issues) expect(i.message).not.toMatch(/ZodError|invalid_type|\[object/);
  });

  it("retry settings out of range", () => {
    const g = chain([
      manual(),
      node("s", "core.send_message", { text: "x" }, { policy: { retries: 99 } }),
    ]);
    expect(codes(validateGraph(g, env))).toContain("error:invalid_policy:s");
  });

  it("references: not a reference, unknown step, not upstream, itself, unknown field", () => {
    const g = graph(
      [
        manual(),
        node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "{{trigger.text}}" } }),
        say("a", "{{ 1 + 1 }}"),
        say("b", "{{ghost.output.x}}"),
        say("c", "{{d.output.messageId}}"),
        say("d", "{{d.output.messageId}}"),
        say("e", "{{find.output.total}} {{trigger.nope}}"),
        say("ok", "{{find.output.count}} {{find.output.items.0}} {{trigger.by}} {{now}}"),
      ],
      [edge("trigger", "find"), ...["a", "b", "c", "d", "e", "ok"].map((id) => edge("find", id))],
    );
    const issues = validateGraph(g, env);
    const of = (id: string) => issues.filter((i) => i.nodeId === id);
    expect(of("a")[0]).toMatchObject({ code: "invalid_template", field: "text" });
    expect(of("b")[0]!.message).toMatch(/no step with the id "ghost"/);
    expect(of("c")[0]).toMatchObject({ code: "not_upstream" });
    expect(of("c")[0]!.message).toMatch(/does not run before it/);
    expect(of("d")[0]!.message).toMatch(/its own result/);
    expect(
      of("e")
        .map((i) => `${i.severity}:${i.code}`)
        .sort(),
    ).toEqual(["error:unknown_field", "warning:unknown_field"]);
    expect(of("e").find((i) => i.severity === "error")!.message).toMatch(/It offers: .*count/);
    expect(of("ok")).toEqual([]);
    expect(of("find")).toEqual([]);
  });

  it("a trigger alone is a warning: it can be saved, and a run would do nothing", () => {
    const issues = validateGraph(graph([manual()], []), env);
    expect(codes(issues)).toEqual(["warning:nothing_to_do:trigger"]);
    expect(isRunnable(issues)).toBe(true);
  });

  it("too many steps", () => {
    const nodes = [manual(), ...Array.from({ length: 100 }, (_, i) => say(`s${i}`))];
    const g = graph(
      nodes,
      nodes.slice(1).map((n) => edge("trigger", n.id)),
    );
    expect(validateGraph(g, env).some((i) => i.code === "too_large")).toBe(true);
  });

  it("every message is a sentence for a person", () => {
    const g = graph(
      [manual("a"), manual("b"), node("x", "nope.type"), node("BAD ID", "core.send_message", {})],
      [edge("a", "x"), edge("x", "a"), { id: "e", source: "x", target: "zz" }],
    );
    const issues = validateGraph(g, env);
    expect(issues.length).toBeGreaterThan(4);
    for (const i of issues) {
      expect(i.message).toMatch(/^[A-Z"].*[.!?)]$/s);
      expect(i.message).not.toMatch(/undefined|\[object|ZodError/);
    }
  });
});
