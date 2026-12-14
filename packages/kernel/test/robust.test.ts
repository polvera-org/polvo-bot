// Failure isolation (design K3–K6, §8.1): fixture plugins that hang or throw in every hook. For
// each one the kernel keeps serving, other plugins and spaces are untouched, the space's lock is
// released, the status says what went wrong, and anything built late is torn down.
import { setImmediate as tick } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AgentFiles,
  Approvals,
  Audit,
  BundledAgents,
  definePlugin,
  FastModel,
  KernelError,
  Runs,
  Sandbox,
  Tools,
  type Plugin,
  type PluginManifest,
  type SpaceContext,
  validateManifest,
} from "../src/index.js";
import {
  createFakeBundledAgents,
  createFakeFastModel,
  createFakeSandbox,
  createTestHost,
  type TestHost,
} from "../src/testing/index.js";
import { createSamplePlugin, echoTool } from "./support/samples.js";

const DEADLINE_MS = 40;
const DEADLINES = {
  load: DEADLINE_MS,
  enable: DEADLINE_MS,
  dispose: DEADLINE_MS,
  health: DEADLINE_MS,
  action: DEADLINE_MS,
  event: DEADLINE_MS,
};
const never = () => new Promise<never>(() => undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The deadlines on a fake clock: a hook passes its deadline when the test moves the clock, never
 * because a loaded machine was slow. setImmediate stays real, for `tick`.
 */
function fakeClock() {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());
}

/**
 * Settles `p` on the fake clock: lets the work that needs no clock finish first, then moves the
 * clock one deadline at a time until `p` settles (a hang passes its deadline, and so on).
 */
async function due<T>(p: Promise<T>): Promise<T> {
  let done = false;
  const out = p.finally(() => void (done = true));
  out.catch(() => undefined);
  for (let i = 0; i < 100 && !done; i++) {
    await tick();
    if (!done) await vi.advanceTimersByTimeAsync(DEADLINE_MS);
  }
  return out;
}

const hosts: TestHost[] = [];
afterEach(async () => {
  while (hosts.length) await hosts.pop()!.dispose();
});

function fixture(id: string, hooks: Omit<Plugin, "manifest">, extra: Partial<PluginManifest> = {}): Plugin {
  return definePlugin({
    manifest: {
      id,
      name: id,
      version: "1.0.0",
      apiVersion: 1,
      summary: "s",
      description: "d",
      provides: [],
      settings: { fields: [], actions: [{ id: "go", label: "Go" }] },
      uses: { services: [] },
      ...extra,
    },
    ...hooks,
  });
}

async function hostOf(plugins: Plugin[]) {
  const bystander = createSamplePlugin({ id: "bystander" });
  const host = await due(
    createTestHost({ plugins: [...plugins, bystander.plugin], deadlines: DEADLINES }),
  );
  hosts.push(host);
  const status = (id: string, spaceId = host.space.id) =>
    host.kernel.status(spaceId).find((s) => s.pluginId === id)!;
  /** The space's lock is free and the bystander still works. */
  const healthy = async () => {
    await due(host.kernel.disable(host.space.id, "bystander"));
    await due(host.kernel.enable(host.space.id, "bystander"));
    expect(status("bystander")).toMatchObject({ enabled: true, state: "ok" });
    expect(host.registry.tool("bystander_echo")).toBeDefined();
  };
  return { host, status, healthy };
}

