// An agent the owner deleted stays deleted (#100): installing, updating or resetting a bundled
// automation whose steps need it says so before anything is written, switching a plugin on brings
// the copy without it, and a plugin's own step that names a missing agent cannot be switched on.
import { randomUUID } from "node:crypto";

import { defineNode, type Bundle } from "@polvo/kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  agentKeysIn,
  deletedAgentsMessage,
  readGraph,
  validateGraph,
  type AutomationError,
  type BundleDepsRequest,
  type BundleDepsResult,
} from "../src/index.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { lookupOf } from "./support/env.js";
import { chain, manual, node } from "./support/graphs.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const caught = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as AutomationError,
  );

/** A plugin's step that asks an agent, with no check of its own (as GitHub's review). */
const review = defineNode({
  type: "sample.review",
  kind: "action",
  label: "Review it",
  description: "Asks an agent to review.",
  config: z.strictObject({ agentId: z.string() }),
  output: z.unknown(),
  run: () => Promise.resolve({ status: "succeeded", output: {} }),
});

const briefGraph = () =>
  chain([
    manual(),
    node("ask", "core.prompt_agent", { agentId: "sample/editor", prompt: "Brief" }),
  ]);

const briefBundle = (): Bundle => ({
  automations: [
    {
      key: "sample/brief",
      version: 1,
      name: "Morning brief",
      summary: "Asks the editor for a brief.",
      agents: ["sample/editor", "sample/spare"],
      graph: briefGraph(),
      installOnEnable: true,
    },
  ],
});

describe("the agents a bundled graph names", () => {
  it("are the keys among the given ones that a step's agent field holds", () => {
    expect(agentKeysIn(briefGraph(), ["sample/editor", "sample/spare"])).toEqual(["sample/editor"]);
    const prefixed = chain([
      manual(),
      node("ask", "core.prompt_agent", { agentId: "agent:sample/spare", prompt: "sample/editor" }),
    ]);
    expect(agentKeysIn(prefixed, ["sample/editor", "sample/spare"])).toEqual(["sample/spare"]);
  });

  it("the message names them and the way back", () => {
    expect(deletedAgentsMessage(["Vero"])).toBe(
      "Vero was deleted from this space. Add it again from the Market first: polvo does not bring back an agent you deleted.",
    );
    expect(deletedAgentsMessage(["Vero", "Ayan", "Max"])).toMatch(
      /^Vero, Ayan and Max were deleted from this space\. Add them again/,
    );
  });
});

describe("a plugin's step that names an agent", () => {
  const alive = randomUUID();
  const env = lookupOf({ nodes: [review], agents: [alive] });
  const graphAsking = (agentId: string) =>
    chain([manual(), node("review", "sample.review", { agentId })]);

  it("is fine while the agent is there", () => {
    expect(validateGraph(graphAsking(alive), env)).toEqual([]);
  });

  it("is a problem once the agent is gone, on its field", () => {
    const issues = validateGraph(graphAsking(randomUUID()), env);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      severity: "error",
      nodeId: "review",
      message: expect.stringContaining("The agent it should ask no longer exists.") as unknown,
    });
  });

  it("a bundle key or a template is not an agent id: left to the install", () => {
    const gone = (agentId: string) =>
      validateGraph(graphAsking(agentId), env).filter((i) => /no longer exists/.test(i.message));
    expect(gone("sample/editor")).toEqual([]);
    expect(gone("{{trigger.agent}}")).toEqual([]);
  });

  it("the core step keeps its own check, said once", () => {
    const g = chain([
      manual(),
      node("ask", "core.prompt_agent", { agentId: randomUUID(), prompt: "hi" }),
    ]);
    expect(validateGraph(g, env).filter((i) => /no longer exists/.test(i.message))).toHaveLength(1);
  });
});

describe.skipIf(!available)("a bundled automation that needs an agent the owner deleted", () => {
  let db: TestDb;
  let w: World;
  /** What `bundleDeps` answers next, and every request it got. */
  let answer: BundleDepsResult;
  let asked: BundleDepsRequest[];
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async () => {
    await w.dispose();
  });
  const world = async (o: { enable?: string[] } = {}) => {
    asked = [];
    w = await createWorld(db, {
      bundle: briefBundle(),
      ...(o.enable ? { enable: o.enable } : {}),
      bundleDeps: (_space, req) => {
        asked.push(req);
        return Promise.resolve(answer);
      },
    });
  };
  const gone = (): BundleDepsResult => ({ agents: {}, deleted: { "sample/editor": "Editor" } });

  it("installing it says so and writes nothing", async () => {
    await world();
    answer = gone();
    const err = await caught(w.automations.install(w.space, "sample", "sample/brief"));
    expect(err).toMatchObject({ code: "agent_deleted", message: deletedAgentsMessage(["Editor"]) });
    expect(asked.map((r) => r.install)).toEqual([true]);
    expect(await w.automations.list(w.space)).toEqual([]);
  });

  it("a deleted agent no step names does not stop it", async () => {
    await world();
    answer = { agents: { "sample/editor": w.agentId }, deleted: { "sample/spare": "Spare" } };
    const v = await w.automations.install(w.space, "sample", "sample/brief");
    expect(readGraph(v.automation.graph).nodes.find((n) => n.id === "ask")!.config.agentId).toBe(
      w.agentId,
    );
  });

  it("the update preview only looks; updating says so and leaves the copy as it was", async () => {
    await world();
    answer = { agents: { "sample/editor": w.agentId }, deleted: {} };
    const id = (await w.automations.install(w.space, "sample", "sample/brief")).automation.id;
    answer = gone();
    asked = [];
    const preview = await w.automations.previewUpdate(w.space, id);
    expect(asked.map((r) => r.install)).toEqual([false]);
    expect(preview.incoming.graph.nodes.find((n) => n.id === "ask")!.config.agentId).toBe(
      "sample/editor",
    );
    const err = await caught(w.automations.updateFromSource(w.space, id, { force: true }));
    expect(err).toMatchObject({ code: "agent_deleted" });
    const after = (await w.automations.list(w.space)).find((v) => v.automation.id === id)!;
    expect(
      readGraph(after.automation.graph).nodes.find((n) => n.id === "ask")!.config.agentId,
    ).toBe(w.agentId);
  });

  it("switching the plugin on brings the copy without the agent, switched off and saying why", async () => {
    await world({ enable: [] });
    answer = gone();
    await w.host.kernel.enable(w.space.id, "sample");
    await vi.waitFor(async () => expect(await w.automations.list(w.space)).toHaveLength(1));
    const [copy] = await w.automations.list(w.space);
    expect(copy!.automation.enabled).toBe(false);
    expect(copy!.runnable).toBe(false);
    expect(copy!.issues.map((i) => i.message).join(" ")).toMatch(/no longer exists/);
    expect(asked.map((r) => r.install)).toEqual([true]);
  });
});
