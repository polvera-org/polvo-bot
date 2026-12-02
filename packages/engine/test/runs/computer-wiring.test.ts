// The agent's computer as the runner wires it (design 2, 3, 7): with POLVO_COMPUTER on, a run that
// is not a computer run is built exactly as with it off. These engines run without isolation, so
// no run is ever a computer run here (development mode never is); the table itself is pinned in
// runs/computer.test.ts. A computer run's context line (`COMPUTER_RUN_LINE`) is pinned in
// runs/computer-instructions.test.ts; here, that no other run is given it.
import { execFileSync } from "node:child_process";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_BIN_DIR } from "@polvo/kernel/harness";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import type { RunEvent, RunRequest } from "@polvo/kernel";

import type { EngineConfig } from "../../src/index.js";
import { COMPUTER_RUN_LINE } from "../../src/runs/instructions.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const notices = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === "notice" && e.code === "autonomy" ? [e.message] : []));

describe.skipIf(!reachable)("the agent's computer, as the runner wires it", () => {
  let db: TestDb;
  const engines: TestEngine[] = [];

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    for (const t of engines) await t.dispose();
    await db?.cleanup();
  });

  async function boot(harness: FakeHarness, config: Partial<EngineConfig> = {}) {
    const t = await startEngine({ space: await db.space(), harnesses: [harness], config });
    engines.push(t);
    return t;
  }

  async function runOnce(t: TestEngine, harness: FakeHarness, autonomy: boolean) {
    const agent = await t.agent({ harness: harness.id, autonomy });
    const ws = await t.workspace();
    harness.script(fakeScripts.reply("ok"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Fix it.",
      origin: owner(t.ownerId),
      workspaceId: ws.id,
    });
    await t.done(started.runId);
    const req: RunRequest = harness.calls.find((c) => c.req.runId === started.runId)!.req;
    return {
      req,
      sessionId: started.sessionId,
      notices: notices(await t.events(started.runId)),
    };
  }

  it("switch on, development mode: a standard run, built as with the switch off", async () => {
    const off = createFakeHarness({ id: "computer-off", capabilities: { autonomy: true } });
    const on = createFakeHarness({ id: "computer-on", capabilities: { autonomy: true } });
    const a = await runOnce(await boot(off), off, true);
    const tOn = await boot(on, { computerOn: true });
    const b = await runOnce(tOn, on, true);

    for (const r of [a.req, b.req]) {
      expect(r.computer ?? null).toBeNull();
      expect(r.env.POLVO_BROKER_URL).toBeUndefined();
      expect(r.env.POLVO_BROKER_TOKEN_FILE).toBeUndefined();
      expect(r.env.npm_config_minimum_release_age).toBeUndefined();
      expect(r.env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      // G4: no tool home and no agent bin on a standard run's PATH.
      expect(r.env.PATH!.split(":")).not.toContain(AGENT_BIN_DIR);
      expect(r.env.PATH!.split(":").some((p) => p.startsWith(r.home))).toBe(false);
      expect(r.instructions).toContain("Leave your changes uncommitted");
      expect(r.instructions).not.toContain("This is your computer.");
      expect(r.context).not.toContain(COMPUTER_RUN_LINE);
    }
    expect(Object.keys(b.req.env).sort()).toEqual(Object.keys(a.req.env).sort());
    expect(b.req.network).toBe(a.req.network);
    expect(b.req.mcp?.tools ?? []).toEqual(a.req.mcp?.tools ?? []);
    // The chat says only what it said before: development mode never asks for a computer.
    expect(b.notices).toEqual(a.notices);
    expect(tOn.engine.runs.isComputerRun(b.sessionId)).toBe(false);
  });

  it("no broker token file is left in a standard run's folder", async () => {
    const h = createFakeHarness({ id: "computer-files" });
    const t = await boot(h, { computerOn: true });
    const { req } = await runOnce(t, h, false);
    expect(Object.values(req.env).some((v) => v.includes("broker-token"))).toBe(false);
  });

  it("switch on: an untrusted run is not told it is on its computer", async () => {
    const h = createFakeHarness({ id: "computer-untrusted", capabilities: { untrusted: true } });
    const t = await boot(h, { computerOn: true });
    const agent = await t.agent({ harness: h.id });
    const ws = await t.workspace();
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ws.sourcePath!, encoding: "utf8" }).trim();
    h.script(fakeScripts.reply("looks fine"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Review the change.",
      origin: owner(t.ownerId),
      profile: "untrusted",
      checkout: { workspaceId: ws.id, fetchRef: "refs/heads/main", sha, mode: "read" },
    });
    expect((await t.done(started.runId)).state).toBe("succeeded");
    const req = h.calls.find((c) => c.req.runId === started.runId)!.req;
    expect(req.profile).toBe("untrusted");
    expect(req.computer ?? null).toBeNull();
    expect(req.context).not.toContain(COMPUTER_RUN_LINE);
  });
});
