import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_BIN_DIR,
  binOutsideHomeError,
  buildHarnessEnv,
  createJsonLineParser,
  createLocalLauncher,
  createRunWatchdog,
  execCapture,
  failedHandle,
  parseJsonLine,
  type SpawnFn,
} from "../src/harness/index.js";
import { dropPrivileges, spawnHarness } from "../src/harness/local/index.js";
import { probeChildCaps } from "../src/harness/proc.js";
import {
  buildSummaryPrompt,
  compactRequest,
  harnessCapabilitiesSchema,
  harnessEventSchema,
  isAuxiliaryPurpose,
  SUMMARY_PROMPT,
  summaryRequest,
  type RunRequest,
} from "../src/index.js";
import {
  FAKE_CLI_PATH,
  collectRun,
  harnessConformance,
  listFiles,
  registerConformance,
  removeRunDirs,
  tempRunRequest,
  type HarnessScenario,
} from "../src/testing/index.js";
import { createSampleHarness } from "./support/sample-harness.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const WORK = mkdtempSync(join(tmpdir(), "polvo-kernel-harness-"));
const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitDead = async (pid: number, ms = 10_000) => {
  const end = Date.now() + ms;
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
};
/** The fake CLI's two pids, once the file holds both (it can be read while being written). */
const waitFile = async (path: string, ms = 10_000) => {
  const end = Date.now() + ms;
  const pids = () =>
    existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map(Number) : [];
  const whole = (p: number[]) => p.length === 2 && p.every((n) => Number.isInteger(n) && n > 0);
  while (!whole(pids()) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return pids();
};
const cliEnv = (extra: Record<string, string> = {}) => ({
  ...buildHarnessEnv({ home: WORK }),
  ...extra,
});

describe("buildHarnessEnv", () => {
  it("is built from nothing: an allowlist, git hardening, and explicit additions only", () => {
    process.env.POLVO_TEST_SECRET = "never-inherited";
    let env: ReturnType<typeof buildHarnessEnv>;
    try {
      env = buildHarnessEnv({
        home: "/h",
        user: "agent",
        extra: { ANTHROPIC_API_KEY: "sk-x" },
      });
    } finally {
      delete process.env.POLVO_TEST_SECRET;
    }

    expect(env.HOME).toBe("/h");
    expect(env.USER).toBe("agent");
    expect(env.LOGNAME).toBe("agent");
    expect(env.ANTHROPIC_API_KEY).toBe("sk-x");
    expect(env.POLVO_TEST_SECRET).toBeUndefined();
    expect(Object.keys(env).some((k) => /SSH_AUTH|DATABASE|MASTER_KEY|SLACK/.test(k))).toBe(false);

    expect(env).toMatchObject({
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "/bin/false",
      GIT_SSH_COMMAND: "/bin/false",
    });
    const n = Number(env.GIT_CONFIG_COUNT);
    const git: Record<string, string | undefined> = Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        env[`GIT_CONFIG_KEY_${i}`]!,
        env[`GIT_CONFIG_VALUE_${i}`],
      ]),
    );
    expect(git["protocol.allow"]).toBe("never");
    for (const p of ["file", "http", "https", "ssh", "git", "ext"])
      expect(git[`protocol.${p}.allow`]).toBe("never");
    expect(git["core.hooksPath"]).toBe("/dev/null");
  });

  it("turns node's compile cache off and sets TMPDIR only when given one (review M2)", () => {
    const shared = buildHarnessEnv({ home: "/h" });
    expect(shared.NODE_DISABLE_COMPILE_CACHE).toBe("1");
    expect(shared.TMPDIR).toBeUndefined();
    const own = buildHarnessEnv({ home: "/h", tmpdir: "/data/runs/r1/tmp" });
    expect(own.TMPDIR).toBe("/data/runs/r1/tmp");
    expect(own.NODE_DISABLE_COMPILE_CACHE).toBe("1");
    expect(() =>
      buildHarnessEnv({ home: "/h", extra: { NODE_DISABLE_COMPILE_CACHE: "" } }),
    ).toThrow(/cannot be overridden/);
  });

  it("sets the egress proxy in both cases and keeps loopback direct", () => {
    const env = buildHarnessEnv({ home: "/h", proxyUrl: "http://run:tok@127.0.0.1:4422" });
    expect(env.HTTPS_PROXY).toBe("http://run:tok@127.0.0.1:4422");
    expect(env.https_proxy).toBe(env.HTTPS_PROXY);
    expect(env.NO_PROXY).toContain("127.0.0.1");
    expect(buildHarnessEnv({ home: "/h" }).HTTPS_PROXY).toBeUndefined();
  });

  const gitPairs = (env: Record<string, string>) =>
    Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i): [string, string] => [
      env[`GIT_CONFIG_KEY_${i}`]!,
      env[`GIT_CONFIG_VALUE_${i}`]!,
    ]);
  const PROXY = "http://run:tok@127.0.0.1:4422";
  const computerEnv = (computer = {}, extra?: Record<string, string>) =>
    buildHarnessEnv({ home: "/h", path: "/usr/local/bin:/usr/bin:/bin", proxyUrl: PROXY, computer, ...(extra ? { extra } : {}) });

  it("a computer run: https-only git with the agent's hooks, and its own .gitconfig read again", () => {
    const env = computerEnv({ gitUser: { name: "polvo-bot", email: "1+polvo-bot@users.noreply.github.com" } });
    const pairs = gitPairs(env);
    expect(pairs).toEqual(
      expect.arrayContaining([
        ["protocol.allow", "never"],
        ["protocol.https.allow", "always"],
        ["core.hooksPath", "/opt/polvo/agent/hooks"],
        ["url.https://github.com/.insteadOf", "git@github.com:"],
        ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
        ["push.default", "upstream"],
        ["user.name", "polvo-bot"],
        ["user.email", "1+polvo-bot@users.noreply.github.com"],
      ]),
    );
    // protocol.allow=never comes before the https exception.
    expect(pairs.findIndex(([k]) => k === "protocol.allow")).toBeLessThan(
      pairs.findIndex(([k]) => k === "protocol.https.allow"),
    );
    for (const p of ["file", "http", "ssh", "git", "ext"])
      expect(pairs.some(([k, v]) => k === `protocol.${p}.allow` && v !== "never")).toBe(false);
    expect(env.GIT_CONFIG_GLOBAL).toBeUndefined();
    expect(env).toMatchObject({ GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "/bin/false" });
    // No broker: no credential helper.
    expect(pairs.some(([k]) => k.startsWith("credential."))).toBe(false);
    expect(env.POLVO_BROKER_URL).toBeUndefined();
  });

  it("a computer run: the shim folder first, system next, tool homes last, and their variables", () => {
    const env = computerEnv();
    expect(env.PATH).toBe(
      [
        AGENT_BIN_DIR,
        "/usr/local/bin:/usr/bin:/bin",
        "/h/.local/bin",
        "/h/.local/share/pnpm",
        "/h/.cargo/bin",
        "/h/go/bin",
        "/h/.local/share/mise/shims",
      ].join(":"),
    );
    expect(AGENT_BIN_DIR).toBe("/opt/polvo/agent/bin");
    expect(env).toMatchObject({
      npm_config_prefix: "/h/.local",
      PNPM_HOME: "/h/.local/share/pnpm",
      PIPX_HOME: "/h/.local/share/pipx",
      PIPX_BIN_DIR: "/h/.local/bin",
      UV_TOOL_DIR: "/h/.local/share/uv/tools",
      UV_TOOL_BIN_DIR: "/h/.local/bin",
      MISE_DATA_DIR: "/h/.local/share/mise",
      CARGO_HOME: "/h/.cargo",
      RUSTUP_HOME: "/h/.rustup",
      GOPATH: "/h/go",
      npm_config_minimum_release_age: "1440",
    });
  });

  it("a computer run: the egress proxy in all four spellings, loopback direct", () => {
    const env = computerEnv();
    for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) expect(env[k]).toBe(PROXY);
    expect(env.no_proxy).toBe("127.0.0.1,localhost");
    expect(env.NO_PROXY).toBe("127.0.0.1,localhost");
    expect(() => buildHarnessEnv({ home: "/h", computer: {} })).toThrow(/proxyUrl/);
  });

  it("credential proxy variables ride as extras; loopback stays off the egress proxy (#394)", () => {
    const extra = {
      OPENROUTER_BASE_URL: "http://127.0.0.1:4423/cred/0123456789abcdef/v1",
      OPENROUTER_API_BASE: "http://127.0.0.1:4423/cred/0123456789abcdef/v1",
      OPENROUTER_API_KEY: `polvo-cred-${"a".repeat(64)}`,
    };
    for (const env of [computerEnv({}, extra), buildHarnessEnv({ home: "/h", proxyUrl: PROXY, extra })]) {
      expect(env).toMatchObject(extra);
      expect(env.NO_PROXY!.split(",")).toEqual(expect.arrayContaining(["127.0.0.1", "localhost"]));
      expect(env.no_proxy).toBe(env.NO_PROXY);
    }
  });

  it("a computer run with the credential grant: broker URL and token file only, never a token", () => {
    const env = computerEnv({
      broker: { url: "http://127.0.0.1:4421/broker", tokenFile: "/data/runs/r1/broker-token" },
    });
    expect(env.POLVO_BROKER_URL).toBe("http://127.0.0.1:4421/broker");
    expect(env.POLVO_BROKER_TOKEN_FILE).toBe("/data/runs/r1/broker-token");
    expect(Object.keys(env).some((k) => /TOKEN$|^GH_|^GITHUB_/.test(k) && k !== "POLVO_BROKER_TOKEN_FILE")).toBe(false);
    const helpers = gitPairs(env).filter(([k]) => k === "credential.helper").map(([, v]) => v);
    // The empty value resets helpers from config files (an agent's own `store`) before ours.
    expect(helpers).toEqual(["", "/opt/polvo/agent/libexec/git-credential-polvo"]);
    expect(gitPairs(env)).toContainEqual(["credential.useHttpPath", "true"]);
    expect(() => computerEnv({ broker: { url: "http://127.0.0.1:4421", tokenFile: "rel" } })).toThrow(/absolute/);
  });

  it("a standard run keeps today's env exactly: no tool homes, no shim folder, no broker", () => {
    const standard = buildHarnessEnv({ home: "/h", proxyUrl: PROXY });
    expect(buildHarnessEnv({ home: "/h", proxyUrl: PROXY, computer: null })).toEqual(standard);
    // No PATH entry inside HOME (the host's own PATH may hold "/h..." names, e.g. hostedtoolcache).
    expect((standard.PATH ?? "").split(":").filter((d) => d === "/h" || d.startsWith("/h/"))).toEqual([]);
    expect(standard.PATH).not.toContain(AGENT_BIN_DIR);
    expect(standard.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    expect(standard.npm_config_prefix).toBeUndefined();
    expect(standard.npm_config_minimum_release_age).toBeUndefined();
    expect(standard.NO_PROXY).toContain("::1");
  });

  it("G4: a bare binary name is refused once the child's PATH reaches into HOME", () => {
    const env = computerEnv();
    expect(binOutsideHomeError("claude", env)).toMatch(/not an absolute path/);
    expect(binOutsideHomeError("/opt/polvo-harness/claude/current/claude", env)).toBeNull();
    expect(binOutsideHomeError("claude", buildHarnessEnv({ home: "/h", path: "/usr/bin" }))).toBeNull();
    // A sibling of HOME is not inside it.
    expect(binOutsideHomeError("claude", { HOME: "/h", PATH: "/hx/bin" })).toBeNull();
    expect(() => spawnHarness({ bin: "claude", args: [], env })).toThrow(/absolute path/);
  });

  it("refuses bad names and overrides of what it sets itself", () => {
    expect(() => buildHarnessEnv({ home: "" })).toThrow(/home/);
    expect(() => buildHarnessEnv({ home: "/h", extra: { "BAD-NAME": "x" } })).toThrow(
      /invalid name/,
    );
    expect(() => buildHarnessEnv({ home: "/h", extra: { GIT_ASKPASS: "/bin/true" } })).toThrow(
      /cannot be overridden/,
    );
    expect(() => buildHarnessEnv({ home: "/h", extra: { GIT_CONFIG_KEY_99: "x" } })).toThrow(
      /cannot be overridden/,
    );
    expect(() => buildHarnessEnv({ home: "/h", extra: { HOME: "/other" } })).toThrow(
      /cannot be overridden/,
    );
  });
});

