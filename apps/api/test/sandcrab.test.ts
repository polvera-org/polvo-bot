// POLVO_ISOLATION=sandcrab (src/sandcrab.ts, docs/plans/sandcrab-adoption.design.md phase 3): the
// setting, the mount roots, which launcher each kind of process gets, the start (a clear error,
// never a fallback; recovery once, by the owner label) and the composition, over a fake Sandcrab
// client. A real server is in packages/launcher-sandcrab/test/launcher.test.ts.
import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  HOST,
  createLocalLauncher,
  currentLauncher,
  currentRunLauncher,
  runIdentity,
  type LaunchSpec,
  type Launcher,
} from "@polvo/kernel/harness";
import { SandcrabStartError, type SandcrabClient } from "@polvo/launcher-sandcrab";
import { afterAll, describe, expect, it, vi } from "vitest";

import { compose } from "../src/compose.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { reportLines, sandcrabOk } from "../src/ops/isolation.js";
import {
  SANDCRAB_DATA_FOLDERS,
  harnessRunLauncher,
  sandcrabMountRoots,
  startSandcrab,
  withSandboxSweep,
} from "../src/sandcrab.js";
import { removeDir, stackEnv, tempDir, throwawayDb } from "./e2e/support/stack.js";
import { SKIP_MESSAGE, dbReachable } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const BASE = {
  POLVO_DATA_DIR: "/srv/polvo",
  POLVO_PUBLIC_URL: "https://polvo.example.com/",
  BETTER_AUTH_SECRET: "s".repeat(32),
  POLVO_AGENT_POOL: "61000-61009",
};
const problems = (env: Record<string, string>) => {
  try {
    loadConfig({ ...BASE, ...env });
    return "";
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as ConfigError).problems.join("\n");
  }
};

describe("POLVO_ISOLATION=sandcrab", () => {
  it("is the pool users with the Sandcrab settings, at deploy/sandcrab's defaults, set or unset", () => {
    for (const env of [{ POLVO_ISOLATION: "sandcrab" }, {}]) {
      const c = loadConfig({ ...BASE, ...env });
      expect(c.isolation).toBe("users");
      expect(c.sandcrab).toEqual({ socketPath: "/run/sandcrab-server/server.sock", template: "polvo", owner: "polvo" });
      expect(c.warnings).toEqual([]);
    }
  });

  it("needs the agent pool", () => {
    expect(problems({ POLVO_ISOLATION: "sandcrab", POLVO_AGENT_POOL: "" })).toMatch(/POLVO_AGENT_POOL is missing/);
  });

  it("users and none have no Sandcrab settings; one given anyway is a warning and ignored", () => {
    const users = loadConfig({ ...BASE, POLVO_ISOLATION: "users", POLVO_SANDCRAB_SOCKET: "/run/x.sock" });
    expect(users.sandcrab).toBeNull();
    expect(users.warnings.join("\n")).toMatch(/POLVO_SANDCRAB_SOCKET is ignored: POLVO_ISOLATION is not sandcrab/);
    const none = loadConfig({ ...BASE, POLVO_ISOLATION: "none", POLVO_UNSAFE_NO_ISOLATION: "1", POLVO_SANDCRAB_SOCKET: "/run/x.sock" });
    expect(none.sandcrab).toBeNull();
    expect(none.warnings.join("\n")).toMatch(/POLVO_SANDCRAB_SOCKET is ignored: POLVO_ISOLATION is not sandcrab/);
  });

  it("POLVO_REQUIRE_ISOLATION=1 is allowed with it", () => {
    expect(loadConfig({ ...BASE, POLVO_ISOLATION: "sandcrab", POLVO_REQUIRE_ISOLATION: "1" }).requireIsolation).toBe(true);
  });
});

describe("the mount roots", () => {
  it("each data folder by name read-write, the harness root read-only; never the data folder itself", () => {
    const roots = sandcrabMountRoots("/var/lib/polvo");
    expect(roots).toEqual([
      { path: "/var/lib/polvo/repos", mode: "rw" },
      { path: "/var/lib/polvo/checkouts", mode: "rw" },
      { path: "/var/lib/polvo/scratch", mode: "rw" },
      { path: "/var/lib/polvo/memory", mode: "rw" },
      { path: "/var/lib/polvo/agent-home", mode: "rw" },
      { path: "/var/lib/polvo/harness-state", mode: "rw" },
      { path: "/var/lib/polvo/runs", mode: "rw" },
      { path: "/var/lib/polvo/untrusted", mode: "rw" },
      { path: "/var/lib/polvo/authority", mode: "rw" },
      { path: "/opt/polvo-harness", mode: "ro" },
    ]);
    expect(roots.map((r) => r.path)).not.toContain("/var/lib/polvo");
    expect(SANDCRAB_DATA_FOLDERS).toHaveLength(9);
  });
});

