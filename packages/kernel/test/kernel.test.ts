import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  KernelError,
  PluginConfigError,
  ServiceMissing,
  ServiceTaken,
  createKernel,
  defineTool,
  definePlugin,
  serviceKey,
  type Kernel,
  type Plugin,
  type SettingLock,
} from "../src/index.js";
import {
  createFakeHarness,
  createFakeSecrets,
  createMemoryLogger,
  createMemoryPluginStateStore,
  createTestHost,
  testSpace,
} from "../src/testing/index.js";
import { createSampleChannel, createSamplePlugin, echoTool } from "./support/samples.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

function rawKernel(o: Parameters<typeof createMemoryPluginStateStore>[0] = {}) {
  const log = createMemoryLogger();
  const store = createMemoryPluginStateStore(o);
  const kernel = createKernel({ store, log, secrets: () => createFakeSecrets() });
  return { kernel, log, store };
}

const ids = (k: Kernel, spaceId: string) => {
  const r = k.registry(spaceId);
  return {
    harnesses: r.harnesses().map((x) => x.value.id),
    tools: r.tools().map((x) => x.value.name),
    channels: r.channels().map((x) => x.value.id),
    nodeTypes: r.nodeTypes().map((x) => x.value.type),
    bundles: r.bundles().map((x) => x.pluginId),
  };
};
const NOTHING = { harnesses: [], tools: [], channels: [], nodeTypes: [], bundles: [] };

describe("services", () => {
  it("provides one implementation per key and frees the key on dispose", () => {
    const { kernel } = rawKernel();
    const Greeter = serviceKey<{ hi(): string }>("greeter");
    expect(kernel.services.maybe(Greeter)).toBeUndefined();
    expect(() => kernel.services.get(Greeter)).toThrow(ServiceMissing);
    const handle = kernel.services.provide(Greeter, { hi: () => "hi" });
    expect(kernel.services.get(Greeter).hi()).toBe("hi");
    expect(() => kernel.services.provide(Greeter, { hi: () => "again" })).toThrow(ServiceTaken);
    void handle.dispose();
    expect(kernel.services.maybe(Greeter)).toBeUndefined();
  });
});

describe("events", () => {
  it("delivers on the next microtask, and a failing handler reaches neither the emitter nor the others", async () => {
    const { kernel, log } = rawKernel();
    const seen: string[] = [];
    kernel.events.on("automation.changed", () => {
      throw new Error("sync boom");
    });
    kernel.events.on("automation.changed", () => Promise.reject(new Error("async boom")));
    kernel.events.on("automation.changed", (e) => void seen.push(e.automationId));

    expect(() => kernel.events.emit("automation.changed", { spaceId: "s", automationId: "p1" })).not.toThrow();
    expect(seen).toEqual([]); // emit returned before any handler ran
    await tick();
    expect(seen).toEqual(["p1"]);
    const errors = log.entries.filter((e) => e.level === "error").map((e) => (e.data.err as Error).message);
    expect(errors).toEqual(expect.arrayContaining(["sync boom", "async boom"]));
  });

  it("stops delivering after dispose", async () => {
    const { kernel } = rawKernel();
    const seen: string[] = [];
    const sub = kernel.events.on("automation.changed", (e) => void seen.push(e.automationId));
    kernel.events.emit("automation.changed", { spaceId: "s", automationId: "p1" });
    void sub.dispose();
    await tick();
    kernel.events.emit("automation.changed", { spaceId: "s", automationId: "p2" });
    await tick();
    expect(seen).toEqual([]); // disposed before delivery: not even the first one
  });

  it("gives a plugin only its own space's events, and ends the subscription with the scope", async () => {
    const seen: string[] = [];
    const plugin = definePlugin({
      manifest: {
        id: "listener",
        name: "L",
        version: "1.0.0", apiVersion: 1,
        summary: "s",
        description: "d",
        provides: [],
      },
      enable(ctx) {
        ctx.events.on("automation.changed", (e) => void seen.push(`${ctx.space.slug}:${e.automationId}`));
      },
    });
    const host = await createTestHost({ plugins: [plugin], space: { slug: "one" } });
    const two = await host.openSpace({ slug: "two" });
    host.kernel.events.emit("automation.changed", { spaceId: host.space.id, automationId: "a" });
    host.kernel.events.emit("automation.changed", { spaceId: two.id, automationId: "b" });
    await tick();
    expect(seen.sort()).toEqual(["one:a", "two:b"]);

    await host.kernel.disable(host.space.id, "listener");
    host.kernel.events.emit("automation.changed", { spaceId: host.space.id, automationId: "c" });
    await tick();
    expect(seen).toHaveLength(2);
    await host.dispose();
  });
});

