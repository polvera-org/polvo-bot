// The Work loop's turns over HTTP (work loop first run design 2.6): the push a routine's turn in
// the owner's chat makes, which is quiet when it ends well only when its step says `notify: false`
// (the Work loop's). The goals are the agent's to read (#643): no route serves them.
import { getRun, getSession, listNodeRuns } from "@polvo/db";
import type { RunState } from "@polvo/kernel";
import { fakeScripts } from "@polvo/kernel/testing";
import { automationRunSchema, automationSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createNoticeSource } from "../src/push/notices.js";
import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("work loop pushes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let agentId: string;

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    const a = await call("POST", "/api/agents", { name: "Lead", harness: "fake", model: "fake-1" });
    expect(a.statusCode, a.body).toBe(201);
    agentId = a.json<{ id: string }>().id;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("the goals have no route of their own any more (#643)", async () => {
    expect((await call("GET", "/api/work-loop/goals")).statusCode).toBe(404);
  });

  /** Runs a routine whose one step asks the agent in its own chat, and answers the push it makes. */
  async function routineTurn(config: Record<string, unknown>, script = fakeScripts.reply("Nothing to start: no Ready issues.")) {
    const made = await call("POST", "/api/automations", {
      name: `Round ${Math.random().toString(36).slice(2, 7)}`,
      enabled: true,
      nodes: [
        { id: "when", type: "core.manual", kind: "trigger", label: "When I press run", config: {}, position: { x: 0, y: 0 } },
        { id: "ask", type: "core.prompt_agent", kind: "action", label: "Ask", config: { agentId, prompt: "Work loop round.", thread: "agent", ...config }, position: { x: 0, y: 120 } },
      ],
      edges: [{ id: "e1", source: "when", target: "ask" }],
    });
    expect(made.statusCode, made.body).toBe(201);
    const auto = automationSchema.parse(made.json());
    w.harness.script(script);
    const started = await call("POST", `/api/automations/${auto.id}/run`);
    expect(started.statusCode, started.body).toBe(201);
    const runId = automationRunSchema.parse(started.json()).id;
    const ref = await w.spaceRef(space);
    const done = await until(async () => {
      const r = automationRunSchema.parse((await call("GET", `/api/automation-runs/${runId}`)).json());
      return r.status === "running" || r.status === "queued" ? null : r;
    }, "the routine run", 20_000);
    const step = (await listNodeRuns(ref, runId)).find((n) => n.nodeId === "ask");
    expect(step?.agentRunId, JSON.stringify(done.nodes)).toBeTruthy();
    const run = await getRun(ref, step!.agentRunId!);
    // The chat the turn went to: the main one, or the one the step picked.
    const thread = (await getSession(ref, run!.sessionId))!.threadId!;
    const expected =
      config.thread === "chat" ? config.threadId : (await w.engine.threads.open(ref, agentId)).threadId;
    expect(thread).toBe(expected);
    const source = createNoticeSource({ engine: w.engine });
    return source.run({
      spaceId: space,
      sessionId: run!.sessionId,
      threadId: thread,
      runId: run!.id,
      state: run!.status as RunState,
      endReason: (run!.endReason ?? null) as never,
    });
  }

  it("a step with no notify pushes when its turn ends well: a Morning brief installed before the field", async () => {
    const got = await routineTurn({});
    expect(got?.notice).toMatchObject({ kind: "runs", title: "Lead is done", onlyWhenAway: true });
    expect((await routineTurn({ notify: true }))?.notice.title).toBe("Lead is done");
  });

  it("a step with notify false, as the Work loop's, is quiet when its turn ends well", async () => {
    expect(await routineTurn({ notify: false })).toBeNull();
  });

  it("a step that posts in a picked chat pushes as one in the main chat does, and opens that chat", async () => {
    const picked = (await w.engine.threads.create(await w.spaceRef(space), agentId, { title: "Work loop" })).threadId;
    const inPicked = { thread: "chat", threadId: picked };
    expect((await routineTurn(inPicked))?.notice).toMatchObject({
      title: "Lead is done",
      url: `/chat/${picked}?space=${encodeURIComponent(space)}`,
    });
    expect(await routineTurn({ ...inPicked, notify: false })).toBeNull();
    const failed = await routineTurn({ ...inPicked, notify: false }, fakeScripts.crash("the harness fell over"));
    expect(failed?.notice).toMatchObject({ title: "Lead couldn't finish", url: `/chat/${picked}?space=${encodeURIComponent(space)}` });
  });

  it("a routine's turn that fails still pushes, notify or not", async () => {
    for (const config of [{}, { notify: false }, { notify: true }]) {
      const got = await routineTurn(config, fakeScripts.crash("the harness fell over"));
      expect(got?.notice.title).toBe("Lead couldn't finish");
    }
  });
});
