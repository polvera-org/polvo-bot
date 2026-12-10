// #359: a crabagent run on OpenAI stores what its tokens cost at OpenAI's list price, not at the
// engine's $15 / $75 fallback. What is real: the engine (run, estimator, meter, the stored run),
// the ACP base and the crabagent profile built from the plugin's settings. What is not: the agent
// is the scripted ACP agent in the binary's place, playing what crabagent sends for one prompt
// (a `usage_update` per model request, then the answer's `usage` with the cache counted apart).
//
// It lives in the API's tests: only @polvo/api may list a plugin (scripts/package-edges.mjs). It
// uses the engine's own test kit, as test/live/crabagent-mcp.test.ts does.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAcpHarness } from "@polvo/acp";
import { FAKE_ACP_PATH, fakeAcpScript, useFakeScript } from "@polvo/acp/testing";
import { getRun } from "@polvo/db";
import type { Harness, RunRequest } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { CRABAGENT_BIN, CRABAGENT_PROVIDER_MODELS, crabagentProfile, profileOptions } from "@polvo/plugin-crabagent";

import { owner, startEngine } from "../../../packages/engine/test/support/engine.js";
import type { TestEngine } from "../../../packages/engine/test/support/engine.js";
import { openTestDb, postgresReachable } from "../../../packages/engine/test/support/safety-db.js";
import type { TestDb } from "../../../packages/engine/test/support/safety-db.js";

const reachable = await postgresReachable();

/** The answer's tokens: uncached input, cache reads, cache writes (none on OpenAI here), output. */
const UNCACHED = 12_000;
const CACHE_READ = 85_000;
const OUTPUT = 3_000;
const MODEL = "gpt-6.2-sol";

/** What crabagent sends for one prompt on OpenAI: two model requests, then the answer. */
const turn = (withAnswerUsage: boolean) => [
  { update: { sessionUpdate: "usage_update", used: 40_000, _meta: { sandcrab: { usage: { inputTokens: 5_000, cachedReadTokens: 34_000, cachedWriteTokens: 0, outputTokens: 1_000, totalTokens: 40_000 } } }, size: 1_050_000 } },
  { update: { sessionUpdate: "usage_update", used: 60_000, _meta: { sandcrab: { usage: { inputTokens: 7_000, cachedReadTokens: 51_000, cachedWriteTokens: 0, outputTokens: 2_000, totalTokens: 60_000 } } }, size: 1_050_000 } },
  { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } },
  { stop: "end_turn", usage: withAnswerUsage ? { inputTokens: UNCACHED, outputTokens: OUTPUT, cachedReadTokens: CACHE_READ, cachedWriteTokens: 0 } : undefined },
];

describe.skipIf(!reachable)("crabagent on OpenAI: the run's cost at the model's list price (#359)", () => {
  let withAnswerUsage = true;
  let db: TestDb;
  let t: TestEngine;

  beforeAll(async () => {
    db = await openTestDb();
    const space = await db.space();
    // Its own sandbox: the run needs no model proxy, which the test engine does not start.
    const profile = crabagentProfile(profileOptions({ provider: "openai", backend: "libkrun" }));
    const acp = createAcpHarness(profile, {
      bins: { [CRABAGENT_BIN]: FAKE_ACP_PATH },
      auth: (fn) => fn({ kind: "secret", value: "sk-test-not-a-key" }),
      approvals: "ask",
      permissions: { ask: () => Promise.resolve({ allow: false, message: "No." }), allowed: () => undefined },
      space,
      log: createMemoryLogger(),
      settleMs: 300,
    });
    const harness: Harness = new Proxy(acp, {
      get(target, key, receiver) {
        if (key === "start") return (req: RunRequest) => target.start(useFakeScript(req, fakeAcpScript(profile, turn(withAnswerUsage))));
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    t = await startEngine({ space, harnesses: [harness] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it.each([true, false])("prices cache reads with final usage present = %s", async (present) => {
    withAnswerUsage = present;
    const agent = await t.agent({ model: MODEL });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "go", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`not started: ${JSON.stringify(sent)}`);
    const outcome = await t.done(sent.runId, 30_000);
    expect(outcome.state, JSON.stringify((await t.events(sent.runId)).slice(-4))).toBe("succeeded");

    // OpenAI's list price (developers.openai.com/api/docs/pricing, 2026-12-08), by hand:
    // 12,000 × $2 + 85,000 × $0.10 + 3,000 × $10 per million = $0.0625.
    const listUsd = (UNCACHED * 2 + CACHE_READ * 0.1 + OUTPUT * 10) / 1e6;
    expect(CRABAGENT_PROVIDER_MODELS.openai.find((m) => m.id === MODEL)!.price).toMatchObject({
      inputMicrousdPerMTok: 2_000_000,
      cacheReadMicrousdPerMTok: 100_000,
      outputMicrousdPerMTok: 10_000_000,
    });
    const run = await getRun(t.space, sent.runId);
    expect(run).toMatchObject({ inputTokens: UNCACHED + CACHE_READ, outputTokens: OUTPUT, costEstimated: true });
    // The margin: the estimate only rounds up to whole micro-USD, so it is the list price, or
    // at most 1 micro-USD above it.
    const cost = run!.costMicrousd;
    expect(cost).toBeGreaterThanOrEqual(Math.round(listUsd * 1e6));
    expect(cost - listUsd * 1e6).toBeLessThanOrEqual(1);
    // Before #359 the same run was priced at the $15 / $75 fallback: $1.6800, 27 times as much.
    expect(((UNCACHED + CACHE_READ) * 15 + OUTPUT * 75) / 1e6 / listUsd).toBeGreaterThan(26);
  });
});
