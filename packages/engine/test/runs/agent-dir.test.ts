// A run is given its agent's own folder in the space's HOME (sandcrab adoption Q9): made before
// the run, named in its instructions, inside the HOME that stays the run's HOME. A folder that
// cannot be made leaves the line out and the run goes on.
import { lstatSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";

import { agentDirLine } from "../../src/runs/instructions.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("an agent's folder in the space's HOME", () => {
  let db: TestDb;
  let t: TestEngine;
  let harness: FakeHarness;
  let failMake = false;

  beforeAll(async () => {
    db = await openTestDb();
    harness = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [harness],
      workspaces: (w) => ({
        ...w,
        ensureAgentDir: async (o) => {
          if (failMake) throw new Error("EIO: the disk said no");
          return w.ensureAgentDir(o);
        },
      }),
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });
  beforeEach(() => {
    failMake = false;
  });

  const home = () => path.join(t.dataDir, "agent-home", t.space.schemaName.slice("space_".length));

  async function run(agentId: string) {
    harness.script(fakeScripts.reply("hi"));
    const ref = await t.engine.threads.open(t.space, agentId);
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "hello", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`the message was ${sent.kind}`);
    const outcome = await t.done(sent.runId);
    return { req: harness.runs.find((r) => r.runId === sent.runId)!, outcome };
  }

  it("is made in <HOME>/agents/<slug> and named in the instructions; HOME stays the space's", async () => {
    const agent = await t.agent({ name: "Ada" });
    const { req, outcome } = await run(agent.id);
    expect(outcome.state).toBe("succeeded");
    const dir = path.join(home(), "agents", agent.slug);
    expect(lstatSync(dir).isDirectory()).toBe(true);
    expect(req.home).toBe(home());
    expect(req.env.HOME).toBe(home());
    expect(req.instructions).toContain(agentDirLine(dir));
  });

  it("gives each agent of the space a folder of its own, beside the others", async () => {
    const ada = await t.agent({ name: "Ada two" });
    const bram = await t.agent({ name: "Bram" });
    const { req: a } = await run(ada.id);
    const { req: b } = await run(bram.id);
    expect(a.instructions).toContain(agentDirLine(path.join(home(), "agents", ada.slug)));
    expect(b.instructions).toContain(agentDirLine(path.join(home(), "agents", bram.slug)));
    expect(b.instructions).not.toContain(path.join(home(), "agents", ada.slug));
  });

  it("one that cannot be made is left out of the instructions; the run goes on", async () => {
    failMake = true;
    const agent = await t.agent({ name: "No folder" });
    const { req, outcome } = await run(agent.id);
    expect(outcome.state).toBe("succeeded");
    expect(req.instructions).not.toContain("Your own folder in this space's home folder");
    expect(
      t.log.entries.some((e) => /the agent's folder in the space's HOME could not be made/.test(e.msg)),
    ).toBe(true);
  });
});
