// The isolation self-test as the API runs it (workspace container W3): the boot verdict, which
// stops the boot only with POLVO_REQUIRE_ISOLATION=1; `polvo verify` over the ops socket; and the
// owner-only instance route. The checks themselves are tested in @polvo/engine.
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { getBootstrap } from "@polvo/db";
import { updateRows } from "@polvo/db/testing";
import {
  ISOLATION_CHECK_IDS,
  createIsolationSelfTest,
  defaultIsolationProbes,
} from "@polvo/engine";
import type { IsolationProbes, IsolationReport, IsolationSelfTest } from "@polvo/engine";
import { isolationReportSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { compose } from "../src/compose.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { verify } from "../src/ops/cli.js";
import {
  askIsolation,
  checkIsolationAtBoot,
  createOpsSocket,
  opsSocketPath,
  permissionsMaySkip,
  reportLines,
} from "../src/ops/isolation.js";
import { freePort, removeDir, stackEnv, tempDir, throwawayDb } from "./e2e/support/stack.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const ZERO = "0000000000000000";
const CONTAINER = {
  isolation: "users" as const,
  workspaceContainer: true,
  maxRuns: 4,
  testPgUrl: null,
};

const holding = (over: Partial<IsolationProbes> = {}): IsolationProbes => ({
  childCaps: () =>
    Promise.resolve({ CapInh: ZERO, CapPrm: ZERO, CapEff: ZERO, CapBnd: ZERO, CapAmb: ZERO }),
  connectAs: (_a, _h, port) =>
    Promise.resolve(
      port === 4422 ? { kind: "connected" } : { kind: "error", code: "EHOSTUNREACH" },
    ),
  datagramAs: () => Promise.resolve({ kind: "error", code: "EPERM" }),
  connectSelf: () => Promise.resolve({ kind: "connected" }),
  listen: (port) =>
    Promise.resolve({ port: port || 40001, accepted: () => 0, close: () => Promise.resolve() }),
  ephemeralRange: () => Promise.resolve([32768, 60999]),
  nameservers: () => Promise.resolve(["127.0.0.11"]),
  listenersOn: () => Promise.resolve({ tcp: [41665], udp: [45133] }),
  defaultGateway: () => Promise.resolve("172.30.44.1"),
  ownStatus: () => Promise.resolve({ CapBnd: "00000000000001e1", NoNewPrivs: "1" }),
  userNamespaceAs: () =>
    Promise.resolve({
      kind: "refused",
      detail: "unshare: unshare failed: Operation not permitted",
    }),
  sandboxNetworkAs: (_a, q) =>
    Promise.resolve({
      kind: "ran",
      interfaces: [{ name: "lo", flags: ["LOOPBACK", "UP", "LOWER_UP"], state: "UNKNOWN", addresses: ["127.0.0.1/8", "::1/128"] }],
      self: "connected",
      targets: q.targets.map(([h, p]) => ({ target: `${h}:${p}`, outcome: "error ENETUNREACH" })),
      relay: "HTTP/1.1 407 Proxy Authentication Required",
      userns: "refused unshare: unshare failed: Operation not permitted",
    }),
  // The computer self-test's probes (G1, G2): nothing readable, the database elsewhere.
  readAs: () => Promise.resolve({ kind: "error", code: "EACCES" }),
  readableFilesAs: () => Promise.resolve({ found: [], truncated: false }),
  localAddresses: () => Promise.resolve(["127.0.0.1", "172.30.44.5"]),
  resolveHost: () => Promise.resolve(["172.30.44.3"]),
  ...over,
});
const failing = holding({ connectAs: () => Promise.resolve({ kind: "timeout", ms: 3000 }) });

const selfTest = (
  probes: IsolationProbes,
  config: Parameters<typeof createIsolationSelfTest>[0]["config"] = CONTAINER,
) =>
  createIsolationSelfTest({
    config,
    probeAs: { uid: 61001, gid: 61001 },
    egressPort: 4422,
    probes,
  });

const fakeLog = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("the boot verdict", () => {
  it("logs a pass and starts", async () => {
    const log = fakeLog();
    const r = await checkIsolationAtBoot(selfTest(holding()), { requireIsolation: true, log });
    expect(r.passed).toBe(true);
    expect(log.info).toHaveBeenCalledWith(
      expect.stringMatching(/^Isolation self-test passed, as uid 61001/),
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it("reports a failure clearly and still starts when POLVO_REQUIRE_ISOLATION is off", async () => {
    const log = fakeLog();
    const r = await checkIsolationAtBoot(selfTest(failing), { requireIsolation: false, log });
    expect(r.status).toBe("failed");
    const text = String(log.error.mock.calls[0]?.[0]);
    expect(text).toMatch(/Isolation self-test FAILED/);
    expect(text).toMatch(
      /FAIL {2}A run user is refused on a loopback port no rule allows: .*could not be proven/,
    );
    expect(text).toMatch(/FAIL {2}A run user reaches the egress proxy/);
    expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/reported only .* The API starts/));
  });

  it("stops the boot with POLVO_REQUIRE_ISOLATION=1 on a failure, and on not applicable", async () => {
    await expect(
      checkIsolationAtBoot(selfTest(failing), { requireIsolation: true, log: fakeLog() }),
    ).rejects.toThrow(
      /POLVO_REQUIRE_ISOLATION=1 and the isolation self-test did not pass, so the API does not start\.\n.*FAILED/,
    );
    await expect(
      checkIsolationAtBoot(selfTest(holding(), { ...CONTAINER, workspaceContainer: false }), {
        requireIsolation: true,
        log: fakeLog(),
      }),
    ).rejects.toThrow(/did not pass[\s\S]*not applicable[\s\S]*POLVO_WORKSPACE is not container/);
  });

  it("is one info line and nothing else outside the container (today's homelab) and with isolation none", async () => {
    for (const config of [
      { ...CONTAINER, workspaceContainer: false },
      { ...CONTAINER, isolation: "none" as const },
    ]) {
      const probe = vi.fn(() => Promise.reject(new Error("must not run")));
      const log = fakeLog();
      const r = await checkIsolationAtBoot(
        selfTest(
          {
            childCaps: probe,
            connectAs: probe,
            datagramAs: probe,
            connectSelf: probe,
            listen: probe,
            ephemeralRange: probe,
            nameservers: probe,
            listenersOn: probe,
            defaultGateway: probe,
            ownStatus: probe,
            userNamespaceAs: probe,
            sandboxNetworkAs: probe,
            readAs: probe,
            readableFilesAs: probe,
            localAddresses: probe,
            resolveHost: probe,
          },
          config,
        ),
        { requireIsolation: false, log },
      );
      expect(r.status).toBe("not_applicable");
      expect(probe).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledTimes(1);
      expect(log.warn).not.toHaveBeenCalled();
      expect(log.error).not.toHaveBeenCalled();
    }
  });
});

describe("POLVO_REQUIRE_ISOLATION", () => {
  const BASE = {
    DATABASE_URL: "postgres://x@127.0.0.1/x",
    POLVO_DATA_DIR: "/tmp/x",
    POLVO_PUBLIC_URL: "http://127.0.0.1:4420",
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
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

  it("is off by default, 1 turns it on, anything else is a configuration problem", () => {
    expect(loadConfig(BASE).requireIsolation).toBe(false);
    expect(loadConfig({ ...BASE, POLVO_REQUIRE_ISOLATION: "0" }).requireIsolation).toBe(false);
    expect(loadConfig({ ...BASE, POLVO_REQUIRE_ISOLATION: "1" }).requireIsolation).toBe(true);
    expect(problems({ POLVO_REQUIRE_ISOLATION: "yes" })).toMatch(/must be 1 or 0/);
    expect(problems({ POLVO_REQUIRE_ISOLATION: "1", POLVO_ISOLATION: "none" })).toMatch(
      /needs POLVO_ISOLATION=sandcrab/,
    );
  });

  it("POLVO_HARNESS_CHECK_UID is a uid outside both pools (review M3)", () => {
    expect(loadConfig(BASE).harnessCheckUid).toBeNull();
    expect(loadConfig({ ...BASE, POLVO_HARNESS_CHECK_UID: "60998" }).harnessCheckUid).toBe(60998);
    expect(problems({ POLVO_HARNESS_CHECK_UID: "61003" })).toMatch(/must lie outside POLVO_AGENT_POOL/);
    expect(
      problems({ POLVO_UNTRUSTED_POOL: "62000-62003", POLVO_HARNESS_CHECK_UID: "62000" }),
    ).toMatch(/must lie outside/);
    expect(problems({ POLVO_HARNESS_CHECK_UID: "abc" })).toMatch(/must be a uid/);
    expect(problems({ POLVO_HARNESS_CHECK_UID: "0" })).toMatch(/must be a uid/);
  });

  it("POLVO_HARNESS_LOGIN_UID is a uid outside both pools, not the check uid", () => {
    expect(loadConfig(BASE).harnessLoginUid).toBeNull();
    expect(loadConfig({ ...BASE, POLVO_HARNESS_LOGIN_UID: "60997" }).harnessLoginUid).toBe(60997);
    expect(problems({ POLVO_HARNESS_LOGIN_UID: "61003" })).toMatch(/POLVO_HARNESS_LOGIN_UID must lie outside/);
    expect(problems({ POLVO_HARNESS_LOGIN_UID: "x" })).toMatch(/POLVO_HARNESS_LOGIN_UID must be a uid/);
    expect(problems({ POLVO_HARNESS_LOGIN_UID: "60998", POLVO_HARNESS_CHECK_UID: "60998" })).toMatch(
      /must differ from POLVO_HARNESS_CHECK_UID/,
    );
  });
});

// The owner's rule (design 14, amendment 2): isolated by default on every install; `none` only as
// an explicit unsafe option, and never inside the workspace container.
describe("POLVO_ISOLATION and POLVO_UNSAFE_NO_ISOLATION", () => {
  const BASE = {
    DATABASE_URL: "postgres://x@127.0.0.1/x",
    POLVO_DATA_DIR: "/tmp/x",
    POLVO_PUBLIC_URL: "http://127.0.0.1:4420",
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
    POLVO_AGENT_POOL: "61000-61009",
  };
  const IN_CONTAINER = { POLVO_WORKSPACE: "container", POLVO_TRUSTED_PROXY: "172.30.44.1" };
  const problems = (env: Record<string, string>) => {
    try {
      loadConfig({ ...BASE, ...env });
      return "";
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      return (err as ConfigError).problems.join("\n");
    }
  };

  it("defaults to sandcrab when unset or empty, and then wants the agent pool", () => {
    for (const env of [{}, { POLVO_ISOLATION: " " }, { POLVO_ISOLATION: "sandcrab" }, IN_CONTAINER]) {
      const c = loadConfig({ ...BASE, ...env });
      expect(c.isolation).toBe("users");
      expect(c.sandcrab).toEqual({ socketPath: "/run/sandcrab-server/server.sock", template: "polvo", owner: "polvo" });
    }
    expect(problems({ POLVO_AGENT_POOL: "" })).toMatch(/POLVO_AGENT_POOL is missing/);
  });

  it("accepts users only as the internal test/dev value: the walls without Sandcrab, with a warning", () => {
    for (const env of [{}, IN_CONTAINER]) {
      const c = loadConfig({ ...BASE, POLVO_ISOLATION: "users", ...env });
      expect(c.isolation).toBe("users");
      expect(c.sandcrab).toBeNull();
      expect(c.warnings.join("\n")).toMatch(
        /POLVO_ISOLATION=users is an internal test\/dev mode, not for installs: .*sandcrab/,
      );
    }
    expect(problems({ POLVO_ISOLATION: "users", POLVO_AGENT_POOL: "" })).toMatch(/POLVO_AGENT_POOL is missing/);
  });

  it("refuses none without the flag, saying what none means and how to opt in", () => {
    for (const flag of [{}, { POLVO_UNSAFE_NO_ISOLATION: "0" }] as Record<string, string>[]) {
      const p = problems({ POLVO_ISOLATION: "none", ...flag });
      expect(p).toMatch(/POLVO_ISOLATION=none is unsafe: every agent runs as this OS user/);
      expect(p).toMatch(/set POLVO_UNSAFE_NO_ISOLATION=1 as well/);
    }
  });

  it("accepts none with POLVO_UNSAFE_NO_ISOLATION=1 outside the container", () => {
    const c = loadConfig({ ...BASE, POLVO_ISOLATION: "none", POLVO_UNSAFE_NO_ISOLATION: "1" });
    expect(c.isolation).toBe("none");
  });

  it("refuses none inside the workspace container, with or without the flag", () => {
    for (const flag of [{}, { POLVO_UNSAFE_NO_ISOLATION: "1" }] as Record<string, string>[])
      expect(problems({ POLVO_ISOLATION: "none", ...IN_CONTAINER, ...flag })).toMatch(
        /POLVO_ISOLATION=none is refused inside the workspace container/,
      );
  });

  it("the flag changes nothing with sandcrab, and takes only 1 or 0", () => {
    const c = loadConfig({ ...BASE, POLVO_UNSAFE_NO_ISOLATION: "1" });
    expect(c.isolation).toBe("users");
    expect(c.sandcrab).not.toBeNull();
    expect(problems({ POLVO_UNSAFE_NO_ISOLATION: "yes" })).toMatch(/POLVO_UNSAFE_NO_ISOLATION must be 1 or 0/);
    expect(problems({ POLVO_ISOLATION: "none", POLVO_UNSAFE_NO_ISOLATION: "true" })).toMatch(
      /POLVO_ISOLATION=none is unsafe/,
    );
  });

  it("refuses any other value, without also asking for the pool", () => {
    const p = problems({ POLVO_AGENT_POOL: "", POLVO_ISOLATION: "off" });
    expect(p).toMatch(/POLVO_ISOLATION must be "sandcrab" or "none" \(got "off"\)/);
    expect(p).not.toMatch(/POLVO_AGENT_POOL/);
  });
});

describe("permissionsMaySkip (the autonomy hook)", () => {
  const passed = { status: "passed", passed: true } as const;
  it("is yes only with users isolation and a self-test that passed", () => {
    expect(permissionsMaySkip("users", passed)).toBe(true);
    expect(permissionsMaySkip("none", passed)).toBe(false);
    for (const status of ["not_run", "not_applicable", "failed"] as const)
      expect(permissionsMaySkip("users", { status, passed: false })).toBe(false);
    expect(permissionsMaySkip("users", null)).toBe(false);
    expect(permissionsMaySkip("users", undefined)).toBe(false);
  });
});

describe("the agent's computer group (polvo verify, the boot log)", () => {
  const withComputer = (probes: IsolationProbes) =>
    createIsolationSelfTest({
      config: CONTAINER,
      probeAs: { uid: 61001, gid: 61001 },
      egressPort: 4422,
      computer: { database: { kind: "postgres", url: "postgres://db:5432/polvo" }, dataDir: "/var/lib/polvo", apiPid: 1 },
      probes,
    });

  it("says the computer is off when POLVO_COMPUTER is not on", async () => {
    const text = reportLines(await selfTest(holding()).run());
    expect(text.at(-1)).toBe("Agent's computer: off (POLVO_COMPUTER is not on).");
  });

  it("lists the computer lines on their own, after the walls, with pass or FAIL", async () => {
    let text = reportLines(await withComputer(holding()).run());
    const at = text.indexOf("Agent's computer: passed.");
    expect(at).toBeGreaterThan(ISOLATION_CHECK_IDS.length);
    expect(text.slice(at + 1).every((l) => l.startsWith("  pass  "))).toBe(true);
    expect(text.slice(at + 1)).toHaveLength(4);

    text = reportLines(
      await withComputer(holding({ readAs: () => Promise.resolve({ kind: "read" }) })).run(),
    );
    expect(text).toContain("Agent's computer: FAILED. No run gets the computer.");
    expect(text.some((l) => l.startsWith("  FAIL  ") && /environ/i.test(l))).toBe(true);
  });

  it("keeps the computer lines through the shared shape", async () => {
    const r = isolationReportSchema.parse(await withComputer(holding()).run());
    expect(r.computerOn).toBe(true);
    expect(r.computerLines?.map((l) => l.ok)).toEqual([true, true, true, true]);
  });
});

describe("polvo verify", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "polvo-verify-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const capture = () => {
    const lines: string[] = [];
    return {
      lines,
      out: { log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) },
    };
  };
  const env = { POLVO_ISOLATION: "sandcrab", POLVO_WORKSPACE: "container", POLVO_DATA_DIR: dir };
  // The harness install root the API writes into, here a folder this user owns.
  const harnessRoot = mkdtempSync(path.join(tmpdir(), "polvo-verify-harness-"));
  afterAll(() => rmSync(harnessRoot, { recursive: true, force: true }));
  const o = { harnessRoot };

  it("asks the running API, which tests again; prints each line; exit 0 only on a pass", async () => {
    let probes = holding();
    const childCaps = vi.fn((...a: Parameters<IsolationProbes["childCaps"]>) =>
      probes.childCaps(...a),
    );
    const isolation = createIsolationSelfTest({
      config: CONTAINER,
      probeAs: { uid: 61001, gid: 61001 },
      egressPort: 4422,
      probes: { ...holding(), childCaps, connectAs: (...a) => probes.connectAs(...a) },
    });
    const socket = createOpsSocket({ socketPath: opsSocketPath(dir), isolation, log: fakeLog() });
    await socket.listen();
    try {
      // Only the API's own user can open it.
      expect(statSync(path.join(dir, "ops")).mode & 0o777).toBe(0o700);
      expect(statSync(opsSocketPath(dir)).mode & 0o777).toBe(0o600);

      let c = capture();
      expect(await verify(env, c.out, o)).toBe(0);
      expect(childCaps).toHaveBeenCalledTimes(1);
      expect(c.lines[0]).toMatch(/^Isolation self-test passed, as uid 61001/);
      // Every wall, and the harness folder.
      expect(c.lines.filter((l) => l.startsWith("  pass  "))).toHaveLength(
        ISOLATION_CHECK_IDS.length + 1,
      );
      expect(c.lines.at(-1)).toBe(
        `  pass  Harness folder: ${harnessRoot} is writable by this user, so harness CLIs can be installed.`,
      );

      // `docker compose exec` gets the container's environment, not the API's: no POLVO_WORKSPACE.
      // The socket is there, so the API is asked and its own answer printed (review m2).
      c = capture();
      expect(await verify({ POLVO_ISOLATION: "sandcrab", POLVO_DATA_DIR: dir }, c.out, o)).toBe(0);
      expect(c.lines[0]).toMatch(/^Isolation self-test passed/);

      probes = failing;
      c = capture();
      expect(await verify(env, c.out, o)).toBe(1);
      expect(childCaps).toHaveBeenCalledTimes(3);
      expect(c.lines.some((l) => l.startsWith("  FAIL  A run user reaches the egress proxy"))).toBe(
        true,
      );
      // The API now holds the failed result too.
      expect(isolation.report().status).toBe("failed");
      expect(isolationReportSchema.parse(await askIsolation(opsSocketPath(dir)))).toMatchObject({
        status: "failed",
      });
    } finally {
      await socket.close();
    }
  });

  it("fails (exit 1) when this user cannot write the harness folder, though every wall holds", async () => {
    const isolation = createIsolationSelfTest({
      config: CONTAINER,
      probeAs: { uid: 61001, gid: 61001 },
      egressPort: 4422,
      probes: holding(),
    });
    const socket = createOpsSocket({ socketPath: opsSocketPath(dir), isolation, log: fakeLog() });
    await socket.listen();
    const locked = path.join(harnessRoot, "locked");
    mkdirSync(locked, { mode: 0o555 });
    try {
      // Missing, and (unless this runs as root, who writes anywhere) owned without write.
      const cases = [path.join(harnessRoot, "missing")];
      if (process.getuid?.() !== 0) cases.push(locked);
      for (const root of cases) {
        const c = capture();
        expect(await verify(env, c.out, { harnessRoot: root })).toBe(1);
        expect(c.lines[0]).toMatch(/^Isolation self-test passed/);
        const last = c.lines.at(-1) ?? "";
        expect(last.startsWith(`  FAIL  Harness folder: ${root} is not writable by this user (`)).toBe(true);
        expect(last).toMatch(/\((EACCES|ENOENT)\), so harness CLIs cannot be installed/);
      }
    } finally {
      await socket.close();
    }
  });

  it("says the API is not running when nothing answers (exit 2)", async () => {
    const c = capture();
    expect(await verify(env, c.out)).toBe(2);
    expect(c.lines.join("\n")).toMatch(/The API is not running/);
  });

  it("is not applicable, asks nothing and exits 1, with no socket, outside the container or with isolation none", async () => {
    for (const e of [
      { ...env, POLVO_WORKSPACE: "" },
      { ...env, POLVO_ISOLATION: "none" },
    ]) {
      const c = capture();
      expect(await verify(e, c.out)).toBe(1);
      expect(c.lines[0]).toBe("Isolation self-test: not applicable.");
    }
  });
});