describe("JSON lines", () => {
  it("keeps objects and ignores everything else", () => {
    expect(parseJsonLine('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLine('  {"a":1}  ')).toEqual({ a: 1 });
    for (const junk of ["", "not json", "42", "null", "[1,2]", '{"truncated":', '"text"'])
      expect(parseJsonLine(junk)).toBeUndefined();
  });

  it("reassembles messages split across chunks, multi-byte characters included", () => {
    const parser = createJsonLineParser();
    const bytes = new TextEncoder().encode('{"a":"é"}\njunk\n{"b":2}\n{"c":3}');
    const out = [
      ...parser.push(bytes.slice(0, 7)),
      ...parser.push(bytes.slice(7, 20)),
      ...parser.push(bytes.slice(20)),
    ];
    expect(out).toEqual([{ a: "é" }, { b: 2 }]);
    expect(parser.end()).toEqual([{ c: 3 }]);
  });
});

describe("spawnHarness", () => {
  it("gives the child exactly the env it was handed and the prompt on stdin", async () => {
    process.env.POLVO_TEST_SECRET = "never-inherited";
    const echo = join(WORK, "echo.json");
    let exit: Awaited<ReturnType<typeof spawnHarness>["exit"]>;
    try {
      const proc = spawnHarness({
        bin: FAKE_CLI_PATH,
        args: ["--flag", "v"],
        cwd: WORK,
        stdin: "the prompt",
        env: cliEnv({ FAKE_CLI_SCENARIO: "echo", FAKE_CLI_ECHO_FILE: echo }),
      });
      exit = await proc.exit;
    } finally {
      delete process.env.POLVO_TEST_SECRET;
    }
    expect(exit).toMatchObject({ code: 0, signal: null, spawnError: null });
    const seen = JSON.parse(readFileSync(echo, "utf8")) as {
      argv: string[];
      stdin: string;
      env: Record<string, string>;
      cwd: string;
    };
    expect(seen.argv).toEqual(["--flag", "v"]);
    expect(seen.stdin).toBe("the prompt");
    expect(seen.env.POLVO_TEST_SECRET).toBeUndefined();
    expect(seen.env.HOME).toBe(WORK);
    // Node adds nothing of its own beyond what the OS sets for any process.
    expect(
      Object.keys(seen.env).filter(
        (k) =>
          !(k in cliEnv({ FAKE_CLI_SCENARIO: "", FAKE_CLI_ECHO_FILE: "" })) &&
          k !== "__CF_USER_TEXT_ENCODING",
      ),
    ).toEqual([]);
  });

  it("reads every line, keeps the stderr tail and the exit code of a crash", async () => {
    const lines: string[] = [];
    const proc = spawnHarness({
      bin: FAKE_CLI_PATH,
      args: [],
      cwd: WORK,
      onLine: (l) => lines.push(l),
      env: cliEnv({
        FAKE_CLI_SCENARIO: "crash",
        FAKE_CLI_FIXTURE: fixture("sample-reply.jsonl"),
        FAKE_CLI_LINES: "2",
        FAKE_CLI_STDERR: "kaboom",
      }),
    });
    const exit = await proc.exit;
    expect(lines).toHaveLength(2);
    expect(exit.code).toBe(3);
    expect(exit.stderrTail).toContain("kaboom");
    expect(proc.wasCancelled()).toBe(false);
  });

  it("stdinMode open: stdin stays open and is handed back to the caller", async () => {
    const echo = join(WORK, "echo-open.json");
    const proc = spawnHarness({
      bin: FAKE_CLI_PATH,
      args: [],
      cwd: WORK,
      stdin: "ignored",
      stdinMode: "open",
      env: cliEnv({ FAKE_CLI_SCENARIO: "echo", FAKE_CLI_ECHO_FILE: echo }),
    });
    expect(proc.stdin).not.toBeNull();
    proc.stdin!.write("first ");
    await new Promise((r) => setTimeout(r, 50));
    proc.stdin!.end("second");
    expect(await proc.exit).toMatchObject({ code: 0 });
    expect((JSON.parse(readFileSync(echo, "utf8")) as { stdin: string }).stdin).toBe("first second");

    const closed = spawnHarness({ bin: FAKE_CLI_PATH, args: [], cwd: WORK, env: cliEnv({ FAKE_CLI_SCENARIO: "echo", FAKE_CLI_ECHO_FILE: echo }) });
    expect(closed.stdin).toBeNull();
    await closed.exit;
  });

  it("reports a missing binary without throwing", async () => {
    const exit = await spawnHarness({ bin: "/nonexistent/polvo-nope", args: [], env: cliEnv() })
      .exit;
    expect(exit).toMatchObject({ code: null, spawnError: "ENOENT" });
  });

  it("cancel kills the whole process tree, well under ten seconds (CHAT-14)", async () => {
    const pidfile = join(WORK, "hang.pids");
    rmSync(pidfile, { force: true }); // an earlier run's pids never count
    const proc = spawnHarness({
      bin: FAKE_CLI_PATH,
      args: [],
      cwd: WORK,
      env: cliEnv({
        FAKE_CLI_SCENARIO: "hang",
        FAKE_CLI_FIXTURE: fixture("sample-reply.jsonl"),
        FAKE_CLI_PIDFILE: pidfile,
      }),
    });
    const [parent, child] = await waitFile(pidfile);
    const started = Date.now();
    await proc.cancel(2000);
    // SIGTERM was enough (the exit signal below): no wait for the 2 s grace. The bound is the
    // title's, loose enough for a loaded machine.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await waitDead(parent!)).toBe(true);
    expect(await waitDead(child!)).toBe(true);
    expect((await proc.exit).signal).toBe("SIGTERM");
    expect(proc.wasCancelled()).toBe(true);
    await proc.cancel(); // idempotent, also after the end
  });

  it("escalates to SIGKILL after the grace period when the tree ignores SIGTERM", async () => {
    const pidfile = join(WORK, "stubborn.pids");
    rmSync(pidfile, { force: true }); // an earlier run's pids never count
    const proc = spawnHarness({
      bin: FAKE_CLI_PATH,
      args: [],
      cwd: WORK,
      env: cliEnv({
        FAKE_CLI_SCENARIO: "stubborn",
        FAKE_CLI_FIXTURE: fixture("sample-reply.jsonl"),
        FAKE_CLI_PIDFILE: pidfile,
      }),
    });
    const [parent, child] = await waitFile(pidfile);
    await new Promise((r) => setTimeout(r, 100)); // let both install their SIGTERM handlers
    await proc.cancel(200);
    expect(await waitDead(parent!)).toBe(true);
    expect(await waitDead(child!)).toBe(true);
    expect((await proc.exit).signal).toBe("SIGKILL");
  });

  it("probes a child's capabilities through the launcher, with the same drop", async () => {
    const spawned: { bin: string; args: string[] }[] = [];
    const spawnFn: SpawnFn = (bin, args) => {
      spawned.push({ bin, args });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: undefined,
      });
      queueMicrotask(() => {
        child.stdout.end("Name:\tcat\nCapInh:\t0000000000000000\nCapEff:\t00000000000001e1\n");
        setTimeout(() => child.emit("close", 0, null), 5);
      });
      return child as never;
    };
    const launcher = createLocalLauncher({ spawnFn, bins: { setpriv: "/opt/fake-setpriv" } });
    const caps = await probeChildCaps({ uid: 2001, gid: 2002 }, { launcher });
    expect(caps).toEqual({ CapInh: "0000000000000000", CapEff: "00000000000001e1" });
    expect(spawned[0]).toEqual(dropPrivileges("/bin/cat", ["/proc/self/status"], { uid: 2001, gid: 2002 }, "/opt/fake-setpriv"));
  });
});

