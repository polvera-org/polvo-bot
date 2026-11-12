// The research pipeline's shape (architecture 9.7), end to end: a schedule in the space's time
// zone fires seven stage steps in order, a markets branch runs beside them, an agent writes the
// digest and it lands in the routine's own thread. The stage tools are fakes with the real
// stages' names, policies and outputs.
import { definePlugin, defineTool, nodeFromTool, type NodeType, type ToolDef } from "@polvo/kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { edge, graph, node } from "./support/graphs.js";
import { detailOf, nodeOf, statuses } from "./support/run.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const STAGES = ["collect", "enrich", "cluster", "corroborate", "score", "dossier"] as const;
type Stage = (typeof STAGES)[number] | "markets";

/** What the fake stages did, in order, and how each should behave. */
interface Lab {
  calls: { stage: Stage; researchRunId: string | undefined; attempt: string }[];
  fail: Partial<Record<Stage, number>>; // how many times a stage fails before it works
}

function researchPlugin(lab: Lab) {
  const stageOutput = z.strictObject({
    researchRunId: z.string(),
    counts: z.record(z.string(), z.number()),
  });
  const stage = (name: Stage, costMicrousd: number): ToolDef =>
    defineTool({
      name: `research_${name}`,
      title: `Research: ${name}`,
      description: `The ${name} stage of the research pipeline.`,
      input: z.strictObject({ researchRunId: z.string().optional() }),
      output: stageOutput,
      effect: "write",
      execute: (input, ctx) => {
        lab.calls.push({
          stage: name,
          researchRunId: input.researchRunId,
          attempt: ctx.idempotencyKey,
        });
        const left = lab.fail[name] ?? 0;
        if (left > 0) {
          lab.fail[name] = left - 1;
          throw new Error(`${name}: the source did not answer`);
        }
        return Promise.resolve({
          output: {
            researchRunId: input.researchRunId ?? "rr-2031-03-03",
            counts: { [name]: lab.calls.filter((c) => c.stage === name).length * 10 },
          },
          costMicrousd,
        });
      },
    });
  const tools = [...STAGES, "markets" as const].map((s) =>
    stage(s, s === "enrich" ? 30_000 : 1_000),
  );
  const policy = (s: Stage) =>
    s === "collect" || s === "markets"
      ? { retries: 0, backoffMs: 5000, timeoutMs: 120_000, onFailure: "continue" as const }
      : s === "enrich"
        ? { retries: 2, backoffMs: 5000, timeoutMs: 120_000, onFailure: "stop" as const }
        : undefined;
  const nodes: NodeType[] = tools.map((tool) => {
    const s = tool.name.replace("research_", "") as Stage;
    const p = policy(s);
    const made: NodeType = nodeFromTool(tool, {
      type: `research.${s}`,
      label: `Research: ${s}`,
      ...(p ? { policy: p } : {}),
    });
    return made;
  });
  const plugin = definePlugin({
    manifest: {
      id: "research",
      name: "Research",
      version: "1.0.0",
      apiVersion: 1,
      summary: "The research pipeline.",
      description: "Collects, clusters and scores what happened.",
      provides: ["tool_provider", "automation_node"],
    },
    enable(ctx) {
      for (const t of tools) ctx.register.tool(t);
      for (const n of nodes) ctx.register.node(n);
    },
  });
  return { plugin, tools };
}

function pipelineGraph(agentId: string) {
  const carry = { researchRunId: "{{collect.output.researchRunId}}" };
  return graph(
    [
      node("every_morning", "core.schedule", { at: "daily 08:00" }),
      node("collect", "research.collect", {}),
      node("enrich", "research.enrich", carry),
      node("cluster", "research.cluster", carry),
      node("corroborate", "research.corroborate", carry),
      node("score", "research.score", carry),
      node("dossier", "research.dossier", carry),
      node("markets", "research.markets", {}),
      node("editor", "core.prompt_agent", {
        agentId,
        prompt:
          "Write today's digest for {{trigger.scheduledFor}} from research run {{dossier.output.researchRunId}} ({{score.output.counts.score}} stories scored).",
      }),
      node("post", "core.send_message", { text: "{{editor.output.text}}" }),
    ],
    [
      edge("every_morning", "collect"),
      edge("collect", "enrich"),
      edge("enrich", "cluster"),
      edge("cluster", "corroborate"),
      edge("corroborate", "score"),
      edge("score", "dossier"),
      edge("every_morning", "markets"),
      edge("dossier", "editor"),
      edge("markets", "editor"),
      edge("editor", "post"),
    ],
  );
}

