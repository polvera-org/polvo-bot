import { describe, expect, it } from "vitest";

import {
  TemplateError,
  collectTemplates,
  findTemplates,
  parseRef,
  resolveConfig,
  resolveString,
  type TemplateScope,
} from "../src/index.js";

const scope = (over: Partial<TemplateScope> = {}): TemplateScope => ({
  trigger: { text: "hello", by: "nic", nested: { n: 3 } },
  nodes: new Map([
    ["collect", { output: { items: [{ title: "a" }, { title: "b" }], count: 2, note: null } }],
    ["plain", { output: "just text" }],
  ]),
  absent: (id) => (id === "skipped_one" ? "was skipped in this run" : "has not produced a result"),
  automation: { name: "Digest" },
  run: { id: "run-1" },
  now: new Date("2026-11-09T12:00:00.000Z"),
  ...over,
});

describe("references", () => {
  it("reads both forms of a step reference", () => {
    expect(parseRef("nodes.collect.output.count")).toEqual({
      ref: { kind: "node", nodeId: "collect", path: ["count"] },
    });
    expect(parseRef("collect.output.items.0.title")).toEqual({
      ref: { kind: "node", nodeId: "collect", path: ["items", "0", "title"] },
    });
    expect(parseRef("trigger.text")).toEqual({ ref: { kind: "trigger", path: ["text"] } });
  });

  it.each([
    "collect",
    "collect.result",
    "nodes.collect",
    "trigger.__proto__",
    "collect.output.constructor.name",
    "process.env.HOME",
    "1 + 1",
    "trigger.text.toUpperCase()",
    "",
  ])("refuses %j with a sentence", (expr) => {
    const parsed = parseRef(expr);
    expect("problem" in parsed && parsed.problem.length > 10).toBe(true);
  });

  it("finds every reference in a text and where it sits in a config", () => {
    expect(
      findTemplates("a {{ trigger.text }} b {{collect.output.count}}").map((t) => t.raw),
    ).toEqual(["{{ trigger.text }}", "{{collect.output.count}}"]);
    const found = collectTemplates({ a: "x {{trigger.text}}", b: { c: ["{{now}}"] }, d: 4 });
    expect(found.map((t) => t.field.join("."))).toEqual(["a", "b.c.0"]);
  });
});

describe("filling in references", () => {
  it("a reference that is the whole value keeps its JSON type", () => {
    expect(resolveString("{{collect.output.items}}", scope())).toEqual([
      { title: "a" },
      { title: "b" },
    ]);
    expect(resolveString("{{ collect.output.count }}", scope())).toBe(2);
    expect(resolveString("{{collect.output.note}}", scope())).toBeNull();
    expect(resolveString("{{plain.output}}", scope())).toBe("just text");
  });

  it("inside a text everything becomes text", () => {
    expect(
      resolveString(
        "{{trigger.by}} found {{collect.output.count}}: {{collect.output.items.1.title}}",
        scope(),
      ),
    ).toBe("nic found 2: b");
    expect(resolveString("list: {{collect.output.items}}", scope())).toBe(
      'list: [{"title":"a"},{"title":"b"}]',
    );
    expect(resolveString("{{automation.name}} {{run.id}} {{now}}", scope())).toBe(
      "Digest run-1 2026-11-09T12:00:00.000Z",
    );
  });

  it("walks a whole config and leaves everything else alone", () => {
    const config = {
      tool: "x",
      input: { q: "{{trigger.text}}", n: 3, list: ["{{trigger.nested.n}}"] },
    };
    expect(resolveConfig(config, scope())).toEqual({
      tool: "x",
      input: { q: "hello", n: 3, list: [3] },
    });
  });

  it("a missing value is an error that names the reference and why", () => {
    expect(() => resolveString("{{collect.output.missing}}", scope())).toThrow(TemplateError);
    expect(() => resolveString("{{collect.output.missing}}", scope())).toThrow(
      /collect\.output\.missing/,
    );
    expect(() => resolveString("{{skipped_one.output.x}}", scope())).toThrow(
      /was skipped in this run/,
    );
    expect(() => resolveString("{{trigger.nope}}", scope())).toThrow(/nope/);
  });

  it("never evaluates code and never reaches a prototype", () => {
    const hostile = scope({ trigger: { text: "{{trigger.by}}", fn: "${process.exit(1)}" } });
    // A value that looks like a template is data: it is not filled in a second time.
    expect(resolveString("{{trigger.text}}", hostile)).toBe("{{trigger.by}}");
    expect(resolveString("say {{trigger.fn}}", hostile)).toBe("say ${process.exit(1)}");
    expect(() => resolveString("{{trigger.toString}}", hostile)).toThrow(TemplateError);
    expect(() => resolveString("{{trigger.text.length}}", hostile)).toThrow(TemplateError);
    expect(() => resolveString("{{trigger.__proto__}}", hostile)).toThrow();
    expect(() => resolveString("{{ 7 * 6 }}", hostile)).toThrow();
  });
});