describe("execCapture", () => {
  it("captures a clean run, a failure, a missing binary and a timeout without rejecting", async () => {
    const node = process.execPath;
    expect(
      await execCapture(node, ["-e", "console.log('v1.2.3')"], { env: cliEnv() }),
    ).toMatchObject({ ok: true, stdout: "v1.2.3", error: null });
    expect(
      await execCapture(node, ["-e", "console.error('bad');process.exit(2)"], { env: cliEnv() }),
    ).toMatchObject({ ok: false, code: 2, error: "exit 2" });
    expect(await execCapture("/nonexistent/polvo-nope", [], { env: cliEnv() })).toMatchObject({
      ok: false,
      error: "ENOENT",
    });
    expect(
      await execCapture(node, ["-e", "setInterval(()=>{},1000)"], {
        env: cliEnv(),
        timeoutMs: 150,
      }),
    ).toMatchObject({ ok: false, error: "timeout" });
  });

  it("runs as runAs through the launcher's setpriv, like a harness child", async () => {
    const spawned: { bin: string; args: string[] }[] = [];
    const spawnFn: SpawnFn = (bin, args) => {
      spawned.push({ bin, args });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
        pid: undefined,
      });
      queueMicrotask(() => {
        child.stdout.end();
        child.emit("close", 0, null);
      });
      return child as never;
    };
    const out = await execCapture("/usr/bin/stat", ["--", "/x"], {
      env: {},
      runAs: { uid: 2001, gid: 2002 },
      launcher: createLocalLauncher({ spawnFn }),
    });
    expect(out.ok).toBe(true);
    expect(spawned[0]).toEqual(
      dropPrivileges("/usr/bin/stat", ["--", "/x"], { uid: 2001, gid: 2002 }),
    );
  });
});

