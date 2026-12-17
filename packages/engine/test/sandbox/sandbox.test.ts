// Review R-01, R-04, R-07, R-08, R-11 (design §6.9). Users mode cannot run on macOS, so the slot's
// ownership logic runs here with the privilege drop swapped for a recorder: every command still
// runs for real (git archive, tar, the wipe, the steps), as the test's own user, and the test
// checks WHO each one would have run as. The symlink fixture shows that nothing the host does
// follows a link out of the slot: the files outside, and the checkout itself, are left as they were.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { chmod, lstat, mkdir, readdir, rename, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SandboxStep, SpaceRef } from "@polvo/kernel";
import { NO_USERNS, STOP_SCRIPT, createLocalLauncher } from "@polvo/kernel/harness";
import { createFakeLauncher, createMemoryLogger } from "@polvo/kernel/testing";
import type { RunAs } from "@polvo/workspaces";

import {
  CACHE_MAX_AGE_MS,
  cacheDirOf,
  createSandbox,
  Gate,
  killUidProcesses,
  memoryLimit,
  SANDBOX_BATCH_MEMORY,
  sandboxConcurrency,
  SLOT_LIMITS,
  slotExec,
  slotPaths,
  stopUidProcesses,
  uidHasProcesses,
  type SandboxSession,
  type SlotExec,
  type SlotOps,
} from "../../src/sandbox/index.js";
import { SlotError, sandboxEnv, sandboxPath, shimDir } from "../../src/sandbox/slot.js";
import type { EgressPolicy, EgressProxy, TrustedHost } from "../../src/egress/index.js";
import { NETNS_LAUNCHER, netnsArgv } from "../../src/sandbox/netns.js";
import type { StepNetwork } from "../../src/sandbox/runtime.js";

const SPACE: SpaceRef = { id: "11111111-1111-4111-8111-111111111111", schemaName: "space_abc", slug: "a", timezone: "UTC" };
const OTHER_SPACE: SpaceRef = { id: "22222222-2222-4222-8222-222222222222", schemaName: "space_def", slug: "b", timezone: "UTC" };
const SPACE_UID: RunAs = { uid: 61001, gid: 61001 };
const SLOT = 62001;

interface Recorded {
  argv: string[];
  as: RunAs | null;
  limits: boolean;
  userns: boolean;
}

/** Every slot command for real, through a local launcher, as the test's own user and without limits. */
const asSelf = (o: SlotExec) => slotExec(createLocalLauncher(), { ...o, as: null, limits: false, userNamespace: false });

function recordingOps(o: { kill?: () => boolean } = {}) {
  const commands: Recorded[] = [];
  const lchowns: { path: string; uid: number; gid: number }[] = [];
  const kills: number[] = [];
  /** What each step's network namespace would have been (netns.ts): the step runs without one here. */
  const isolated: { uid: number; workspace: string; network: StepNetwork }[] = [];
  const ops: SlotOps = {
    exec(e) {
      commands.push({ argv: e.argv, as: e.as, limits: e.limits, userns: e.userNamespace === true });
      return asSelf(e);
    },
    runtime: {
      command({ argv, ...o }) {
        isolated.push(o);
        return { bin: argv[0]!, args: argv.slice(1) };
      },
    },
    lstat: (p) => lstat(p).catch(() => null),
    mkdir: async (p, mode) => {
      await mkdir(p, { mode });
    },
    chmod: (p, mode) => chmod(p, mode),
    lchown: (p, uid, gid) => Promise.resolve(void lchowns.push({ path: p, uid, gid })),
    writeFile: (p, data, mode) => writeFile(p, data, { mode, flag: "wx" }),
    rename: (a, b) => rename(a, b),
    readdir: (p) => readdir(p),
    rmdir: (p) => rmdir(p),
    rmTree: (p) => rm(p, { recursive: true, force: true }),
    touch: (p, at) => utimes(p, at, at),
    killUid: (uid) => {
      kills.push(uid);
      return Promise.resolve(o.kill ? o.kill() : true);
    },
    selfUid: process.getuid!(),
  };
  return { ops, commands, lchowns, kills, isolated };
}

const SOCKET = "/data/untrusted/egress.sock";

function fakeEgress(o: { socket?: string | null } = {}) {
  const grants: string[] = [];
  const revoked: string[] = [];
  const policies: EgressPolicy[] = [];
  const egress = {
    grant(token: string, policy: EgressPolicy) {
      grants.push(token);
      policies.push(policy);
      return { [Symbol.dispose]() {} };
    },
    revoke: (token: string) => void revoked.push(token),
    proxyUrl: (token: string) => `http://polvo:${token}@127.0.0.1:4422`,
    socketPath: () => (o.socket === undefined ? SOCKET : o.socket),
  } as unknown as EgressProxy;
  return { egress, grants, revoked, policies };
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: "pipe",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).toString();

/** Every path under `root` with its type, mode, size and content: what "unchanged" means here. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (p: string) => {
    const st = lstatSync(p);
    const rel = path.relative(root, p) || ".";
    if (st.isSymbolicLink()) out[rel] = `link ${st.mode.toString(8)}`;
    else if (st.isDirectory()) {
      out[rel] = `dir ${st.mode.toString(8)}`;
      for (const e of readdirSync(p)) walk(path.join(p, e));
    } else out[rel] = `file ${st.mode.toString(8)} ${readFileSync(p, "utf8")}`;
  };
  walk(root);
  return out;
}

/**
 * Rewrites the commit-graph file of `gitDir` so `child`'s first parent is `parent`: what an agent
 * can do to its checkout's `.git`. Git takes parents from the graph without reading the commit.
 */
