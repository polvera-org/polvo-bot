// Bundled automations installed once per instance, with parameters (health-github
// `automations-gaps`, contract G10): the API the GitHub plugin's per-repo switches build on.
import { defineNode, type AutomationGraph, type Bundle, type NodeType } from "@polvo/kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { instanceName, renderParams, type AutomationError } from "../src/index.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { lookupTool } from "./support/env.js";
import { chain, node } from "./support/graphs.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const caught = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as AutomationError,
  );

/** A trigger configured per repo, recording which repos are armed. */
function watchTrigger(armed: string[]): NodeType {
  return defineNode({
    type: "sample.watch",
    kind: "trigger",
    label: "Watch a repo",
    description: "Fires on the repo's pull requests.",
    config: z.strictObject({
      repo: z.string().min(1),
      pollSeconds: z.number().int(),
      labels: z.array(z.string()),
    }),
    output: z.unknown(),
    arm: (ctx) => {
      armed.push(ctx.config.repo);
      return Promise.resolve({
        dispose: () => void armed.splice(armed.indexOf(ctx.config.repo), 1),
      });
    },
  });
}

const reviewGraph = (): AutomationGraph =>
  chain([
    node("watch", "sample.watch", {
      repo: { $param: "repo" },
      pollSeconds: 60,
      labels: [{ $param: "label" }],
    }),
    node("find", "core.call_tool", { tool: "sample_lookup", input: { q: { $param: "repo" } } }),
  ]);

const reviewBundle = (): Bundle => ({
  automations: [
    {
      key: "sample/review",
      version: 1,
      name: "Review new PRs",
      summary: "Reviews each new pull request.",
      graph: reviewGraph(),
    },
  ],
});

describe("parameter slots", () => {
  it("fills exact { $param } values anywhere in config and names what is missing", () => {
    const { graph, missing } = renderParams(reviewGraph(), { repo: "a/b" });
    expect(graph.nodes[0]!.config).toEqual({
      repo: "a/b",
      pollSeconds: 60,
      labels: [{ $param: "label" }],
    });
    expect(graph.nodes[1]!.config).toEqual({ tool: "sample_lookup", input: { q: "a/b" } });
    expect(missing).toEqual(["label"]);
    // An object with more than the one key is data, not a slot.
    const data = renderParams(chain([node("x", "core.manual", { v: { $param: "a", b: 1 } })]), {});
    expect(data).toMatchObject({ missing: [] });
    expect(instanceName("Review new PRs", "polvera-org/polvo-bot")).toBe(
      "Review new PRs · polvera-org/polvo-bot",
    );
    expect(instanceName("Review", "x".repeat(300))).toHaveLength(120);
  });
});

