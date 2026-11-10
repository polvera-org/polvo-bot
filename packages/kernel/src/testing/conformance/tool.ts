// Tool provider conformance. A plugin runs this for each tool it registers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { Services, SpaceRef } from "../../kernel.js";
import { canonicalJson } from "../../points/bundle.js";
import { cardSchema } from "../../points/run-events.js";
import {
  TOOL_EFFECTS,
  TOOL_NAME_RE,
  type ConfirmRequest,
  type ToolCallContext,
  type ToolDef,
  type ToolEmit,
} from "../../points/tool.js";
import { createFakeSecrets } from "../fake-secrets.js";
import { createFakeServices } from "../fake-services.js";
import { testSpace } from "../host.js";
import { createMemoryLogger } from "../logger.js";
import { check, type ConformanceCase } from "./core.js";

/** A ToolCallContext over fakes, and what the tool emitted through it. */
export function createToolContext(over: Partial<ToolCallContext> = {}): {
  ctx: ToolCallContext;
  emitted: ToolEmit[];
} {
  const emitted: ToolEmit[] = [];
  const ctx: ToolCallContext = {
    callId: randomUUID(),
    space: testSpace(),
    origin: { kind: "owner", userId: "owner-1" },
    signal: new AbortController().signal,
    idempotencyKey: randomUUID(),
    secrets: createFakeSecrets(),
    services: createFakeServices().services,
    emit: (e) => void emitted.push(e),
    log: createMemoryLogger(),
    ...over,
  };
  return { ctx, emitted };
}

export interface ToolFixtures {
  /** An input the tool accepts. */
  input: unknown;
  /** An input the schema must reject. */
  invalidInput?: unknown;
  /** The owning plugin's id: the name must start with it (hyphens as underscores). Omit for host tools. */
  pluginId?: string;
  /** Fakes the tool needs: its secrets, the services it calls, a run. */
  context?: {
    space?: SpaceRef;
    services?: Services;
    secrets?: ToolCallContext["secrets"];
    run?: ToolCallContext["run"];
  };
  /** False when `execute` cannot run without the real outside service. Default true. */
  execute?: boolean;
  /** Secret values that must not appear in the output, a card or a progress line. */
  secrets?: string[];
  /**
   * Outward tools: another valid input with at least one different text value, as if the caller
   * changed its input after the owner approved `input`. The tool must act on what was approved.
   */
  changedInput?: unknown;
  /** What the tool did in its fake outside world (the messages it posted, the files it wrote). */
  effects?: () => unknown;
}