function forgeCommitGraph(gitDir: string, child: string, parent: string): void {
  const file = path.join(gitDir, "objects", "info", "commit-graph");
  const b = readFileSync(file);
  expect(b.subarray(0, 4).toString()).toBe("CGPH");
  const chunks = new Map<string, number>();
  for (let i = 0; i <= b[6]!; i++) chunks.set(b.subarray(8 + i * 12, 12 + i * 12).toString(), Number(b.readBigUInt64BE(12 + i * 12)));
  const count = b.readUInt32BE(chunks.get("OIDF")! + 255 * 4);
  const oids = Array.from({ length: count }, (_, i) => b.subarray(chunks.get("OIDL")! + i * 20, chunks.get("OIDL")! + i * 20 + 20).toString("hex"));
  const [c, p] = [oids.indexOf(child), oids.indexOf(parent)];
  expect(c >= 0 && p >= 0).toBe(true);
  b.writeUInt32BE(p, chunks.get("CDAT")! + c * 36 + 20);
  chmodSync(file, 0o644);
  writeFileSync(file, b);
}

let root: string;
let dataDir: string;
let outside: string;
let checkout: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-sandbox-")));
  dataDir = path.join(root, "data");
  mkdirSync(path.join(dataDir, "untrusted"), { recursive: true, mode: 0o711 });
  // What a slot must never reach: another space's files.
  outside = path.join(root, "outside");
  mkdirSync(path.join(outside, "victim"), { recursive: true });
  // Read-only, so a wipe's `chmod -R u+rwX` that followed a link would show in the snapshot.
  writeFileSync(path.join(outside, "secret.txt"), "secret\n", { mode: 0o400 });
  writeFileSync(path.join(outside, "victim", "memory.md"), "memory\n", { mode: 0o440 });
  // The session's checkout: a PR that commits symlinks out of the tree.
  checkout = path.join(root, "checkout");
  mkdirSync(path.join(checkout, "docs"), { recursive: true });
  git(checkout, "init", "-q", "-b", "agent/fix-1");
  writeFileSync(path.join(checkout, "package.json"), '{"name":"x"}\n');
  symlinkSync(outside, path.join(checkout, "docs", "x"));
  symlinkSync(path.join(outside, "secret.txt"), path.join(checkout, "secret-link"));
  git(checkout, "add", "-A");
  git(checkout, "commit", "-q", "-m", "pr");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function sandbox(
  o: {
    ops?: SlotOps;
    session?: SandboxSession | null;
    pool?: { first: number; last: number } | null;
    isolation?: "users" | "none";
    egress?: EgressProxy;
    cacheMaxBytes?: number;
    now?: () => Date;
    concurrency?: number;
    /** The engine config's trusted hosts (#761), handed over as the API's whole config would. */
    trusted?: TrustedHost[];
  } = {},
) {
  const session = o.session === undefined ? { checkoutPath: checkout, managedByPlugin: "github" } : o.session;
  const config = {
    isolation: o.isolation ?? "users",
    untrustedPool: o.pool === undefined ? { first: SLOT, last: SLOT } : o.pool,
    sandboxRegistry: ["registry.npmjs.org"],
    dataDir,
    egressTrusted: o.trusted ?? [],
  };
  return createSandbox({
    config,
    spaces: { resolve: () => Promise.resolve({ runAs: SPACE_UID }) },
    workspaces: { isRunning: () => false },
    redactor: { redact: (s: string) => s.replaceAll("hunter2", "[REDACTED]") },
    egress: o.egress ?? null,
    log: createMemoryLogger(),
    session: () => Promise.resolve(session),
    ops: o.ops ?? recordingOps().ops,
    ...(o.cacheMaxBytes !== undefined ? { cacheMaxBytes: o.cacheMaxBytes } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.concurrency !== undefined ? { concurrency: o.concurrency } : {}),
  });
}

const step = (command: string, network: "off" | "registry" = "off", timeoutMs = 20_000): SandboxStep => ({
  command,
  network,
  timeoutMs,
});

describe("sandbox concurrency (soak: parallel checks OOM-killed the container)", () => {
  const GiB = 1024 ** 3;
  it("is one batch per 2.5 GiB of the memory limit, at least 1, or POLVO_SANDBOX_CONCURRENCY", () => {
    expect(SANDBOX_BATCH_MEMORY).toBe(2.5 * GiB);
    expect(sandboxConcurrency(undefined, () => 6 * GiB)).toBe(2);
    expect(sandboxConcurrency(undefined, () => 1 * GiB)).toBe(1);
    expect(sandboxConcurrency(3, () => 1 * GiB)).toBe(3);
    for (const bad of [0, -1, 1.5]) expect(sandboxConcurrency(bad, () => 6 * GiB)).toBe(2);
  });

  it("reads the cgroup's memory.max, v1's limit, else the host's memory", () => {
    const files = (m: Record<string, string>) => (f: string) => {
      if (!(f in m)) throw new Error("ENOENT");
      return m[f]!;
    };
    expect(memoryLimit(files({ "/sys/fs/cgroup/memory.max": "6442450944\n" }), 64 * GiB)).toBe(6 * GiB);
    expect(memoryLimit(files({ "/sys/fs/cgroup/memory.max": "max\n" }), 64 * GiB)).toBe(64 * GiB);
    expect(memoryLimit(files({ "/sys/fs/cgroup/memory/memory.limit_in_bytes": String(4 * GiB) }), 64 * GiB)).toBe(4 * GiB);
    expect(memoryLimit(files({ "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712" }), 64 * GiB)).toBe(64 * GiB);
    expect(memoryLimit(files({}), 8 * GiB)).toBe(8 * GiB);
  });

  it("lets `size` in at once; the rest wait in order, none fails", async () => {
    const gate = new Gate(2);
    const order: string[] = [];
    let running = 0;
    let peak = 0;
    const job = async (name: string) => {
      await gate.enter();
      running++;
      peak = Math.max(peak, running);
      order.push(name);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      gate.leave();
    };
    await Promise.all(["a", "b", "c", "d", "e"].map(job));
    expect(peak).toBe(2);
    expect(order).toEqual(["a", "b", "c", "d", "e"]);
    expect(gate.queued).toBe(0);
    expect(gate.tryEnter()).toBe(true);
  });
});