describe("a plugin that hangs or throws", () => {
  fakeClock();

  it("in load: is switched off with the reason, and boot goes on", async () => {
    const { host, status, healthy } = await hostOf([
      fixture("hangs", { load: never, enable: () => undefined }),
      fixture("throws", { load: () => Promise.reject(new Error("no binary")) }),
    ]);
    expect(status("hangs")).toMatchObject({ state: "error", error: "load failed: load timed out after 40 ms" });
    expect(status("throws")).toMatchObject({ state: "error", error: "load failed: no binary" });
    expect((await due(host.kernel.health(host.space.id, "hangs"))).status).toBe("unavailable");
    await healthy();
  });

  it("in enable: the lock is released at the deadline, and what it registers late is refused and torn down", async () => {
    let late: (() => void) | null = null;
    const torn: string[] = [];
    let lateError: unknown = null;
    const slow = fixture("slow", {
      enable: (ctx) =>
        new Promise<void>((resolve) => {
          ctx.onDispose(() => void torn.push("early"));
          late = () => {
            try {
              ctx.register.tool({ ...echoTool, name: "slow_echo" });
            } catch (err) {
              lateError = err;
            }
            resolve();
          };
        }),
    });
    const { host, status, healthy } = await hostOf([slow, fixture("throws", { enable: () => Promise.reject(new Error("boom")) })]);
    expect(status("slow")).toMatchObject({ enabled: true, state: "error", error: "enable timed out after 40 ms" });
    expect(status("throws")).toMatchObject({ state: "error", error: "boom" });
    expect(torn).toEqual(["early"]);
    expect(status("slow").failures).toMatchObject({ count: 1, lastOp: "enable" });
    await healthy();
    late!();
    await tick();
    expect((lateError as KernelError).code).toBe("scope_disposed");
    expect(host.registry.tool("slow_echo")).toBeUndefined();
  });

  it("in a disposer: disable finishes at the deadline and the other disposers still run", async () => {
    const ran: string[] = [];
    const { host, status, healthy } = await hostOf([
      fixture("sticky", {
        enable(ctx) {
          ctx.onDispose(() => void ran.push("first"));
          ctx.onDispose(never);
          ctx.onDispose(() => {
            throw new Error("bad disposer");
          });
          ctx.register.tool({ ...echoTool, name: "sticky_echo" });
        },
      }),
    ]);
    await due(host.kernel.disable(host.space.id, "sticky"));
    expect(ran).toEqual(["first"]);
    expect(host.registry.tool("sticky_echo")).toBeUndefined();
    expect(status("sticky").state).toBe("off");
    await healthy();
    // Re-enabled, its ledger starts clean.
    await due(host.kernel.enable(host.space.id, "sticky"));
    expect(status("sticky").failures).toBeUndefined();
  });

  it("in health: answers unavailable at the deadline instead of hanging the request", async () => {
    const { host, status, healthy } = await hostOf([
      fixture("hangs", { health: never }),
      fixture("throws", { health: () => Promise.reject(new Error("sick")) }),
    ]);
    expect(await due(host.kernel.health(host.space.id, "hangs"))).toEqual({
      status: "unavailable",
      message: "health timed out after 40 ms",
    });
    expect(status("hangs").state).toBe("error");
    expect(await due(host.kernel.health(host.space.id, "throws"))).toMatchObject({
      message: "sick",
    });
    await healthy();
  });

  it("in an action: answers ok false at the deadline", async () => {
    const { host, healthy } = await hostOf([
      fixture("hangs", { action: never }),
      fixture("throws", { action: () => Promise.reject(new Error("broken button")) }),
      fixture("garbage", { action: () => Promise.resolve(undefined as never) }),
    ]);
    expect(await due(host.kernel.action(host.space.id, "hangs", "go"))).toEqual({
      ok: false,
      message: "action timed out after 40 ms",
    });
    expect(await due(host.kernel.action(host.space.id, "throws", "go"))).toEqual({
      ok: false,
      message: "broken button",
    });
    expect((await due(host.kernel.action(host.space.id, "garbage", "go"))).ok).toBe(false);
    await healthy();
  });

  it("in an event handler: other handlers run, the failure is recorded, and 3 in a row make it degraded", async () => {
    const seen: string[] = [];
    const { host, status, healthy } = await hostOf([
      fixture("listener", {
        enable(ctx) {
          ctx.events.on("automation.changed", never);
          ctx.events.on("automation.changed", () => {
            throw new Error("handler broke");
          });
          ctx.events.on("automation.changed", (e) => void seen.push(e.automationId));
        },
      }),
    ]);
    for (const automationId of ["a", "b"]) host.kernel.events.emit("automation.changed", { spaceId: host.space.id, automationId });
    // Both events' hung handlers pass their deadline.
    await tick();
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(seen).toEqual(["a", "b"]);
    const s = status("listener");
    expect(s.state).toBe("degraded");
    expect(s.failures).toMatchObject({ lastOp: "event" });
    expect(s.failures!.count).toBeGreaterThanOrEqual(3);
    expect(s.failures!.degradedSince).not.toBeNull();
    expect(host.log.entries.some((e) => e.level === "error" && e.data.pluginId === "listener")).toBe(true);
    await healthy();
  });

  it("leaves other spaces alone", async () => {
    let fail = false;
    const { host, status } = await hostOf([
      fixture("moody", { enable: () => (fail ? Promise.reject(new Error("not here")) : undefined) }),
    ]);
    fail = true;
    const two = await due(host.openSpace());
    expect(status("moody", two.id).state).toBe("error");
    expect(status("moody").state).toBe("ok");
  });
});