describe("createRunWatchdog", () => {
  // Its timers on a fake clock: what fires depends on the time the test moves, not on how fast a
  // loaded machine runs the loop.
  beforeEach(
    () =>
      void vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      }),
  );
  afterEach(() => void vi.useRealTimers());
  const wait = (ms: number) => vi.advanceTimersByTime(ms);

  it("fires idle once when no event arrives, and not while events keep coming", () => {
    const fired: string[] = [];
    const w = createRunWatchdog({ timeoutMs: 10_000, idleTimeoutMs: 60 }, (r) => fired.push(r));
    for (let i = 0; i < 5; i += 1) {
      wait(25);
      w.touch();
    }
    expect(fired).toEqual([]);
    wait(59);
    expect(fired).toEqual([]);
    wait(1);
    expect(fired).toEqual(["idle"]);
    expect(w.expired).toBe("idle");
    w.touch();
    wait(100);
    expect(fired).toEqual(["idle"]);
  });

  it("fires timeout at the wall clock however busy the run is", () => {
    const fired: string[] = [];
    const w = createRunWatchdog({ timeoutMs: 80, idleTimeoutMs: 1000 }, (r) => fired.push(r));
    const t = setInterval(() => w.touch(), 10);
    wait(79);
    expect(fired).toEqual([]);
    wait(81);
    clearInterval(t);
    expect(fired).toEqual(["timeout"]);
  });

  it("does not count idle time while a tool call is held, and never fires after stop", () => {
    const fired: string[] = [];
    const w = createRunWatchdog({ timeoutMs: 10_000, idleTimeoutMs: 50 }, (r) => fired.push(r));
    w.pause();
    w.pause();
    wait(120);
    w.resume();
    wait(80);
    expect(fired).toEqual([]); // still one hold open
    w.resume();
    wait(30);
    w.stop();
    wait(100);
    expect(fired).toEqual([]);
    expect(w.expired).toBeNull();
  });

  const tool = (callId: string, phase: "start" | "update" | "end") =>
    ({ kind: "tool", callId, name: "Bash", phase, origin: "harness", summary: "x" }) as const;

  it("keeps a call in flight through its updates: only its end lets the idle timer run", () => {
    const fired: string[] = [];
    const w = createRunWatchdog({ timeoutMs: 10_000, idleTimeoutMs: 50 }, (r) => fired.push(r));
    w.touch(tool("a", "start"));
    w.touch(tool("a", "update")); // the command arrives after the start
    wait(500);
    expect(fired).toEqual([]); // a long command says nothing while it runs
    w.touch(tool("x", "update")); // an update of a call it never saw opens nothing
    w.touch(tool("a", "end"));
    wait(50);
    expect(fired).toEqual(["idle"]);
  });

  it("does not count idle time while tool calls are in flight, and restarts after the last ends", () => {
    const fired: string[] = [];
    const w = createRunWatchdog({ timeoutMs: 10_000, idleTimeoutMs: 50 }, (r) => fired.push(r));
    w.touch(tool("a", "start"));
    w.touch(tool("b", "start")); // parallel calls
    wait(500);
    w.touch({ kind: "turn", n: 2 }); // another event while they run arms nothing
    wait(500);
    w.touch(tool("a", "end"));
    wait(500);
    expect(fired).toEqual([]); // b still runs
    w.touch(tool("b", "end"));
    wait(49);
    expect(fired).toEqual([]);
    wait(1);
    expect(fired).toEqual(["idle"]);
  });

  it("bounds a tool call whose end never comes by the wall clock only", () => {
    const fired: string[] = [];
    const w = createRunWatchdog({ timeoutMs: 1000, idleTimeoutMs: 50 }, (r) => fired.push(r));
    w.touch(tool("a", "start"));
    w.touch(tool("x", "end")); // an end of a call it never saw changes nothing
    wait(999);
    expect(fired).toEqual([]);
    wait(1);
    expect(fired).toEqual(["timeout"]);
  });

  it("closes every call in flight on a result, and keeps the hold count apart", () => {
    const fired: string[] = [];
    const w = createRunWatchdog({ timeoutMs: 10_000, idleTimeoutMs: 50 }, (r) => fired.push(r));
    w.touch(tool("a", "start"));
    w.pause();
    w.touch(tool("a", "end"));
    wait(200);
    expect(fired).toEqual([]); // still held
    w.resume();
    w.touch(tool("b", "start"));
    w.touch({ kind: "result", ok: true, text: "", stopReason: "end_turn" });
    wait(50);
    expect(fired).toEqual(["idle"]);
  });
});

