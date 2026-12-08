// How a key granted to an agent reaches its runs (AGT-5, docs/security.md "Keys granted to an
// agent"): as a credential id on the run's grants, which the app's own tools check before they
// use the key for the run. Never as an environment variable or anywhere else in what the harness
// is handed: the run's process can read and print its env, and a secret must never reach a
// transcript (docs/coding-standards.md, Secrets). The Keys & logins screen says the same.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRun, setAgentCredentials } from "@polvo/db";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { RunRequest } from "@polvo/kernel";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

// A fake key: never a real one in a test.
const FAKE_KEY = "fake-openrouter-key-4f1c9a7e2b6d";

describe.skipIf(!reachable)("a key granted to an agent", () => {
  let db: TestDb;
  let t: TestEngine;
  const harness = createFakeHarness();

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [harness] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("reaches its next run as a grant only, never in the run's env", async () => {
    const agent = await t.agent();
    const key = await t.credentials.create(t.space, {
      label: "OpenRouter",
      allowedHosts: ["openrouter.ai"],
      secret: { type: "api_key", value: FAKE_KEY },
    });
    await setAgentCredentials(t.space, agent.id, [key.id]);

    harness.script(fakeScripts.reply("ok"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Check the key.",
      origin: owner(t.ownerId),
    });
    await t.done(started.runId);

    // The run may use it: the app's tools find it on the run's grants.
    expect(await getRun(t.space, started.runId)).toMatchObject({
      grants: { credentials: [key.id] },
    });

    const req: RunRequest = harness.calls.find((c) => c.req.runId === started.runId)!.req;
    // No variable carries it, under any name, and its value is nowhere in what the harness got.
    expect(Object.keys(req.env).filter((k) => /openrouter|api_key/i.test(k))).toEqual([]);
    expect(Object.values(req.env).some((v) => v.includes(FAKE_KEY))).toBe(false);
    expect(JSON.stringify(req)).not.toContain(FAKE_KEY);
  });
});
