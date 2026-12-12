import { afterEach, describe, expect, it, vi } from "vitest";

import {
  KernelError,
  PLUGIN_DEADLINE_MS,
  PLUGIN_OPS,
  PluginTimeout,
  createKernel,
  definePlugin,
  guard,
  noopPluginFailures,
  type SpaceContext,
} from "../src/index.js";
import {
  createFakeBundledAgents,
  createFakeManagedWorkspaces,
  createFakePluginFailures,
  createFakeSandbox,
  createFakeSecrets,
  createMemoryLogger,
  createMemoryPluginStateStore,
  testSpace,
} from "../src/testing/index.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("guard", () => {
  it("has a deadline entry for every op", () => {
    for (const op of PLUGIN_OPS) expect(PLUGIN_DEADLINE_MS).toHaveProperty(op);
  });

  it("returns the value of a call that finishes in time", async () => {
    await expect(guard("p", "health", () => 7)).resolves.toBe(7);
    await expect(guard("p", "health", () => Promise.resolve(8), { ms: 50 })).resolves.toBe(8);
  });

  it("rejects PluginTimeout at the deadline and aborts the signal", async () => {
    let seen: AbortSignal | null = null;
    const err = await guard(
      "slow",
      "action",
      (signal) => {
        seen = signal;
        return new Promise<never>(() => undefined);
      },
      { ms: 20 },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PluginTimeout);
    expect(err).toBeInstanceOf(KernelError);
    expect(err).toMatchObject({ code: "plugin_timeout", pluginId: "slow", op: "action", ms: 20 });
    expect(seen!.aborted).toBe(true);
    expect(seen!.reason).toBe(err);
  });

  describe("late answers, on a fake clock", () => {
    afterEach(() => void vi.useRealTimers());
    const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    it("hands a late value to onLate", async () => {
      fakeClock();
      const late: string[] = [];
      const p = guard("p", "enable", () => sleep(40).then(() => "scope"), {
        ms: 10,
        onLate: (v) => late.push(v),
      });
      const timedOut = expect(p).rejects.toBeInstanceOf(PluginTimeout);
      await vi.advanceTimersByTimeAsync(10);
      await timedOut;
      expect(late).toEqual([]);
      await vi.advanceTimersByTimeAsync(30);
      expect(late).toEqual(["scope"]);
    });

    it("drops a late rejection", async () => {
      fakeClock();
      const p = guard("p", "enable", () => sleep(30).then(() => Promise.reject(new Error("x"))), {
        ms: 5,
      });
      const timedOut = expect(p).rejects.toBeInstanceOf(PluginTimeout);
      await vi.advanceTimersByTimeAsync(5);
      await timedOut;
      // The late rejection lands here: an unhandled one would fail the run.
      await vi.advanceTimersByTimeAsync(25);
    });
  });

  it("follows an external abort", async () => {
    const ctl = new AbortController();
    let inner: AbortSignal | null = null;
    const p = guard(
      "p",
      "tool.execute",
      (signal) => {
        inner = signal;
        return new Promise<never>(() => undefined);
      },
      { signal: ctl.signal },
    );
    const reason = new Error("stop");
    ctl.abort(reason);
    await expect(p).rejects.toBe(reason);
    expect(inner!.aborted).toBe(true);
  });

  it("rejects at once when the external signal is already aborted, without calling fn", async () => {
    const ctl = new AbortController();
    ctl.abort(new Error("gone"));
    let called = false;
    await expect(
      guard(
        "p",
        "job",
        () => {
          called = true;
        },
        { signal: ctl.signal },
      ),
    ).rejects.toThrow("gone");
    expect(called).toBe(false);
  });

  it("passes errors through unchanged, thrown or rejected", async () => {
    const boom = new Error("boom");
    await expect(
      guard("p", "health", () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    await expect(guard("p", "health", () => Promise.reject(boom))).rejects.toBe(boom);
  });

  it("has no deadline for an op whose default is null", async () => {
    expect(PLUGIN_DEADLINE_MS["node.run"]).toBeNull();
    await expect(guard("p", "node.run", () => sleep(20).then(() => 1))).resolves.toBe(1);
  });
});