describe("load", () => {
  const manifest = (id: string, extra: Partial<Plugin["manifest"]> = {}): Plugin => ({
    manifest: {
      id,
      name: id,
      version: "1.0.0", apiVersion: 1,
      summary: "s",
      description: "d",
      provides: [],
      ...extra,
    },
  });
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return "resolved";
    } catch (err) {
      return err instanceof KernelError ? err.code : `other: ${String(err)}`;
    }
  };

  it("rejects bad ids, the reserved id, duplicates, unknown requirements and cycles", async () => {
    expect(await code(rawKernel().kernel.load([manifest("Bad_Id")]))).toBe("invalid_manifest");
    expect(await code(rawKernel().kernel.load([manifest("core")]))).toBe("invalid_manifest");
    expect(await code(rawKernel().kernel.load([manifest("aa"), manifest("aa")]))).toBe(
      "duplicate_plugin",
    );
    expect(await code(rawKernel().kernel.load([manifest("aa", { requires: ["zz"] })]))).toBe(
      "unknown_requirement",
    );
    expect(
      await code(
        rawKernel().kernel.load([
          manifest("aa", { requires: ["bb"] }),
          manifest("bb", { requires: ["aa"] }),
        ]),
      ),
    ).toBe("requirement_cycle");
    expect(
      await code(
        rawKernel().kernel.load([
          manifest("aa", {
            settings: {
              fields: [
                { key: "x", kind: "text", label: "X" },
                { key: "x", kind: "toggle", label: "X" },
              ],
            },
          }),
        ]),
      ),
    ).toBe("invalid_manifest");
    expect(
      await code(
        rawKernel().kernel.load([
          {
            ...manifest("aa"),
            bundle: {
              skills: [
                {
                  key: "Bad Key",
                  version: 1,
                  name: "n",
                  summary: "s",
                  description: "d",
                  body: "b",
                },
              ],
            },
          },
        ]),
      ),
    ).toBe("invalid_manifest");
  });

  it("loads once, and refuses to open a space before load", async () => {
    const { kernel } = rawKernel();
    expect(await code(kernel.openSpace(testSpace()))).toBe("not_loaded");
    await kernel.load([manifest("aa")]);
    expect(await code(kernel.load([]))).toBe("already_loaded");
    expect(kernel.manifests().map((m) => m.id)).toEqual(["aa"]);
  });

  it("switches off a plugin whose load throws, and nothing else", async () => {
    const { kernel } = rawKernel();
    const broken: Plugin = {
      ...manifest("broken", { defaultEnabled: true }),
      load: () => Promise.reject(new Error("no binary")),
    };
    const fine = createSamplePlugin({ id: "fine", defaultEnabled: true });
    await kernel.load([broken, fine.plugin]);
    const space = testSpace();
    await kernel.openSpace(space);
    const status = kernel.status(space.id);
    expect(status.find((s) => s.pluginId === "broken")).toMatchObject({
      enabled: true,
      error: "load failed: no binary",
    });
    expect(status.find((s) => s.pluginId === "fine")?.error).toBeUndefined();
    expect((await kernel.health(space.id, "broken")).status).toBe("unavailable");
  });
});

