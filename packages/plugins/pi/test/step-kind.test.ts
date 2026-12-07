import { describe, expect, it } from "vitest";

import { piStepKind } from "../src/step-kind.js";

describe("piStepKind", () => {
  it("maps pi 1.8.0's built-in tools", () => {
    expect(piStepKind("bash")).toBe("terminal");
    expect(piStepKind("edit")).toBe("edit");
    expect(piStepKind("write")).toBe("edit");
    expect(piStepKind("read")).toBe("read");
    expect(piStepKind("grep")).toBe("search");
    expect(piStepKind("find")).toBe("search");
    expect(piStepKind("ls")).toBe("search");
  });

  it("polvo's app tools are app, whatever the tool", () => {
    expect(piStepKind("mcp__polvo__wait")).toBe("app");
    expect(piStepKind("mcp__polvo__send_message")).toBe("app");
  });

  it("anything else is other: another MCP server, a case change, an inherited key", () => {
    for (const name of [
      "mcp__github__search",
      "Bash",
      "codemode",
      "tool_search",
      "",
      "toString",
      "__proto__",
      "constructor",
    ])
      expect(piStepKind(name), name).toBe("other");
  });
});