describe("kernel-api stubs", () => {
  it("ctx.jobs is live in an enabled scope", async () => {
    let ctx: SpaceContext | null = null;
    const kernel = createKernel({
      store: createMemoryPluginStateStore(),
      log: createMemoryLogger(),
      secrets: () => createFakeSecrets(),
    });
    await kernel.load([
      definePlugin({
        manifest: {
          id: "jobby",
          name: "Jobby",
          version: "1.0.0",
          summary: "s",
          description: "d",
          provides: [],
          defaultEnabled: true,
          apiVersion: 1,
          icon: "gear",
          uses: { services: [] },
        },
        enable(c) {
          ctx = c;
        },
      }),
    ]);
    const space = testSpace();
    await kernel.openSpace(space);
    const codeOf = (fn: () => unknown): string | null => {
      try {
        fn();
        return null;
      } catch (err) {
        return err instanceof KernelError ? err.code : "not a KernelError";
      }
    };
    // The kernel step implemented ctx.jobs: both calls are live in an enabled scope.
    expect(codeOf(() => ctx!.jobs.run("k", () => Promise.resolve()))).toBeNull();
    expect(
      codeOf(() =>
        ctx!.jobs.poller({ id: "x", intervalMs: 15_000, tick: () => Promise.resolve() }),
      ),
    ).toBeNull();
    expect(kernel.status(space.id)).toEqual([
      expect.objectContaining({ pluginId: "jobby", enabled: true, state: "ok" }),
    ]);
    await kernel.disable(space.id, "jobby");
    expect(kernel.status(space.id)[0]!.state).toBe("off");
    await kernel.dispose();
  });

  it("the no-op failure sink never throws", () => {
    const sink = noopPluginFailures();
    expect(() => sink.report("s", "p", "health", new Error("x"))).not.toThrow();
    expect(() => sink.ok("s", "p", "health")).not.toThrow();
  });

  it("fakes behave", async () => {
    const space = testSpace();
    const failures = createFakePluginFailures();
    failures.report(space.id, "core", "event", "ignored");
    failures.report(space.id, "p", "event", new Error("bad"));
    failures.ok(space.id, "p", "event");
    expect(failures.events).toEqual([
      { kind: "report", spaceId: space.id, pluginId: "p", op: "event", message: "bad" },
      { kind: "ok", spaceId: space.id, pluginId: "p", op: "event" },
    ]);

    const sandbox = createFakeSandbox({ available: "development mode" });
    expect(sandbox.available()).toEqual({ ok: false, reason: "development mode", kind: "development" });
    sandbox.setAvailable({ reason: "no pool", kind: "not_configured" });
    expect(sandbox.available()).toEqual({ ok: false, reason: "no pool", kind: "not_configured" });
    sandbox.setAvailable(true);
    expect(sandbox.available()).toEqual({ ok: true });
    const step = (command: string) => ({ command, timeoutMs: 1, network: "off" as const });
    await expect(
      sandbox.exec(space, { pluginId: "github", sessionId: "s1", steps: [step("pnpm test")] }),
    ).resolves.toEqual({ steps: [{ command: "pnpm test", exitCode: 0, timedOut: false, output: "", durationMs: 0 }] });
    expect(sandbox.calls).toHaveLength(1);
    // A batch stops at the first failing step, unless that step says to go on.
    sandbox.onExec((_s, q) => ({ exitCode: q.command === "b" ? 2 : 0, timedOut: false, output: "" }));
    const out = await sandbox.exec(space, { pluginId: "github", sessionId: "s1", steps: [step("a"), step("b"), step("c")] });
    expect(out.steps.map((s) => [s.command, s.exitCode])).toEqual([["a", 0], ["b", 2]]);
    expect(sandbox.calls.map((c) => c.command)).toEqual(["pnpm test", "a", "b"]);
    const rev = "c".repeat(40);
    const on = await sandbox.exec(space, {
      pluginId: "github",
      sessionId: "s1",
      rev,
      steps: [{ ...step("b"), continueOnFailure: true }, step("c")],
    });
    expect(on.steps.map((s) => [s.command, s.exitCode])).toEqual([["b", 2], ["c", 0]]);
    expect(sandbox.calls.slice(-2).map((c) => c.rev)).toEqual([rev, rev]);

    const managed = createFakeManagedWorkspaces();
    const q = {
      pluginId: "github",
      key: "o/r",
      name: "o/r",
      cloneUrl: "https://x/o/r.git",
      credentialSlot: "token",
    };
    const a = await managed.ensure(space, q);
    expect(await managed.ensure(space, q)).toEqual(a);
    const fix = await managed.publishFix(space, {
      sessionId: "s1",
      base: "feat",
      title: "t",
      body: "b",
      expectHeadSha: "abc",
      draft: true,
    });
    expect(fix.pushedSha).toHaveLength(40);
    managed.refuseNext(new Error("refused"));
    await expect(
      managed.publishFix(space, {
        sessionId: "s1",
        base: "feat",
        title: "t",
        body: "b",
        expectHeadSha: "abc",
      }),
    ).rejects.toThrow("refused");
    managed.commitNext({ sha: null, files: 0 });
    expect(await managed.commitFix(space, { pluginId: "github", sessionId: "s1", message: "m" })).toEqual({ sha: null, files: 0, outside: [] });
    expect((await managed.commitFix(space, { pluginId: "github", sessionId: "s1", message: "m" })).sha).toHaveLength(40);
    managed.patchNext({ patch: "diff --git a/x b/x\n" }, { patch: "", truncated: true });
    const pq = { pluginId: "github", sessionId: "s1" };
    expect(await managed.fixPatch(space, pq)).toEqual({ patch: "diff --git a/x b/x\n", truncated: false });
    expect(await managed.fixPatch(space, pq)).toEqual({ patch: "", truncated: true });
    expect(await managed.fixPatch(space, pq)).toEqual({ patch: "", truncated: false });
    expect(managed.patchReads).toHaveLength(3);
    await managed.discardFix(space, { pluginId: "github", sessionId: "s1" });
    expect(managed.commits).toHaveLength(2);
    expect(managed.discarded).toEqual([{ spaceId: space.id, pluginId: "github", sessionId: "s1" }]);
    await managed.remove(space, q);
    expect(managed.workspaces).toEqual([]);

    const agents = createFakeBundledAgents();
    const r1 = await agents.ensure(space, { pluginId: "github", key: "github/reviewer" });
    expect(await agents.ensure(space, { pluginId: "github", key: "github/reviewer" })).toEqual(r1);
  });
});