describe.skipIf(!reachable)("GET /api/instance/isolation", () => {
  let w: World;
  let cookie: string;
  beforeAll(async () => {
    w = await startWorld();
    cookie = (await w.setup()).cookie;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("needs a session", async () => {
    expect((await w.call("GET", "/api/instance/isolation")).statusCode).toBe(401);
  });

  it("shows the owner what this process holds, in the shared shape", async () => {
    let res = await w.call("GET", "/api/instance/isolation", { cookie });
    expect(res.statusCode).toBe(200);
    expect(isolationReportSchema.parse(res.json())).toMatchObject({
      status: "not_run",
      passed: false,
    });

    const held: IsolationReport = await selfTest(failing).run();
    const isolation: IsolationSelfTest = { run: () => Promise.resolve(held), report: () => held };
    w.deps.isolation = isolation;
    try {
      res = await w.call("GET", "/api/instance/isolation", { cookie });
      const body = isolationReportSchema.parse(res.json());
      expect(body).toMatchObject({ status: "failed", probeUid: 61001 });
      expect(body.lines.map((l) => [l.id, l.ok])).toEqual([
        ["child-caps", true],
        ["api-bounding-set", true],
        ["loopback-refused", false],
        ["loopback-others-refused", false],
        ["dns-refused", false],
        ["gateway-refused", false],
        ["userns-refused", true],
        // No sandbox uid given to this self-test: nothing to wall.
        ["sandbox-refused", true],
        // Nor a sign-in uid.
        ["login-refused", true],
        ["egress-reachable", false],
      ]);
    } finally {
      delete w.deps.isolation;
    }
  });

  it("refuses a signed-in user who is not the owner", async () => {
    const owner = (await getBootstrap())!.ownerUserId!;
    await updateRows(null, "bootstrap", { id: 1 }, { owner_user_id: null });
    try {
      const res = await w.call("GET", "/api/instance/isolation", { cookie });
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe("forbidden");
    } finally {
      await updateRows(null, "bootstrap", { id: 1 }, { owner_user_id: owner });
    }
  });
});

describe.skipIf(!reachable)("compose", () => {
  it("runs the self-test after the egress proxy listens, and POLVO_REQUIRE_ISOLATION=1 stops the boot on a failure", async () => {
    const db = await throwawayDb();
    const dataDir = tempDir();
    try {
      const env = {
        ...stackEnv({ dbUrl: db.url, dataDir, pagesPort: await freePort() }),
        POLVO_ISOLATION: "users",
        POLVO_AGENT_POOL: "61001-61008",
        POLVO_WORKSPACE: "container",
        POLVO_TRUSTED_PROXY: "172.30.44.1",
        POLVO_EGRESS_PORT: "0",
        POLVO_REQUIRE_ISOLATION: "1",
      };
      const seen: { uid: number; port: number; open: boolean }[] = [];
      const connectAs: IsolationProbes["connectAs"] = async (runAs, host, port) => {
        // The egress proxy must already listen when the self-test asks for it.
        const open = await defaultIsolationProbes()
          .connectSelf(host, port, 500)
          .then((o) => o.kind === "connected");
        seen.push({ uid: runAs.uid, port, open });
        return { kind: "error", code: "EHOSTUNREACH" };
      };
      await expect(
        compose(loadConfig(env), { env, isolationProbes: { ...holding(), connectAs } }),
      ).rejects.toThrow(
        /POLVO_REQUIRE_ISOLATION=1 and the isolation self-test did not pass[\s\S]*FAIL {2}A run user reaches the egress proxy/,
      );
      // The last line's connection is the egress proxy's (the others go to refused ports).
      const egress = seen[seen.length - 1];
      expect(egress).toMatchObject({ uid: 61001, open: true });
      expect(egress!.port).toBeGreaterThan(0);
    } finally {
      await db.drop();
      removeDir(dataDir);
    }
  });
});
