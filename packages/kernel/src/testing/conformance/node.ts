// Automation node conformance, for triggers and actions.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { Services, SpaceRef } from "../../kernel.js";
import { DEFAULT_PORT, nodePolicySchema } from "../../points/graph.js";
import {
  NODE_TYPE_RE,
  type NodeResult,
  type NodeRunContext,
  type NodeType,
  type TriggerContext,
  type WaitRef,
} from "../../points/node.js";
import { createFakeServices } from "../fake-services.js";
import { testSpace } from "../host.js";
import { createMemoryLogger } from "../logger.js";
import { check, until, type ConformanceCase } from "./core.js";

export interface NodeFixtures {
  /** A config the node accepts, with templates already resolved. */
  config: unknown;
  /** A config the schema must reject. */
  invalidConfig?: unknown;
  /** The owning plugin's id: the type must start with `<id>.`. Use `core` for host nodes. */
  pluginId?: string;
  /** Default: fresh fakes from `createFakeServices()`. */
  services?: Services;
  space?: SpaceRef;
  /** Actions: the trigger payload the node sees. */
  trigger?: unknown;
  /** Actions: false when `run` cannot work without the real outside service. Default true. */
  run?: boolean;
  /**
   * Actions that answer `waiting`: make what they wait on happen (approve the approval, finish the
   * run), so the suite can call `resume` and expect a final result.
   */
  settle?: (wait: WaitRef) => Promise<void>;
  /** Triggers: make the outside world produce one event the armed trigger fires on. */
  stimulate?: () => Promise<void>;
}

/** A NodeRunContext over fakes. */
export function createNodeRunContext<C>(
  config: C,
  over: Partial<NodeRunContext<C>> = {},
): NodeRunContext<C> {
  const automationRunId = over.automationRunId ?? randomUUID();
  const nodeId = over.nodeId ?? "node_a";
  const attempt = over.attempt ?? 1;
  return {
    space: testSpace(),
    automation: { id: randomUUID(), name: "Test automation" },
    automationRunId,
    nodeId,
    attempt,
    idempotencyKey: `${automationRunId}:${nodeId}:${attempt}`,
    config,
    trigger: {},
    services: createFakeServices().services,
    signal: new AbortController().signal,
    log: createMemoryLogger(),
    ...over,
  };
}

function assertResult(node: NodeType, result: NodeResult<unknown>): void {
  if (result.status === "succeeded") {
    const out = node.output.safeParse(result.output);
    assert.ok(out.success, `the output does not match the schema: ${out.error?.message}`);
    assert.ok(
      JSON.stringify(result.output).length <= 64 * 1024,
      "a node output is at most 64 KB; move bulk data to tables",
    );
    assert.ok(
      (node.ports ?? [DEFAULT_PORT]).includes(result.port ?? DEFAULT_PORT),
      `port "${result.port}" is not one of the node's ports`,
    );
    if (result.costMicrousd !== undefined)
      assert.ok(
        Number.isInteger(result.costMicrousd) && result.costMicrousd >= 0,
        `costMicrousd is ${result.costMicrousd}`,
      );
  } else if (result.status === "waiting") {
    assert.equal(
      typeof node.resume,
      "function",
      "a node that answers waiting must define resume()",
    );
    assert.ok(
      ["approval", "run", "until"].includes(result.wait.kind) && result.wait.ref.length > 0,
      "the wait reference is malformed",
    );
    if (result.wait.kind === "until")
      assert.ok(!Number.isNaN(Date.parse(result.wait.ref)), "an until wait takes an ISO time");
  } else {
    assert.equal(result.status, "failed");
    assert.ok(result.error.length > 0, "a failed node must say why");
  }
}