describe("a process adapter built on runHarnessProcess", () => {
  const harness = createSampleHarness({ bin: FAKE_CLI_PATH });
  const scenarioEnv: Record<HarnessScenario, Record<string, string>> = {
    reply: { FAKE_CLI_FIXTURE: fixture("sample-reply.jsonl") },
    resume: { FAKE_CLI_FIXTURE: fixture("sample-reply.jsonl") },
    tool: { FAKE_CLI_FIXTURE: fixture("sample-tool.jsonl") },
    error: { FAKE_CLI_FIXTURE: fixture("sample-error.jsonl") },
    crash: {
      FAKE_CLI_FIXTURE: fixture("sample-reply.jsonl"),
      FAKE_CLI_SCENARIO: "crash",
      FAKE_CLI_LINES: "2",
    },
    hang: {
      FAKE_CLI_FIXTURE: fixture("sample-reply.jsonl"),
      FAKE_CLI_SCENARIO: "hang",
      FAKE_CLI_LINES: "2",
    },
  };
  const request = (scenario: HarnessScenario, over: Partial<RunRequest> = {}) => {
    const req = tempRunRequest({
      mcp: {
        name: "polvo",
        url: "http://127.0.0.1:1/mcp",
        token: "f".repeat(64),
        tools: ["sample_echo"],
      },
      ...over,
    });
    made.push(req);
    req.env = {
      ...req.env,
      ...scenarioEnv[scenario],
      // The fixture's conversation id becomes whichever id the adapter put on argv.
      FAKE_CLI_REPLACE: JSON.stringify({ "FIXTURE-CONVERSATION": "@flag:--resume|--session-id" }),
    };
    if (scenario === "resume") req.conversationId = "conv-earlier";
    return req;
  };

  registerConformance(
    harnessConformance(() => harness, {
      request,
      probe: { env: cliEnv() },
      secrets: ["f".repeat(64)],
    }),
    it,
  );

  it("maps a recorded stream to normalised events", async () => {
    const req = request("reply", { priorCostMicrousd: 2_500 });
    const { events, exit } = await collectRun(await harness.start(req));
    expect(exit.code).toBe(0);
    expect(events).toEqual([
      { kind: "conversation", id: `conv-${req.runId}` },
      { kind: "text", messageId: "m1", text: "Hel", delta: true },
      { kind: "text", messageId: "m1", text: "lo.", delta: true },
      { kind: "text", messageId: "m1", text: "Hello.", delta: false },
      { kind: "turn", n: 1 },
      { kind: "usage", inputTokens: 1200, outputTokens: 40, mode: "delta" },
      { kind: "context", usedTokens: 1240, limitTokens: 200000 },
      { kind: "cost", microusd: 10_000, mode: "total", estimated: false }, // 12 500 total minus 2 500 prior
      { kind: "result", ok: true, text: "Hello.", stopReason: "end_turn" },
    ]);
  });

  it("exposes the process group leader and its binary on the handle", async () => {
    const req = request("hang");
    const handle = await harness.start(req);
    expect(handle.pid).toEqual(expect.any(Number));
    expect(handle.command).toBe(FAKE_CLI_PATH);
    // The handle's pid leads its own group: signalling the group reaches the process.
    expect(() => process.kill(-handle.pid!, 0)).not.toThrow();
    await handle.cancel(500);
    expect(alive(handle.pid!)).toBe(false);
    // A run that never started a process has no pid.
    expect(failedHandle("nope").pid).toBeUndefined();
  });

  it("survives junk on stdout", async () => {
    const req = request("reply");
    req.env.FAKE_CLI_SCENARIO = "junk";
    const { events } = await collectRun(await harness.start(req));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(events.filter((e) => e.kind === "error")).toEqual([]);
  });

  it("writes the MCP token to a private file, not to argv, and removes it when the run ends", async () => {
    const req = request("reply");
    const echo = join(req.home, "echo.json");
    req.env.FAKE_CLI_ECHO_FILE = echo;
    await collectRun(await harness.start(req));
    const seen = JSON.parse(readFileSync(echo, "utf8")) as { argv: string[]; stdin: string };
    expect(seen.stdin).toBe(req.prompt);
    expect(seen.argv.join(" ")).not.toContain(req.mcp!.token);
    expect(seen.argv).toContain(join(req.runDir, "mcp.json"));
    expect(listFiles(req.runDir)).toEqual([]);
  });

  it("reports a binary that cannot start as a fatal error event", async () => {
    const broken = createSampleHarness({ bin: "/nonexistent/polvo-nope" });
    const { events, exit } = await collectRun(await broken.start(request("reply")));
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "could not start sample: ENOENT",
      fatal: true,
    });
    expect(exit.code).toBeNull();
  });

  it("turns a throwing mapper into a non-fatal error and still ends properly", async () => {
    const { runHarnessProcess } = await import("../src/harness/index.js");
    const req = request("reply");
    const prepared = await harness.prepare(req);
    const handle = runHarnessProcess({
      req,
      prepared,
      name: "sample",
      map: () => {
        throw new Error("unexpected shape");
      },
    });
    const { events } = await collectRun(handle);
    expect(events.filter((e) => e.kind === "error" && !e.fatal).length).toBeGreaterThan(0);
    expect(events.at(-1)).toMatchObject({ kind: "error", fatal: true }); // no result was ever mapped
    expect(listFiles(req.runDir)).toEqual([]);
  });

  it("hands stdout lines that are not JSON objects to rawLine, and maps the rest", async () => {
    const { runHarnessProcess } = await import("../src/harness/index.js");
    const req = request("reply");
    req.env.FAKE_CLI_SCENARIO = "junk";
    const prepared = await harness.prepare(req);
    const raw: string[] = [];
    let mapped = 0;
    const handle = runHarnessProcess({
      req,
      prepared,
      name: "sample",
      map: () => {
        mapped++;
        return [];
      },
      rawLine: (line) => raw.push(line),
    });
    await collectRun(handle);
    expect(raw).toContain("not json at all");
    expect(mapped).toBeGreaterThan(0);
  });

  it("failedHandle is one fatal error and a finished exit", async () => {
    const { events, exit } = await collectRun(failedHandle("nope"));
    expect(events).toEqual([{ kind: "error", message: "nope", fatal: true }]);
    expect(exit).toEqual({ code: null, signal: null, stderrTail: "" });
  });

  it("failedHandle with retry false marks a refusal, and the event schema accepts it", async () => {
    const { events } = await collectRun(failedHandle("refused", undefined, { retry: false }));
    expect(events).toEqual([{ kind: "error", message: "refused", fatal: true, retry: false }]);
    expect(harnessEventSchema.safeParse(events[0]).success).toBe(true);
    expect(
      harnessEventSchema.safeParse({ kind: "error", message: "x", fatal: true, retry: true })
        .success,
    ).toBe(false);
  });
});

