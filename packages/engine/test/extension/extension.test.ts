import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineTool } from "@polvo/kernel";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { getRun, getSession } from "@polvo/db";
import { z } from "zod";

import type { PullRequestProposals, RunScope } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "glpat-Zk39dLq81mPx04TvB7nR";

// A product extension reduced to its skeleton: a host tool that starts a child run under the
// calling run and answers with what the child said.
describe.skipIf(!reachable)("the extension point", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  const ending: { runId: string; state: string }[] = [];
  const children: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      secrets: [SECRET],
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
    t.engine.extend({
      name: "test-hand-off",
      hostTools: [
        {
          name: "test_hand_off",
          description: "Hands a task to another agent.",
          input: z.object({ agentId: z.string(), task: z.string() }),
          summarize: (i) => `Hand off: ${(i as { task: string }).task}`,
          available: (scope: RunScope) => scope.depth === 0,
          async call(raw, { scope }) {
            const input = raw as { agentId: string; task: string };
            if (input.task === "explode") throw new Error(`child blew up with ${SECRET}`);
            const started = await t.engine.runs.start(
              scope.space,
              {
                agentId: input.agentId,
                prompt: input.task,
                origin: { kind: "delegation", parentRunId: scope.runId },
              },
              // The child may use what the parent may use, and nothing more.
              {
                parent: scope,
                grants: {
                  tools: scope.grants.tools.filter((n) => n !== "test_hand_off"),
                  credentials: [],
                },
              },
            );
            children.push(started.runId);
            const outcome = await t.engine.runs.wait(scope.space, started.runId, {
              timeoutMs: 10_000,
            });
            return { ok: true, output: { state: outcome?.state, summary: outcome?.summary } };
          },
        },
      ],
      onRunEnding(scope, end) {
        ending.push({ runId: scope.runId, state: end.state });
        return Promise.resolve();
      },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("refuses a second extension of the same name and the proxy's own tool names", () => {
    expect(() => t.engine.extend({ name: "test-hand-off" })).toThrow();
    for (const name of ["wait", "permission", "test_hand_off"])
      expect(() =>
        t.engine.extend({
          name: `other-${name}`,
          hostTools: [
            {
              name,
              description: "x",
              input: z.object({}),
              call: () => Promise.resolve({ ok: true, output: {} }),
            },
          ],
        }),
      ).toThrow();
  });

  it("takes one provider of pull request proposals: a second one throws at extend", () => {
    const never = () => Promise.reject(new Error("not called in this test"));
    const pullRequests: PullRequestProposals = {
      refuse: never,
      propose: never,
      approveFromCard: never,
    };
    t.engine.extend({ name: "test-proposals", pullRequests });
    expect(() => t.engine.extend({ name: "other-proposals", pullRequests })).toThrow(
      'pull request proposals are already provided by "test-proposals"',
    );
    // Refused whole: the name is still free for an extension without them.
    expect(() => t.engine.extend({ name: "other-proposals" })).not.toThrow();
  });

  it("serves a host tool through the proxy, and a child run rolls its cost up to its parent", async () => {
    const lead = await t.agent({ name: "Lead", allowedTools: ["test_read"] });
    const helper = await t.agent({ name: "Helper", allowedTools: ["test_read"] });
    const ref = await t.engine.threads.open(t.space, lead.id);
    fake.script(fakeScripts.appTool("test_hand_off", { agentId: helper.id, task: "count the files" }, "The helper counted."));
    fake.script(fakeScripts.reply("12 files", { costMicrousd: 40_000 }));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "go",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    expect((await t.done(sent.runId)).state).toBe("succeeded");

    const parentReq = fake.runs.find((r) => r.runId === sent.runId)!;
    expect(parentReq.mcp!.tools.sort()).toEqual(["test_hand_off", "test_read", "wait"]);
    expect(fake.toolResults.at(-1)).toMatchObject({
      ok: true,
      payload: { state: "succeeded", summary: "12 files" },
    });
    expect(children).toHaveLength(1);
    const child = (await getRun(t.space, children[0]!))!;
    const parent = (await getRun(t.space, sent.runId))!;
    expect(child).toMatchObject({
      parentRunId: parent.id,
      rootRunId: parent.id,
      depth: 1,
      agentId: helper.id,
      status: "succeeded",
      threadId: null,
      grants: { tools: ["test_read"] },
    });
    expect(await getSession(t.space, child.sessionId)).toMatchObject({
      parentSessionId: ref.sessionId,
      depth: 1,
      threadId: null,
    });
    // Depth 1 is not offered the tool again, and its own cost is counted once, upwards.
    const childReq = fake.runs.find((r) => r.runId === child.id)!;
    expect(childReq.mcp!.tools.sort()).toEqual(["test_read", "wait"]);
    expect(child.costMicrousd).toBe(40_000);
    expect(parent.delegatedCostMicrousd).toBe(40_000);
    const events = await t.events(sent.runId);
    assertRunLog(events);
    const report = events.find((e) => e.type === "report");
    expect(report?.type === "report" && report.report.costMicrousd).toBe(
      parent.costMicrousd + parent.toolCostMicrousd + 40_000,
    );
    expect(events.find((e) => e.type === "tool.started")).toMatchObject({
      name: "test_hand_off",
      summary: "Hand off: count the files",
      kind: "app",
    });
    assertRunLog(await t.events(child.id));
    // Both runs told the extension they were ending, the child first.
    expect(ending.map((e) => e.runId)).toEqual([child.id, parent.id]);
  });

  it("turns a throwing host tool into an error the agent can read, without the secret", async () => {
    const lead = await t.agent({ name: "Lead 2" });
    const ref = await t.engine.threads.open(t.space, lead.id);
    fake.script(fakeScripts.appTool("test_hand_off", { agentId: lead.id, task: "explode" }));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "go",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    expect((await t.done(sent.runId)).state).toBe("succeeded");
    const result = fake.toolResults.at(-1)!;
    expect(result).toMatchObject({ ok: false, payload: { status: "error" } });
    expect(JSON.stringify(result.response)).toContain("child blew up");
    const events = await t.events(sent.runId);
    expect(JSON.stringify([result.response, events])).not.toContain(SECRET);
    expect(events.find((e) => e.type === "tool.finished")).toMatchObject({
      name: "test_hand_off",
      ok: false,
    });
  });
});
