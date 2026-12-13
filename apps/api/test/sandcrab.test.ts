// POLVO_ISOLATION=sandcrab (src/sandcrab.ts, docs/plans/sandcrab-adoption.design.md phase 3): the
// setting, the mount roots, which launcher each kind of process gets, the start (a clear error,
// never a fallback; recovery once, by the owner label) and the composition, over a fake Sandcrab
// client. A real server is in packages/launcher-sandcrab/test/launcher.test.ts.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  HOST,
  createLocalLauncher,
  currentLauncher,
  currentRunLauncher,
  runIdentity,
  type ExecOutcome,
  type ExecSpec,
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
  checkPolvoSite,
  harnessRunLauncher,
  sandcrabMountRoots,
  startSandcrab,
  withSandboxSweep,
} from "../src/sandcrab.js";
import { freePort, removeDir, stackEnv, tempDir, throwawayDb } from "./e2e/support/stack.js";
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

describe("checkPolvoSite (issue #84)", () => {
  const AS = { uid: 61000, gid: 61000 };
  const PATH = ["/opt/polvo-harness/polvo-site/0123456789abcdef/bin", "/usr/local/bin"];
  /** A sandbox launcher whose exec answers `outcome` and records the spec. */
  function answering(outcome: Partial<ExecOutcome>) {
    const l = recording("sandcrab");
    const specs: ExecSpec[] = [];
    l.exec = (spec) => {
      specs.push(spec);
      return Promise.resolve({ code: 0, signal: null, stdout: new Uint8Array(), stderr: "", timedOut: false, aborted: false, overflow: false, spawnError: null, outputError: null, unavailable: false, ...outcome });
    };
    return { l, specs };
  }

  it("runs polvo-site --help as the run user, with the build path first on PATH and no folder of a space", async () => {
    const { l, specs } = answering({ code: 0 });
    expect(await checkPolvoSite(l, { buildPath: PATH, as: AS })).toBeNull();
    expect(specs).toHaveLength(1);
    expect(specs[0]).toMatchObject({
      label: "check:polvo-site",
      argv: ["polvo-site", "--help"],
      env: { PATH: `${PATH.join(":")}:/usr/bin:/bin` },
      cwd: "/",
      as: { kind: "run", runAs: AS, group: "check:polvo-site" },
    });
    expect(specs[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(specs[0]!.folders).toBeUndefined();
  });

  it("names the missing piece when it does not run", async () => {
    const say = async (o: Partial<ExecOutcome>) => checkPolvoSite(answering(o).l, { buildPath: PATH, as: AS });
    expect(await say({ code: 127, stderr: "polvo-umask: 1: exec: polvo-site: not found\n" })).toBe(
      `polvo-site is not on a run's PATH in a sandbox as uid 61000 (exit 127: polvo-umask: 1: exec: polvo-site: not found). PATH: ${PATH.join(":")}:/usr/bin:/bin`,
    );
    expect(await say({ code: 1, stderr: "\nError [ERR_MODULE_NOT_FOUND]: Cannot find module '/opt/polvo-harness/polvo-site/x/kit/dist/cli.js'\n    at x\n" })).toBe(
      "polvo-site --help failed in a sandbox as uid 61000 (exit 1: Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/opt/polvo-harness/polvo-site/x/kit/dist/cli.js')",
    );
    // The check runs only at start, so a passing hiccup says to restart, not to run verify again.
    expect(await say({ code: null, unavailable: true })).toBe(
      "the Sandcrab server did not make a sandbox to run polvo-site in (as uid 61000); restart polvo once it answers: this check runs only at start",
    );
    expect(await say({ code: null, spawnError: "sandcrab: POLICY_UNENFORCEABLE: uid" })).toBe(
      "polvo-site could not be started in a sandbox as uid 61000: sandcrab: POLICY_UNENFORCEABLE: uid",
    );
    const late =
      "polvo-site --help did not finish in a sandbox as uid 61000 within 60000 ms; restart polvo once the Sandcrab server answers: this check runs only at start";
    expect(await say({ code: null, timedOut: true, signal: "SIGKILL" })).toBe(late);
    expect(await say({ code: null, aborted: true })).toBe(late);
    const refused = recording("sandcrab");
    refused.exec = () => Promise.reject(new Error("mount /x does not exist"));
    expect(await checkPolvoSite(refused, { buildPath: PATH, as: AS })).toBe("polvo-site could not be started in a sandbox: mount /x does not exist");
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

describe("startSandcrab's polvo-site check", () => {
  const POOL = { first: 61000, last: 61009 };
  it("runs it in a sandbox as the pool's first uid, away from any space's group; a failure is logged and in the status", async () => {
    const { client, calls } = fakeClient();
    const l = log();
    const runs = await startSandcrab({ settings: SETTINGS, dataDir: "/var/lib/polvo", local: createLocalLauncher(), agentPool: POOL, log: l, startedAt: new Date(), open: () => Promise.resolve({ client }) });
    expect((await runs.status()).polvoSite).toBeUndefined();
    const r = await runs.checkPolvoSite({ buildPath: ["/usr/local/bin"], problem: null });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/did not make a sandbox to run polvo-site in \(as uid 61000\)/);
    expect(calls.creates).toHaveLength(1);
    expect(calls.creates[0]).toMatchObject({ user: { uid: 61000, gid: 61000 }, labels: { "polvo.owner": "polvo-test", "polvo.group": "check:polvo-site" }, network: "disabled" });
    expect(l.error).toHaveBeenCalledWith({ reason: r.reason }, expect.stringContaining("agents cannot build pages"));
    expect(await runs.status()).toMatchObject({ reachable: true, reason: null, polvoSite: r });
    await runs.close();
  });

  it("bounds the sandbox's creation too: a server that never makes it does not hold the start", async () => {
    const { client } = fakeClient();
    const stalled = { signal: undefined as AbortSignal | undefined };
    (client as unknown as { createSandbox: (s: unknown, o?: { signal?: AbortSignal }) => Promise<never> }).createSandbox = (_s, o = {}) =>
      new Promise((_, reject) => {
        stalled.signal = o.signal;
        o.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { code: "ABORTED" })));
      });
    const runs = await startSandcrab({ settings: SETTINGS, dataDir: "/var/lib/polvo", local: createLocalLauncher(), agentPool: POOL, log: log(), startedAt: new Date(), open: () => Promise.resolve({ client }) });
    const r = await checkPolvoSite(runs.launcher, { buildPath: ["/usr/local/bin"], as: { uid: 61000, gid: 61000 }, timeoutMs: 50 });
    expect(stalled.signal?.aborted).toBe(true);
    expect(r).toBe(
      "polvo-site --help did not finish in a sandbox as uid 61000 within 50 ms; restart polvo once the Sandcrab server answers: this check runs only at start",
    );
    await runs.close();
  });

  it("with the export's problem it runs nothing and fails with it", async () => {
    const { client, calls } = fakeClient();
    const runs = await startSandcrab({ settings: SETTINGS, dataDir: "/var/lib/polvo", local: createLocalLauncher(), agentPool: POOL, log: log(), startedAt: new Date(), open: () => Promise.resolve({ client }) });
    const r = await runs.checkPolvoSite({ buildPath: [], problem: "the page toolchain could not be put in the harness root: x" });
    expect(r).toEqual({ ok: false, reason: "the page toolchain could not be put in the harness root: x" });
    expect(calls.creates).toEqual([]);
    expect((await runs.status()).polvoSite).toEqual(r);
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

  it("adds the polvo-site check once it ran; a failed one fails verify", () => {
    const ok = { socketPath: "/run/s.sock", template: "polvo", reachable: true, backend: "sandcrab:docker", selftestOk: true, reason: null };
    const ran = { ...ok, polvoSite: { ok: true, reason: null } };
    expect(reportLines({ ...report, sandcrab: ran }).at(-1)).toBe("  pass  polvo-site in a sandbox: it runs, so agents can build pages.");
    expect(sandcrabOk({ sandcrab: ran })).toBe(true);
    const failed = { ...ok, polvoSite: { ok: false, reason: "polvo-site is not on a run's PATH in a sandbox as uid 61000 (exit 127)." } };
    expect(reportLines({ ...report, sandcrab: failed }).slice(-2)).toEqual([
      "Sandcrab: reachable, self-test passed (sandcrab:docker; /run/s.sock, template polvo).",
      "  FAIL  polvo-site in a sandbox: agents cannot build pages. polvo-site is not on a run's PATH in a sandbox as uid 61000 (exit 127).",
    ]);
    expect(sandcrabOk({ sandcrab: failed })).toBe(false);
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
      ...stackEnv({ dbUrl: db.url, dataDir, pagesPort: await freePort() }),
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
      // An image with no page toolchain (the development image): nothing is run for it.
      const siteKitExport = { source: path.join(dataDir, "no-kit"), harnessRoot: path.join(dataDir, "harness") };
      const c = await compose(loadConfig(env), { env, sandcrabOpen: () => Promise.resolve({ client }), siteKitExport });
      try {
        expect((await c.deps.sandcrab!.status()).polvoSite).toEqual({
          ok: false,
          reason: `the page toolchain could not be put in the harness root: ${path.join(dataDir, "no-kit", "build-id")} is missing: this image has no page toolchain to export (an image built before it, or the development image)`,
        });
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

  it("sandcrab: the page toolchain goes to the harness root, first on a run's PATH, and polvo-site is tried in a sandbox", async () => {
    const { env, dataDir, db } = await envFor("sandcrab");
    const { client, calls } = fakeClient();
    const source = path.join(dataDir, "image-kit");
    mkdirSync(path.join(source, "kit", "bin"), { recursive: true });
    writeFileSync(path.join(source, "kit", "bin", "polvo-site.mjs"), "console.log('usage');\n");
    writeFileSync(path.join(source, "build-id"), "0123456789abcdef\n");
    const harnessRoot = path.join(dataDir, "harness");
    try {
      const c = await compose(loadConfig(env), { env, sandcrabOpen: () => Promise.resolve({ client }), siteKitExport: { source, harnessRoot } });
      try {
        const bin = path.join(harnessRoot, "polvo-site", "0123456789abcdef", "bin");
        expect(c.buildPath[0]).toBe(bin);
        expect(c.buildPath.some((d) => d.startsWith(path.join(dataDir, "tools")))).toBe(false);
        // The check's sandbox, as the pool's first uid; the fake server makes none, so it fails.
        expect(calls.creates).toHaveLength(1);
        expect(calls.creates[0]).toMatchObject({ user: { uid: 61001, gid: 61001 }, labels: { "polvo.group": "check:polvo-site" } });
        expect((await c.deps.sandcrab!.status()).polvoSite).toMatchObject({ ok: false, reason: expect.stringMatching(/did not make a sandbox/) });
      } finally {
        await c.stop();
      }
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