describe("summaryRequest", () => {
  it("asks for a hand-over note on the same conversation, read-only and without tools", () => {
    const req = tempRunRequest({
      conversationId: "conv-1",
      mcp: { name: "polvo", url: "u", token: "t", tools: ["a"] },
      network: true,
    });
    made.push(req);
    const s = summaryRequest(req);
    expect(s).toMatchObject({
      purpose: "summary",
      conversationId: "conv-1",
      permission: "read",
      mcp: null,
      network: false,
      skills: [],
      attachments: [],
    });
    expect(s.prompt).toMatch(/hand-over note/);
    expect(s.limits.maxTurns).toBeLessThanOrEqual(4);
    expect(s.limits.timeoutMs).toBeLessThanOrEqual(5 * 60_000);
    expect(s.env).toBe(req.env);
  });
});

describe("compactRequest", () => {
  it("asks the harness to compact: a bare /compact, read-only, unframed, no tools", () => {
    const req = tempRunRequest({
      conversationId: "conv-1",
      context: "the time is now",
      autonomy: true,
      mcp: { name: "polvo", url: "u", token: "t", tools: ["a"] },
      network: true,
      limits: { ...tempRunRequest().limits, timeoutMs: 3_600_000, idleTimeoutMs: 900_000, maxTurns: 50 },
    });
    made.push(req);
    const c = compactRequest(req);
    expect(c).toMatchObject({
      purpose: "compact",
      prompt: "/compact",
      conversationId: "conv-1",
      autonomy: false,
      permission: "read",
      mcp: null,
      network: false,
      skills: [],
      attachments: [],
    });
    expect(c.context).toBeUndefined();
    expect(c.limits).toMatchObject({ timeoutMs: 5 * 60_000, idleTimeoutMs: 2 * 60_000, maxTurns: 4 });
  });

  it("is an auxiliary purpose, like a summary; a turn is not", () => {
    expect(isAuxiliaryPurpose("compact")).toBe(true);
    expect(isAuxiliaryPurpose("summary")).toBe(true);
    expect(isAuxiliaryPurpose("turn")).toBe(false);
    expect(isAuxiliaryPurpose(undefined)).toBe(false);
  });
});

