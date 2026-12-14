// The Work loop's turns over HTTP (work loop first run design 2.6): the push a routine's turn in
// the owner's chat makes, which is quiet when it ends well only when its step says `notify: false`
// (the Work loop's). The goals are the agent's to read (#643): no route serves them.
import { MAIN_AGENT_REF } from "@polvo/base";
import { automationHash, editedSkillReason } from "@polvo/automations";
import { createAutomation, deleteAutomation, getAutomation, getRun, getSession, getSkill, inAgentsTx, listAutomations, listNodeRuns } from "@polvo/db";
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

  describe("an install upgraded from before the read steps (#643)", () => {
    const SKILL = "core/work-loop";
    const OLD_BODY = "# Run the work loop\n\nCall `work_status`. With no `work_status` among your tools, Can lead is off: say so and stop.";
    const v5 = {
      nodes: [
        { id: "when", type: "core.schedule", config: { at: "every 1h" }, position: { x: 0, y: 0 } },
        { id: "status", type: "core.call_tool", config: { tool: "work_status", input: { dailyChildCap: 8, requireGoals: true } }, position: { x: 0, y: 0 } },
        { id: "go", type: "core.branch", config: { left: "{{nodes.status.output.go}}", op: "eq", right: "true" }, position: { x: 0, y: 0 } },
        { id: "loop", type: "core.prompt_agent", config: { agentId: MAIN_AGENT_REF, thread: "agent", prompt: "Work loop. {{nodes.status.output.why}}" }, position: { x: 0, y: 0 } },
      ],
      edges: [
        { id: "e1", source: "when", target: "status" },
        { id: "e2", source: "status", target: "go" },
        { id: "e3", source: "go", target: "loop", sourcePort: "true" },
      ],
    };

    /** The v9 skill as the old release installed it; `edited`: the owner changed its text since. */
    async function oldSkill(edited: boolean): Promise<string> {
      const ref = await w.spaceRef(space);
      return inAgentsTx(ref, async (tx) => {
        const fields = {
          description: "Run the work loop.",
          body: OLD_BODY,
          files: [],
          sourceVersion: "9",
          sourceHash: "hash-of-v9",
          contentHash: edited ? "hash-of-the-owners-text" : "hash-of-v9",
        };
        const have = await tx.findSkillBySource("bundles", SKILL);
        if (have) {
          await tx.updateSkill(have.id, fields);
          return have.id;
        }
        return (await tx.createSkill({ name: "work-loop", sourcePlugin: "bundles", sourceKey: SKILL, ...fields })).id;
      });
    }

    /** The Work loop v5 as installed then, never edited, switched on. */
    async function oldLoop(): Promise<string> {
      const ref = await w.spaceRef(space);
      // One copy per source in a space: the previous case's copy goes first.
      for (const a of await listAutomations(ref))
        if (a.sourceKey === "core/hourly-work-loop") await deleteAutomation(ref, a.id);
      const name = "Work loop";
      const hash = automationHash({ name, description: "", graph: v5 });
      const row = await createAutomation(ref, {
        name,
        description: "",
        enabled: true,
        graph: v5,
        triggerType: "core.schedule",
        sourcePlugin: "bundles",
        sourceKey: "core/hourly-work-loop",
        sourceVersion: "5",
        sourceHash: hash,
        contentHash: hash,
        updatedBy: null,
        enabledBy: null,
      });
      return row.id;
    }

    const latest = () => w.deps.catalog.bundle.skills.find((x) => x.key === SKILL)!;

    it("an untouched v9 skill comes up to date with the routine, so the loop never runs under the old one", async () => {
      const skillId = await oldSkill(false);
      const loopId = await oldLoop();
      const ref = await w.spaceRef(space);
      await w.automations.openSpace(ref);
      const skill = (await getSkill(ref, skillId))!;
      expect(skill.sourceVersion).toBe(String(latest().version));
      expect(Number(skill.sourceVersion)).toBeGreaterThanOrEqual(10);
      expect(skill.body).toBe(latest().body);
      expect(skill.body).not.toContain("work_status");
      expect(skill.contentHash).toBe(skill.sourceHash);
      const loop = (await getAutomation(ref, loopId))!;
      expect([loop.sourceVersion, loop.enabled]).toEqual(["6", true]);
    });

    it("a v9 skill the owner edited is kept, and the updated routine is switched off with a reason naming it", async () => {
      const skillId = await oldSkill(true);
      const loopId = await oldLoop();
      const ref = await w.spaceRef(space);
      await w.automations.openSpace(ref);
      const skill = (await getSkill(ref, skillId))!;
      expect([skill.sourceVersion, skill.body]).toEqual(["9", OLD_BODY]);
      const loop = (await getAutomation(ref, loopId))!;
      expect([loop.sourceVersion, loop.enabled, loop.disabledReason]).toEqual(["6", false, editedSkillReason([skill.name])]);
    });
  });
});