describe("lifecycle", () => {
  it("runs load once, enable per space, and disposes in reverse registration order", async () => {
    const order: string[] = [];
    const plugin = definePlugin({
      manifest: {
        id: "ordered",
        name: "O",
        version: "1.0.0", apiVersion: 1,
        summary: "s",
        description: "d",
        provides: ["tool_provider"],
      },
      load: () => void order.push("load"),
      enable(ctx) {
        order.push("enable");
        ctx.onDispose(() => void order.push("dispose 1"));
        ctx.onDispose({ dispose: () => void order.push("dispose 2") });
        ctx.register.tool({ ...echoTool, name: "ordered_echo" });
        ctx.onDispose(async () => {
          await tick();
          // the tool registered before this disposer is still there; the one after is gone
          order.push("dispose 3");
        });
      },
    });
    const host = await createTestHost({ plugins: [plugin] });
    const other = await host.openSpace();
    expect(order).toEqual(["load", "enable", "enable"]);

    await host.kernel.disable(host.space.id, "ordered");
    expect(order.slice(3)).toEqual(["dispose 3", "dispose 2", "dispose 1"]);
    expect(host.registry.tools()).toEqual([]);
    expect(host.kernel.registry(other.id).tools()).toHaveLength(1);

    await host.dispose();
    expect(order.slice(6)).toEqual(["dispose 3", "dispose 2", "dispose 1"]);
  });

  it("finds every contribution after enable and none after disable", async () => {
    const { plugin } = createSamplePlugin();
    const host = await createTestHost({ plugins: [plugin] });
    expect(ids(host.kernel, host.space.id)).toEqual({
      harnesses: ["sample-harness"],
      tools: ["sample_echo"],
      channels: ["sample-channel"],
      nodeTypes: ["sample.branch"],
      bundles: ["sample"],
    });
    expect(host.registry.harness("sample-harness")?.id).toBe("sample-harness");
    expect(host.registry.tool("sample_echo")).toMatchObject({ pluginId: "sample" });
    expect(host.registry.channel("sample-channel")?.name).toBe("Sample");
    expect(host.registry.nodeType("sample.branch")?.value.kind).toBe("action");
    expect(host.registry.tool("nope")).toBeUndefined();

    await host.kernel.disable(host.space.id, "sample");
    expect(ids(host.kernel, host.space.id)).toEqual(NOTHING);
    expect(host.registry.harness("sample-harness")).toBeUndefined();
    expect(host.kernel.status(host.space.id)).toEqual([
      { pluginId: "sample", enabled: false, requiredBy: [], state: "off" },
    ]);
    expect(host.store.rows.get(host.space.id)?.[0]).toMatchObject({
      pluginId: "sample",
      enabled: false,
    });

    await host.kernel.enable(host.space.id, "sample");
    expect(ids(host.kernel, host.space.id).tools).toEqual(["sample_echo"]);
    await host.dispose();
  });

  it("leaves nothing registered when enable throws, keeps enabled true, and retries later", async () => {
    let fail = true;
    const sample = createSamplePlugin({ failEnable: () => fail });
    const bystander = createSamplePlugin({ id: "bystander" });
    const host = await createTestHost({ plugins: [sample.plugin, bystander.plugin] });

    expect(ids(host.kernel, host.space.id).tools).toEqual(["bystander_echo"]);
    expect(host.kernel.status(host.space.id).find((s) => s.pluginId === "sample")).toMatchObject({
      enabled: true,
      error: "enable exploded",
    });
    // what it registered before throwing was disposed, including its onDispose hook
    expect(sample.log).toContain(`dispose sample ${host.space.id}`);
    // the half-built scope cannot be used later
    expect(() => sample.contexts[0]!.register.tool({ ...echoTool, name: "sample_late" })).toThrow(
      /not enabled/,
    );

    fail = false;
    await host.kernel.enable(host.space.id, "sample"); // the retry a settings save or the next boot does
    expect(
      host.kernel.status(host.space.id).find((s) => s.pluginId === "sample")?.error,
    ).toBeUndefined();
    expect(ids(host.kernel, host.space.id).tools.sort()).toEqual(["bystander_echo", "sample_echo"]);
    await host.dispose();
  });

  it("keeps two spaces apart", async () => {
    const { plugin } = createSamplePlugin();
    const host = await createTestHost({ plugins: [plugin] });
    const two = await host.openSpace();
    const a = host.registry.harness("sample-harness");
    const b = host.kernel.registry(two.id).harness("sample-harness");
    expect(a).toBeDefined();
    expect(a).not.toBe(b); // one scope per (space, plugin): separate instances

    await host.kernel.disable(host.space.id, "sample");
    expect(ids(host.kernel, host.space.id)).toEqual(NOTHING);
    expect(ids(host.kernel, two.id).tools).toEqual(["sample_echo"]);

    await host.kernel.closeSpace(two.id);
    expect(() => host.kernel.registry(two.id)).toThrow(/not open/);
    await host.dispose();
  });

  it("refuses a duplicate id in a space and fails only the second plugin", async () => {
    const first = createSamplePlugin({ id: "first" });
    const clash = definePlugin({
      manifest: {
        id: "clash",
        name: "C",
        version: "1.0.0", apiVersion: 1,
        summary: "s",
        description: "d",
        provides: ["tool_provider"],
      },
      enable(ctx) {
        ctx.register.tool({ ...echoTool, name: "clash_echo" });
        ctx.register.harness(createFakeHarness({ id: "first-harness" }));
      },
    });
    const host = await createTestHost({ plugins: [first.plugin, clash] });
    expect(host.kernel.status(host.space.id).find((s) => s.pluginId === "clash")?.error).toMatch(
      /already registered.*"first"/,
    );
    expect(ids(host.kernel, host.space.id).tools).toEqual(["first_echo"]);
    await host.dispose();
  });

  it("refuses a name in another plugin's or the host's namespace, whoever comes first (H-08)", async () => {
    const squatter = (name: string, kind: "tool" | "node") =>
      definePlugin({
        manifest: {
          id: "aa",
          name: "A",
          version: "1.0.0",
          apiVersion: 1,
          summary: "s",
          description: "d",
          provides: [],
        },
        enable(ctx) {
          if (kind === "tool") ctx.register.tool({ ...echoTool, name });
          else
            ctx.register.node({
              type: name,
              kind: "action",
              label: "l",
              description: "d",
              config: z.object({}),
              output: z.object({}),
              run: () => Promise.resolve({ status: "succeeded", output: {} }),
            });
        },
      });
    const errorOf = async (p: Plugin) => {
      // "aa" loads first, so it would win the name if the kernel did not check namespaces.
      const host = await createTestHost({ plugins: [p, createSamplePlugin({ id: "aa-b" }).plugin] });
      const e = host.kernel.status(host.space.id).find((s) => s.pluginId === "aa")?.error;
      await host.dispose();
      return e;
    };
    expect(await errorOf(squatter("aa_b_echo", "tool"))).toMatch(/plugin "aa-b"'s namespace/);
    expect(await errorOf(squatter("aa-b.branch", "node"))).toMatch(/plugin "aa-b"'s namespace/);
    expect(await errorOf(squatter("core.schedule", "node"))).toMatch(/host's namespace/);
    expect(await errorOf(squatter("aa_echo", "tool"))).toBeUndefined();
  });

  it("checks a hand-built contribution like define* does (H-08)", async () => {
    const attempt = async (enable: Plugin["enable"]) => {
      const host = await createTestHost({
        plugins: [
          definePlugin({
            manifest: {
              id: "bad",
              name: "B",
              version: "1.0.0",
              apiVersion: 1,
              summary: "s",
              description: "d",
              provides: [],
            },
            enable,
          }),
        ],
      });
      const error = host.kernel.status(host.space.id)[0]!.error;
      await host.dispose();
      return error;
    };
    const writeTool = { ...echoTool, name: "bad_write", effect: "write" as const };
    expect(await attempt((ctx) => void ctx.register.tool({ ...writeTool, everyAgent: true }))).toMatch(
      /every agent/,
    );
    expect(
      await attempt(
        (ctx) =>
          void ctx.register.tool({ ...echoTool, name: "bad_keep", helperKeeps: true, credentialSlots: ["k"] }),
      ),
    ).toMatch(/kept by a helper/);
    expect(
      await attempt((ctx) => void ctx.register.tool({ ...echoTool, name: "bad_raw", input: {} as never })),
    ).toMatch(/input must be a zod schema/);
    const channel = createSampleChannel("bad-channel").channel;
    expect(
      await attempt(
        (ctx) =>
          void ctx.register.channel({ ...channel, capabilities: { ...channel.capabilities, edit: true }, update: undefined }),
      ),
    ).toMatch(/update\(\) is required/);
    expect(
      await attempt(
        (ctx) =>
          void ctx.register.harness({
            ...createFakeHarness({ id: "bad-harness" }),
            capabilities: { resume: true } as never,
          }),
      ),
    ).toMatch(/capabilities/);
    expect(
      await attempt(
        (ctx) => void ctx.register.harness({ ...createFakeHarness({ id: "bad-harness" }), contractVersion: 1 }),
      ),
    ).toMatch(/harness contract 1/);
  });

  it("refuses malformed contributions", async () => {
    const attempt = async (enable: Plugin["enable"]) => {
      const host = await createTestHost({
        plugins: [
          {
            manifest: {
              id: "bad",
              name: "B",
              version: "1.0.0", apiVersion: 1,
              summary: "s",
              description: "d",
              provides: [],
            },
            enable,
          },
        ],
      });
      const error = host.kernel.status(host.space.id)[0]!.error;
      await host.dispose();
      return error;
    };
    expect(
      await attempt((ctx) => void ctx.register.tool({ ...echoTool, name: "Bad-Name" })),
    ).toMatch(/invalid tool id/);
    expect(
      await attempt(
        (ctx) => void ctx.register.tool({ ...echoTool, name: "bad_out", effect: "outward" }),
      ),
    ).toMatch(/confirm/);
    expect(
      await attempt(
        (ctx) =>
          void ctx.register.node({
            type: "bad.node",
            kind: "trigger",
            label: "l",
            description: "d",
            config: z.object({}),
            output: z.object({}),
          }),
      ),
    ).toMatch(/arm/);
    expect(() => defineTool({ ...echoTool, name: "x" })).toThrow(/invalid tool name/);
  });

  it("lets a contribution be withdrawn early through its own disposer", async () => {
    const plugin = definePlugin({
      manifest: {
        id: "early",
        name: "E",
        version: "1.0.0", apiVersion: 1,
        summary: "s",
        description: "d",
        provides: ["tool_provider"],
      },
      enable(ctx) {
        const handle = ctx.register.tool({ ...echoTool, name: "early_one" });
        ctx.register.tool({ ...echoTool, name: "early_two" });
        void handle.dispose();
      },
    });
    const host = await createTestHost({ plugins: [plugin] });
    expect(ids(host.kernel, host.space.id).tools).toEqual(["early_two"]);
    await host.dispose();
  });
});

describe("stored state", () => {
  it("applies defaultEnabled the first time a space sees a plugin, and stores it", async () => {
    const on = createSamplePlugin({ id: "on", defaultEnabled: true });
    const off = createSamplePlugin({ id: "off" });
    const { kernel, store } = rawKernel();
    await kernel.load([on.plugin, off.plugin]);
    const space = testSpace();
    await kernel.openSpace(space);
    expect(kernel.status(space.id).map((s) => [s.pluginId, s.enabled])).toEqual([
      ["on", true],
      ["off", false],
    ]);
    expect(
      store.rows
        .get(space.id)
        ?.map((r) => [r.pluginId, r.enabled])
        .sort(),
    ).toEqual([
      ["off", false],
      ["on", true],
    ]);

    // A stored "off" beats the default on the next open.
    await kernel.disable(space.id, "on");
    await kernel.closeSpace(space.id);
    await kernel.openSpace(space);
    expect(kernel.status(space.id).find((s) => s.pluginId === "on")?.enabled).toBe(false);
    await kernel.dispose();
  });

  it("switching a plugin off and on again keeps its settings", async () => {
    const sample = createSamplePlugin();
    const host = await createTestHost({ plugins: [sample.plugin] });
    const { space, store } = host;
    await host.kernel.reconfigure(space.id, "sample", { greeting: "hi", loud: true });
    await host.kernel.disable(space.id, "sample");
    // Off is the one thing that changed: the saved settings are still in the row.
    expect(store.rows.get(space.id)?.[0]).toMatchObject({
      pluginId: "sample",
      enabled: false,
      config: { greeting: "hi", loud: true },
    });
    await host.kernel.enable(space.id, "sample");
    expect(store.rows.get(space.id)?.[0]).toMatchObject({
      enabled: true,
      config: { greeting: "hi", loud: true },
    });
    // The plugin itself reads them again, as defaults fill in what was never saved.
    expect(sample.contexts.at(-1)!.config).toMatchObject({ greeting: "hi", loud: true, limit: 3 });
    await host.dispose();
  });

  it("opening a space twice is an error; closing keeps the stored state", async () => {
    const { plugin } = createSamplePlugin({ defaultEnabled: true });
    const { kernel, store } = rawKernel();
    await kernel.load([plugin]);
    const space = testSpace();
    await kernel.openSpace(space);
    await expect(kernel.openSpace(space)).rejects.toThrow(/already open/);
    await kernel.closeSpace(space.id);
    expect(store.rows.get(space.id)?.[0]?.enabled).toBe(true);
  });
});

describe("plugin data", () => {
  it("is kept across a restart, a settings save and a disable, and never by a settings save", async () => {
    const sample = createSamplePlugin();
    const { kernel, store } = rawKernel();
    await kernel.load([sample.plugin]);
    const space = testSpace();
    await kernel.openSpace(space);
    await kernel.enable(space.id, "sample");
    const ctx = sample.contexts[0]!;
    expect(ctx.data.get("check")).toBeUndefined();
    await ctx.data.set("check", { passed: true, at: "now" });
    expect(ctx.data.get("check")).toEqual({ passed: true, at: "now" });

    // A settings save: a new scope sees the same data, and the save does not write it.
    await kernel.reconfigure(space.id, "sample", { greeting: "hi" });
    expect(sample.contexts[1]!.data.get("check")).toEqual({ passed: true, at: "now" });
    // The owner's settings save cannot reach it: an unknown setting is refused.
    await expect(
      kernel.reconfigure(space.id, "sample", { check: { passed: true } }),
    ).rejects.toBeInstanceOf(PluginConfigError);
    await kernel.disable(space.id, "sample");
    await kernel.dispose();

    // A restart: a new kernel over the same store, a fresh plugin object.
    const again = createSamplePlugin();
    const restarted = createKernel({
      store,
      log: createMemoryLogger(),
      secrets: () => createFakeSecrets(),
    });
    await restarted.load([again.plugin]);
    await restarted.openSpace(space);
    await restarted.enable(space.id, "sample");
    expect(again.contexts[0]!.data.get("check")).toEqual({ passed: true, at: "now" });
    await restarted.dispose();
  });

  it("hands out copies, removes a key with undefined, and is per plugin and per space", async () => {
    const a = createSamplePlugin({ id: "first" });
    const b = createSamplePlugin({ id: "second" });
    const host = await createTestHost({ plugins: [a.plugin, b.plugin] });
    const ctx = a.contexts[0]!;
    await ctx.data.set("k", { n: 1 });
    (ctx.data.get("k") as { n: number }).n = 2;
    expect(ctx.data.get("k")).toEqual({ n: 1 });
    expect(b.contexts[0]!.data.get("k")).toBeUndefined();
    await host.openSpace();
    expect(a.contexts[1]!.data.get("k")).toBeUndefined();
    await ctx.data.set("k", undefined);
    expect(ctx.data.get("k")).toBeUndefined();
    expect(host.store.dataSaves.at(-1)).toMatchObject({ pluginId: "first", data: {} });
    await host.dispose();
  });

  it("refuses a bad key, a value that is not JSON and too much; a failed store keeps the old value", async () => {
    const sample = createSamplePlugin();
    const host = await createTestHost({ plugins: [sample.plugin] });
    const ctx = sample.contexts[0]!;
    await expect(ctx.data.set("../x", 1)).rejects.toMatchObject({ code: "invalid_data" });
    await expect(ctx.data.set("f", () => 1)).rejects.toMatchObject({ code: "invalid_data" });
    await expect(ctx.data.set("big", "x".repeat(70_000))).rejects.toMatchObject({
      code: "invalid_data",
    });
    await ctx.data.set("v", 1);
    host.store.failDataWith = new Error("database down");
    await expect(ctx.data.set("v", 2)).rejects.toThrow("database down");
    expect(ctx.data.get("v")).toBe(1);
    host.store.failDataWith = null;
    await host.dispose();
  });

  it("a stored value that is not an object is read as nothing", async () => {
    const sample = createSamplePlugin();
    const space = testSpace();
    const { kernel } = rawKernel({
      [space.id]: [{ pluginId: "sample", enabled: true, config: {}, data: [1, 2] as never }],
    });
    await kernel.load([sample.plugin]);
    await kernel.openSpace(space);
    expect(sample.contexts[0]!.data.get("0")).toBeUndefined();
    await kernel.dispose();
  });
});

describe("setting locks", () => {
  function locking(lock: { current: SettingLock | null }) {
    const sample = createSamplePlugin();
    const plugin: Plugin = {
      ...sample.plugin,
      settingLocks: () => ({ loud: lock.current, greeting: { reason: "not a toggle", final: true } }),
    };
    return { ...sample, plugin };
  }

  it("a locked toggle cannot be switched on; the reason comes back on the field", async () => {
    const lock: { current: SettingLock | null } = {
      current: { reason: "Press Check first.", final: true },
    };
    const sample = locking(lock);
    const host = await createTestHost({ plugins: [sample.plugin] });
    expect(await host.kernel.settingLocks(host.space.id, "sample")).toEqual({
      loud: "Press Check first.",
    });
    const save = host.kernel.reconfigure(host.space.id, "sample", { loud: true });
    await expect(save).rejects.toBeInstanceOf(PluginConfigError);
    await save.catch((err: PluginConfigError) =>
      expect(err.issues).toEqual([{ key: "loud", message: "Press Check first." }]),
    );
    // Off may always be saved; once the lock is gone, on too.
    await host.kernel.reconfigure(host.space.id, "sample", { loud: false });
    lock.current = null;
    expect(await host.kernel.settingLocks(host.space.id, "sample")).toEqual({});
    await host.kernel.reconfigure(host.space.id, "sample", { loud: true });
    expect(sample.contexts.at(-1)!.config.loud).toBe(true);
    await host.dispose();
  });

  it("after a health check or a button, a stored on with a final lock is switched off and saved", async () => {
    const lock: { current: SettingLock | null } = { current: null };
    const sample = locking(lock);
    const host = await createTestHost({
      plugins: [sample.plugin],
      config: { sample: { loud: true } },
    });
    const events: string[] = [];
    host.kernel.events.on("plugin.reconfigured", (e) => void events.push(e.pluginId));

    // Not final (the plugin cannot tell yet): the stored value stays, the page still shows a reason.
    lock.current = { reason: "Version unknown.", final: false };
    await host.kernel.health(host.space.id, "sample");
    expect(host.store.rows.get(host.space.id)?.[0]?.config.loud).toBe(true);
    expect(await host.kernel.settingLocks(host.space.id, "sample")).toEqual({
      loud: "Version unknown.",
    });
    // Saving it on again is allowed while not final, so a save of other fields keeps it.
    await host.kernel.reconfigure(host.space.id, "sample", { loud: true, greeting: "hey" });

    lock.current = { reason: "The check failed.", final: true };
    await host.kernel.action(host.space.id, "sample", "ping");
    expect(host.store.rows.get(host.space.id)?.[0]?.config.loud).toBe(false);
    expect(sample.contexts.at(-1)!.config.loud).toBe(false);
    await tick();
    expect(events).toContain("sample");

    // Health does the same.
    lock.current = null;
    await host.kernel.reconfigure(host.space.id, "sample", { loud: true });
    lock.current = { reason: "Another version.", final: true };
    await host.kernel.health(host.space.id, "sample");
    expect(host.store.rows.get(host.space.id)?.[0]?.config.loud).toBe(false);
    await host.dispose();
  });

  it("locksChanged: a plugin that learnt something on its own gets a final lock settled", async () => {
    const lock: { current: SettingLock | null } = { current: null };
    const sample = locking(lock);
    const host = await createTestHost({
      plugins: [sample.plugin],
      config: { sample: { loud: true } },
    });
    const live = sample.contexts.at(-1)!;
    // Not final: nothing is stored.
    lock.current = { reason: "Version unknown.", final: false };
    live.locksChanged();
    await vi.waitFor(() => expect(host.store.rows.get(host.space.id)?.[0]?.config.loud).toBe(true));
    lock.current = { reason: "Another version.", final: true };
    live.locksChanged();
    await vi.waitFor(() =>
      expect(host.store.rows.get(host.space.id)?.[0]?.config.loud).toBe(false),
    );
    // The old scope was replaced by the switch-off: it can no longer ask.
    lock.current = null;
    await host.kernel.reconfigure(host.space.id, "sample", { loud: true });
    lock.current = { reason: "Again.", final: true };
    live.locksChanged();
    await tick();
    await tick();
    expect(host.store.rows.get(host.space.id)?.[0]?.config.loud).toBe(true);
    await host.dispose();
  });

  it("locks that throw lock every toggle (not final), are recorded and logged", async () => {
    const sample = createSamplePlugin();
    const broken = { current: true };
    const plugin: Plugin = {
      ...sample.plugin,
      settingLocks: () => {
        if (broken.current) throw new Error("locks exploded");
        return {};
      },
    };
    const host = await createTestHost({ plugins: [plugin], config: { sample: { loud: true } } });
    // Every toggle shows off with a reason; the page can never show a stored "on" nobody vouched for.
    expect(await host.kernel.settingLocks(host.space.id, "sample")).toEqual({
      loud: expect.stringMatching(/could not check this switch/),
    });
    const status = host.kernel.status(host.space.id).find((s) => s.pluginId === "sample");
    expect(status?.failures?.lastError).toMatch(/locks exploded/);
    expect(host.log.entries.some((e) => /setting locks failed/.test(e.msg))).toBe(true);
    // Not final: the stored on is kept (a health check does not switch it off), and a save of
    // other fields keeps it too; a switch-on from off is refused.
    await host.kernel.health(host.space.id, "sample");
    expect(host.store.rows.get(host.space.id)?.[0]?.config.loud).toBe(true);
    await host.kernel.reconfigure(host.space.id, "sample", { loud: true, greeting: "hey" });
    await host.kernel.reconfigure(host.space.id, "sample", { loud: false });
    await expect(
      host.kernel.reconfigure(host.space.id, "sample", { loud: true }),
    ).rejects.toBeInstanceOf(PluginConfigError);
    // Once the plugin answers again, the lock is gone.
    broken.current = false;
    expect(await host.kernel.settingLocks(host.space.id, "sample")).toEqual({});
    await host.dispose();
  });

  it("a switch-off from a health check never undoes a save queued ahead of it that the lock allows", async () => {
    const sample = createSamplePlugin();
    const lock: { current: SettingLock | null } = { current: null };
    const queued: { save?: Promise<void> } = {};
    let hostRef: Awaited<ReturnType<typeof createTestHost>> | null = null;
    const plugin: Plugin = {
      ...sample.plugin,
      settingLocks: () => {
        const now = lock.current;
        if (now && !queued.save && hostRef) {
          // Right after the health check read the final lock (outside the space lock): a new check
          // passes and the owner saves on, queued on the space lock ahead of the switch-off.
          lock.current = null;
          queued.save = hostRef.kernel.reconfigure(hostRef.space.id, "sample", {
            loud: true,
            greeting: "saved",
          });
        }
        return { loud: now };
      },
    };
    const host = await createTestHost({ plugins: [plugin], config: { sample: { loud: true } } });
    hostRef = host;
    lock.current = { reason: "The check failed.", final: true };
    await host.kernel.health(host.space.id, "sample");
    await queued.save;
    expect(host.store.rows.get(host.space.id)?.[0]?.config).toMatchObject({
      loud: true,
      greeting: "saved",
    });
    expect(sample.contexts.at(-1)!.config.loud).toBe(true);
    await host.dispose();
  });
});

describe("requires", () => {
  it("enables in dependency order, refuses to enable without the requirement, and disables dependents first", async () => {
    const log: string[] = [];
    const base = createSamplePlugin({ id: "base", log });
    const addon = createSamplePlugin({ id: "addon", requires: ["base"], log });
    // given in the "wrong" order on purpose
    const host = await createTestHost({ plugins: [addon.plugin, base.plugin], enable: [] });
    const { kernel, space } = host;
    const emitted: string[] = [];
    kernel.events.on("plugin.enabled", (e) => void emitted.push(`on ${e.pluginId}`));
    kernel.events.on("plugin.disabled", (e) => void emitted.push(`off ${e.pluginId}`));

    await expect(kernel.enable(space.id, "addon")).rejects.toMatchObject({
      code: "requirement_disabled",
    });
    await kernel.enable(space.id, "base");
    await kernel.enable(space.id, "addon");
    expect(log.filter((l) => l.startsWith("enable"))).toEqual([
      `enable base ${space.id}`,
      `enable addon ${space.id}`,
    ]);

    await kernel.disable(space.id, "base");
    expect(log.filter((l) => l.startsWith("dispose"))).toEqual([
      `dispose addon ${space.id}`,
      `dispose base ${space.id}`,
    ]);
    expect(kernel.status(space.id).map((s) => s.enabled)).toEqual([false, false]);
    await tick();
    expect(emitted).toEqual(["on base", "on addon", "off addon", "off base"]);

    // Turning the requirement back on does not turn the dependent back on (PLG-3's rule).
    await kernel.enable(space.id, "base");
    expect(kernel.status(space.id).find((s) => s.pluginId === "addon")?.enabled).toBe(false);
    await host.dispose();
  });

  it("boots dependents after their requirement even when given first", async () => {
    const log: string[] = [];
    const base = createSamplePlugin({ id: "base", log });
    const addon = createSamplePlugin({ id: "addon", requires: ["base"], log });
    const host = await createTestHost({ plugins: [addon.plugin, base.plugin] });
    expect(log.filter((l) => l.startsWith("enable"))).toEqual([
      `enable base ${host.space.id}`,
      `enable addon ${host.space.id}`,
    ]);
    await host.dispose();
  });

  it("`plugin.enabled` names the person who switched it on, and nobody when none is given (#390)", async () => {
    const sample = createSamplePlugin({ id: "sample" });
    const other = createSamplePlugin({ id: "other" });
    const host = await createTestHost({ plugins: [sample.plugin, other.plugin], enable: [] });
    const { kernel, space } = host;
    const seen: unknown[] = [];
    kernel.events.on("plugin.enabled", (e) => void seen.push(e));
    await kernel.enable(space.id, "sample", { by: { userId: "u1", owner: false } });
    await kernel.enable(space.id, "other");
    await tick();
    expect(seen).toStrictEqual([
      { spaceId: space.id, pluginId: "sample", by: { userId: "u1", owner: false } },
      { spaceId: space.id, pluginId: "other" },
    ]);
    await host.dispose();
  });
});

describe("reconfigure", () => {
  it("validates, persists, and rebuilds the scope with a frozen snapshot", async () => {
    const sample = createSamplePlugin();
    const host = await createTestHost({ plugins: [sample.plugin] });
    const { kernel, space } = host;
    const events: string[] = [];
    kernel.events.on("plugin.reconfigured", (e) => void events.push(e.pluginId));
    kernel.events.on("plugin.disabled", (e) => void events.push(`off ${e.pluginId}`));

    expect(sample.contexts[0]!.config).toEqual({ greeting: "hello", limit: 3 }); // defaults
    expect(Object.isFrozen(sample.contexts[0]!.config)).toBe(true);

    await kernel.reconfigure(space.id, "sample", { greeting: "hi", loud: true, mode: "b" });
    expect(sample.contexts).toHaveLength(2);
    expect(sample.contexts[1]!.config).toEqual({ greeting: "hi", limit: 3, loud: true, mode: "b" });
    expect(sample.log.filter((l) => l.startsWith("dispose"))).toHaveLength(1);
    expect(host.store.rows.get(space.id)?.[0]).toMatchObject({
      enabled: true,
      config: { greeting: "hi", loud: true },
    });
    await tick();
    expect(events).toEqual(["sample"]); // a settings save is not a disable

    const bad = kernel.reconfigure(space.id, "sample", {
      greeting: 5,
      mode: "z",
      token: "sk-1",
      nope: 1,
    });
    await expect(bad).rejects.toBeInstanceOf(PluginConfigError);
    await bad.catch((err: PluginConfigError) => {
      expect(err.issues.map((i) => i.key).sort()).toEqual(["greeting", "mode", "nope", "token"]);
    });
    expect(sample.contexts).toHaveLength(2); // a rejected save changes nothing
    await host.dispose();
  });

  it("stores settings for a plugin that is off without enabling it", async () => {
    const sample = createSamplePlugin();
    const host = await createTestHost({ plugins: [sample.plugin], enable: [] });
    await host.kernel.reconfigure(host.space.id, "sample", { greeting: "later" });
    expect(sample.contexts).toHaveLength(0);
    await host.kernel.enable(host.space.id, "sample");
    expect(sample.contexts[0]!.config.greeting).toBe("later");
    await host.dispose();
  });
});

describe("health, actions, secrets, host", () => {
  it("runs health and actions with the plugin's context, also while it is off", async () => {
    const sample = createSamplePlugin();
    const host = await createTestHost({
      plugins: [sample.plugin],
      secrets: { sample: { token: "sk-test-123456" } },
      enable: [],
    });
    const { kernel, space } = host;
    expect(kernel.status(space.id)[0]!.health).toBeUndefined();
    expect(await kernel.health(space.id, "sample")).toEqual({ status: "ok", message: "hello" });
    expect(kernel.status(space.id)[0]!.health?.status).toBe("ok");
    expect(await kernel.action(space.id, "sample", "ping")).toEqual({
      ok: true,
      message: "did ping",
    });
    await expect(kernel.action(space.id, "sample", "undeclared")).rejects.toMatchObject({
      code: "unknown_action",
    });
    expect(ids(kernel, space.id)).toEqual(NOTHING); // the throwaway context registered nothing

    host.secrets("sample").delete("token");
    expect((await kernel.health(space.id, "sample")).status).toBe("degraded");
    await host.dispose();
  });

  it("registers host contributions as plugin core, before plugins and until the space closes", async () => {
    const seen: string[] = [];
    const sample = createSamplePlugin();
    const host = await createTestHost({
      plugins: [sample.plugin],
      host: [
        {
          load: () => void seen.push("host load"),
          enable(ctx) {
            seen.push(`host enable, plugins so far: ${sample.contexts.length}`);
            ctx.register.tool({ ...echoTool, name: "host_echo" });
            ctx.onDispose(() => void seen.push("host dispose"));
          },
        },
      ],
    });
    expect(seen).toEqual(["host load", "host enable, plugins so far: 0"]);
    expect(host.registry.tool("host_echo")?.pluginId).toBe("core");
    expect(host.kernel.manifests().map((m) => m.id)).toEqual(["sample"]);
    await expect(host.kernel.disable(host.space.id, "core")).rejects.toMatchObject({
      code: "unknown_plugin",
    });
    await host.dispose();
    expect(seen.at(-1)).toBe("host dispose");
    expect(sample.log.at(-1)).toMatch(/^dispose sample/);
  });

  it("gives a plugin's space scope no provide: process-wide services belong in load (H-10)", async () => {
    const Clock = serviceKey<{ now(): number }>("clock");
    let hadProvide: boolean | null = null;
    const plugin = definePlugin({
      manifest: {
        id: "clock",
        name: "C",
        version: "1.0.0", apiVersion: 1,
        summary: "s",
        description: "d",
        provides: [],
      },
      load: (h) => void h.services.provide(Clock, { now: () => 1 }),
      enable: (ctx) => {
        hadProvide = "provide" in ctx.services;
      },
    });
    const host = await createTestHost({ plugins: [plugin] });
    // A second space enables the same plugin without ServiceTaken.
    const two = await host.openSpace();
    expect(hadProvide).toBe(false);
    expect(host.kernel.status(two.id)[0]!.error).toBeUndefined();
    expect(host.kernel.services.get(Clock).now()).toBe(1);
    await host.dispose();
    expect(host.kernel.services.maybe(Clock)).toBeUndefined();
  });
});
