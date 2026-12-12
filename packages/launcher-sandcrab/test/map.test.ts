// A run's spec as a Sandcrab sandbox: mounts, forwards, user and labels (map.ts, mounts.ts). Pure:
// no Sandcrab server and no folder on disk.
import { describe, expect, it } from "vitest";

import type { PreparedRun, RunRequest } from "@polvo/kernel";
import { LauncherError, launchSpecOf, runIdentity, type LaunchSpec } from "@polvo/kernel/harness";

import {
  GONE_LINE,
  exitOfError,
  labelsOf,
  networkOf,
  processOf,
  sandboxSpecOf,
  userOf,
  withUmask,
  type SandboxShape,
} from "../src/map.js";

const DATA = "/var/lib/polvo";
const HARNESS = "/opt/polvo-harness";
const HEX = "0123456789abcdef0123456789abcdef";
const RUN_ID = "7f0c1d2e-0000-4000-8000-000000000001";
const AS = { uid: 61001, gid: 61001 };

/** The server's roots of the design (Q4): the data folders by name, the harness root read-only. */
const ROOTS = [
  ...["repos", "checkouts", "scratch", "memory", "agent-home", "harness-state", "runs", "untrusted", "authority"].map(
    (name) => ({ path: `${DATA}/${name}`, mode: "rw" as const }),
  ),
  { path: HARNESS, mode: "ro" as const },
];

const shape: SandboxShape = {
  template: "polvo",
  owner: "install-1",
  programDirs: [HARNESS],
  mountRoots: ROOTS,
  sandboxUser: "runAs",
  umask: "0007",
  maxMounts: 16,
  nprocScope: "host_uid",
  ttlMs: 120_000,
};

/** The env a trusted run gets in `users` mode: the egress proxy and the test database. */
const ENV = {
  HOME: `${DATA}/agent-home/${HEX}`,
  PATH: "/usr/bin:/bin",
  HTTPS_PROXY: "http://polvo:tok@127.0.0.1:4422",
  HTTP_PROXY: "http://polvo:tok@127.0.0.1:4422",
  POLVO_TEST_DATABASE_URL: "postgres://run_1:pw@127.0.0.1:5442/run_1",
};

/** A trusted run's request, as `runs/request.ts` builds it, with `extras` extra folders. */
function request(extras: number): RunRequest {
  const ws = Array.from({ length: extras }, (_, i) => `w${i + 2}`);
  // The fields `launchSpecOf` reads; the rest of a request does not reach the launcher.
  const req: Partial<RunRequest> = {
    runId: RUN_ID,
    workdir: `${DATA}/checkouts/${HEX}/s1`,
    ...(extras > 0 ? { extraDirs: ws.map((w) => `${DATA}/checkouts/${HEX}/s1--${w}`) } : {}),
    mirrorDirs: ["w1", ...ws].map((w) => `${DATA}/repos/${HEX}/${w}.git`),
    memoryDir: `${DATA}/memory/${HEX}/ada`,
    knowledgeDir: `${DATA}/memory/${HEX}/_shared`,
    home: `${DATA}/agent-home/${HEX}`,
    runDir: `${DATA}/runs/${RUN_ID}`,
    stateDir: `${DATA}/harness-state/${HEX}`,
    runAs: AS,
    mcp: { name: "polvo", url: "http://127.0.0.1:4421/mcp", token: "t", tools: [] },
    modelProxy: { url: "http://127.0.0.1:4423/v1", token: "t" },
  };
  return req as RunRequest;
}

const prepared: PreparedRun = {
  argv: [`${HARNESS}/claude/bin/claude`, "-p"],
  env: ENV,
  cleanup: () => Promise.resolve(),
};

const specOf = (extras: number) => launchSpecOf(request(extras), prepared, { stdin: "end" });
const sandboxOf = (spec: LaunchSpec, s: SandboxShape = shape) =>
  sandboxSpecOf(spec, "uid:61001", spec.label, s);