/** A launcher that records which specs reached it. */
function recording(name: string): Launcher & { seen: string[] } {
  const seen: string[] = [];
  const outcome = { code: 0, signal: null, stdout: new Uint8Array(), stderr: "", timedOut: false, aborted: false, overflow: false, spawnError: null, outputError: null, unavailable: false };
  return {
    seen,
    spawn(spec) {
      seen.push(`spawn ${spec.label}`);
      return createLocalLauncher().spawn({ ...spec, argv: ["/bin/true"], as: HOST });
    },
    exec(spec) {
      seen.push(`exec ${spec.label}`);
      return Promise.resolve(outcome);
    },
    sweep: () => Promise.resolve(true),
    reap: (o) => {
      seen.push(`reap ${o.label}`);
      return Promise.resolve("gone");
    },
    capabilities: () => ({ backend: name, isolation: { ok: true, reason: null }, computer: { ok: false, reason: name } }),
  };
}

describe("harnessRunLauncher", () => {
  const spec = (label: string, as: LaunchSpec["as"]): LaunchSpec => ({ label, argv: ["/x"], env: {}, cwd: "/", as, folders: [] });

  it("a space's run (a run user) goes to the sandbox; a check with no run user and the host stay local", async () => {
    const sandbox = recording("sandcrab");
    const local = recording("local");
    const l = harnessRunLauncher(sandbox, local);
    await l.spawn(spec("run:r1", runIdentity({ uid: 61001, gid: 61001 }))).exit;
    await l.spawn(spec("run:check", runIdentity(null))).exit;
    await l.spawn(spec("host", HOST)).exit;
    await l.exec({ ...spec("pool", runIdentity({ uid: 61001, gid: 61001 })), timeoutMs: 1000 });
    await l.exec({ ...spec("probe", runIdentity(null)), timeoutMs: 1000 });
    await l.reap({ label: "run:r2", since: new Date(), graceMs: 0 });
    await l.reap({ label: "run:r3", since: new Date(), graceMs: 0, pid: 123, command: "/x" });
    expect(sandbox.seen).toEqual(["spawn run:r1", "exec pool", "reap run:r2"]);
    expect(local.seen).toEqual(["spawn run:check", "spawn host", "exec probe", "reap run:r3"]);
    expect(l.capabilities().backend).toBe("sandcrab");
  });
});

describe("withSandboxSweep (review m1)", () => {
  const POOL = { first: 61000, last: 61009 };
  /** A launcher whose sweep records the uid and answers `clear` (a rejection when null). */
  function sweeper(name: string, clear: boolean | null) {
    const swept: string[] = [];
    const l = recording(name);
    l.sweep = (as) => {
      swept.push(as.kind === "run" && as.runAs ? `uid:${as.runAs.uid}` : as.kind);
      return clear === null ? Promise.reject(new Error("CONNECTION_LOST")) : Promise.resolve(clear);
    };
    return { l, swept };
  }

  it("a space run user's sweep destroys its sandboxes and stops its processes; clear only when both are", async () => {
    const sandbox = sweeper("sandcrab", true);
    const local = sweeper("local", true);
    const l = withSandboxSweep(local.l, sandbox.l, POOL);
    expect(await l.sweep(runIdentity({ uid: 61001, gid: 61001 }), { graceMs: 0 })).toBe(true);
    expect(sandbox.swept).toEqual(["uid:61001"]);
    expect(local.swept).toEqual(["uid:61001"]);
    expect(await withSandboxSweep(sweeper("local", false).l, sandbox.l, POOL).sweep(runIdentity({ uid: 61001, gid: 61001 }), { graceMs: 0 })).toBe(false);
    expect(l.capabilities().backend).toBe("local");
  });

  it("a sandbox left over, or a server that does not answer, is not clear; the local sweep still runs", async () => {
    for (const answer of [false, null]) {
      const local = sweeper("local", true);
      const l = withSandboxSweep(local.l, sweeper("sandcrab", answer).l, POOL);
      expect(await l.sweep(runIdentity({ uid: 61002, gid: 61002 }), { graceMs: 0 })).toBe(false);
      expect(local.swept).toEqual(["uid:61002"]);
    }
  });

  it("any other uid (a sandbox slot, the sign-in user) and the host sweep locally only", async () => {
    const sandbox = sweeper("sandcrab", null);
    const local = sweeper("local", true);
    const l = withSandboxSweep(local.l, sandbox.l, POOL);
    expect(await l.sweep(runIdentity({ uid: 62000, gid: 62000 }), { graceMs: 0 })).toBe(true);
    expect(await l.sweep(HOST, { graceMs: 0 })).toBe(true);
    expect(sandbox.swept).toEqual([]);
    expect(local.swept).toEqual(["uid:62000", "host"]);
  });
});