describe("buildSummaryPrompt", () => {
  const SECTIONS = [
    "## Goal & requirements",
    "## Decisions & dead ends",
    "## Files",
    "## Commands, tests & checks",
    "## Current state",
    "## Progress",
    "## Standing instructions",
  ];

  it("has the seven sections in order, 520\u2013680 words by default, and the closing line", () => {
    const p = buildSummaryPrompt();
    const at = SECTIONS.map((h) => p.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(p).toContain("520\u2013680 words");
    expect(p.endsWith("Reply with the note only. Do not call tools. Do not change files.")).toBe(true);
    expect(p).not.toMatch(/earlier summary/);
    expect(SUMMARY_PROMPT).toBe(p);
  });

  it("scales the words and merges into an earlier summary when there is one", () => {
    const p = buildSummaryPrompt({ targetWordsLow: 2_080, targetWordsHigh: 2_720, hasEarlierSummary: true });
    expect(p).toContain("2080\u20132720 words");
    expect(p).toMatch(/earlier summary. Merge the new work into it/);
    expect(p.endsWith("Do not change files.")).toBe(true);
  });
});

describe("compaction schemas", () => {
  it("accepts postTokens and postTokensEstimated on a compacted event, and nothing else extra", () => {
    const ok = { kind: "compacted", trigger: "manual", preTokens: 9112, postTokens: 620, postTokensEstimated: true };
    expect(harnessEventSchema.safeParse(ok).success).toBe(true);
    expect(harnessEventSchema.safeParse({ ...ok, postTokens: -1 }).success).toBe(false);
    expect(harnessEventSchema.safeParse({ ...ok, postTokensEstimated: "yes" }).success).toBe(false);
    expect(harnessEventSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it("accepts manualCompact and compactionDropDetect on capabilities", () => {
    const caps = {
      resume: true, tools: true, cost: "exact", usage: true, textDeltas: true, images: true,
      hardBudget: false, toolCallHoldMs: 1000, contextUsage: true, compaction: "self",
    };
    expect(harnessCapabilitiesSchema.safeParse(caps).success).toBe(true);
    expect(
      harnessCapabilitiesSchema.safeParse({ ...caps, manualCompact: true, compactionDropDetect: true }).success,
    ).toBe(true);
    expect(harnessCapabilitiesSchema.safeParse({ ...caps, manualCompact: 1 }).success).toBe(false);
  });
});
