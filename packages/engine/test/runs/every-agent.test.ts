import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineTool } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { getRun } from "@polvo/db";
import { z } from "zod";

import { runInstructions } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const readTool = (name: string, everyAgent: boolean) =>
  defineTool({
    name,
    title: name,
    description: "Reads.",
    input: z.object({}),
    output: z.object({}),
    effect: "read",
    everyAgent,
    execute: () => Promise.resolve({ output: {} }),
  });

describe.skipIf(!reachable)("tools granted to every agent", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      tools: [readTool("search_web", true), readTool("ask_web", true), readTool("test_read", false)],
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("a freshly made agent with no tools is granted search_web and ask_web, and told to use them", async () => {
    const agent = await t.agent({ name: "Fresh", allowedTools: [] });
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(fakeScripts.reply("ok"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "hi", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    expect((await t.done(sent.runId)).state).toBe("succeeded");

    const run = (await t.db((d) => getRun(d, sent.runId)))!;
    expect((run.grants as { tools: string[] }).tools.sort()).toEqual(["ask_web", "search_web"]);
    const req = fake.runs.find((r) => r.runId === sent.runId)!;
    expect(req.mcp!.tools.sort()).toEqual(["ask_web", "search_web", "wait"]);
    expect(req.instructions).toContain("mcp__polvo__search_web");
    expect(req.instructions).toContain("Do not use curl");
  });

  it("an agent's own tools come first and the every-agent tools are added once", async () => {
    const agent = await t.agent({ name: "Listed", allowedTools: ["test_read", "ask_web"] });
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(fakeScripts.reply("ok"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "hi", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    expect((await t.done(sent.runId)).state).toBe("succeeded");
    const run = (await t.db((d) => getRun(d, sent.runId)))!;
    expect((run.grants as { tools: string[] }).tools).toEqual(["test_read", "ask_web", "search_web"]);
  });
});

describe("the web line in the host instructions", () => {
  const base = {
    agent: { name: "Scout", slug: "scout", instructions: "" },
    ownerName: "Owner",
    session: { branch: null, summary: null },
    workspace: null,
    timezone: "UTC",
    now: new Date("2026-11-10T00:00:00Z"),
    hasTools: true,
    carrySummary: false,
  };

  it("names the web tools the run has, and says nothing about the web without them", () => {
    expect(runInstructions({ ...base, tools: ["search_web", "ask_web"] })).toMatch(/search_web.*ask_web/s);
    const onlyAsk = runInstructions({ ...base, tools: ["ask_web"] });
    expect(onlyAsk).toContain("mcp__polvo__ask_web");
    expect(onlyAsk).not.toContain("search_web");
    expect(runInstructions({ ...base, tools: [] })).not.toContain("curl");
    expect(runInstructions({ ...base, tools: ["search_web"], hasTools: false })).not.toContain("curl");
  });

  it("never sends the owner to a file path or a tool id, and a page maker always deploys a preview", () => {
    const plain = runInstructions({ ...base, tools: [] });
    expect(plain).toMatch(/Never tell them to open a file path or to edit settings by internal tool names/);
    expect(plain).not.toContain("page_deploy");
    // Links are the app's: an agent points to the card, never invents or retypes one (live: a
    // lead retyped Pixel's preview link wrong).
    expect(plain).toMatch(/Never invent a URL, and never type or retype a link from a teammate's report/);
    const maker = runInstructions({ ...base, tools: ["page_deploy", "page_publish"] });
    expect(maker).toMatch(/always finish with mcp__polvo__page_deploy/);
    expect(maker).toMatch(/point them to that card and never write a preview link yourself/);
    expect(maker).not.toMatch(/give the previewUrl/);
    expect(maker).toMatch(/private preview, not publishing, and needs no approval, even if you were told not to publish/);
  });
});