describe("Sandbox.exec queued for a slot (soak1 re-run: the wait counted toward the timeout)", () => {
  const q = { pluginId: "github", sessionId: "s" };
  // Preparing the slot (copying the tree and its history) counts toward the bound, and takes far
  // longer on a loaded machine: the bound sits well above that, and the waits well above the bound.
  const BOUND = 4_000;

  it("holds the caller's clock while it waits, and starts the bound only once it has the slot", async () => {
    const sb = sandbox({ concurrency: 1 });
    const said: string[] = [];
    const first = sb.exec(SPACE, { ...q, steps: [step("sleep 5")] });
    const called = Date.now();
    const second = sb.exec(SPACE, {
      ...q,
      steps: [step("true")],
      // Shorter than the first batch: counted from the call, it would cut the second one short.
      boundMs: BOUND,
      onQueued: () => {
        said.push("queued");
        return () => said.push("has a slot");
      },
    });
    const [, b] = await Promise.all([first, second]);
    expect(Date.now() - called).toBeGreaterThan(BOUND);
    expect(said).toEqual(["queued", "has a slot"]);
    expect(b.boundHit).toBeUndefined();
    expect(b.steps.map((x) => x.exitCode)).toEqual([0]);
  });

  it("a batch past its bound stops and says so", async () => {
    const out = await sandbox().exec(SPACE, {
      ...q,
      steps: [step("sleep 30"), step("true")],
      boundMs: BOUND,
    });
    expect(out.boundHit).toBe(true);
    expect(out.steps.length).toBeLessThanOrEqual(1);
  });

  it("stopped while it waited, it runs nothing", async () => {
    const sb = sandbox({ concurrency: 1 });
    const stop = new AbortController();
    const first = sb.exec(SPACE, { ...q, steps: [step("sleep 0.3")] });
    const second = sb.exec(SPACE, { ...q, steps: [step("true")], signal: stop.signal });
    stop.abort();
    const [, b] = await Promise.all([first, second]);
    expect(b.steps).toEqual([]);
  });
});

