// The front door the API calls: saving, switching on, the editor catalog, bundled automations,
// and what happens when a plugin is switched off.
import { MAIN_AGENT_REF } from "@polvo/base";
import { createAgent } from "@polvo/db";
import type { Bundle } from "@polvo/kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { AutomationError, automationHash, graphDiff, withAgentIds } from "../src/index.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { lookupTool, publishTool } from "./support/env.js";
import { chain, edge, graph, manual, node } from "./support/graphs.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const good = () =>
  chain([manual(), node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "x" } })]);
const broken = () =>
  chain([manual(), node("find", "core.call_tool", { tool: "sample_lookup", input: {} })]);
const caught = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as AutomationError,
  );

const digestBundle = (): Bundle => ({
  automations: [
    {
      key: "sample/digest",
      version: 1,
      name: "Daily digest",
      summary: "Looks things up every morning and tells you.",
      tags: ["research"],
      graph: graph(
        [
          node("when", "core.schedule", { at: "daily 08:00" }, { position: { x: 0, y: 0 } }),
          node(
            "find",
            "core.call_tool",
            { tool: "sample_lookup", input: { q: "news" } },
            { position: { x: 200, y: 0 } },
          ),
          node(
            "tell",
            "core.send_message",
            { text: "{{find.output.items.0}}" },
            { position: { x: 400, y: 0 } },
          ),
        ],
        [edge("when", "find"), edge("find", "tell")],
      ),
      installOnEnable: true,
    },
  ],
});

describe("bundle helpers", () => {
  it("the hash ignores where steps sit on the canvas and nothing else", () => {
    const a = { name: "A", description: "", graph: good() };
    const moved = {
      ...a,
      graph: { ...a.graph, nodes: a.graph.nodes.map((n) => ({ ...n, position: { x: 9, y: 9 } })) },
    };
    expect(automationHash(moved)).toBe(automationHash(a));
    expect(automationHash({ ...a, name: "B" })).not.toBe(automationHash(a));
    expect(automationHash({ ...a, graph: broken() })).not.toBe(automationHash(a));
  });

  it("agent keys in a bundled graph become the installed agents' ids", () => {
    const g = chain([
      manual(),
      node("ask", "core.prompt_agent", {
        agentId: "agent:research/editor",
        prompt: "agent:research/editor is a key only in agent fields",
      }),
    ]);
    const out = withAgentIds(g, { "research/editor": "id-123" });
    expect(out.nodes[1]!.config).toEqual({
      agentId: "id-123",
      prompt: "agent:research/editor is a key only in agent fields",
    });
    expect(g.nodes[1]!.config.agentId).toBe("agent:research/editor"); // the source is not changed
  });

  it("graphDiff names the steps an update adds, removes and changes", () => {
    const next = chain([
      manual(),
      node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "y" } }),
      node("tell", "core.send_message", { text: "x" }),
    ]);
    expect(graphDiff(good(), next)).toEqual({
      added: ["tell"],
      removed: [],
      changed: ["find"],
      edgesChanged: true,
    });
    expect(graphDiff(good(), good())).toEqual({
      added: [],
      removed: [],
      changed: [],
      edgesChanged: false,
    });
  });
});