describe("races (H-12)", () => {
  fakeClock();

  it("drops a health result from a scope that was replaced meanwhile", async () => {
    let release!: () => void;
    let calls = 0;
    // On the fake clock the first health call has no deadline that a slow reconfigure could pass:
    // it answers when the test releases it, after the scope was replaced.
    const { host, status } = await hostOf([
      fixture(
        "racy",
        {
          health: () => {
            calls += 1;
            return calls === 1
              ? new Promise((r) => (release = () => r({ status: "degraded", message: "old" })))
              : Promise.resolve({ status: "ok", message: "new" });
          },
        },
        { settings: { fields: [{ key: "x", kind: "text", label: "X" }], actions: [{ id: "go", label: "Go" }] } },
      ),
    ]);
    const pending = host.kernel.health(host.space.id, "racy");
    await tick();
    expect(calls).toBe(1);
    await host.kernel.reconfigure(host.space.id, "racy", { x: "changed" });
    release();
    expect((await pending).message).toBe("old"); // the caller still gets its answer
    expect(status("racy").health).toBeUndefined(); // but it is not cached as the plugin's state
  });

  it("an action of a plugin that is off runs on a throwaway context that registers nothing", async () => {
    let err: unknown = null;
    let jobsErr: unknown = null;
    const { host } = await hostOf([
      fixture(
        "off",
        {
          action(ctx) {
            try {
              ctx.register.tool({ ...echoTool, name: "off_echo" });
            } catch (e) {
              err = e;
            }
            try {
              ctx.jobs.run("x", () => Promise.resolve());
            } catch (e) {
              jobsErr = e;
            }
            return Promise.resolve({ ok: true, message: "done" });
          },
        },
        { defaultEnabled: false },
      ),
    ]);
    await due(host.kernel.disable(host.space.id, "off"));
    expect(await due(host.kernel.action(host.space.id, "off", "go"))).toEqual({
      ok: true,
      message: "done",
    });
    expect((err as KernelError).code).toBe("not_implemented");
    expect((err as KernelError).message).toMatch(/register is not available outside enable/);
    expect((jobsErr as KernelError).code).toBe("not_implemented");
    expect(host.registry.tool("off_echo")).toBeUndefined();
  });
});

describe("the manifest contract (H-09, G6)", () => {
  const base: PluginManifest = {
    id: "mm",
    name: "M",
    version: "1.0.0",
    apiVersion: 1,
    summary: "s",
    description: "d",
    provides: [],
  };
  const problem = (over: Record<string, unknown>) => {
    try {
      validateManifest({ ...base, ...over });
      return null;
    } catch (err) {
      return err instanceof KernelError ? `${err.code}: ${err.message}` : String(err);
    }
  };

  it("requires a known apiVersion and refuses the others", () => {
    expect(problem({})).toBeNull();
    expect(problem({ apiVersion: undefined })).toMatch(/invalid_manifest: .*apiVersion/);
    expect(problem({ apiVersion: 2 })).toMatch(/apiVersion must be one of 1/);
  });

  it("checks semver, requires ids, uses and icon", () => {
    expect(problem({ version: "1" })).toMatch(/semver/);
    expect(problem({ version: "1.2.3-beta.1" })).toBeNull();
    expect(problem({ requires: ["Not An Id"] })).toMatch(/requires/);
    expect(problem({ requires: ["mm"] })).toMatch(/require itself/);
    expect(problem({ uses: { services: ["runs"], secrets: ["token"] } })).toMatch(/not a secret field/);
    expect(problem({ uses: { services: ["Runs!"] } })).toMatch(/uses/);
    expect(problem({ icon: "GitHub Logo" })).toMatch(/icon/);
    expect(problem({ defaultEnabled: "yes" })).toMatch(/defaultEnabled/);
    expect(problem({ extra: 1 })).toMatch(/invalid_manifest/);
  });

  it("is what kernel.load applies", async () => {
    const host = createTestHost({ plugins: [fixture("old", {}, { apiVersion: 0 })] });
    await expect(host).rejects.toMatchObject({ code: "invalid_manifest" });
  });
});

