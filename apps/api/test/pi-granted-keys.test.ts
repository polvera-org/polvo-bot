// #417: a pi run gets its agent's granted OpenRouter and OpenAI keys through the credential proxy,
// like other harnesses: the variables reach pi's commands past polvo's gate, and the prompt names
// each key. What is real: the engine (grants, env, prompt), the pi harness built as the plugin
// builds it, and polvo's gate as written to the run, loaded by the scripted pi (`fake-pi.mjs`,
// which records the env pi's commands get once the gate has loaded, and the prompt it was sent).
// No model and no provider is reached; every key is a fake.
//
// It lives in the API's tests: only @polvo/api may list a plugin (scripts/package-edges.mjs). It
// uses the engine's own test kit, as crabagent-cost.test.ts does.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { setAgentCredentials } from "@polvo/db";
import type { Harness, RunRequest } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { createPiHarness, fixedAuth } from "@polvo/plugin-pi";

import { owner, startEngine } from "../../../packages/engine/test/support/engine.js";
import type { TestEngine } from "../../../packages/engine/test/support/engine.js";
import { openTestDb, postgresReachable } from "../../../packages/engine/test/support/safety-db.js";
import type { TestDb } from "../../../packages/engine/test/support/safety-db.js";

const reachable = await postgresReachable();

const FAKE_PI = fileURLToPath(new URL("../../../packages/plugins/pi/test/fake-pi.mjs", import.meta.url));
// Fake keys: never a real one in a test.
const PI_KEY = "sk-ant-api03-pi-417-own-key-0123456789abcdef";
const OPENROUTER_KEY = "fake-openrouter-key-417-4f1c9a7e2b6d";
const OPENAI_KEY = "fake-openai-key-417-9d3e1b7c5a2f";
const TOKEN = /^polvo-cred-[0-9a-f]{64}$/;

const records = mkdtempSync(join(tmpdir(), "polvo-pi-417-"));
let n = 0;

/** What the fake pi recorded for a run: its commands' env once the gate loaded, and the prompt. */
function seen(file: string): { commandEnv: Record<string, string>; prompt: string } {
  const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  const loaded = lines.find((l) => "loaded" in l)?.loaded as { commandEnv: Record<string, string> };
  const prompt = lines.find((l) => "prompt" in l)?.prompt as string;
  return { commandEnv: loaded.commandEnv, prompt };
}

describe.skipIf(!reachable)("pi: a key granted to the agent, through the credential proxy (#417)", () => {
  let db: TestDb;
  let t: TestEngine;
  const recordOf = new Map<string, string>();

  beforeAll(async () => {
    db = await openTestDb();
    const space = await db.space();
    const pi = createPiHarness({
      bin: FAKE_PI,
      node: process.execPath,
      provider: "anthropic",
      auth: fixedAuth({ kind: "key", provider: "anthropic", value: PI_KEY }),
      approvals: "ask",
      permissions: { ask: () => Promise.resolve({ allow: false, message: "No." }), allowed: () => undefined },
      space,
      log: createMemoryLogger(),
      settleMs: 300,
    });
    // The fake's record file, added to the env the engine built.
    const recorded = (req: RunRequest): RunRequest => {
      const file = join(records, `run-${++n}.jsonl`);
      recordOf.set(req.runId, file);
      req.env = { ...req.env, FAKE_PI_RECORD: file };
      return req;
    };
    const harness: Harness = new Proxy(pi, {
      get(target, key, receiver) {
        if (key === "start") return (req: RunRequest) => target.start(recorded(req));
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    t = await startEngine({
      space,
      harnesses: [harness],
      secrets: [PI_KEY, OPENROUTER_KEY, OPENAI_KEY],
      // Nothing is sent through it here; the credential proxy needs an upstream to start.
      credentialUpstreamUrl: "http://127.0.0.1:9",
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
    rmSync(records, { recursive: true, force: true });
  });

  it("pi's commands get the OPENROUTER_* and OPENAI_* variables, the prompt names both keys; pi's own key is nowhere", async () => {
    const agent = await t.agent();
    const openrouter = await t.credentials.create(t.space, {
      label: "Team OpenRouter",
      allowedHosts: ["openrouter.ai"],
      secret: { type: "api_key", value: OPENROUTER_KEY },
    });
    const openai = await t.credentials.create(t.space, {
      label: "OpenAI",
      allowedHosts: ["api.openai.com"],
      secret: { type: "api_key", value: OPENAI_KEY },
    });
    await setAgentCredentials(t.space, agent.id, [openrouter.id, openai.id]);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "Use the key.", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`not started: ${JSON.stringify(sent)}`);
    const outcome = await t.done(sent.runId, 30_000);
    expect(outcome.state, JSON.stringify((await t.events(sent.runId)).slice(-4))).toBe("succeeded");

    const { commandEnv, prompt } = seen(recordOf.get(sent.runId)!);
    for (const provider of ["OPENROUTER", "OPENAI"]) {
      const base = commandEnv[`${provider}_BASE_URL`];
      expect(base, provider).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cred\/[0-9a-f]{16}\/v1$/);
      expect(commandEnv[`${provider}_API_BASE`]).toBe(base);
      expect(commandEnv[`${provider}_API_KEY`]).toMatch(TOKEN);
    }
    expect(prompt).toContain("\n- Team OpenRouter (openrouter.ai): `OPENROUTER_BASE_URL` (also `OPENROUTER_API_BASE`) + `OPENROUTER_API_KEY`");
    expect(prompt).toContain("\n- OpenAI (api.openai.com): `OPENAI_BASE_URL` (also `OPENAI_API_BASE`) + `OPENAI_API_KEY`");
    // Never a key: not pi's own, not a granted one, anywhere its commands could read.
    const all = JSON.stringify(commandEnv);
    for (const secret of [PI_KEY, OPENROUTER_KEY, OPENAI_KEY]) expect(all).not.toContain(secret);
    expect(commandEnv).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(commandEnv).not.toHaveProperty("POLVO_MODEL_PROXY_TOKEN");
    expect(commandEnv).not.toHaveProperty("POLVO_GATE_KEY_FILE");
  });
});