describe.skipIf(!available)("automations service", () => {
  let db: TestDb;
  let w: World;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async () => {
    await w.dispose();
  });
  const world = async (bundle?: Bundle) =>
    (w = await createWorld(db, {
      tools: [lookupTool, publishTool],
      ...(bundle ? { bundle } : {}),
      now: "2031-03-03T07:00:00.000Z",
    }));

  it("a draft with problems can be saved while off, never switched on, never run", async () => {
    await world();
    const draft = await w.automations.create(w.space, { name: "Draft", graph: broken() });
    expect(draft.runnable).toBe(false);
    expect(draft.issues).toHaveLength(1);
    expect(draft.issues[0]).toMatchObject({
      code: "invalid_config",
      nodeId: "find",
      field: "input.q",
    });
    const id = draft.automation.id;

    const on = await caught(w.automations.update(w.space, id, { enabled: true }));
    expect(on).toBeInstanceOf(AutomationError);
    expect(on).toMatchObject({ code: "invalid_graph" });
    expect(on!.issues).toEqual(draft.issues);
    expect(on!.message).toMatch(/cannot be switched on yet.*save it as a draft/s);
    expect(await caught(w.automations.runNow(w.space, id, { userId: "owner" }))).toMatchObject({
      code: "invalid_graph",
    });
    expect(
      await caught(w.automations.create(w.space, { name: "On", graph: broken(), enabled: true })),
    ).toMatchObject({ code: "invalid_graph" });

    // What is not a graph at all is never stored, on or off.
    expect(
      await caught(w.automations.update(w.space, id, { graph: { nodes: "no" } })),
    ).toMatchObject({ code: "invalid_graph" });
    expect(await caught(w.automations.create(w.space, { name: " " }))).toMatchObject({
      code: "invalid_input",
    });
    expect(await caught(w.automations.update(w.space, id, { dailyCapMicrousd: -1 }))).toMatchObject(
      { code: "invalid_input" },
    );
    expect(
      await caught(
        w.automations.update(w.space, "00000000-0000-4000-8000-000000000000", { name: "x" }),
      ),
    ).toMatchObject({ code: "not_found" });

    const fixed = await w.automations.update(w.space, id, { graph: good(), enabled: true });
    expect(fixed).toMatchObject({ runnable: true, issues: [] });
    expect(fixed.automation).toMatchObject({
      enabled: true,
      version: 2,
      requiresPlugins: ["sample"],
      triggerType: "core.manual",
    });
    // Once on, a save that breaks it is refused and nothing changes.
    expect(await caught(w.automations.update(w.space, id, { graph: broken() }))).toMatchObject({
      code: "invalid_graph",
    });
    expect((await w.automations.get(w.space, id))!.automation.version).toBe(2);
  });

  it("the version goes up only when the graph really changed", async () => {
    await world();
    const id = (await w.automations.create(w.space, { name: "V", graph: good() })).automation.id;
    const renamed = await w.automations.update(w.space, id, {
      name: "W",
      description: "now with words",
    });
    expect(renamed.automation).toMatchObject({ name: "W", version: 1 });
    const same = await w.automations.update(w.space, id, {
      graph: JSON.parse(JSON.stringify(good())) as unknown,
    });
    expect(same.automation.version).toBe(1);
    const changed = await w.automations.update(w.space, id, {
      graph: chain([
        manual(),
        node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "y" } }),
      ]),
    });
    expect(changed.automation.version).toBe(2);
    expect((await w.automations.validate(w.space, broken())).map((i) => i.code)).toEqual([
      "invalid_config",
    ]);
    expect(await w.automations.validate(w.space, good())).toEqual([]);

    expect((await w.automations.list(w.space)).map((v) => v.automation.name)).toEqual(["W"]);
    expect(await w.automations.remove(w.space, id, { userId: "owner" })).toBe(true);
    expect(await w.automations.list(w.space)).toEqual([]);
    expect(await w.automations.get(w.space, id)).toBeNull();
  });

  it("the editor catalog: node types as forms, tools, references, limits", async () => {
    await world();
    const catalog = w.automations.catalog(w.space);
    expect(catalog.nodeTypes.map((n) => n.type)).toEqual([
      "core.manual",
      "core.schedule",
      "core.branch",
      "core.call_tool",
      "core.prompt_agent",
      "core.send_message",
      "core.wait_approval",
    ]);
    const branch = catalog.nodeTypes.find((n) => n.type === "core.branch")!;
    expect(branch).toMatchObject({
      kind: "action",
      pluginId: "core",
      label: "Branch",
      category: "logic",
      ports: ["true", "false"],
      policy: { retries: 0, onFailure: "stop" },
      outputs: [{ path: "result", type: "boolean" }],
      mayAskApproval: false,
    });
    expect(branch.configSchema).toMatchObject({
      type: "object",
      required: ["left", "op"],
      properties: {
        op: {
          enum: ["eq", "ne", "contains", "gt", "lt", "empty", "not_empty"],
          title: "Condition",
        },
      },
    });
    const agent = catalog.nodeTypes.find((n) => n.type === "core.prompt_agent")!;
    expect(agent.configSchema).toMatchObject({
      properties: { agentId: { widget: "agent", title: "Agent" }, prompt: { widget: "textarea" } },
    });
    expect(agent.outputs.map((o) => o.path)).toEqual([
      "text",
      "state",
      "sessionId",
      "runId",
      "costMicrousd",
    ]);
    expect(catalog.nodeTypes.find((n) => n.type === "core.schedule")!.configSchema).toMatchObject({
      properties: { at: { widget: "schedule" } },
    });
    expect(catalog.nodeTypes.find((n) => n.type === "core.wait_approval")!.mayAskApproval).toBe(
      true,
    );

    expect(catalog.tools.map((t) => `${t.name}:${t.effect}:${t.needsApproval}`)).toEqual([
      "sample_lookup:read:false",
      "sample_publish:outward:true",
    ]);
    expect(catalog.tools[0]).toMatchObject({
      pluginId: "sample",
      title: "Look up",
      paid: false,
      inputSchema: { type: "object", required: ["q"] },
    });
    expect(catalog.tools[0]!.outputs.map((o) => o.path)).toEqual(["items", "count"]);
    expect(catalog.references.map((r) => r.syntax).join(" ")).toMatch(/trigger.*output/s);
    expect(catalog).toMatchObject({
      limits: { nodes: 100, edges: 200, outputBytes: 65536, maxParallel: 4 },
      defaultPort: "out",
      presets: [],
    });
    expect(JSON.parse(JSON.stringify(catalog))).toEqual(catalog); // it is plain JSON
  });

  it("a plugin's automation installs as data, switched off; edits and new versions are told apart", async () => {
    const bundle = digestBundle();
    await world(bundle);
    // `installOnEnable` did not fire here (the plugin was on before the space opened): by hand.
    expect(await w.automations.bundled(w.space)).toEqual([
      {
        pluginId: "sample",
        key: "sample/digest",
        version: 1,
        name: "Daily digest",
        summary: "Looks things up every morning and tells you.",
        tags: ["research"],
        installedId: null,
      },
    ]);
    const installed = await w.automations.install(w.space, "sample", "sample/digest");
    const id = installed.automation.id;
    expect(installed.automation).toMatchObject({
      enabled: false,
      name: "Daily digest",
      sourcePlugin: "sample",
      sourceKey: "sample/digest",
      version: 1,
    });
    expect(installed).toMatchObject({
      runnable: true,
      armed: false,
      triggerSummary: "Every day at 08:00",
    });
    expect(installed.source).toEqual({
      plugin: "sample",
      key: "sample/digest",
      installedVersion: 1,
      latestVersion: 1,
      edited: false,
      updateAvailable: false,
    });
    expect((await w.automations.install(w.space, "sample", "sample/digest")).automation.id).toBe(
      id,
    ); // once
    expect((await w.automations.bundled(w.space))[0]!.installedId).toBe(id);
    expect(await caught(w.automations.install(w.space, "sample", "sample/nope"))).toMatchObject({
      code: "not_found",
    });

    // Moving a step on the canvas is not an edit; changing what it does is.
    const g = installed.automation.graph as ReturnType<typeof good>;
    const moved = await w.automations.update(w.space, id, {
      graph: { ...g, nodes: g.nodes.map((n) => ({ ...n, position: { x: 1, y: 2 } })) },
    });
    expect(moved.source).toMatchObject({ edited: false });
    const edited = await w.automations.update(w.space, id, {
      graph: {
        ...g,
        nodes: g.nodes.map((n) =>
          n.id === "tell" ? { ...n, config: { text: "My own words" } } : n,
        ),
      },
    });
    expect(edited.source).toMatchObject({ edited: true, updateAvailable: false });

    // The plugin publishes version 2.
    const entry = bundle.automations![0]!;
    entry.version = 2;
    entry.graph = {
      ...entry.graph,
      nodes: entry.graph.nodes.map((n) =>
        n.id === "find"
          ? { ...n, config: { tool: "sample_lookup", input: { q: "fresh news" } } }
          : n,
      ),
    };
    expect((await w.automations.get(w.space, id))!.source).toMatchObject({
      installedVersion: 1,
      latestVersion: 2,
      edited: true,
      updateAvailable: true,
    });
    const preview = await w.automations.previewUpdate(w.space, id);
    expect(preview.diff).toEqual({
      added: [],
      removed: [],
      changed: ["find", "tell"],
      edgesChanged: false,
    });

    const refused = await caught(w.automations.updateFromSource(w.space, id));
    expect(refused).toMatchObject({ code: "edited" });
    expect(refused!.message).toMatch(/changed|edited/i);
    const updated = await w.automations.updateFromSource(w.space, id, { force: true });
    expect(updated.source).toMatchObject({
      installedVersion: 2,
      latestVersion: 2,
      edited: false,
      updateAvailable: false,
    });
    expect(updated.automation.enabled).toBe(false);
    expect(
      (updated.automation.graph as typeof g).nodes.find((n) => n.id === "tell")!.config,
    ).toEqual({ text: "{{find.output.items.0}}" });
    expect(
      await caught(
        w.automations.previewUpdate(
          w.space,
          (await w.automations.create(w.space, { name: "Mine" })).automation.id,
        ),
      ),
    ).toMatchObject({ code: "not_found" });
  });

  it("switching a plugin off switches off what needs it, says why, and does not switch it back", async () => {
    await world(digestBundle());
    const needs = (
      await w.automations.create(w.space, {
        name: "Needs sample",
        graph: chain([
          node("when", "core.schedule", { at: "daily 08:00" }),
          node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "x" } }),
        ]),
        enabled: true,
      })
    ).automation.id;
    const free = (
      await w.automations.create(w.space, {
        name: "Core only",
        graph: chain([
          node("when", "core.schedule", { at: "daily 08:00" }),
          node("tell", "core.send_message", { text: "hi" }),
        ]),
        enabled: true,
      })
    ).automation.id;
    expect(await w.automations.requiredBy(w.space, "sample")).toEqual([needs]);

    await w.host.kernel.disable(w.space.id, "sample");
    await w.automations.idle();
    const off = (await w.automations.get(w.space, needs))!;
    expect(off.automation.enabled).toBe(false);
    expect(off.automation.disabledReason).toBe(
      "Switched off because the Sample plugin was switched off. Switch the plugin on, then switch this automation on again.",
    );
    expect(off).toMatchObject({ armed: false, runnable: false });
    expect(off.issues[0]).toMatchObject({ code: "invalid_config", nodeId: "find" });
    expect((await w.automations.get(w.space, free))!).toMatchObject({
      armed: true,
      automation: { enabled: true },
    });
    expect(await caught(w.automations.update(w.space, needs, { enabled: true }))).toMatchObject({
      code: "invalid_graph",
    });

    // Only the core automation fires at 08:00.
    w.clock.set("2031-03-03T08:00:03.000Z");
    await w.automations.tick();
    await w.automations.idle();
    expect(await w.automations.listRuns(w.space, needs)).toEqual([]);
    expect(await w.automations.listRuns(w.space, free)).toHaveLength(1);

    // The plugin comes back: its bundled automation is installed (off); the old one stays off.
    await w.host.kernel.enable(w.space.id, "sample");
    await w.automations.idle();
    const all = await w.automations.list(w.space);
    expect(all.map((v) => `${v.automation.name}:${v.automation.enabled}`).sort()).toEqual([
      "Core only:true",
      "Daily digest:false",
      "Needs sample:false",
    ]);
    const back = await w.automations.update(w.space, needs, { enabled: true });
    expect(back).toMatchObject({
      armed: true,
      automation: { enabled: true, disabledReason: null },
    });
  });

  describe("repointAgent: a routine's steps move from one agent to another (agent merge)", () => {
    /** A bundle whose routine asks the `sample/helper` agent, by key, in its `ask` step. */
    const helperBundle = (): Bundle => ({
      automations: [
        {
          key: "sample/helped",
          version: 1,
          name: "Helped",
          summary: "Asks the helper.",
          agents: ["sample/helper"],
          graph: chain([
            manual(),
            node("ask", "core.prompt_agent", { agentId: "agent:sample/helper", prompt: "Go" }),
            node("tell", "core.send_message", { text: "done" }),
          ]),
        },
      ],
    });
    const agentOf = async (id: string, nodeId: string) =>
      (
        (await w.automations.get(w.space, id))!.automation.graph as ReturnType<typeof good>
      ).nodes.find((n) => n.id === nodeId)!.config.agentId;
    const asks = (nodes: { id: string; agentId: string }[]) =>
      chain([
        manual(),
        ...nodes.map((n) => node(n.id, "core.prompt_agent", { agentId: n.agentId, prompt: "Go" })),
      ]);

    it("an unedited copy, switched on, stays unedited and on; the step names the new agent", async () => {
      await world(helperBundle());
      const helper = await createAgent(w.space, {
        name: "Helper",
        slug: "helper",
        harness: "fake",
        sourcePlugin: "sample",
        sourceKey: "sample/helper",
      });
      const id = (await w.automations.install(w.space, "sample", "sample/helped")).automation.id;
      expect(await agentOf(id, "ask")).toBe(helper.id);
      await w.automations.setEnabled(w.space, id, true);

      expect(await w.automations.agentSteps(w.space, helper.id)).toEqual([
        { automationId: id, nodeIds: ["ask"] },
      ]);
      const moved = await w.automations.repointAgent(w.space, { from: helper.id, to: w.agentId });
      expect(moved).toEqual([{ automationId: id, nodeIds: ["ask"] }]);
      const after = (await w.automations.get(w.space, id))!;
      expect(await agentOf(id, "ask")).toBe(w.agentId);
      expect(after.source).toMatchObject({ edited: false });
      expect(after).toMatchObject({ runnable: true, armed: true, automation: { enabled: true } });
      expect(after.automation.contentHash).toBe(
        automationHash({
          name: after.automation.name,
          description: after.automation.description,
          graph: after.automation.graph,
        }),
      );
      // Run again: nothing names the helper any more, so nothing changes.
      expect(await w.automations.repointAgent(w.space, { from: helper.id, to: w.agentId })).toEqual(
        [],
      );
      expect(await w.automations.agentSteps(w.space, helper.id)).toEqual([]);
    });

    it("an edited copy stays edited", async () => {
      await world(helperBundle());
      const helper = await createAgent(w.space, {
        name: "Helper",
        slug: "helper",
        harness: "fake",
        sourcePlugin: "sample",
        sourceKey: "sample/helper",
      });
      const installed = await w.automations.install(w.space, "sample", "sample/helped");
      const g = installed.automation.graph as ReturnType<typeof good>;
      const id = installed.automation.id;
      await w.automations.update(w.space, id, {
        graph: {
          ...g,
          nodes: g.nodes.map((n) => (n.id === "tell" ? { ...n, config: { text: "Mine" } } : n)),
        },
      });
      const before = (await w.automations.get(w.space, id))!.automation;
      await w.automations.repointAgent(w.space, { from: helper.id, to: w.agentId });
      const after = (await w.automations.get(w.space, id))!;
      expect(await agentOf(id, "ask")).toBe(w.agentId);
      expect(after.source).toMatchObject({ edited: true });
      expect(after.automation.sourceHash).toBe(before.sourceHash);
    });

    it("a step that asks the main agent by reference is left alone", async () => {
      await world();
      const other = await createAgent(w.space, { name: "Other", slug: "other", harness: "fake" });
      const id = (
        await w.automations.create(w.space, {
          name: "Both",
          graph: asks([
            { id: "main", agentId: MAIN_AGENT_REF },
            { id: "mine", agentId: w.agentId },
          ]),
        })
      ).automation.id;
      expect(await w.automations.repointAgent(w.space, { from: w.agentId, to: other.id })).toEqual([
        { automationId: id, nodeIds: ["mine"] },
      ]);
      expect(await agentOf(id, "main")).toBe(MAIN_AGENT_REF);
      expect(await agentOf(id, "mine")).toBe(other.id);
      // `main` is never an agent to move from.
      expect(await w.automations.repointAgent(w.space, { from: MAIN_AGENT_REF, to: other.id })).toEqual(
        [],
      );
      expect(await agentOf(id, "main")).toBe(MAIN_AGENT_REF);
      // A hand-made routine has no source: it stays so.
      expect((await w.automations.get(w.space, id))!.automation.sourceHash).toBeNull();
    });

    it("`only` limits the change to the listed steps that still name the agent", async () => {
      await world();
      const other = await createAgent(w.space, { name: "Other", slug: "other", harness: "fake" });
      const a = (
        await w.automations.create(w.space, {
          name: "A",
          graph: asks([
            { id: "one", agentId: w.agentId },
            { id: "two", agentId: w.agentId },
          ]),
        })
      ).automation.id;
      const b = (
        await w.automations.create(w.space, {
          name: "B",
          graph: asks([{ id: "one", agentId: w.agentId }]),
        })
      ).automation.id;
      const moved = await w.automations.repointAgent(w.space, {
        from: w.agentId,
        to: other.id,
        only: [{ automationId: a, nodeIds: ["two"] }],
      });
      expect(moved).toEqual([{ automationId: a, nodeIds: ["two"] }]);
      expect(await agentOf(a, "one")).toBe(w.agentId);
      expect(await agentOf(a, "two")).toBe(other.id);
      expect(await agentOf(b, "one")).toBe(w.agentId);

      // Given back: only the listed step, and only while it still names `other`.
      await w.automations.update(w.space, a, {
        graph: asks([
          { id: "one", agentId: w.agentId },
          { id: "two", agentId: w.agentId },
        ]),
      });
      expect(
        await w.automations.repointAgent(w.space, {
          from: other.id,
          to: w.agentId,
          only: [{ automationId: a, nodeIds: ["two"] }],
        }),
      ).toEqual([]);
      expect(
        await w.automations.repointAgent(w.space, { from: w.agentId, to: other.id, only: [] }),
      ).toEqual([]);
      // By routine name, as the routines list.
      expect(await w.automations.agentSteps(w.space, w.agentId)).toEqual([
        { automationId: a, nodeIds: ["one", "two"] },
        { automationId: b, nodeIds: ["one"] },
      ]);
    });
  });
});