describe("Sandbox.exec stopped while the slot is prepared (github loop: a bound hit read as a broken sandbox)", () => {
  const q = { pluginId: "github", sessionId: "s" };
  /** The copy into the slot runs `archive` instead of `git archive` (and `extract` instead of `tar`). */
  function copyRuns(archive: string[], extract?: string[]) {
    const rec = recordingOps();
    const exec = rec.ops.exec.bind(rec.ops);
    rec.ops.exec = (e) =>
      exec(
        e.argv.includes("archive")
          ? { ...e, argv: archive }
          : e.argv[0] === "tar" && extract
            ? { ...e, argv: extract }
            : e,
      );
    return rec.ops;
  }

  it("a bound that ends during the copy answers boundHit, not an unavailable sandbox", async () => {
    const out = await sandbox({ ops: copyRuns(["sleep", "30"]) }).exec(SPACE, {
      ...q,
      steps: [step("true")],
      boundMs: 300,
    });
    expect(out).toEqual({ steps: [], boundHit: true });
  });

  it("the caller's stop during the copy answers no steps, without boundHit", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    const out = await sandbox({ ops: copyRuns(["sleep", "30"]) }).exec(SPACE, {
      ...q,
      steps: [step("true")],
      boundMs: 60_000,
      signal: stop.signal,
    });
    expect(out).toEqual({ steps: [] });
  });

  it("a copy that fails on its own is still an unavailable sandbox, with the slot's error as cause", async () => {
    const err: unknown = await sandbox({ ops: copyRuns(["false"]) })
      .exec(SPACE, { ...q, steps: [step("true")], boundMs: 60_000 })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toMatchObject({ name: "EngineError", code: "unavailable" });
    expect((err as Error).cause).toBeInstanceOf(SlotError);
    expect((err as Error).cause).toMatchObject({ code: "failed" });
  });

  it("a side of the copy that fails stops the other: nothing is left waiting on the pipe", async () => {
    // `git archive` stands in as a shell that writes its pid and then never ends; `tar` fails
    // once that pid is written.
    const pidFile = path.join(root, "archive.pid");
    const t0 = Date.now();
    const err: unknown = await sandbox({
      ops: copyRuns(
        ["/bin/sh", "-c", `echo $$ > ${pidFile}; exec sleep 30`],
        ["/bin/sh", "-c", `while [ ! -s ${pidFile} ]; do sleep 0.05; done; echo bad archive >&2; exit 2`],
      ),
    })
      .exec(SPACE, { ...q, steps: [step("true")], boundMs: 60_000 })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toMatchObject({ name: "EngineError", code: "unavailable" });
    // The side that failed is the one named, with its own words.
    expect(((err as Error).cause as Error).message).toMatch(/^extracting the copy failed \(exit 2\): bad archive/);
    expect(Date.now() - t0).toBeLessThan(10_000);
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe("Sandbox.available (R-07)", () => {
  it("says development only for isolation none, and not_configured for users mode without a pool", () => {
    expect(sandbox({ isolation: "none" }).available()).toMatchObject({ ok: false, kind: "development" });
    const missing = sandbox({ pool: null }).available();
    expect(missing).toMatchObject({ ok: false, kind: "not_configured" });
    expect(missing.ok === false && missing.reason).toMatch(/POLVO_UNTRUSTED_POOL/);
    expect(missing.ok === false && missing.reason).not.toMatch(/development/);
    expect(sandbox().available()).toEqual({ ok: true });
  });
});

describe("Sandbox.exec plugin check (R-11)", () => {
  it("refuses a session whose workspace another plugin manages, or none does, before leasing a slot", async () => {
    for (const managedByPlugin of ["slack", null]) {
      const rec = recordingOps();
      const sb = sandbox({ ops: rec.ops, session: { checkoutPath: checkout, managedByPlugin } });
      await expect(sb.exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("true")] })).rejects.toMatchObject({
        code: "refused",
        detail: { reason: "not_managed" },
      });
      expect(rec.commands).toHaveLength(0);
      expect(rec.kills).toHaveLength(0);
    }
    const sb = sandbox({ session: null });
    await expect(sb.exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("true")] })).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("the network namespace launcher (netns.ts)", () => {
  it("wraps the step in unshare -rn and the launcher, with or without a relay", () => {
    const argv = ["/bin/sh", "-c", "true"];
    expect(netnsArgv(argv, { uid: SLOT, relay: null, nodeBin: "/n" })).toEqual([
      "/usr/bin/unshare", "--user", "--map-root-user", "--net", "--",
      "/n", "-e", NETNS_LAUNCHER, String(SLOT), "-", "-", "--", ...argv,
    ]);
    expect(netnsArgv(argv, { uid: SLOT, relay: { port: 4422, socket: SOCKET }, nodeBin: "/n" }).slice(8)).toEqual([
      String(SLOT), "4422", SOCKET, "--", ...argv,
    ]);
    for (const bad of [
      { uid: 0, relay: null },
      { uid: SLOT, relay: { port: 0, socket: SOCKET } },
      { uid: SLOT, relay: { port: 4422, socket: "" } },
    ])
      expect(() => netnsArgv(argv, bad)).toThrow(/invalid/);
  });

  it("the launcher brings lo up, then runs the command as the slot uid in a nested user namespace", () => {
    expect(NETNS_LAUNCHER).toContain("'/bin/ip',['link','set','lo','up']");
    // The command runs through NO_USERNS: it cannot make a user namespace of its own (review M1).
    expect(NETNS_LAUNCHER).toContain(
      `'/usr/bin/unshare',['--user','--map-user='+uid,'--map-group='+uid,'--','/usr/bin/python3',...${JSON.stringify(NO_USERNS)},...cmd]`,
    );
    // The relay listens on 127.0.0.1 inside the namespace only, and fails the step when it cannot.
    expect(NETNS_LAUNCHER).toContain("s.listen(Number(port),'127.0.0.1',run)");
    expect(NETNS_LAUNCHER).toContain("process.exit(125)");
  });
});

describe("Sandbox.exec in a slot-owned copy (R-01, R-04, R-08)", () => {
  it("copies the committed tree, never touches the checkout or anything a link points at", async () => {
    const rec = recordingOps();
    const eg = fakeEgress();
    const sb = sandbox({ ops: rec.ops, egress: eg.egress });
    const p = slotPaths(dataDir, SLOT);
    const before = { outside: snapshot(outside), checkout: snapshot(checkout) };
    // An uncommitted edit stays out of the copy: the checks run on what gets pushed.
    writeFileSync(path.join(checkout, "dirty.txt"), "not committed\n");
    const beforeDirty = snapshot(checkout);

    const out = await sb.exec(SPACE, {
      pluginId: "github",
      sessionId: "s",
      steps: [
        step(
          [
            // The PR's links arrive as links, and the check plants more, in the copy and in HOME.
            "test -L docs/x && test -L secret-link",
            `ln -s ${outside}/victim planted-dir`,
            `ln -s ${outside}/secret.txt planted-file`,
            `ln -s ${outside} "$HOME/escape"`,
            'mkdir -p node_modules/.bin "$HOME/.cache/pnpm" && echo installed > node_modules/marker',
            'echo "proxy=${HTTPS_PROXY:+set} pwd=$(pwd) tmp=$TMPDIR home=$HOME" && test ! -e dirty.txt',
            "echo token hunter2",
          ].join(" && "),
          "registry",
        ),
        step('test -f node_modules/marker && echo "second proxy=${HTTPS_PROXY:-none}"'),
        step("exit 3"),
        step("echo never"),
      ],
    });

    // Results: the batch carries the install to the next step and stops at the first failure.
    expect(out.steps.map((s) => [s.command.slice(0, 20), s.exitCode, s.timedOut])).toEqual([
      [expect.any(String), 0, false],
      [expect.any(String), 0, false],
      ["exit 3", 3, false],
    ]);
    expect(out.steps[0]!.output).toContain(`proxy=set pwd=${p.work} tmp=${p.tmp} home=${p.home}`);
    expect(out.steps[0]!.output).toContain("token [REDACTED]");
    expect(out.steps[1]!.output).toContain("second proxy=none");

    // R-01: nothing outside the copy changed, and the checkout is exactly as it was.
    expect(snapshot(outside)).toEqual(before.outside);
    expect(snapshot(checkout)).toEqual(beforeDirty);
    expect(before.checkout["dirty.txt"]).toBeUndefined();
    // The host chowned only the two empty folders it made, to the slot, never a link or the checkout.
    expect(rec.lchowns).toEqual([
      { path: p.home, uid: SLOT, gid: SLOT },
      { path: p.work, uid: SLOT, gid: SLOT },
      { path: p.cache, uid: SLOT, gid: SLOT },
    ]);
    // Who each command ran as: the archive as the space, everything in the slot as the slot.
    const label = (c: Recorded) => (c.argv.includes("archive") ? "archive" : c.argv[0] === "tar" ? "extract" : c.argv[3]);
    const who = rec.commands.map((c) => [path.basename(c.argv[0]!), label(c), c.as?.uid ?? null, c.limits]);
    expect(who[0]).toEqual(["sh", "polvo-wipe", SLOT, false]); // prepare: wipe as the slot
    expect(who[1]).toEqual(["git", "rev-parse", SPACE_UID.uid, false]); // which commit HEAD is
    expect(who[2]).toEqual(["git", "archive", SPACE_UID.uid, false]);
    expect(who[3]).toEqual(["tar", "extract", SLOT, true]);
    // The copy's git: read and packed as the space, unpacked into a repository of its own as the slot.
    expect(who.slice(4, 7)).toEqual([
      ["sh", "polvo-history", SPACE_UID.uid, false],
      ["sh", "polvo-pack", SPACE_UID.uid, false],
      ["sh", "polvo-git", SLOT, true],
    ]);
    expect(who.slice(7, 10).map((w) => [w[1], w[2], w[3]])).toEqual([
      ["polvo-sandbox", SLOT, true],
      ["polvo-sandbox", SLOT, true],
      ["polvo-sandbox", SLOT, true],
    ]);
    expect(who[10]).toEqual(["sh", "polvo-wipe", SLOT, false]);
    // Only the steps (the namespace launcher) may make a user namespace (review M1).
    expect(rec.commands.map((c) => c.userns)).toEqual(who.map((w) => w[1] === "polvo-sandbox"));
    expect(rec.commands.every((c) => c.as !== null)).toBe(true);
    // R-08: every process of the slot is killed before, after each step, and at the end.
    expect(rec.kills).toEqual([SLOT, SLOT, SLOT, SLOT, SLOT]);
    // The slot is empty again, its folders still real directories of mode 0700.
    for (const d of [p.home, p.work, p.cache]) {
      expect(lstatSync(d).isDirectory()).toBe(true);
      expect(readdirSync(d)).toEqual([]);
      expect(statSync(d).mode & 0o777).toBe(0o700);
    }
    // Registry only for the install step, with a random token, revoked after it.
    expect(eg.grants).toHaveLength(1);
    expect(eg.grants[0]).toMatch(/^sandbox-[0-9a-f]{32}$/);
    expect(eg.revoked).toEqual(expect.arrayContaining(eg.grants));
    // Each step in a network of its own; the registry step relays 127.0.0.1:4422 to the socket.
    expect(rec.isolated).toEqual([
      { uid: SLOT, workspace: p.work, network: { kind: "proxy", socket: SOCKET, port: 4422 } },
      { uid: SLOT, workspace: p.work, network: { kind: "none" } },
      { uid: SLOT, workspace: p.work, network: { kind: "none" } },
    ]);
  });

  it("refuses a registry step when the egress proxy has no socket for it, and runs nothing", async () => {
    const rec = recordingOps();
    const eg = fakeEgress({ socket: null });
    await expect(
      sandbox({ ops: rec.ops, egress: eg.egress }).exec(SPACE, {
        pluginId: "github",
        sessionId: "s",
        steps: [step("echo ran", "registry")],
      }),
    ).rejects.toThrow(/no unix socket for sandbox steps/);
    expect(rec.isolated).toEqual([]);
    expect(rec.commands.some((c) => c.argv.includes("polvo-sandbox"))).toBe(false);
    expect(eg.grants).toEqual([]);
  });

  it("gives a registry step no trusted host, even when the server lists some (#761)", async () => {
    const rec = recordingOps();
    const eg = fakeEgress();
    await sandbox({
      ops: rec.ops,
      egress: eg.egress,
      trusted: [
        { host: "10.0.0.5", port: 22 },
        { host: "100.101.102.103", port: 22 },
      ],
    }).exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("echo ran", "registry")] });
    expect(eg.policies).toHaveLength(1);
    expect(eg.policies[0]!.trusted ?? []).toEqual([]);
    expect(eg.policies[0]!.allow).toEqual(["registry.npmjs.org"]);
    expect(eg.policies[0]!.network).toBe("off");
  });

  it("gives the next batch (another space's) nothing of the last one", async () => {
    const sb = sandbox();
    await sb.exec(SPACE, {
      pluginId: "github",
      sessionId: "s",
      steps: [step('echo left > "$HOME/marker" && echo left > extra && mkdir -p locked && chmod 000 locked')],
    });
    const out = await sb.exec(OTHER_SPACE, {
      pluginId: "github",
      sessionId: "s2",
      steps: [step('test ! -e "$HOME/marker" && test ! -e extra && test ! -e locked && test -f package.json')],
    });
    expect(out.steps[0]!.exitCode).toBe(0);
  });

  it("goes on past a failing step that says so, times each step, and copies the commit asked for", async () => {
    const first = git(checkout, "rev-parse", "HEAD").trim();
    writeFileSync(path.join(checkout, "package.json"), '{"name":"second"}\n');
    git(checkout, "commit", "-q", "-am", "second");
    const sb = sandbox();
    const out = await sb.exec(SPACE, {
      pluginId: "github",
      sessionId: "s",
      rev: first,
      steps: [
        { ...step("exit 4"), continueOnFailure: true },
        step('grep -q \'"x"\' package.json'),
        step("exit 5"),
        step("echo never"),
      ],
    });
    expect(out.steps.map((x) => x.exitCode)).toEqual([4, 0, 5]);
    expect(out.steps.every((x) => Number.isInteger(x.durationMs) && x.durationMs >= 0)).toBe(true);
    // Without `rev`: HEAD, the second commit.
    const head = await sb.exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step('grep -q \'"second"\' package.json')] });
    expect(head.steps[0]!.exitCode).toBe(0);
    // Only a full commit id: never a ref name, never an option.
    for (const rev of ["HEAD", "--output=/tmp/x", first.slice(0, 12), `${first}\n`])
      await expect(sb.exec(SPACE, { pluginId: "github", sessionId: "s", rev, steps: [step("true")] })).rejects.toMatchObject({
        code: "invalid",
      });
  });

  it("gives the copy a git repository of its own: the change's commits, nothing else of the checkout", async () => {
    // Live run: `pnpm check:changed` failed "not a git repository" in every fix's checks.
    const base = git(checkout, "rev-parse", "HEAD").trim();
    // What the checkout has and the copy must not: a remote with a token, a credential helper,
    // another chat's branch and its commit.
    git(checkout, "config", "remote.origin.url", "https://x:hunter2@github.com/acme/app.git");
    git(checkout, "config", "credential.helper", "store");
    git(checkout, "checkout", "-q", "-b", "other-chat");
    writeFileSync(path.join(checkout, "other.txt"), "another chat's work\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "-q", "-m", "other chat");
    const other = git(checkout, "rev-parse", "HEAD").trim();
    git(checkout, "checkout", "-q", "agent/fix-1");
    writeFileSync(path.join(checkout, "package.json"), '{"name":"changed"}\n');
    git(checkout, "commit", "-q", "-am", "change one");
    mkdirSync(path.join(checkout, "src"));
    writeFileSync(path.join(checkout, "src", "new.ts"), "export {};\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "-q", "-m", "change two");
    const head = git(checkout, "rev-parse", "HEAD").trim();
    const before = snapshot(checkout);

    const p = slotPaths(dataDir, SLOT);
    const out = await sandbox().exec(SPACE, {
      pluginId: "github",
      sessionId: "s",
      rev: head,
      base,
      baseRef: "dev",
      steps: [
        step(
          [
            `test "$(git rev-parse --show-toplevel)" = "${p.work}"`,
            `test "$(git rev-parse HEAD)" = "${head}"`,
            `test "$POLVO_CHECK_BASE" = "${base}"`,
            'echo "changed: $(git diff --name-only "$POLVO_CHECK_BASE" HEAD | tr "\\n" " ")"',
            `test "$(git merge-base origin/dev HEAD)" = "${base}"`,
            'echo "status: [$(git status --porcelain)]"',
            'echo "log: $(git log --format=%s | tr "\\n" ",")"',
            'echo "refs: $(git for-each-ref --format="%(refname)" | tr "\\n" " ")"',
            'echo "remotes: [$(git remote)] config: [$(git config --local --get-regexp "credential|url|remote" || true)]"',
            `if git cat-file -e ${other} 2>/dev/null; then echo "other chat: present"; else echo "other chat: absent"; fi`,
          ].join(" && "),
        ),
      ],
    });
    expect(out.steps[0]).toMatchObject({ exitCode: 0 });
    const said = out.steps[0]!.output;
    expect(said).toContain("changed: package.json src/new.ts ");
    expect(said).toContain("status: []");
    // Only the change's commits: history stops at the merge base.
    expect(said).toContain("log: change two,change one,pr,");
    expect(said).toContain("refs: refs/remotes/origin/dev ");
    expect(said).toContain("remotes: [] config: []");
    expect(said).toContain("other chat: absent");
    expect(said).not.toContain("hunter2");
    // The checkout itself was only read.
    expect(snapshot(checkout)).toEqual(before);
  });

  it("keeps another branch's commit out of the copy when the checkout plants grafts or a forged commit-graph", async () => {
    // Review of PR #12: the history is walked in the checkout's `.git`, which the fixer can write.
    // `.git/info/grafts` (or a commit-graph file) can give the head any parent, so a walk from the
    // head would reach another chat's commit and ship its tree to the slot.
    const base = git(checkout, "rev-parse", "HEAD").trim();
    git(checkout, "checkout", "-q", "-b", "other-chat");
    writeFileSync(path.join(checkout, "other.txt"), "another chat's work\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "-q", "-m", "other chat");
    const other = git(checkout, "rev-parse", "HEAD").trim();
    const otherBlob = git(checkout, "rev-parse", "HEAD:other.txt").trim();
    git(checkout, "checkout", "-q", "agent/fix-1");
    writeFileSync(path.join(checkout, "package.json"), '{"name":"changed"}\n');
    git(checkout, "commit", "-q", "-am", "change");
    const head = git(checkout, "rev-parse", "HEAD").trim();
    const gitDir = path.join(checkout, ".git");
    const probe = step(
      [
        'echo "log: $(git log --format=%s | tr "\\n" ",")"',
        `if git cat-file -e ${other} 2>/dev/null; then echo "commit: present"; else echo "commit: absent"; fi`,
        `if git cat-file -e ${otherBlob} 2>/dev/null; then echo "file: present"; else echo "file: absent"; fi`,
      ].join(" && "),
    );
    const copy = () => sandbox().exec(SPACE, { pluginId: "github", sessionId: "s", rev: head, base, steps: [probe] });

    mkdirSync(path.join(gitDir, "info"), { recursive: true });
    writeFileSync(path.join(gitDir, "info", "grafts"), `${head} ${other}\n`);
    // The plant works under plain git: the walk from the head now goes through the other chat.
    expect(git(checkout, "rev-list", head, `^${base}`)).toContain(other);
    const grafted = await copy();
    expect(grafted.steps[0]).toMatchObject({ exitCode: 0 });
    expect(grafted.steps[0]!.output).toContain("log: change,pr,");
    expect(grafted.steps[0]!.output).toContain("commit: absent");
    expect(grafted.steps[0]!.output).toContain("file: absent");

    // Git ignores the commit-graph while grafts exist, so the forged graph goes in on its own.
    rmSync(path.join(gitDir, "info", "grafts"));
    git(checkout, "commit-graph", "write", "--reachable");
    forgeCommitGraph(gitDir, head, other);
    expect(git(checkout, "rev-list", head, `^${base}`)).toContain(other);
    const forged = await copy();
    expect(forged.steps[0]).toMatchObject({ exitCode: 0 });
    expect(forged.steps[0]!.output).toContain("log: change,pr,");
    expect(forged.steps[0]!.output).toContain("commit: absent");
    expect(forged.steps[0]!.output).toContain("file: absent");
  });

  it("without a base, or with one the checkout lacks, the copy still has git: its head, no POLVO_CHECK_BASE", async () => {
    const head = git(checkout, "rev-parse", "HEAD").trim();
    const probe = step('echo "head=$(git rev-parse HEAD) base=${POLVO_CHECK_BASE:-none} commits=$(git rev-list --count HEAD)"');
    const plain = await sandbox().exec(SPACE, { pluginId: "github", sessionId: "s", steps: [probe] });
    expect(plain.steps[0]!.output).toContain(`head=${head} base=none commits=1`);
    const unknown = await sandbox().exec(SPACE, { pluginId: "github", sessionId: "s", base: "f".repeat(40), steps: [probe] });
    expect(unknown.steps[0]!.output).toContain(`head=${head} base=none commits=1`);
    // A base is a full commit id; its branch name a plain one.
    for (const q of [{ base: "HEAD" }, { base: `--output=/tmp/x` }, { baseRef: "../x" }, { baseRef: "-x" }, { baseRef: "a b" }])
      await expect(sandbox().exec(SPACE, { pluginId: "github", sessionId: "s", ...q, steps: [step("true")] })).rejects.toMatchObject({
        code: "invalid",
      });
  });

  it("kills a step that runs past its timeout", async () => {
    const out = await sandbox().exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("sleep 30", "off", 1000)] });
    expect(out.steps[0]).toMatchObject({ timedOut: true });
  });

  it("refuses a slot folder that is a link, and changes nothing through it", async () => {
    const rec = recordingOps();
    symlinkSync(outside, path.join(dataDir, "untrusted", `slot-${SLOT}`));
    const before = snapshot(outside);
    await expect(
      sandbox({ ops: rec.ops }).exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("true")] }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(rec.lchowns).toEqual([]);
    expect(rec.commands.some((c) => c.argv.includes("archive"))).toBe(false);
    expect(snapshot(outside)).toEqual(before);
  });

  it("puts a slot that cannot be cleaned out of use (R-08)", async () => {
    let alive = true;
    const rec = recordingOps({ kill: () => alive });
    const sb = sandbox({ ops: rec.ops });
    alive = true;
    await sb.exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("true")] });
    alive = false; // a process of the slot survives every kill
    await sb.exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("true")] }).catch(() => undefined);
    await expect(sb.exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("true")] })).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("writes the pnpm shim last on the PATH (R-04)", async () => {
    await sandbox().exec(SPACE, { pluginId: "github", sessionId: "s", steps: [step("true")] });
    const shim = path.join(shimDir(dataDir), "pnpm");
    expect(statSync(shim).mode & 0o777).toBe(0o755);
    // Node 26 has no corepack: the shim only says that pnpm is missing, and downloads nothing.
    const text = readFileSync(shim, "utf8");
    const code = text.split("\n").filter((l) => l.trim() && !l.startsWith("#"));
    expect(code).toHaveLength(2);
    expect(code[0]).toMatch(/^echo "polvo sandbox: pnpm is not installed/);
    expect(code[1]).toBe("exit 127");
    expect(text).not.toContain("corepack");
    expect(statSync(shimDir(dataDir)).mode & 0o777).toBe(0o755);
    const dirs = sandboxPath(dataDir, "/opt/node/bin").split(":");
    expect(dirs).toEqual(["/usr/local/bin", "/usr/bin", "/bin", "/opt/node/bin", shimDir(dataDir)]);
    expect(sandboxPath(dataDir, "/usr/bin").split(":")).toEqual(["/usr/local/bin", "/usr/bin", "/bin", shimDir(dataDir)]);
    const env = sandboxEnv(dataDir, slotPaths(dataDir, SLOT));
    // The installed pnpm never fetches the version a repo's packageManager names.
    expect(env.npm_config_manage_package_manager_versions).toBe("false");
    // Review M2: no node compile cache, and TMPDIR is the slot's own.
    expect(env.NODE_DISABLE_COMPILE_CACHE).toBe("1");
    expect(env.TMPDIR).toBe(slotPaths(dataDir, SLOT).tmp);
    // A monorepo's checks fit (github-autofix spike): pnpm's pool does not follow the host's CPUs,
    // turbo does not phone home, and the per-process caps leave room for typed lint and test workers.
    expect(env.PNPM_MAX_WORKERS).toBe("4");
    expect(env.TURBO_TELEMETRY_DISABLED).toBe("1");
    expect(env.NODE_OPTIONS).toBe("--max-old-space-size=3072");
    // Plain output (github-loop §2.2), and turbo's cache and pnpm's store in the slot's cache folder.
    expect(env.NO_COLOR).toBe("1");
    expect(env.FORCE_COLOR).toBe("0");
    expect(env.POLVO_SANDBOX).toBe("1");
    expect(env.TURBO_CACHE_DIR).toBe(path.join(slotPaths(dataDir, SLOT).cache, "turbo"));
    expect(env.npm_config_store_dir).toBe(path.join(slotPaths(dataDir, SLOT).cache, "pnpm-store"));
    expect(SLOT_LIMITS).toEqual({ processes: 1024, dataBytes: 8589934592, fileBytes: 1073741824, openFiles: 4096 });
    expect(Object.keys(env).some((k) => k.startsWith("COREPACK_"))).toBe(false);
    expect(Object.keys(env).some((k) => /TOKEN|KEY|SECRET|DATABASE/.test(k))).toBe(false);
  });
});