describe.skipIf(!available)("the research pipeline as an automation", () => {
  let db: TestDb;
  let w: World;
  let lab: Lab;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async () => {
    await w.dispose();
  });

  /** A space in São Paulo, half a minute before 08:00 local (11:00 UTC), with the routine on. */
  async function morning(): Promise<string> {
    lab = { calls: [], fail: {} };
    const { plugin, tools } = researchPlugin(lab);
    w = await createWorld(db, {
      plugins: [plugin],
      timezone: "America/Sao_Paulo",
      now: "2031-03-03T10:59:30.000Z",
    });
    for (const t of tools) w.fakes.tools.add(t);
    w.fakes.runs.respond((input) => ({
      summary: `DIGEST <- ${input.prompt}`,
      costMicrousd: 250_000,
    }));
    const view = await w.automations.create(w.space, {
      name: "Morning research",
      graph: pipelineGraph(w.agentId),
      enabled: true,
    });
    expect(view.issues).toEqual([]);
    expect(view).toMatchObject({ armed: true, triggerSummary: "Every day at 08:00" });
    expect(view.nextRunAt?.toISOString()).toBe("2031-03-03T11:00:00.000Z");
    expect(view.automation.requiresPlugins).toEqual(["research"]);
    return view.automation.id;
  }
  const tick = async () => {
    await w.automations.tick();
    await w.automations.idle();
  };

  it("fires at 08:00 local, runs the seven stages in order and posts the digest to its thread", async () => {
    const id = await morning();
    await tick();
    expect(await w.automations.listRuns(w.space, id)).toEqual([]); // not 08:00 yet

    w.clock.set("2031-03-03T11:00:10.000Z");
    await Promise.all([w.automations.tick(), w.automations.tick()]); // two ticks, one firing
    await w.automations.idle();
    await tick();

    const runs = await w.automations.listRuns(w.space, id);
    expect(runs).toHaveLength(1);
    const d = await detailOf(w.automations, w.space, runs[0]!.id);
    expect(d.run).toMatchObject({
      status: "succeeded",
      triggerType: "core.schedule",
      triggerKey: "2031-03-03T11:00:00.000Z",
    });
    expect(d.run.triggerPayload).toMatchObject({ scheduledFor: "2031-03-03T11:00:00.000Z" });
    expect(Object.values(statuses(d)).every((s) => s === "succeeded")).toBe(true);

    // Seven stage steps, each once; the six of the main line strictly in order.
    expect(lab.calls).toHaveLength(7);
    expect(lab.calls.map((c) => c.stage).filter((s) => s !== "markets")).toEqual([...STAGES]);
    // Markets ran beside them: it started before the line's last stage (where exactly in between
    // depends on the machine's scheduling; a 2-CPU runner starts it third, a laptop second).
    const lastStage = STAGES[STAGES.length - 1];
    expect(lab.calls.findIndex((c) => c.stage === "markets")).toBeLessThan(
      lab.calls.findIndex((c) => c.stage === lastStage),
    );
    // Every later stage worked on the research run the first one opened.
    for (const c of lab.calls.filter((x) => !["collect", "markets"].includes(x.stage)))
      expect(c.researchRunId).toBe("rr-2031-03-03");
    expect(nodeOf(d, "dossier").output).toEqual({
      researchRunId: "rr-2031-03-03",
      counts: { dossier: 10 },
    });

    // The editor was asked once, after both branches, with their results filled in.
    expect(w.fakes.runs.started).toHaveLength(1);
    expect(w.fakes.runs.started[0]!.input.prompt).toBe(
      "Write today's digest for 2031-03-03T11:00:00.000Z from research run rr-2031-03-03 (10 stories scored).",
    );
    // Run card and digest are in the routine's own thread, nowhere else.
    const thread = await w.fakes.sessions.routineThread(w.space, id);
    const posts = w.fakes.sessions.messages;
    expect(posts.every((m) => m.sessionId === thread.sessionId)).toBe(true);
    expect(posts).toHaveLength(2);
    expect(posts[0]!.msg.card).toMatchObject({ kind: "automation_run", automationRunId: d.run.id });
    expect(posts[1]!.msg.text).toMatch(/^DIGEST <- Write today's digest/);
    // What it cost: six cheap stages, the enrich stage, the agent.
    expect(d.run.costMicrousd).toBe(6 * 1_000 + 30_000 + 250_000);
    expect(d.result?.nodeId).toBe("post");

    // The next day it fires again, once.
    w.clock.set("2031-03-04T11:00:05.000Z");
    await tick();
    await tick();
    expect((await w.automations.listRuns(w.space, id)).map((r) => r.triggerKey)).toEqual([
      "2031-03-04T11:00:00.000Z",
      "2031-03-03T11:00:00.000Z",
    ]);
    expect(lab.calls).toHaveLength(14);
  });

  it("enrich is retried, a dead markets feed does not stop the day, and the run says partial", async () => {
    const id = await morning();
    lab.fail = { enrich: 2, markets: 1 };
    w.clock.set("2031-03-03T11:00:10.000Z");
    await tick();
    let d = await detailOf(
      w.automations,
      w.space,
      (await w.automations.listRuns(w.space, id))[0]!.id,
    );
    expect(statuses(d)).toMatchObject({
      collect: "succeeded",
      enrich: "pending",
      markets: "failed",
      cluster: "pending",
    });
    expect(nodeOf(d, "markets").error).toMatch(/markets: the source did not answer/);

    for (let i = 0; i < 2; i++) {
      w.clock.advance(5000);
      await tick();
    }
    d = await detailOf(w.automations, w.space, d.run.id);
    expect(d.run.status).toBe("partial");
    expect(nodeOf(d, "enrich")).toMatchObject({ status: "succeeded", attempt: 3 });
    expect(statuses(d)).toMatchObject({
      markets: "failed",
      dossier: "succeeded",
      editor: "succeeded",
      post: "succeeded",
    });
    expect(lab.calls.filter((c) => c.stage === "enrich").map((c) => c.attempt)).toEqual(
      [1, 2, 3].map((n) => `${d.run.id}:enrich:${n}`),
    );
    expect(w.fakes.sessions.messages.at(-1)!.msg.text).toMatch(/^DIGEST/);
  });

  it("a stage that fails for good stops the line; nothing is written and Retry picks up there", async () => {
    const id = await morning();
    lab.fail = { cluster: 1 };
    w.clock.set("2031-03-03T11:00:10.000Z");
    await tick();
    const failed = await detailOf(
      w.automations,
      w.space,
      (await w.automations.listRuns(w.space, id))[0]!.id,
    );
    expect(failed.run.status).toBe("failed");
    expect(statuses(failed)).toMatchObject({
      collect: "succeeded",
      enrich: "succeeded",
      cluster: "failed",
      corroborate: "skipped",
      score: "skipped",
      dossier: "skipped",
      editor: "skipped",
      post: "skipped",
    });
    expect(w.fakes.runs.started).toHaveLength(0);

    const again = await w.automations.retryRun(w.space, failed.run.id, { userId: "owner" });
    await w.automations.idle();
    const d = await detailOf(w.automations, w.space, again.id);
    expect(d.run).toMatchObject({ status: "succeeded", retryOf: failed.run.id });
    // collect, enrich and markets were not run a second time.
    const times = (stage: Stage) => lab.calls.filter((c) => c.stage === stage).length;
    expect([...STAGES, "markets" as const].map(times)).toEqual([1, 1, 2, 1, 1, 1, 1]);
    expect(lab.calls.slice(-4).map((c) => c.stage)).toEqual([
      "cluster",
      "corroborate",
      "score",
      "dossier",
    ]);
    expect(d.run.triggerPayload).toMatchObject({ scheduledFor: "2031-03-03T11:00:00.000Z" });
  });
});