/** The rw mounts of a run with no extra folder, in the order the spec lists them. */
const RUN_MOUNTS = [
  { path: `${DATA}/checkouts/${HEX}/s1`, mode: "rw" },
  { path: `${DATA}/memory/${HEX}/ada`, mode: "rw" },
  { path: `${DATA}/memory/${HEX}/_shared`, mode: "rw" },
  { path: `${DATA}/agent-home/${HEX}`, mode: "rw" },
  { path: `${DATA}/runs/${RUN_ID}`, mode: "rw" },
  { path: `${DATA}/harness-state/${HEX}`, mode: "rw" },
];

const FORWARDS = [4421, 4422, 4423, 5442].map((port) => ({
  guestPort: port,
  target: { port, host: "127.0.0.1" },
}));

describe("a run's sandbox", () => {
  it("a normal run: 8 mounts, the four forwards, the space's uid, the labels", () => {
    const sb = sandboxOf(specOf(0));
    expect(sb.mounts).toEqual([
      ...RUN_MOUNTS,
      { path: `${DATA}/repos/${HEX}/w1.git`, mode: "ro" },
      { path: HARNESS, mode: "ro" },
    ]);
    // The agent's folder and `_shared`, never the memory root or another agent's folder.
    const paths = sb.mounts!.map((m) => m.path);
    expect(paths).not.toContain(`${DATA}/memory/${HEX}`);
    expect(paths.filter((p) => p.startsWith(`${DATA}/memory/`))).toHaveLength(2);
    expect(sb.network).toBe("disabled");
    expect(sb.forwards).toEqual(FORWARDS);
    expect(sb.user).toEqual(AS);
    expect(sb.labels).toEqual({
      "polvo.owner": "install-1",
      "polvo.group": "uid:61001",
      "polvo.label": `run:${RUN_ID}`,
      "polvo.run": RUN_ID,
    });
  });

  it("the sandbox runs in the run's group, with the state folder read-write (group-writable state works)", () => {
    // `codex/login` in the state folder is polvo:<run gid> 2770 at run start (#389): Codex saves a
    // refreshed sign-in there through its group. A uid and gid that differ show which one is sent.
    const runAs = { uid: 61001, gid: 61500 };
    const sb = sandboxOf(launchSpecOf({ ...request(0), runAs }, prepared, { stdin: "end" }));
    expect(sb.user).toEqual(runAs);
    expect(sb.mounts).toContainEqual({ path: `${DATA}/harness-state/${HEX}`, mode: "rw" });
  });

  it("two extra folders: each its checkout read-write and its mirror read-only, 12 mounts", () => {
    const sb = sandboxOf(specOf(2));
    expect(sb.mounts).toEqual([
      RUN_MOUNTS[0],
      { path: `${DATA}/checkouts/${HEX}/s1--w2`, mode: "rw" },
      { path: `${DATA}/checkouts/${HEX}/s1--w3`, mode: "rw" },
      ...RUN_MOUNTS.slice(1),
      { path: `${DATA}/repos/${HEX}/w1.git`, mode: "ro" },
      { path: `${DATA}/repos/${HEX}/w2.git`, mode: "ro" },
      { path: `${DATA}/repos/${HEX}/w3.git`, mode: "ro" },
      { path: HARNESS, mode: "ro" },
    ]);
    expect(sb.forwards).toEqual(FORWARDS);
  });

  it("four extra folders fit in 16 mounts; a fifth is refused with a sentence", () => {
    expect(sandboxOf(specOf(4)).mounts).toHaveLength(16);
    expect(() => sandboxOf(specOf(5))).toThrow(LauncherError);
    expect(() => sandboxOf(specOf(5))).toThrow(/at most 4 extra folders; this one has 5/);
  });

  it("an untrusted run: its folders only, no memory", () => {
    const req = { ...request(0), memoryDir: null, knowledgeDir: null, stateDir: undefined, mcp: null };
    const sb = sandboxOf(launchSpecOf(req, prepared, { stdin: "end" }));
    expect(sb.mounts!.map((m) => m.path)).toEqual([
      `${DATA}/checkouts/${HEX}/s1`,
      `${DATA}/agent-home/${HEX}`,
      `${DATA}/runs/${RUN_ID}`,
      `${DATA}/repos/${HEX}/w1.git`,
      HARNESS,
    ]);
  });
});