describe("a pull request's cache (github-loop §2.1)", () => {
  const KEY = "github:acme/app#7";
  const put = step('mkdir -p "$TURBO_CACHE_DIR" && echo built > "$TURBO_CACHE_DIR/entry"');
  const read = step('cat "$TURBO_CACHE_DIR/entry" 2>/dev/null || echo none');
  const exec = (sb: ReturnType<typeof sandbox>, s: SandboxStep, key: string | null, space = SPACE) =>
    sb.exec(space, { pluginId: "github", sessionId: "s", steps: [s], ...(key ? { cache: { key } } : {}) });

  it("keeps a key's cache for its next batch, and only for that key, space and plugin", async () => {
    const rec = recordingOps();
    const sb = sandbox({ ops: rec.ops });
    await exec(sb, put, KEY);
    const dir = cacheDirOf(dataDir, { spaceId: SPACE.id, pluginId: "github", key: KEY });
    // Between batches the cache is the host's, outside every slot, and the slot's folder is empty.
    expect(readFileSync(path.join(dir, "turbo", "entry"), "utf8")).toBe("built\n");
    expect(statSync(path.join(dataDir, "untrusted-cache")).mode & 0o777).toBe(0o700);
    expect(readdirSync(slotPaths(dataDir, SLOT).cache)).toEqual([]);
    // The host took the tree back: every entry chowned to itself.
    const self = process.getuid!();
    expect(rec.lchowns.filter((c) => c.path.startsWith(slotPaths(dataDir, SLOT).cache + path.sep)).every((c) => c.uid === self)).toBe(true);

    expect((await exec(sb, read, KEY)).steps[0]!.output.trim()).toBe("built");
    expect((await exec(sb, read, "github:acme/app#8")).steps[0]!.output.trim()).toBe("none");
    expect((await exec(sb, read, KEY, OTHER_SPACE)).steps[0]!.output.trim()).toBe("none");
    // No key: an empty folder, wiped with the batch.
    expect((await exec(sb, read, null)).steps[0]!.output.trim()).toBe("none");
    expect((await exec(sb, read, KEY)).steps[0]!.output.trim()).toBe("built");
  });

  it("drops a cache over its size cap, one with a second link to a file, and one dropCache names", async () => {
    const big = sandbox({ cacheMaxBytes: 1024 });
    await exec(big, step('mkdir -p "$TURBO_CACHE_DIR" && head -c 65536 /dev/zero > "$TURBO_CACHE_DIR/big"'), KEY);
    expect((await exec(big, read, KEY)).steps[0]!.output.trim()).toBe("none");

    const sb = sandbox();
    await exec(sb, step('mkdir -p "$TURBO_CACHE_DIR" && echo built > "$TURBO_CACHE_DIR/entry" && ln "$TURBO_CACHE_DIR/entry" "$TURBO_CACHE_DIR/twin"'), KEY);
    expect((await exec(sb, read, KEY)).steps[0]!.output.trim()).toBe("none");

    await exec(sb, put, KEY);
    await sb.dropCache(SPACE, { pluginId: "github", key: KEY });
    expect((await exec(sb, read, KEY)).steps[0]!.output.trim()).toBe("none");
    await expect(sb.dropCache(SPACE, { pluginId: "github", key: "" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("loses the cache of a slot that cannot be cleaned, and drops one unused for 7 days", async () => {
    // Kills from the `failFrom`th of a batch on leave a process alive.
    let kills = 0;
    let failFrom = Infinity;
    const rec = recordingOps({ kill: () => ++kills < failFrom });
    const sb = sandbox({ ops: rec.ops, pool: { first: SLOT, last: SLOT + 1 } });
    await exec(sb, put, KEY);
    // The next batch's slot is prepared, then a process of it survives: it is quarantined with
    // the cache it was lent.
    kills = 0;
    failFrom = 2;
    await exec(sb, read, KEY);
    failFrom = Infinity;
    expect((await exec(sb, read, KEY)).steps[0]!.output.trim()).toBe("none");

    let now = new Date("2026-11-01T00:00:00Z");
    const aging = sandbox({ now: () => now, pool: { first: SLOT + 2, last: SLOT + 2 } });
    await exec(aging, put, KEY);
    now = new Date(now.getTime() + CACHE_MAX_AGE_MS + 60_000);
    expect((await exec(aging, read, KEY)).steps[0]!.output.trim()).toBe("none");
  });

  it("refuses a cache key that is empty or not printable", async () => {
    for (const key of ["", "a\nb", "x".repeat(201)])
      await expect(
        sandbox().exec(SPACE, { pluginId: "github", sessionId: "s", steps: [read], cache: { key } }),
      ).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("per-uid process control", () => {
  it("never signals as uid 0 or as the API's own uid", async () => {
    for (const uid of [0, -1, 1.5, process.getuid!()]) {
      await expect(killUidProcesses(uid)).rejects.toThrow(/refusing/);
      await expect(uidHasProcesses(uid)).rejects.toThrow(/refusing/);
      await expect(stopUidProcesses(uid, { graceMs: 100 })).rejects.toThrow(/refusing/);
    }
  });

  // As root the drop would work and the answer would be real: skip there.
  it.skipIf(process.getuid?.() === 0)("fails closed when it cannot ask as the uid", async () => {
    // setpriv does not exist on macOS; on Linux CI without CAP_SETUID it refuses. Either way the
    // answer is "cannot tell" or "not clean", never "no process left".
    await expect(uidHasProcesses(61001)).rejects.toThrow(/could not tell/);
    expect(await killUidProcesses(61001)).toBe(false);
    expect(await stopUidProcesses(61001, { graceMs: 100 })).toBe(false);
  });
});

describe("slotExec", () => {
  it("a failed output is a failed command, also when it exited 0", async () => {
    const launcher = createFakeLauncher({ exec: () => ({ code: 0, stderr: "warn", outputError: "ENOSPC" }) });
    const r = await slotExec(launcher, {
      argv: ["/bin/cat"],
      as: null,
      limits: false,
      cwd: "/",
      env: {},
      timeoutMs: 1000,
      output: new PassThrough(),
    });
    expect(r).toEqual({ code: null, timedOut: false, output: "warn\noutput failed: ENOSPC" });
  });
});

describe("the sweep's script (re-check 3 M1)", () => {
  it("always reaches SIGKILL: the grace loop ends early, the script never does before it", () => {
    const [grace, kill] = STOP_SCRIPT.slice(STOP_SCRIPT.indexOf("kill -15 -1")).split("kill -9 -1");
    expect(kill).toBeDefined();
    // Before the first SIGKILL nothing may end the script: a process its own uid cannot see
    // would read as "nothing left" and outlive a sweep reported as confirmed.
    expect(grace).not.toMatch(/\bexit\b/);
    expect(grace).toContain('left "$1" || break');
  });

  it("a process that ignores SIGTERM and is not seen as left is still killed", async () => {
    const { spawn, execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    // A stand-in for the uid's processes: one shell that ignores TERM. `left` is replaced by one
    // that always says "nothing left", as for a process the uid cannot see; `kill ... -1` by a
    // kill of that one process only, so the test signals nothing it did not start.
    const victim = spawn("/bin/sh", ["-c", "trap '' TERM; while :; do sleep 0.05; done"], {
      stdio: "ignore",
    });
    const gone = new Promise<NodeJS.Signals | null>((r) => victim.on("exit", (_c, sig) => r(sig)));
    await new Promise((r) => setTimeout(r, 150));
    const body = STOP_SCRIPT.slice(STOP_SCRIPT.indexOf("kill -15 -1"))
      .replaceAll("kill -15 -1", `kill -15 ${victim.pid}`)
      .replaceAll("kill -9 -1", `kill -9 ${victim.pid}`);
    const script = `left() { return 1; }\n${body}`;
    await promisify(execFile)("/bin/sh", ["-c", script, "polvo-stop", "0", "2"]);
    expect(await gone).toBe("SIGKILL");
  });
});