// Suites take nodes of any config and output; `NodeType` alone is the widest form.
export function nodeConformance(node: NodeType, fixtures: NodeFixtures): ConformanceCase[] {
  const label = `node ${node.type}`;
  const cases: ConformanceCase[] = [
    check(`${label}: declares a valid type, kind, label, ports and policy`, () => {
      assert.match(node.type, NODE_TYPE_RE);
      if (fixtures.pluginId)
        assert.ok(
          node.type.startsWith(`${fixtures.pluginId}.`),
          `the type must start with "${fixtures.pluginId}."`,
        );
      assert.ok(node.label.trim().length > 0, "label is empty");
      assert.ok(node.description.trim().length > 0, "description is empty");
      if (node.kind === "trigger") {
        assert.ok(
          node.arm && !node.run && !node.resume,
          "a trigger defines arm() and neither run() nor resume()",
        );
      } else {
        assert.equal(node.kind, "action");
        assert.ok(node.run && !node.arm, "an action defines run() and no arm()");
      }
      if (node.ports) {
        assert.ok(
          node.ports.length > 0 && node.ports.every((p) => p.length > 0),
          "ports must be non-empty names",
        );
        assert.equal(new Set(node.ports).size, node.ports.length, "ports must be unique");
      }
      if (node.policy)
        assert.ok(nodePolicySchema.safeParse(node.policy).success, "policy is malformed");
      return Promise.resolve();
    }),

    check(`${label}: config and output convert to JSON Schema`, () => {
      const config = z.toJSONSchema(node.config, { io: "input" }) as { type?: string };
      assert.equal(
        config.type,
        "object",
        "the config schema must be an object: the editor builds a form from it",
      );
      z.toJSONSchema(node.output, { io: "output" });
      return Promise.resolve();
    }),

    check(`${label}: accepts the valid config and rejects the invalid one`, () => {
      const ok = node.config.safeParse(fixtures.config);
      assert.ok(ok.success, `the fixture config was rejected: ${ok.error?.message}`);
      if (fixtures.invalidConfig !== undefined)
        assert.ok(
          !node.config.safeParse(fixtures.invalidConfig).success,
          "the invalid fixture config was accepted",
        );
      if (node.summarize) {
        const line = node.summarize(ok.data);
        assert.ok(
          typeof line === "string" && line.length > 0 && line.length <= 140 && !line.includes("\n"),
          "summarize must give one short line",
        );
      }
      return Promise.resolve();
    }),
  ];

  if (node.kind === "action" && fixtures.run !== false) {
    cases.push(
      check(`${label}: run answers with a valid result`, async () => {
        const ctx = createNodeRunContext(node.config.parse(fixtures.config), {
          ...(fixtures.services ? { services: fixtures.services } : {}),
          ...(fixtures.space ? { space: fixtures.space } : {}),
          ...(fixtures.trigger !== undefined ? { trigger: fixtures.trigger } : {}),
        });
        let result = await node.run!(ctx);
        assertResult(node, result);
        if (result.status === "waiting" && fixtures.settle) {
          await fixtures.settle(result.wait);
          result = await node.resume!(ctx, result.wait);
          assertResult(node, result);
          assert.notEqual(
            result.status,
            "waiting",
            "still waiting after what it waited on was settled",
          );
        }
      }),
    );
  }

  if (node.kind === "trigger") {
    cases.push(
      check(`${label}: arms, fires with a key, and stops after dispose`, async () => {
        const fired: { key: string; payload: unknown }[] = [];
        const ctx: TriggerContext<unknown> = {
          space: fixtures.space ?? testSpace(),
          automation: { id: randomUUID(), name: "Test automation" },
          config: node.config.parse(fixtures.config),
          services: fixtures.services ?? createFakeServices().services,
          fire: (e) => {
            fired.push(e);
            return Promise.resolve();
          },
        };
        const armed = await node.arm!(ctx);
        assert.equal(typeof armed.dispose, "function", "arm must return a disposer");
        try {
          if (fixtures.stimulate) {
            await fixtures.stimulate();
            assert.ok(
              await until(() => fired.length > 0),
              "the trigger did not fire after the stimulus",
            );
            for (const f of fired) {
              assert.ok(
                typeof f.key === "string" && f.key.length > 0,
                "fire needs a key: it makes the firing exactly-once",
              );
              const payload = node.output.safeParse(f.payload);
              assert.ok(
                payload.success,
                `the payload does not match the output schema: ${payload.error?.message}`,
              );
            }
          }
        } finally {
          await armed.dispose();
        }
        if (fixtures.stimulate) {
          const before = fired.length;
          await fixtures.stimulate();
          await new Promise((r) => setTimeout(r, 100));
          assert.equal(fired.length, before, "the trigger fired after it was disposed");
        }
      }),
    );
  }
  return cases;
}
