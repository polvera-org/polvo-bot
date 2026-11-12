// The hooks `run-slots` adds to the extension point (design 8.3): `planRun`, `guide` and
// `spaceOpened`, each tested with a test extension.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineTool } from "@polvo/kernel";
import { createFakeHarness } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { getRun } from "@polvo/db";
import { z } from "zod";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("planRun, guide and spaceOpened", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  const order: string[] = [];
  const guided: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      tools: [
        defineTool({
          name: "test_read",
          title: "Read",
          description: "Echoes.",
          input: z.object({}),
          output: z.object({}),
          effect: "read",
          execute: () => Promise.resolve({ output: {} }),
        }),
      ],
    });
    // A throwing plan counts as null; the next extension's plan wins.
    t.engine.extend({
      name: "test-broken",
      planRun: () => {
        throw new Error("plan failed");
      },
      guide: () => {
        throw new Error("guide failed");
      },
      spaceOpened: () => Promise.reject(new Error("opened failed")),
    });
    t.engine.extend({
      name: "test-plan",
      planRun: (_space, { agent, session, origin }) => {
        expect(session.agentId).toBe(agent.id);
        expect(origin.kind).toBe("owner");
        return agent.name === "Granted"
          ? { grants: { tools: ["test_read"], credentials: [] } }
          : null;
      },
      guide: (scope) => {
        guided.push(scope.runId);
        return scope.agentName === "Guided" ? "GUIDE: report to the lead." : "";
      },
      recoverSpace: () => {
        order.push("recoverSpace");
        return Promise.resolve();
      },
      spaceOpened: () => {
        order.push("spaceOpened");
        return Promise.resolve();
      },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function run(agentId: string) {
    const ref = await t.engine.threads.open(t.space, agentId);
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "go",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    expect((await t.done(sent.runId)).state).toBe("succeeded");
    return sent.runId;
  }

  it("uses the plan's grants instead of the agent's own", async () => {
    const granted = await t.agent({ name: "Granted", allowedTools: [] });
    const plain = await t.agent({ name: "Plain", allowedTools: [] });
    const g = await run(granted.id);
    const p = await run(plain.id);
    expect(fake.runs.find((r) => r.runId === g)!.mcp!.tools).toContain("test_read");
    expect(fake.runs.find((r) => r.runId === p)!.mcp!.tools).not.toContain("test_read");
    expect(await t.db((d) => getRun(d, g))).toMatchObject({ grants: { tools: ["test_read"] } });
  });

  it("appends a guide to the end of the instructions, once per run", async () => {
    const guidedAgent = await t.agent({ name: "Guided" });
    const plain = await t.agent({ name: "Unguided" });
    const g = await run(guidedAgent.id);
    const p = await run(plain.id);
    const gi = fake.runs.find((r) => r.runId === g)!.instructions;
    expect(gi.endsWith("\n\nGUIDE: report to the lead.")).toBe(true);
    expect(fake.runs.find((r) => r.runId === p)!.instructions).not.toContain("GUIDE:");
    expect(guided.filter((id) => id === g)).toHaveLength(1);
  });

  it("calls spaceOpened after the engine's own recovery", async () => {
    order.length = 0;
    await t.engine.openSpace(t.space);
    expect(order).toEqual(["recoverSpace", "spaceOpened"]);
  });
});