const CAPS = {
  backend: "docker",
  hardware_isolated: false,
  max_mounts: 16,
  mount_identity_checked: true,
  multi_tenant_safe: false,
  nproc_scope: "host_uid",
  selftest: { age_secs: 1, ok: true, reason: null, template: "polvo" },
  supports_forwards: true,
  supports_host_dir_mounts: true,
  tree_kill: "subreaper",
};

/** A Sandcrab client that remembers what it was asked; creates fail (nothing runs here). */
function fakeClient(o: { left?: { sandbox_id: string; labels: Record<string, string> }[] } = {}) {
  const calls = {
    lists: [] as unknown[],
    destroyed: [] as string[],
    byLabel: [] as Record<string, string>[],
    creates: [] as Record<string, unknown>[],
    closed: 0,
  };
  const client = {
    connected: true,
    on: () => client,
    capabilities: () => Promise.resolve(CAPS),
    capabilitiesSnapshot: () => ({ backend: "docker", isolation: { ok: true, reason: null }, ageMs: 0 }),
    listSandboxes(filter: unknown) {
      calls.lists.push(filter);
      return Promise.resolve(o.left ?? []);
    },
    sandbox: (id: string) => ({
      destroy() {
        calls.destroyed.push(id);
        return Promise.resolve(true);
      },
    }),
    createSandbox(spec: Record<string, unknown>) {
      calls.creates.push(spec);
      return Promise.reject(Object.assign(new Error("not in this test"), { code: "UNAVAILABLE" }));
    },
    destroyByLabel(labels: Record<string, string>) {
      calls.byLabel.push(labels);
      return Promise.resolve({ matched: 0, destroyed: 0, remaining: [], empty: true });
    },
    close() {
      calls.closed++;
      return Promise.resolve();
    },
  } as unknown as SandcrabClient;
  return { client, calls };
}

