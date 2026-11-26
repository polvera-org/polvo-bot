// Antigravity and the agent's computer: agy runs with a per-run HOME and `--gemini-dir`, so the
// computer's HOME never reaches its commands, and it cannot keep a computer run's guarantees
// (`@polvo/acp` computer.ts). A computer run, with or without the gate's yes, is refused before the
// spawn and never retried; the engine sends agy none today (no `capabilities.autonomy`). Approvals
// on a standard run: `ask` is a card; a gate-approved run is allow_once and a notice.
import { afterAll, describe, expect, it } from "vitest";

import { createAcpHarness, type AcpPluginOptions } from "@polvo/acp";
import { asComputerRun, fakeAcpRecord, fakeAcpRequest } from "@polvo/acp/testing";
import type { RunRequest } from "@polvo/kernel";
import { collectRun, removeRunDirs } from "@polvo/kernel/testing";

import { antigravityProfile } from "../src/index.js";
import { AGY_CALLS, agyOptions, agyPermission, fakePermissions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const say = (text: string) => ({ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
const turn = [...agyPermission(AGY_CALLS.shell, { expect: "allow" }), say("notes.txt"), { stop: "end_turn" }];

function request(over: Partial<RunRequest> = {}) {
  // agy's JSON-RPC requests carry string ids.
  return fakeAcpRequest({ profile: antigravityProfile, turn, made, script: { stringIds: true }, request: over });
}

async function run(req: RunRequest, options: Partial<AcpPluginOptions> = {}) {
  return collectRun(await createAcpHarness(antigravityProfile, agyOptions(options)).start(req));
}

describe("a computer run on Antigravity", () => {
  it.each([true, false])("is refused before the spawn, never retried (autonomy %s)", async (autonomy) => {
    const permissions = fakePermissions();
    const req = asComputerRun(request(), { autonomy });
    const { events } = await run(req, { permissions });
    expect(events).toEqual([
      { kind: "error", message: expect.stringContaining("Antigravity cannot take a computer run yet") as unknown, fatal: true, retry: false },
    ]);
    expect(() => fakeAcpRecord(req)).toThrow();
    expect(permissions.asked).toEqual([]);
  });
});

describe("approvals on a standard run", () => {
  it("ask, not gate-approved: a card", async () => {
    const permissions = fakePermissions();
    const { events } = await run(request(), { permissions });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(permissions.asked).toHaveLength(1);
    expect(permissions.allowedLog).toEqual([]);
  });

  it("gate-approved: allow_once and a notice, never asked", async () => {
    const permissions = fakePermissions({ allow: false, message: "no" });
    const { events } = await run(request({ autonomy: true }), { permissions });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "notes.txt" });
    expect(permissions.asked).toEqual([]);
    expect(permissions.allowedLog.map((r) => r.toolName)).toEqual(["run_command"]);
  });
});