describe("networkOf", () => {
  it("none and absent: disabled with no forward; open: unrestricted", () => {
    expect(networkOf(undefined)).toEqual({ network: "disabled" });
    expect(networkOf({ kind: "none" })).toEqual({ network: "disabled" });
    expect(networkOf({ kind: "open" })).toEqual({ network: "unrestricted" });
  });

  it("endpoints: the same port in the sandbox, to polvo's loopback or a Unix socket", () => {
    const sock = `${DATA}/untrusted/egress.sock`;
    expect(networkOf({ kind: "endpoints", endpoints: [{ port: 4421 }, { port: 4422, socket: sock }] })).toEqual({
      network: "disabled",
      forwards: [
        { guestPort: 4421, target: { port: 4421, host: "127.0.0.1" } },
        { guestPort: 4422, target: { socketPath: sock } },
      ],
    });
  });

  it("refuses more than 16 forwards", () => {
    const endpoints = Array.from({ length: 17 }, (_, i) => ({ port: 5000 + i }));
    expect(() => networkOf({ kind: "endpoints", endpoints })).toThrow(/17 endpoints is over the sandbox's cap of 16 forwards/);
  });
});

describe("userOf", () => {
  const spec = (runAs: { uid: number; gid: number } | null) => ({ ...specOf(0), as: runIdentity(runAs) });

  it("runAs: the spec's uid and gid; refused for a run identity without one", () => {
    expect(userOf(spec({ uid: 61005, gid: 61006 }), "runAs")).toEqual({ uid: 61005, gid: 61006 });
    expect(() => userOf(spec(null), "runAs")).toThrow(/as the space's uid, and this run identity has none/);
  });

  it("peer: the server's default", () => {
    expect(userOf(spec(AS), "peer")).toBeUndefined();
  });
});

describe("labelsOf", () => {
  it("names the run only for a run's label", () => {
    expect(labelsOf({ ...specOf(0), label: "check:abc" }, "uid:61001", "pool", "i")).toEqual({
      "polvo.owner": "i",
      "polvo.group": "uid:61001",
      "polvo.label": "pool",
    });
  });
});

describe("the umask", () => {
  it("a shell sets it and execs the program in its place, argv unchanged after it", () => {
    expect(withUmask(["/opt/cli", "-p", "a b"], "0007")).toEqual([
      "/bin/sh",
      "-c",
      'umask 0007 && unset PWD && exec "$@"',
      "polvo-umask",
      "/opt/cli",
      "-p",
      "a b",
    ]);
    expect(withUmask(["/opt/cli"], null)).toEqual(["/opt/cli"]);
  });

  it("unsets the PWD the shell adds, and keeps one the spec's env has", () => {
    expect(withUmask(["/opt/cli"], "0007", { HOME: "/h" })[2]).toBe(
      'umask 0007 && unset PWD && exec "$@"',
    );
    expect(withUmask(["/opt/cli"], "0007", { PWD: "/w" })[2]).toBe('umask 0007 && exec "$@"');
  });

  it("every process of the launcher gets it; cwd and env as the spec says", () => {
    const p = processOf(specOf(0), shape);
    expect(p.argv.slice(0, 4)).toEqual([
      "/bin/sh",
      "-c",
      'umask 0007 && unset PWD && exec "$@"',
      "polvo-umask",
    ]);
    expect(p.argv.slice(4)).toEqual(prepared.argv);
    expect(p.cwd).toBe(`${DATA}/checkouts/${HEX}/s1`);
    expect(p.env.HOME).toBe(ENV.HOME);
  });
});

describe("refusals as exits", () => {
  const err = (code: string, message: string) => Object.assign(new Error(message), { code });

  it("a refused user says which config lists allow it", () => {
    const e = exitOfError(err("POLICY_UNENFORCEABLE", "uid 70000 is not allowed"));
    expect(e.spawnError).toMatch(/allow_sandbox_uids and allow_sandbox_gids.*uid 70000 is not allowed/);
    expect(e.unavailable).toBe(false);
  });

  it("a sandbox gone with a server restart is a failed run, not a retry", () => {
    expect(exitOfError(err("SANDBOX_NOT_FOUND", "no such sandbox"))).toEqual({
      code: null,
      signal: null,
      stderrTail: GONE_LINE,
      spawnError: null,
      unavailable: false,
    });
  });
});