describe("scoped services (H-05, design §5.2)", () => {
  async function scoped(uses: string[], o: { strict?: boolean } = {}) {
    const contexts: SpaceContext[] = [];
    const plugin = fixture(
      "scoped",
      { enable: (ctx) => void contexts.push(ctx) },
      { uses: { services: uses, emits: ["automation.changed"] } },
    );
    const host = await createTestHost({ plugins: [plugin], ...(o.strict ? { strictPlugins: true } : {}) });
    hosts.push(host);
    const two = await host.openSpace();
    return { host, two, ctx: contexts[0]!, other: contexts[1]! };
  }

  it("binds space-bound services to the plugin's own space", async () => {
    const { host, two, ctx } = await scoped(["runs", "approvals", "audit"]);
    const runs = ctx.services.get(Runs);
    await expect(
      runs.start(two, { agentId: "a", prompt: "p", origin: { kind: "owner", userId: "u" } }),
    ).rejects.toMatchObject({ code: "foreign_space" });
    await expect(
      ctx.services.get(Audit).write(two, { actor: { kind: "system" }, action: "x" }),
    ).rejects.toThrow(/another space/);
    // Its own space works.
    await ctx.services.get(Audit).write(host.space, { actor: { kind: "system" }, action: "mine" });
    expect(host.fakes.audit.rows.some((r) => r.action === "mine")).toBe(true);
  });

  it("gives approvals without decide", async () => {
    const { host, ctx } = await scoped(["approvals"]);
    const approvals = ctx.services.get(Approvals);
    expect("decide" in approvals).toBe(false);
    const { approvalId } = await approvals.request(host.space, {
      origin: { kind: "owner", userId: "u" },
      action: "Do it",
      summary: "s",
      binding: {},
      expiresInMs: 60_000,
    });
    expect((await approvals.get(host.space, approvalId)).status).toBe("pending");
  });

  it("refuses plugin_slots and non-automation origins in tools.invoke", async () => {
    const { host, ctx } = await scoped(["tools"]);
    const tools = ctx.services.get(Tools);
    const auto = { kind: "automation" as const, automationId: "a", automationRunId: "r", nodeId: "n" };
    await expect(
      tools.invoke(host.space, { tool: "x", input: {}, origin: auto, grants: { tools: ["x"], credentials: "plugin_slots" } }),
    ).rejects.toMatchObject({ code: "foreign_space" });
    await expect(
      tools.invoke(host.space, {
        tool: "x",
        input: {},
        origin: { kind: "owner", userId: "u" },
        grants: { tools: ["x"], credentials: [] },
      }),
    ).rejects.toThrow(/only for an automation/);
  });

  it("runs the sandbox for the calling plugin only (R-11)", async () => {
    const { host, ctx } = await scoped(["sandbox"]);
    const fake = createFakeSandbox();
    host.kernel.services.provide(Sandbox, fake);
    const sandbox = ctx.services.get(Sandbox);
    const steps = [{ command: "true", network: "off" as const, timeoutMs: 1000 }];
    await expect(sandbox.exec(host.space, { pluginId: "github", sessionId: "s", steps })).rejects.toMatchObject({
      code: "foreign_space",
    });
    expect(fake.calls).toHaveLength(0);
    await expect(sandbox.exec(host.space, { pluginId: "scoped", sessionId: "s", steps })).resolves.toEqual({
      steps: [{ command: "true", exitCode: 0, timedOut: false, output: "", durationMs: 0 }],
    });
  });

  it("ensures bundled agents of the calling plugin or of the core catalog only", async () => {
    const { host, ctx } = await scoped(["bundled-agents"]);
    host.kernel.services.provide(BundledAgents, createFakeBundledAgents());
    const agents = ctx.services.get(BundledAgents);
    await expect(agents.ensure(host.space, { pluginId: "github", key: "github/x" })).rejects.toMatchObject({ code: "foreign_space" });
    await expect(agents.ensure(host.space, { pluginId: "scoped", key: "scoped/x" })).resolves.toHaveProperty("agentId");
    await expect(agents.ensure(host.space, { pluginId: "bundles", key: "core/wren" })).resolves.toHaveProperty("agentId");
  });

  it("streams from the fast model for the plugin's own space only", async () => {
    const { host, two, ctx } = await scoped(["fast-model"]);
    const fake = createFakeFastModel({ turns: [{ text: "Hello there." }] });
    host.kernel.services.provide(FastModel, fake);
    const model = ctx.services.get(FastModel);
    const req = { agentId: "a", model: "m", reasoning: false, messages: [{ role: "user" as const, content: "hi" }] };
    expect(() => model.stream(two, req)).toThrow(/another space/);
    await expect(model.ready(two, {})).rejects.toMatchObject({ code: "foreign_space" });
    expect(fake.calls).toHaveLength(0);
    const events = [];
    for await (const e of model.stream(host.space, req)) events.push(e);
    expect(events.at(-1)).toMatchObject({ type: "done", text: "Hello there." });
    expect(fake.calls).toEqual([expect.objectContaining({ spaceId: host.space.id, agentId: "a" })]);
  });

  it("reads agent files for the plugin's own space only", async () => {
    const { host, two, ctx } = await scoped(["agent-files"]);
    host.fakes.agentFiles.put("a", "memory/MEMORY.md", "- tea\n");
    const files = ctx.services.get(AgentFiles);
    await expect(files.roots(two, "a")).rejects.toMatchObject({ code: "foreign_space" });
    await expect(files.read(two, "a", "memory/MEMORY.md")).rejects.toMatchObject({ code: "foreign_space" });
    await expect(files.search(two, "a", "tea")).rejects.toMatchObject({ code: "foreign_space" });
    expect(host.fakes.agentFiles.calls).toEqual([]);
    await expect(files.roots(host.space, "a")).resolves.toEqual(["memory"]);
    await expect(files.read(host.space, "a", "memory/MEMORY.md")).resolves.toMatchObject({ ok: true, text: "- tea" });
  });

  it("audits an undeclared service once, and refuses it in strict mode", async () => {
    const lax = await scoped([]);
    lax.ctx.services.maybe(Audit);
    lax.ctx.services.get(Audit);
    await sleep(1);
    const rows = lax.host.fakes.audit.rows.filter((r) => r.action === "plugin.undeclared_service");
    expect(rows).toEqual([
      expect.objectContaining({ target: "scoped", detail: { service: "audit" }, spaceId: lax.host.space.id }),
    ]);
    const strict = await scoped([], { strict: true });
    expect(() => strict.ctx.services.get(Runs)).toThrow(/without declaring/);
  });

  it("scopes emit: declared keys only, always this space's id", async () => {
    const { host, two, ctx } = await scoped([]);
    const got: string[] = [];
    host.kernel.events.on("automation.changed", (e) => void got.push(e.spaceId));
    ctx.events.emit("automation.changed", { spaceId: two.id, automationId: "p" });
    await sleep(1);
    expect(got).toEqual([host.space.id]);
    expect(() =>
      ctx.events.emit("approval.resolved", { spaceId: host.space.id, approvalId: "a", status: "approved" }),
    ).toThrow(/may not emit/);
  });
});
