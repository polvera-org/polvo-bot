// A program's failed check is not kept for good: the next read of the programs runs it again, at
// most once per `RECHECK_FAILED_MS`. A passing check stands.
import { describe, expect, it } from "vitest";

import { agentProgramOption } from "@polvo/shared";

import { RECHECK_FAILED_MS, programOptions, recheckDue } from "../src/modules/agents/programs.js";

describe("recheckDue", () => {
  it("a passing check stands", () => {
    expect(recheckDue("s:ok", "ok", 0)).toBe(false);
    expect(recheckDue("s:ok", "ok", RECHECK_FAILED_MS * 10)).toBe(false);
  });

  it("a failing check is run again, then not before the wait is over", () => {
    expect(recheckDue("s:bad", "unavailable", 1_000)).toBe(true);
    expect(recheckDue("s:bad", "unavailable", 1_000 + RECHECK_FAILED_MS - 1)).toBe(false);
    expect(recheckDue("s:bad", "degraded", 1_000 + RECHECK_FAILED_MS)).toBe(true);
  });

  it("each space and plugin waits on its own, and a pass in between clears the wait", () => {
    expect(recheckDue("a:claude", "unavailable", 0)).toBe(true);
    expect(recheckDue("b:claude", "unavailable", 1)).toBe(true);
    expect(recheckDue("a:claude", "ok", 2)).toBe(false);
    expect(recheckDue("a:claude", "unavailable", 3)).toBe(true);
  });
});

describe("programOptions", () => {
  it("a program whose remembered check failed is checked again and shown ready when it passes", async () => {
    const remembered = { status: "unavailable", message: "The Claude Code CLI did not start (timed out)." };
    let checks = 0;
    const harness = { id: "claude", name: "Claude Code", capabilities: {}, models: () => Promise.resolve([]) };
    const deps = {
      log: { debug: () => undefined },
      kernel: {
        manifests: () => [{ id: "claude", name: "Claude Code", provides: ["harness"] }],
        status: () => [{ pluginId: "claude", enabled: true, health: remembered }],
        registry: () => ({ harnesses: () => [{ pluginId: "claude", value: harness }] }),
        health: () => {
          checks += 1;
          return Promise.resolve({ status: "ok", message: "" });
        },
        failures: { report: () => undefined },
      },
    };
    const space = { id: "recheck-space", schemaName: "space_x" };
    const [claude] = await programOptions(deps as never, space as never);
    expect(checks).toBe(1);
    expect(claude).toMatchObject({ id: "claude", enabled: true, ready: true, reason: null });
  });

  it("carries each model's window and compaction target, and leaves out one the wire cannot carry (#644)", async () => {
    const models = [
      { id: "long", name: "Long", tier: "balanced", contextWindowTokens: 4_000_000, compactAtPct: 40 },
      { id: "plain", name: "Plain", tier: "fast" },
      { id: "odd", name: "Odd", tier: "fast", contextWindowTokens: 1.5, compactAtPct: 0 },
      { id: "over", name: "Over", tier: "fast", compactAtPct: 101 },
    ];
    const harness = { id: "crabagent", name: "crabagent", capabilities: {}, models: () => Promise.resolve(models) };
    const deps = {
      log: { debug: () => undefined },
      kernel: {
        manifests: () => [{ id: "crabagent", name: "crabagent", provides: ["harness"] }],
        status: () => [{ pluginId: "crabagent", enabled: true, health: { status: "ok", message: "" } }],
        registry: () => ({ harnesses: () => [{ pluginId: "crabagent", value: harness }] }),
        health: () => Promise.resolve({ status: "ok", message: "" }),
        failures: { report: () => undefined },
      },
    };
    const [program] = await programOptions(deps as never, { id: "models-space", schemaName: "space_y" } as never);
    expect(agentProgramOption.parse(program).models).toStrictEqual([
      { id: "long", name: "Long", contextWindowTokens: 4_000_000, compactAtPct: 40 },
      { id: "plain", name: "Plain" },
      { id: "odd", name: "Odd" },
      { id: "over", name: "Over" },
    ]);
  });
});