describe.skipIf(!available)("instances (G10)", () => {
  let db: TestDb;
  let w: World;
  let armed: string[];
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async () => {
    await w.dispose();
  });
  const world = async (bundle = reviewBundle()) => {
    armed = [];
    w = await createWorld(db, {
      tools: [lookupTool],
      nodes: [watchTrigger(armed)],
      bundle,
      now: "2031-03-03T07:00:00.000Z",
    });
    return bundle;
  };
  const q = (instance: string, params: Record<string, unknown>) => ({
    pluginId: "sample",
    key: "sample/review",
    instance,
    params,
  });
  const configOf = (graph: unknown, id: string) =>
    (graph as AutomationGraph).nodes.find((n) => n.id === id)!.config;

  it("two instances of one key install switched off, each with its own params, once", async () => {
    await world();
    const one = await w.automations.installInstance(
      w.space,
      q("acme/one", { repo: "acme/one", label: "bug" }),
    );
    const two = await w.automations.installInstance(
      w.space,
      q("acme/two", { repo: "acme/two", label: "docs" }),
    );
    expect(one.automation.id).not.toBe(two.automation.id);
    expect(one).toMatchObject({
      instance: "acme/one",
      params: { repo: "acme/one", label: "bug" },
      customised: false,
      runnable: true,
      armed: false,
      automation: {
        enabled: false,
        name: "Review new PRs · acme/one",
        sourcePlugin: "sample",
        sourceKey: "sample/review",
        sourceInstance: "acme/one",
      },
      source: { edited: false, installedVersion: 1, updateAvailable: false },
    });
    expect(configOf(one.automation.graph, "watch")).toEqual({
      repo: "acme/one",
      pollSeconds: 60,
      labels: ["bug"],
    });
    expect(configOf(two.automation.graph, "find")).toEqual({
      tool: "sample_lookup",
      input: { q: "acme/two" },
    });

    // Installing the same instance again hands back the copy as it is, whatever the params.
    const again = await w.automations.installInstance(w.space, q("acme/one", { repo: "x" }));
    expect(again.automation.id).toBe(one.automation.id);
    expect(again.params).toEqual({ repo: "acme/one", label: "bug" });

    expect(
      (await w.automations.listInstances(w.space, { pluginId: "sample" })).map((i) => i.instance),
    ).toEqual(["acme/one", "acme/two"]);
    expect(
      await w.automations.listInstances(w.space, { pluginId: "sample", instance: "acme/two" }),
    ).toHaveLength(1);
    // Instances are not "the installed copy" of the bundle.
    expect((await w.automations.bundled(w.space))[0]!.installedId).toBeNull();

    // A missing slot is an install error; so is installing a parameterised entry on its own.
    expect(
      await caught(w.automations.installInstance(w.space, q("acme/three", { repo: "acme/three" }))),
    ).toMatchObject({ code: "invalid_input", message: expect.stringMatching(/label/) as string });
    expect(await caught(w.automations.install(w.space, "sample", "sample/review"))).toMatchObject({
      code: "invalid_input",
    });
    expect(
      await caught(w.automations.installInstance(w.space, q(" padded", { repo: "r", label: "l" }))),
    ).toMatchObject({ code: "invalid_input" });
    expect(
      await caught(
        w.automations.installInstance(w.space, {
          ...q("acme/four", {}),
          params: [] as unknown as Record<string, unknown>,
        }),
      ),
    ).toMatchObject({ code: "invalid_input" });
    expect(await w.automations.listInstances(w.space, { pluginId: "sample" })).toHaveLength(2);
  });

  it("enable, re-parameterise, disable: unedited instances re-render and re-arm", async () => {
    await world();
    const { automation } = await w.automations.installInstance(
      w.space,
      q("acme/one", { repo: "acme/one", label: "bug" }),
    );
    const id = automation.id;
    const on = await w.automations.setEnabled(w.space, id, true);
    expect(on).toMatchObject({ armed: true, automation: { enabled: true } });
    expect(armed).toEqual(["acme/one"]);

    const moved = await w.automations.updateInstanceParams(w.space, id, {
      repo: "acme/renamed",
      label: "bug",
    });
    expect(moved).toMatchObject({
      customised: false,
      params: { repo: "acme/renamed", label: "bug" },
      armed: true,
      automation: { enabled: true, name: "Review new PRs · acme/one" },
      source: { edited: false },
    });
    expect(moved.automation.sourceHash).not.toBe(automation.sourceHash);
    expect(moved.automation.contentHash).toBe(moved.automation.sourceHash);
    expect(configOf(moved.automation.graph, "watch")).toMatchObject({ repo: "acme/renamed" });
    expect(armed).toEqual(["acme/renamed"]);

    // The same params again write nothing.
    const same = await w.automations.updateInstanceParams(w.space, id, {
      label: "bug",
      repo: "acme/renamed",
    });
    expect(same.automation.version).toBe(moved.automation.version);

    // Switched off, it is disarmed and kept, with its params.
    const off = await w.automations.setEnabled(w.space, id, false);
    expect(off).toMatchObject({ armed: false, automation: { enabled: false } });
    expect(armed).toEqual([]);
    expect(await w.automations.listInstances(w.space, { pluginId: "sample" })).toMatchObject([
      { instance: "acme/one", params: { repo: "acme/renamed" }, automation: { enabled: false } },
    ]);

    // Params that leave it unable to run switch it off rather than leave it broken.
    await w.automations.setEnabled(w.space, id, true);
    const broken = await w.automations.updateInstanceParams(w.space, id, {
      repo: "",
      label: "bug",
    });
    expect(broken).toMatchObject({ runnable: false, automation: { enabled: false } });
    expect(broken.automation.disabledReason).toMatch(/Switched off after an update/);
  });

  it("an edited instance is customised: params refuse with `edited`, reset brings it back", async () => {
    await world();
    const { automation } = await w.automations.installInstance(
      w.space,
      q("acme/one", { repo: "acme/one", label: "bug" }),
    );
    const id = automation.id;
    await w.automations.setEnabled(w.space, id, true);
    // Switching on and off is not an edit.
    expect(
      (await w.automations.listInstances(w.space, { pluginId: "sample" }))[0]!.customised,
    ).toBe(false);

    const g = automation.graph as AutomationGraph;
    const edited = await w.automations.update(w.space, id, {
      graph: {
        ...g,
        nodes: g.nodes.map((n) =>
          n.id === "watch" ? { ...n, config: { ...n.config, pollSeconds: 300 } } : n,
        ),
      },
    });
    expect(edited.source).toMatchObject({ edited: true });
    const listed = await w.automations.listInstances(w.space, { pluginId: "sample" });
    expect(listed[0]).toMatchObject({ customised: true, automation: { enabled: true } });

    const refused = await caught(
      w.automations.updateInstanceParams(w.space, id, { repo: "acme/two", label: "bug" }),
    );
    expect(refused).toMatchObject({ code: "edited" });
    expect(configOf((await w.automations.get(w.space, id))!.automation.graph, "watch")).toEqual({
      repo: "acme/one",
      pollSeconds: 300,
      labels: ["bug"],
    });

    // Reset: the plugin's version, the stored params, still switched on.
    const reset = await w.automations.resetInstance(w.space, id);
    expect(reset).toMatchObject({
      customised: false,
      params: { repo: "acme/one", label: "bug" },
      armed: true,
      automation: { enabled: true, name: "Review new PRs · acme/one" },
    });
    expect(configOf(reset.automation.graph, "watch")).toEqual({
      repo: "acme/one",
      pollSeconds: 60,
      labels: ["bug"],
    });
    // Reset with new params in one go.
    const moved = await w.automations.resetInstance(w.space, id, {
      params: { repo: "acme/two", label: "docs" },
    });
    expect(moved).toMatchObject({ customised: false, params: { repo: "acme/two", label: "docs" } });

    // Not an instance: the instance calls refuse.
    const mine = (await w.automations.create(w.space, { name: "Mine" })).automation.id;
    expect(await caught(w.automations.resetInstance(w.space, mine))).toMatchObject({
      code: "invalid_input",
    });
    expect(
      await caught(w.automations.updateInstanceParams(w.space, mine, { repo: "x" })),
    ).toMatchObject({ code: "invalid_input" });
  });

  it("updateFromSource re-renders an instance with its stored params", async () => {
    const bundle = await world();
    const { automation } = await w.automations.installInstance(
      w.space,
      q("acme/one", { repo: "acme/one", label: "bug" }),
    );
    const entry = bundle.automations![0]!;
    entry.version = 2;
    entry.graph = {
      ...entry.graph,
      nodes: entry.graph.nodes.map((n) =>
        n.id === "watch" ? { ...n, config: { ...n.config, pollSeconds: 120 } } : n,
      ),
    };
    expect((await w.automations.get(w.space, automation.id))!.source).toMatchObject({
      edited: false,
      updateAvailable: true,
    });
    const preview = await w.automations.previewUpdate(w.space, automation.id);
    expect(preview.diff.changed).toEqual(["watch"]);
    expect(configOf(preview.incoming.graph, "watch")).toEqual({
      repo: "acme/one",
      pollSeconds: 120,
      labels: ["bug"],
    });
    const updated = await w.automations.updateFromSource(w.space, automation.id);
    expect(updated.source).toMatchObject({
      installedVersion: 2,
      edited: false,
      updateAvailable: false,
    });
    expect(updated.automation.sourceParams).toEqual({ repo: "acme/one", label: "bug" });
    expect(updated.automation.name).toBe("Review new PRs · acme/one");
    expect(configOf(updated.automation.graph, "find")).toEqual({
      tool: "sample_lookup",
      input: { q: "acme/one" },
    });
  });

  it("a slot added in a later version: a copy stored without it previews, updates and resets with the entry's default", async () => {
    const bundle = await world();
    const { automation } = await w.automations.installInstance(
      w.space,
      q("acme/one", { repo: "acme/one", label: "bug" }),
    );
    const other = await w.automations.installInstance(
      w.space,
      q("acme/two", { repo: "acme/two", label: "docs", poll: 300 }),
    );
    const entry = bundle.automations![0]!;
    entry.version = 2;
    entry.graph = {
      ...entry.graph,
      nodes: entry.graph.nodes.map((n) =>
        n.id === "watch" ? { ...n, config: { ...n.config, pollSeconds: { $param: "poll" } } } : n,
      ),
    };
    // Without a default the stored params cannot fill the new slot: every path refuses.
    for (const attempt of [
      () => w.automations.previewUpdate(w.space, automation.id),
      () => w.automations.updateFromSource(w.space, automation.id),
      () => w.automations.resetInstance(w.space, automation.id),
    ])
      expect(await caught(attempt())).toMatchObject({
        code: "invalid_input",
        message: expect.stringMatching(/needs a value for poll/) as string,
      });

    entry.paramDefaults = { poll: 60 };
    const preview = await w.automations.previewUpdate(w.space, automation.id);
    expect(configOf(preview.incoming.graph, "watch")).toEqual({
      repo: "acme/one",
      pollSeconds: 60,
      labels: ["bug"],
    });
    const updated = await w.automations.updateFromSource(w.space, automation.id);
    expect(updated.source).toMatchObject({ installedVersion: 2, edited: false });
    expect(configOf(updated.automation.graph, "watch")).toMatchObject({ pollSeconds: 60 });
    // The stored params stay the copy's own: the default is filled in at each render.
    expect(updated.automation.sourceParams).toEqual({ repo: "acme/one", label: "bug" });
    const reset = await w.automations.resetInstance(w.space, automation.id);
    expect(configOf(reset.automation.graph, "watch")).toMatchObject({ pollSeconds: 60 });

    // A copy's own value wins over the default.
    const mine = await w.automations.updateFromSource(w.space, other.automation.id);
    expect(configOf(mine.automation.graph, "watch")).toMatchObject({
      repo: "acme/two",
      pollSeconds: 300,
    });
    // The single copy of an entry with slots is still refused: defaults fill an instance's params only.
    expect(await caught(w.automations.install(w.space, "sample", "sample/review"))).toMatchObject({
      code: "invalid_input",
    });
  });
});