const SETTINGS = { socketPath: "/run/sandcrab-server/server.sock", template: "polvo", owner: "polvo-test" };
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("startSandcrab", () => {
  it("destroys what an earlier process of this owner left, once, before this one's start, and logs the counts", async () => {
    const { client, calls } = fakeClient({
      left: [
        { sandbox_id: "sb1", labels: { "polvo.owner": "polvo-test", "polvo.run": "run-1" } },
        { sandbox_id: "sb2", labels: { "polvo.owner": "polvo-test" } },
      ],
    });
    const startedAt = new Date("2026-11-27T10:00:00Z");
    const l = log();
    const open = vi.fn(() => Promise.resolve({ client }));
    const runs = await startSandcrab({ settings: SETTINGS, dataDir: "/var/lib/polvo", local: createLocalLauncher(), log: l, startedAt, open });
    expect(open).toHaveBeenCalledWith({ socketPath: SETTINGS.socketPath, template: "polvo" });
    expect(calls.lists).toEqual([{ labels: { "polvo.owner": "polvo-test" }, createdBefore: startedAt }]);
    expect(calls.destroyed.sort()).toEqual(["sb1", "sb2"]);
    expect(l.info).toHaveBeenCalledWith(
      expect.objectContaining({ found: 2, destroyed: 2, remaining: 0, runs: ["run-1"] }),
      expect.stringContaining("sandboxes of an earlier process destroyed"),
    );
    expect(await runs.status()).toMatchObject({ reachable: true, selftestOk: true, reason: null });
    await runs.close();
    await runs.close(); // twice is safe
    expect(calls.byLabel).toEqual([{ "polvo.owner": "polvo-test" }]);
    expect(calls.closed).toBe(1);
  });

  it("its local launcher's sweep of a run user destroys that uid's sandboxes by label; no answer is not clear", async () => {
    const { client, calls } = fakeClient();
    const local = recording("local");
    const runs = await startSandcrab({ settings: SETTINGS, dataDir: "/var/lib/polvo", local, agentPool: { first: 61000, last: 61009 }, log: log(), startedAt: new Date(), open: () => Promise.resolve({ client }) });
    const as = runIdentity({ uid: 61003, gid: 61003 });
    expect(await runs.local.sweep(as, { graceMs: 0 })).toBe(true);
    expect(calls.byLabel).toEqual([{ "polvo.owner": "polvo-test", "polvo.group": "uid:61003" }]);
    (client as unknown as { destroyByLabel: () => Promise<never> }).destroyByLabel = () => Promise.reject(new Error("CONNECTION_LOST"));
    expect(await runs.local.sweep(as, { graceMs: 0 })).toBe(false);
    await runs.close();
  });

  it("a server it cannot use stops the start with what to check; nothing falls back", async () => {
    const open = () => Promise.reject(new SandcrabStartError("POLVO_ISOLATION=sandcrab: the Sandcrab server at /run/x could not be reached"));
    await expect(
      startSandcrab({ settings: SETTINGS, dataDir: "/var/lib/polvo", local: createLocalLauncher(), log: log(), startedAt: new Date(), open }),
    ).rejects.toThrow(/could not be reached/);
  });

  it("a list that fails at recovery is logged; the start goes on", async () => {
    const { client } = fakeClient();
    (client as unknown as { listSandboxes: () => Promise<never> }).listSandboxes = () => Promise.reject(new Error("CONNECTION_LOST"));
    const l = log();
    const runs = await startSandcrab({ settings: SETTINGS, dataDir: "/var/lib/polvo", local: createLocalLauncher(), log: l, startedAt: new Date(), open: () => Promise.resolve({ client }) });
    expect(l.warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("could not list the sandboxes"));
    await runs.close();
  });
});

describe("polvo verify's Sandcrab lines", () => {
  const report = { status: "passed" as const, ran: true, ranAt: "now", passed: true, probeUid: 61001, reason: null, lines: [] };
  it("says whether the server answers and its self-test passed; a server that does not fails verify", () => {
    const ok = { socketPath: "/run/s.sock", template: "polvo", reachable: true, backend: "sandcrab:docker", selftestOk: true, reason: null };
    expect(reportLines({ ...report, sandcrab: ok }).at(-1)).toBe(
      "Sandcrab: reachable, self-test passed (sandcrab:docker; /run/s.sock, template polvo).",
    );
    expect(sandcrabOk({ sandcrab: ok })).toBe(true);
    const down = { ...ok, reachable: false, backend: null, selftestOk: null, reason: "The Sandcrab server at /run/s.sock did not answer: x" };
    expect(reportLines({ ...report, sandcrab: down }).slice(-2)).toEqual([
      "Sandcrab: NOT REACHABLE (/run/s.sock, template polvo). Harness runs cannot start.",
      "  The Sandcrab server at /run/s.sock did not answer: x",
    ]);
    expect(sandcrabOk({ sandcrab: down })).toBe(false);
    expect(sandcrabOk({ sandcrab: { ...ok, selftestOk: false, reason: "dns-refused failed" } })).toBe(false);
    expect(sandcrabOk({})).toBe(true);
    expect(reportLines(report).some((l) => l.startsWith("Sandcrab"))).toBe(false);
  });

});

