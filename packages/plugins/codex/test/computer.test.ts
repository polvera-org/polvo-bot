// Codex and the agent's computer: Codex replaces HOME with a per-run folder and what it passes on
// to a command is unchecked, so it cannot keep a computer run's guarantees (`@polvo/acp`
// computer.ts). A computer run, with or without the gate's yes, is refused before the spawn and
// never retried; the engine sends Codex none today (no `capabilities.autonomy`). Approvals on a
// standard run: `ask` is a card; a gate-approved run or `auto` with a run user is allow_once and
// a notice.
import { afterAll, describe, expect, it } from "vitest";

import { unasked } from "@polvo/acp";
import { asComputerRun, fakeAcpRecord, fakeAcpRequest } from "@polvo/acp/testing";
import type { RunRequest } from "@polvo/kernel";
import { collectRun, createMemoryLogger, removeRunDirs } from "@polvo/kernel/testing";

import { PROFILE, SHELL_CALL, harness, permissions, say, shellPermission } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const turn = [SHELL_CALL, shellPermission({ expectOption: "allow_once" }), say("Done."), { stop: "end_turn" }];
const request = (over: Partial<RunRequest> = {}) => fakeAcpRequest({ profile: PROFILE, turn, made, request: over });

describe("a computer run on Codex", () => {
  it.each([true, false])("is refused before the spawn, never retried (autonomy %s)", async (autonomy) => {
    const p = permissions();
    const req = asComputerRun(request(), { autonomy });
    const { events } = await collectRun(await harness({ over: { permissions: p } }).start(req));
    expect(events).toEqual([
      { kind: "error", message: expect.stringContaining("Codex cannot take a computer run yet") as unknown, fatal: true, retry: false },
    ]);
    expect(() => fakeAcpRecord(req)).toThrow();
    expect(p.asked).toEqual([]);
  });
});

describe("approvals on a standard run", () => {
  it("ask, not gate-approved: a card", async () => {
    const p = permissions();
    const { events } = await collectRun(await harness({ over: { permissions: p } }).start(request()));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(p.asked).toHaveLength(1);
    expect(p.allowedLog).toEqual([]);
  });

  it("gate-approved: allow_once and a notice, never asked", async () => {
    const p = permissions(false);
    const { events } = await collectRun(await harness({ over: { permissions: p } }).start(request({ autonomy: true })));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((r) => r.toolName)).toEqual(["shell"]);
  });

  it("auto: unasked only for a run with its own non-root user (no model-proxy route)", () => {
    const o = { approvals: "auto" as const, bins: {}, log: createMemoryLogger() };
    expect(unasked({ ...request(), runAs: { uid: 1500, gid: 1500 } }, o, PROFILE)).toBe(true);
    expect(unasked({ ...request(), runAs: null }, o, PROFILE)).toBe(false);
    expect(unasked({ ...request(), runAs: { uid: 1500, gid: 1500 } }, { ...o, approvals: "ask" }, PROFILE)).toBe(false);
  });
});