/** Every string anywhere in a JSON value. */
function strings(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof v === "string") out.add(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

const isConfirm = (v: ConfirmRequest | { blocked: string }): v is ConfirmRequest =>
  !("blocked" in v);

// Suites take tools of any schema; `ToolDef` alone is the widest form.
export function toolConformance(tool: ToolDef, fixtures: ToolFixtures): ConformanceCase[] {
  const label = `tool ${tool.name}`;
  const context = () => createToolContext({ ...fixtures.context });
  const parsedInput = (): unknown => tool.input.parse(fixtures.input);

  const cases: ConformanceCase[] = [
    check(`${label}: declares a valid name, title, description and effect`, () => {
      assert.match(tool.name, TOOL_NAME_RE);
      if (fixtures.pluginId) {
        const prefix = `${fixtures.pluginId.replaceAll("-", "_")}_`;
        assert.ok(tool.name.startsWith(prefix), `the name must start with "${prefix}"`);
      }
      assert.ok(tool.title.trim().length > 0, "title is empty");
      assert.ok(
        tool.description.trim().length >= 10,
        "the description is what the model reads; write one",
      );
      assert.ok(
        (TOOL_EFFECTS as readonly string[]).includes(tool.effect),
        `unknown effect ${tool.effect}`,
      );
      for (const s of tool.surface ?? [])
        assert.ok(s === "agent" || s === "automation", `unknown surface ${String(s)}`);
      assert.ok(
        (tool.credentialSlots ?? []).every((s) => typeof s === "string" && s.length > 0),
        "credentialSlots must be field keys",
      );
      if (tool.effect === "outward")
        assert.equal(typeof tool.confirm, "function", "an outward tool must define confirm()");
      return Promise.resolve();
    }),

    check(`${label}: input and output convert to JSON Schema`, () => {
      const input = z.toJSONSchema(tool.input, { io: "input" }) as { type?: string };
      assert.equal(
        input.type,
        "object",
        "the input schema must be an object: MCP tools take named arguments",
      );
      z.toJSONSchema(tool.output, { io: "output" });
      return Promise.resolve();
    }),

    check(`${label}: accepts the valid input and rejects the invalid one`, () => {
      const ok = tool.input.safeParse(fixtures.input);
      assert.ok(ok.success, `the fixture input was rejected: ${ok.error?.message}`);
      if (fixtures.invalidInput !== undefined)
        assert.ok(
          !tool.input.safeParse(fixtures.invalidInput).success,
          "the invalid fixture input was accepted",
        );
      return Promise.resolve();
    }),
  ];

  if (tool.estimateCost) {
    cases.push(
      check(`${label}: estimates cost in whole micro-USD`, () => {
        const estimate = tool.estimateCost!(parsedInput(), context().ctx);
        assert.ok(Number.isInteger(estimate) && estimate >= 0, `estimateCost returned ${estimate}`);
        return Promise.resolve();
      }),
    );
  }

  if (tool.confirm) {
    cases.push(
      check(`${label}: confirm describes the action and binds it`, async () => {
        const asked = await tool.confirm!(parsedInput(), context().ctx);
        if (!isConfirm(asked)) {
          assert.ok(asked.blocked.length > 0, "a blocked action must say why");
          return;
        }
        assert.ok(asked.action.trim().length > 0, "action is empty");
        assert.ok(asked.summary.trim().length > 0, "summary is empty");
        assert.notEqual(asked.binding, undefined, "confirm must return a binding");
        assert.deepEqual(
          JSON.parse(canonicalJson(asked.binding)),
          JSON.parse(JSON.stringify(asked.binding)),
          "the binding must be plain JSON: it is stored in the approval row",
        );
        for (const secret of fixtures.secrets ?? [])
          assert.ok(
            !JSON.stringify(asked).includes(secret),
            "a secret appears in the approval card",
          );
      }),
    );
  }

  if (fixtures.execute !== false) {
    cases.push(
      check(`${label}: execute returns an output that matches its schema`, async () => {
        const { ctx, emitted } = context();
        const input = parsedInput();
        if (tool.confirm) {
          const asked = await tool.confirm(input, ctx);
          if (!isConfirm(asked)) return; // blocked with this fixture: nothing to execute
          ctx.approved = { approvalId: randomUUID(), binding: structuredClone(asked.binding) };
        }
        const result = await tool.execute(input, ctx);
        const output = tool.output.safeParse(result.output);
        assert.ok(output.success, `the output does not match the schema: ${output.error?.message}`);
        if (result.costMicrousd !== undefined)
          assert.ok(
            Number.isInteger(result.costMicrousd) && result.costMicrousd >= 0,
            `costMicrousd is ${result.costMicrousd}`,
          );
        for (const e of emitted) {
          if (e.type === "card")
            assert.ok(
              cardSchema.safeParse(e.card).success,
              "an emitted card is not in the closed card set",
            );
          else assert.ok(e.message.length > 0, "an empty progress line");
        }
        const visible = JSON.stringify([output.data, emitted]);
        for (const secret of fixtures.secrets ?? [])
          assert.ok(
            !visible.includes(secret),
            "a secret appears in the output or in an emitted event",
          );
      }),
    );
  }
  if (tool.effect === "outward" && tool.confirm && fixtures.changedInput !== undefined) {
    cases.push(
      check(
        `${label}: acts on what was approved, not on input changed after approval`,
        async () => {
          const approvedInput = parsedInput();
          const changed = tool.input.safeParse(fixtures.changedInput);
          assert.ok(
            changed.success,
            `the changed fixture input was rejected: ${changed.error?.message}`,
          );
          const original = strings(approvedInput);
          const markers = [...strings(changed.data)].filter(
            (s) => s.length >= 3 && !original.has(s),
          );
          assert.ok(
            markers.length > 0,
            "changedInput must differ from input in at least one text value of 3 characters or more",
          );
          const asked = await tool.confirm!(approvedInput, context().ctx);
          if (!isConfirm(asked)) return; // blocked with this fixture: nothing is ever approved
          const askedChanged = await tool.confirm!(changed.data, context().ctx);
          if (isConfirm(askedChanged))
            assert.notEqual(
              canonicalJson(askedChanged.binding),
              canonicalJson(asked.binding),
              "the binding does not capture the input: a change after approval would go unnoticed",
            );
          const { ctx, emitted } = context();
          ctx.approved = { approvalId: randomUUID(), binding: structuredClone(asked.binding) };
          const snapshot = (): unknown => structuredClone(fixtures.effects?.() ?? null);
          const before = snapshot();
          let output: unknown = null;
          try {
            output = (await tool.execute(changed.data, ctx)).output;
          } catch {
            // Refusing the mismatch is fine too; acting on it is not.
          }
          const after = snapshot();
          // A list of effects (posted messages): only what this execution added.
          const added =
            Array.isArray(before) && Array.isArray(after) ? after.slice(before.length) : after;
          const seen = JSON.stringify([output, emitted, added]);
          for (const m of markers)
            assert.ok(
              !seen.includes(m),
              `the tool acted on input changed after approval ("${m}" reached its output or effects)`,
            );
        },
      ),
    );
  }
  return cases;
}