describe.skipIf(!reachable)("compose", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach(removeDir));

  async function envFor(isolation: string) {
    const db = await throwawayDb();
    const dataDir = tempDir("polvo-sandcrab-");
    dirs.push(dataDir);
    const env = {
      ...stackEnv({ dbUrl: db.url, dataDir }),
      POLVO_ISOLATION: isolation,
      POLVO_AGENT_POOL: "61001-61008",
      POLVO_EGRESS_PORT: "0",
      POLVO_SANDCRAB_OWNER: "polvo-compose-test",
    };
    return { env, dataDir, db };
  }

  it("users (internal test/dev value): no client is made, no socket touched; harness runs and everything else share the local launcher", async () => {
    const { env, db } = await envFor("users");
    delete (env as Record<string, string | undefined>).POLVO_SANDCRAB_OWNER;
    const open = vi.fn();
    try {
      const c = await compose(loadConfig(env), { env, sandcrabOpen: open });
      try {
        expect(open).not.toHaveBeenCalled();
        expect(currentRunLauncher()).toBe(currentLauncher());
        expect(c.deps.sandcrab).toBeNull();
      } finally {
        await c.stop();
      }
    } finally {
      await db.drop();
    }
  });

  it("sandcrab: a space's run starts in a sandbox as the space's uid, with only its folders; every other process stays local", async () => {
    const { env, dataDir, db } = await envFor("sandcrab");
    const { client, calls } = fakeClient();
    const before = currentLauncher();
    try {
      const c = await compose(loadConfig(env), { env, sandcrabOpen: () => Promise.resolve({ client }) });
      try {
        // Pages were removed (#620): no page toolchain is exported, and no sandbox is made at start.
        expect(c.buildPath.some((d) => d.includes("polvo-site"))).toBe(false);
        // Recovery ran once, for this owner.
        expect(calls.lists).toHaveLength(1);
        const listed = calls.lists[0] as { labels: unknown; createdBefore: unknown };
        expect(listed.labels).toEqual({ "polvo.owner": "polvo-compose-test" });
        expect(listed.createdBefore).toBeInstanceOf(Date);
        const runs = currentRunLauncher();
        expect(runs).not.toBe(currentLauncher());
        expect(currentLauncher().capabilities().backend).toBe("local");
        // The engine's guard and purge sweep through the launcher that also destroys sandboxes.
        expect(c.deps.engine.internals.launcher).toBe(currentLauncher());
        expect(c.deps.sandcrab!.local).toBe(currentLauncher());
        const workdir = path.join(dataDir, "checkouts", "a1b2", "s1");
        mkdirSync(workdir, { recursive: true });
        const h = runs.spawn({
          label: "run:r1",
          argv: ["/opt/polvo-harness/claude/current/claude"],
          env: { HOME: workdir },
          cwd: workdir,
          as: runIdentity({ uid: 61001, gid: 61001 }),
          folders: [{ path: workdir, mode: "rw", role: "workdir" }],
        });
        const exit = await h.exit;
        expect(exit.unavailable).toBe(true); // the fake server makes nothing
        expect(calls.creates).toHaveLength(1);
        expect(calls.creates[0]).toMatchObject({
          template: "polvo",
          user: { uid: 61001, gid: 61001 },
          labels: { "polvo.owner": "polvo-compose-test", "polvo.run": "r1" },
          network: "disabled",
        });
        expect((calls.creates[0]!.mounts as { path: string }[]).map((m) => m.path)).toEqual([workdir]);
        // A folder outside the data folders is refused before anything is asked of the server.
        expect(() =>
          runs.spawn({
            label: "run:r2",
            argv: ["/x"],
            env: {},
            cwd: "/etc",
            as: runIdentity({ uid: 61001, gid: 61001 }),
            folders: [{ path: "/etc", mode: "rw", role: "workdir" }],
          }),
        ).toThrow(/outside the Sandcrab server's mount roots/);
        expect(calls.creates).toHaveLength(1);
        expect(c.deps.sandcrab).not.toBeNull();
        expect(await c.deps.sandcrab!.status()).toMatchObject({ reachable: true, template: "polvo" });
      } finally {
        await c.stop();
      }
      // The stop destroyed this owner's sandboxes, closed the client and unbound the run launcher.
      expect(calls.byLabel).toEqual([{ "polvo.owner": "polvo-compose-test" }]);
      expect(calls.closed).toBe(1);
      expect(currentLauncher()).toBe(before);
      expect(currentRunLauncher()).toBe(currentLauncher());
    } finally {
      await db.drop();
    }
  });

  it("sandcrab with a server it cannot use: the start fails with what to check, and leaves nothing bound", async () => {
    const { env, db } = await envFor("sandcrab");
    try {
      const before = currentLauncher();
      await expect(
        compose(loadConfig(env), {
          env,
          sandcrabOpen: () =>
            Promise.reject(new SandcrabStartError("POLVO_ISOLATION=sandcrab: the Sandcrab server at /run/sandcrab-server/server.sock could not be reached (ENOENT). Check that the service runs")),
        }),
      ).rejects.toThrow(/POLVO_ISOLATION=sandcrab: the Sandcrab server at .* could not be reached/);
      expect(currentLauncher()).toBe(before);
      expect(currentRunLauncher()).toBe(before);
    } finally {
      await db.drop();
    }
  });
});
