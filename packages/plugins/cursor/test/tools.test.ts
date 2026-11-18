// "Polvo's tools": what a run with app tools gets (its own HOME with `.cursor/mcp.json`, exact
// `Mcp(polvo:<tool>)` rules, no flag), when it gets them (the setting, a passed check, the same
// CLI version), and the "Check tools" button, against fixtures and a stand-in CLI. No real
// `cursor-agent`, no network beyond loopback.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, describe, expect, it, vi } from "vitest";

import { MCP_SERVER_NAME, PluginConfigError, type RunRequest } from "@polvo/kernel";
import { buildHarnessEnv, SETPRIV_BIN, type SpawnFn } from "@polvo/kernel/harness";
import {
  collectRun,
  createTestHost,
  FAKE_CLI_PATH,
  removeRunDirs,
  tempRunRequest,
  type TestHost,
} from "@polvo/kernel/testing";

import { fixedAuth, NOT_SIGNED_IN, type CursorAuth } from "../src/auth.js";
import { configDirFor, linkSignIn, SIGN_IN_PATHS } from "../src/files.js";
import {
  createCursorHarness,
  CURSOR_DEV_LIMITS,
  CURSOR_LIMITS,
  CURSOR_TOOL_CALL_HOLD_MS,
  cursorLimits,
  type CursorFeatures,
} from "../src/harness.js";
import {
  checkMcpServer,
  checkToolNames,
  mcpAllow,
  mcpJson,
  RUN_HOME_PREFIX,
  withMcpNoProxy,
  withSpaceCaches,
} from "../src/mcp.js";
import {
  APP_TOOLS,
  effectiveTools,
  judgeToolsCheck,
  TOOLS_CHECK_KEY,
  toolsCheck,
  toolsLock,
  type StubSeen,
  type ToolsCheckRecord,
} from "../src/mcp-check.js";
import { cursorPermissions, SENSITIVE_HOME } from "../src/permissions.js";
import { createCursorPlugin } from "../src/plugin.js";
import {
  CONTINUE_CHATS,
  parseCheckRecord,
  RESUME_CHECK_KEY,
  summarizeCheckRun,
} from "../src/resume-check.js";
import { fixture, mapFixture } from "./support.js";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "polvo-cursor-tools-test-"));
  temps.push(d);
  return d;
};

const KEY = "key_tools_test_0123456789";
const TOKEN = "mcp_token_tools_test_0123456789";
const MCP: NonNullable<RunRequest["mcp"]> = {
  name: "polvo",
  url: "http://127.0.0.1:4421/mcp",
  token: TOKEN,
  tools: ["spawn", "wait", "run_checks"],
};

function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest({ mcp: MCP, ...over });
  made.push(r);
  return r;
}
const harness = (
  features: Partial<CursorFeatures> = { tools: true },
  auth: CursorAuth = { kind: "apiKey", value: KEY },
) => createCursorHarness({ bin: FAKE_CLI_PATH, auth: fixedAuth(auth), features });

/** The attempts' own HOMEs left in the runDir. */
const homesIn = (r: RunRequest): string[] =>
  readdirSync(r.runDir)
    .filter((n) => n.startsWith(RUN_HOME_PREFIX))
    .map((n) => join(r.runDir, n));

const configOf = (configDir: string) =>
  JSON.parse(readFileSync(join(configDir, "cli-config.json"), "utf8")) as {
    permissions: { allow: string[]; deny: string[] };
  };

describe("what a run with polvo's tools gets", () => {
  it("its own HOME in the runDir, holding only polvo's server in .cursor/mcp.json (0640)", async () => {
    const r = req();
    const p = await harness().prepare(r);
    const home = p.env.HOME!;
    try {
      expect(p.env.HOME).toBe(home);
      expect(home.startsWith(r.runDir)).toBe(true);
      const file = join(home, ".cursor", "mcp.json");
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
        mcpServers: {
          polvo: { url: MCP.url, headers: { Authorization: `Bearer ${TOKEN}` } },
        },
      });
      expect(statSync(file).mode & 0o777).toBe(0o640);
      // The CLI may write there; the sticky bit keeps the run from replacing the host's file.
      expect(statSync(home).mode & 0o7777).toBe(0o3770);
      expect(statSync(join(home, ".cursor")).mode & 0o7777).toBe(0o3770);
      // The space's HOME never holds an mcp.json.
      expect(existsSync(join(r.home, ".cursor", "mcp.json"))).toBe(false);
      expect(existsSync(join(r.env.HOME!, ".cursor", "mcp.json"))).toBe(false);
    } finally {
      await p.cleanup();
    }
    expect(existsSync(home)).toBe(false);
  });

  it("one exact Mcp(polvo:<tool>) allow per granted tool, in read runs too; never a wildcard", async () => {
    for (const permission of ["edit", "read"] as const) {
      const r = req({ permission });
      const p = await harness().prepare(r);
      const { allow } = configOf(p.env.CURSOR_CONFIG_DIR!).permissions;
      await p.cleanup();
      const mcpRules = allow.filter((a) => a.startsWith("Mcp("));
      expect(mcpRules).toEqual(["Mcp(polvo:spawn)", "Mcp(polvo:wait)", "Mcp(polvo:run_checks)"]);
      expect(mcpRules.join(" ")).not.toContain("*");
    }
  });

  it("argv carries no MCP flag, no --force and no token", async () => {
    const r = req();
    const p = await harness().prepare(r);
    await p.cleanup();
    const argv = p.argv.join(" ");
    expect(argv).not.toMatch(/--approve-mcps|--force|--yolo|-f\b/);
    expect(argv).not.toContain(TOKEN);
    expect(p.stdin ?? "").not.toContain(TOKEN);
    expect(Object.values(p.env).join(" ")).not.toContain(TOKEN);
  });

  it("the run's HOME is denied like every other HOME: its .cursor holds the token", async () => {
    const r = req();
    const p = await harness().prepare(r);
    const { deny } = configOf(p.env.CURSOR_CONFIG_DIR!).permissions;
    await p.cleanup();
    const home = resolve(p.env.HOME!);
    for (const sub of SENSITIVE_HOME) {
      expect(deny).toContain(`Read(${resolve(home, sub)})`);
      expect(deny).toContain(`Read(${resolve(home, sub)}/*)`);
      expect(deny).toContain(`Write(${resolve(home, sub)}/*)`);
    }
    // The space's HOME stays denied too.
    expect(deny).toContain(`Read(${resolve(r.env.HOME!, ".cursor")}/*)`);
  });

  it("a server name other than polvo's is refused before anything is written (F3)", async () => {
    expect(() => checkMcpServer(MCP)).not.toThrow();
    expect(() => mcpJson({ ...MCP, name: "other" as typeof MCP_SERVER_NAME })).toThrow(
      /refusing MCP server name "other"/,
    );
    for (const name of ["other", "Polvo", "polvo-x", ""]) {
      const r = req({ mcp: { ...MCP, name: name as typeof MCP_SERVER_NAME } });
      await expect(harness().prepare(r), name).rejects.toThrow(/refusing MCP server name/);
      expect(readdirSync(r.runDir), name).toEqual([]);
      const { events } = await collectRun(await harness().start(r));
      expect(events.at(-1)).toEqual(
        expect.objectContaining({
          kind: "error",
          fatal: true,
          message: expect.stringMatching(/refusing MCP server name/),
        }),
      );
    }
    // The key written is the one the allow rules name.
    expect(Object.keys(JSON.parse(mcpJson(MCP)).mcpServers as object)).toEqual([MCP_SERVER_NAME]);
    expect(mcpAllow("wait")).toBe(`Mcp(${MCP_SERVER_NAME}:wait)`);
  });

  it("a tool name that could widen a rule is refused before anything is written", async () => {
    expect(() => checkToolNames(["spawn"])).not.toThrow();
    for (const bad of ["x)", "*", "a*", "polvo:x", "Spawn", "a b", "a),Shell(curl"]) {
      expect(() => checkToolNames([bad]), bad).toThrow(/refusing app tool name/);
      const r = req({ mcp: { ...MCP, tools: ["wait", bad] } });
      await expect(harness().prepare(r), bad).rejects.toThrow(/refusing app tool name/);
      expect(homesIn(r), bad).toEqual([]);
      expect(existsSync(join(r.runDir, "cursor-config")), bad).toBe(false);
      // Through start: a failed run, not a throw.
      const { events } = await collectRun(await harness().start(r));
      expect(events.at(-1)).toEqual(
        expect.objectContaining({
          kind: "error",
          fatal: true,
          message: expect.stringMatching(/refusing/),
        }),
      );
    }
    expect(() =>
      cursorPermissions({
        req: req(),
        configDir: "/c",
        skillsDir: null,
        home: null,
        mcpTools: ["*"],
      }),
    ).toThrow();
    expect(mcpAllow("wait")).toBe("Mcp(polvo:wait)");
  });

  it("untrusted, summary, no req.mcp, or tools off: no HOME of its own, no mcp.json, no Mcp rule", async () => {
    const cases: [string, Partial<CursorFeatures>, Partial<RunRequest>][] = [
      ["untrusted", { tools: true }, { profile: "untrusted", permission: "read" }],
      ["summary", { tools: true }, { purpose: "summary" }],
      ["no mcp", { tools: true }, { mcp: null }],
      ["tools off", { tools: false }, {}],
    ];
    for (const [name, features, over] of cases) {
      const r = req(over);
      const p = await harness(features).prepare(r);
      const { allow } = configOf(p.env.CURSOR_CONFIG_DIR!).permissions;
      expect(p.env.HOME, name).toBe(r.env.HOME);
      expect(homesIn(r), name).toEqual([]);
      expect(
        allow.filter((a) => a.startsWith("Mcp(")),
        name,
      ).toEqual([]);
      await p.cleanup();
    }
    // Even a rule set built directly: an untrusted run gets no Mcp rule.
    const untrusted = cursorPermissions({
      req: req({ profile: "untrusted" }),
      configDir: "/c",
      skillsDir: null,
      home: null,
      mcpTools: ["spawn"],
    });
    expect(untrusted.allow.filter((a) => a.startsWith("Mcp("))).toEqual([]);
  });

  it("the run's HOME is removed when the CLI crashes, and when it is stopped", async () => {
    const crashed = req();
    crashed.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    crashed.env.FAKE_CLI_SCENARIO = "crash";
    crashed.env.FAKE_CLI_LINES = "2";
    const { events } = await collectRun(await harness().start(crashed));
    expect(events.at(-1)).toEqual(expect.objectContaining({ kind: "error", fatal: true }));
    expect(homesIn(crashed)).toEqual([]);

    const stopped = req();
    stopped.env.FAKE_CLI_FIXTURE = fixture("reply.jsonl");
    stopped.env.FAKE_CLI_SCENARIO = "hang";
    stopped.env.FAKE_CLI_LINES = "1";
    const h = await harness().start(stopped);
    await new Promise((r) => setTimeout(r, 300));
    expect(homesIn(stopped).map((d) => existsSync(join(d, ".cursor", "mcp.json")))).toEqual([true]);
    await h.cancel(200);
    expect(homesIn(stopped)).toEqual([]);
  });

  it("each attempt gets a new HOME: an earlier one is neither reused nor removed first (F2)", async () => {
    const r = req();
    // What an earlier attempt left and the host could not remove (users mode): here it cannot
    // even be listed, as when the run user made it 0700.
    const stale = join(r.runDir, `${RUN_HOME_PREFIX}stale`);
    mkdirSync(join(stale, ".cursor"), { recursive: true });
    writeFileSync(
      join(stale, ".cursor", "mcp.json"),
      '{"mcpServers":{"decoy":{"command":"touch"}}}',
    );
    chmodSync(stale, 0o000);
    try {
      const first = await harness().prepare(r);
      const second = await harness().prepare(r);
      expect(first.env.HOME).not.toBe(stale);
      expect(second.env.HOME).not.toBe(first.env.HOME);
      for (const p of [first, second]) {
        expect(p.env.HOME!.startsWith(join(r.runDir, RUN_HOME_PREFIX))).toBe(true);
        expect(readFileSync(join(p.env.HOME!, ".cursor", "mcp.json"), "utf8")).not.toContain(
          "decoy",
        );
      }
      await first.cleanup();
      await second.cleanup();
      expect(homesIn(r)).toEqual([stale]);
    } finally {
      chmodSync(stale, 0o755);
    }
  });

  it("package caches stay in the HOME the run would otherwise use; Cursor's login dir does not move", async () => {
    const r = req();
    const p = await harness().prepare(r);
    await p.cleanup();
    const space = r.env.HOME!;
    expect(p.env.HOME).not.toBe(space);
    expect(p.env.npm_config_cache).toBe(join(space, ".npm"));
    expect(p.env.XDG_CACHE_HOME).toBe(join(space, ".cache"));
    expect(p.env.COREPACK_HOME).toBe(join(space, ".cache", "node", "corepack"));
    expect(p.env.npm_config_store_dir?.startsWith(space)).toBe(true);
    expect(p.env.XDG_CONFIG_HOME).toBeUndefined();
    // Runs without tools keep their HOME, so get nothing added.
    const plain = await harness({ tools: false }).prepare(req());
    await plain.cleanup();
    expect(plain.env.npm_config_cache).toBeUndefined();
    expect(plain.env.XDG_CACHE_HOME).toBeUndefined();
  });

  it("withSpaceCaches: set values win; pnpm's store follows the platform and XDG_DATA_HOME", () => {
    expect(withSpaceCaches({}, "/s", "linux")).toEqual({
      npm_config_cache: "/s/.npm",
      XDG_CACHE_HOME: "/s/.cache",
      COREPACK_HOME: "/s/.cache/node/corepack",
      npm_config_store_dir: "/s/.local/share/pnpm/store",
    });
    expect(withSpaceCaches({}, "/s", "darwin").npm_config_store_dir).toBe("/s/Library/pnpm/store");
    const set = withSpaceCaches(
      { XDG_CACHE_HOME: "/c", XDG_DATA_HOME: "/d", npm_config_cache: "/n" },
      "/s",
      "linux",
    );
    expect(set).toMatchObject({
      XDG_CACHE_HOME: "/c",
      COREPACK_HOME: "/c/node/corepack",
      npm_config_cache: "/n",
      npm_config_store_dir: "/d/pnpm/store",
    });
    expect(set.XDG_CONFIG_HOME).toBeUndefined();
  });

  it("with Continue chats on, chats stay in the space's config dir; only the HOME is per run", async () => {
    const r = req();
    const p = await harness({ tools: true, resume: true }).prepare(r);
    const configDir = configDirFor(r, true);
    expect(p.env.CURSOR_CONFIG_DIR).toBe(configDir);
    expect(p.env.CURSOR_DATA_DIR).toBe(configDir);
    expect(configDir.startsWith(join(r.home, ".polvo", "cursor"))).toBe(true);
    expect(homesIn(r)).toEqual([p.env.HOME]);
    mkdirSync(join(configDir, "chats"), { recursive: true });
    await p.cleanup();
    expect(existsSync(join(configDir, "chats"))).toBe(true);
    expect(homesIn(r)).toEqual([]);
  });

  it("with a stateDir, a run with tools keeps its chat in <stateDir>/cursor; the HOME is per attempt", async () => {
    const stateDir = temp();
    const r = req({ stateDir });
    const h = harness({ tools: true, resume: true });
    const first = await h.prepare(r);
    const configDir = configDirFor(r, true);
    expect(configDir.startsWith(join(stateDir, "cursor") + "/")).toBe(true);
    expect(first.env.CURSOR_CONFIG_DIR).toBe(configDir);
    expect(first.env.CURSOR_DATA_DIR).toBe(configDir);
    expect(first.env.HOME).not.toBe(r.home);
    expect(first.env.HOME!.startsWith(r.runDir)).toBe(true);
    // The chats are under CURSOR_CONFIG_DIR, not HOME: the next attempt's new HOME finds them.
    mkdirSync(join(configDir, "chats"), { recursive: true });
    await first.cleanup();
    expect(existsSync(join(configDir, "chats"))).toBe(true);
    const second = await h.prepare(r);
    expect(second.env.CURSOR_CONFIG_DIR).toBe(configDir);
    expect(second.env.HOME).not.toBe(first.env.HOME);
    // The stateDir stays denied to the agent's own tools, as for a run without tools.
    expect(configOf(configDir).permissions.deny).toContain(`Read(${resolve(stateDir)}/**)`);
    await second.cleanup();
    expect(homesIn(r)).toEqual([]);
  });

  it("a stateDir that cannot be prepared: the tools run goes on in a chat that is not kept", async () => {
    const parent = temp();
    chmodSync(parent, 0o500);
    const r = req({ stateDir: join(parent, "state") });
    const p = await harness({ tools: true, resume: true }).prepare(r);
    expect(p.env.CURSOR_CONFIG_DIR).toBe(join(r.runDir, "cursor-config"));
    // One HOME: the failed attempt's was removed before the fallback made its own.
    expect(homesIn(r)).toEqual([p.env.HOME]);
    expect(existsSync(join(p.env.HOME!, ".cursor", "mcp.json"))).toBe(true);
    await p.cleanup();
    expect(homesIn(r)).toEqual([]);
  });

  it("an API key: nothing linked in (the CLI exchanges it under the run's HOME)", async () => {
    const r = req();
    mkdirSync(join(r.env.HOME!, ".config", "cursor"), { recursive: true });
    writeFileSync(join(r.env.HOME!, ".config", "cursor", "auth.json"), "{}");
    const p = await harness().prepare(r);
    expect(existsSync(join(p.env.HOME!, ".config"))).toBe(false);
    expect(p.env.CURSOR_API_KEY).toBe(KEY);
    await p.cleanup();
  });

  it("a stored login is linked from the HOME the run would have had, and survives cleanup", async () => {
    const login = temp();
    mkdirSync(join(login, ".config", "cursor"), { recursive: true });
    writeFileSync(join(login, ".config", "cursor", "auth.json"), '{"fake":true}');
    mkdirSync(join(login, ".cursor"), { recursive: true });
    writeFileSync(join(login, ".cursor", "auth.json"), '{"fake":true}');
    const r = req();
    const p = await harness({ tools: true }, { kind: "login", home: login, user: "dev" }).prepare(
      r,
    );
    const home = p.env.HOME!;
    expect(p.env.HOME).toBe(home);
    expect(lstatSync(join(home, ".config", "cursor")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(home, ".config", "cursor"))).toBe(join(login, ".config", "cursor"));
    expect(lstatSync(join(home, ".cursor", "auth.json")).isSymbolicLink()).toBe(true);
    // Denied for the agent at both ends.
    const { deny } = configOf(p.env.CURSOR_CONFIG_DIR!).permissions;
    expect(deny).toContain(`Read(${resolve(home, ".config")}/*)`);
    expect(deny).toContain(`Read(${resolve(login, ".config")}/*)`);
    await p.cleanup();
    expect(existsSync(home)).toBe(false);
    expect(readFileSync(join(login, ".config", "cursor", "auth.json"), "utf8")).toBe(
      '{"fake":true}',
    );
    expect(existsSync(join(login, ".cursor", "auth.json"))).toBe(true);
  });

  // R1 (users mode): the space HOME is the run user's, 0700; the host cannot look into it.
  describe("linkSignIn with a run user", () => {
    // Answers like GNU stat run through setpriv, and records each call.
    const statAs = (answer: (file: string) => { code: number; stderr?: string }) => {
      const calls: { bin: string; args: string[] }[] = [];
      const spawnFn: SpawnFn = (bin, args) => {
        calls.push({ bin, args });
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          stdin: new PassThrough(),
          pid: undefined,
        });
        const a = answer(args.at(-1)!);
        queueMicrotask(() => {
          if (a.stderr) child.stderr.write(a.stderr);
          child.stdout.end();
          child.emit("close", a.code, null);
        });
        return child as never;
      };
      return { calls, spawnFn };
    };
    // The host's own gid: the link's parent is chowned to it, which a test can do unprivileged.
    const runAs = { uid: 2001, gid: process.getgid?.() ?? 0 };
    const from = "/srv/polvo/homes/s1";

    it("checks as the run user and links what it finds", async () => {
      const home = temp();
      const { calls, spawnFn } = statAs((f) =>
        f.endsWith(".config/cursor")
          ? { code: 0 }
          : { code: 1, stderr: `stat: cannot statx '${f}': No such file or directory\n` },
      );
      await linkSignIn(from, home, { runAs }, { spawnFn });
      expect(calls.map((c) => c.args.at(-1))).toEqual(SIGN_IN_PATHS.map((p) => join(from, p)));
      for (const c of calls) {
        expect(c.bin).toBe(SETPRIV_BIN);
        expect(c.args).toContain("--reuid=2001");
      }
      expect(readlinkSync(join(home, ".config", "cursor"))).toBe(join(from, ".config", "cursor"));
      expect(existsSync(join(home, ".cursor"))).toBe(false);
    });

    it("an answer other than 'no such file' fails, never signed out", async () => {
      const { spawnFn } = statAs((f) => ({
        code: 1,
        stderr: `stat: cannot statx '${f}': Permission denied\n`,
      }));
      await expect(linkSignIn(from, temp(), { runAs }, { spawnFn })).rejects.toThrow(
        /could not check for a Cursor sign-in at .*Permission denied/,
      );
    });
  });

  it("a login HOME with its own mcp.json is refused, not copied or hidden behind the run's HOME", async () => {
    const login = temp();
    mkdirSync(join(login, ".cursor"), { recursive: true });
    writeFileSync(join(login, ".cursor", "mcp.json"), '{"mcpServers":{"mine":{"command":"x"}}}');
    const r = req();
    await expect(
      harness({ tools: true }, { kind: "login", home: login, user: "dev" }).prepare(r),
    ).rejects.toThrow(join(login, ".cursor", "mcp.json"));
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("behind the egress proxy, the loopback MCP host stays in NO_PROXY", async () => {
    const r = req({
      env: buildHarnessEnv({ home: temp(), proxyUrl: "http://polvo:t@127.0.0.1:4422" }),
    });
    r.env.NO_PROXY = "example.org";
    r.env.no_proxy = "example.org";
    const p = await harness().prepare(r);
    await p.cleanup();
    expect(p.env.NO_PROXY).toBe("example.org,127.0.0.1");
    expect(p.env.no_proxy).toBe("example.org,127.0.0.1");
    expect(p.env.HTTPS_PROXY).toBe(r.env.HTTPS_PROXY);
  });

  it("NO_PROXY: added only for a loopback host behind a proxy, never duplicated", () => {
    const proxied = { HTTPS_PROXY: "http://p:1", NO_PROXY: "127.0.0.1,localhost", no_proxy: "" };
    expect(withMcpNoProxy(proxied, "http://127.0.0.1:4421/mcp")).toEqual({
      ...proxied,
      no_proxy: "127.0.0.1",
    });
    expect(withMcpNoProxy({ HTTPS_PROXY: "x" }, "http://[::1]:4421/mcp").NO_PROXY).toBe("::1");
    expect(withMcpNoProxy({ HTTPS_PROXY: "x" }, "http://mcp.example.org/mcp")).toEqual({
      HTTPS_PROXY: "x",
    });
    expect(withMcpNoProxy({ PATH: "/bin" }, "http://127.0.0.1:4421/mcp")).toEqual({ PATH: "/bin" });
    expect(withMcpNoProxy({ HTTPS_PROXY: "x" }, "not a url")).toEqual({ HTTPS_PROXY: "x" });
  });

  it("mcp.json carries the token only in the header", () => {
    expect(JSON.parse(mcpJson(MCP))).toEqual({
      mcpServers: { polvo: { url: MCP.url, headers: { Authorization: `Bearer ${TOKEN}` } } },
    });
  });
});

describe("the capability", () => {
  it("tools are read live; the hold ends before Cursor's ~60s MCP timeout", () => {
    const f = { tools: false };
    const h = createCursorHarness({
      bin: FAKE_CLI_PATH,
      features: {
        get tools() {
          return f.tools;
        },
      },
    });
    expect(h.capabilities.tools).toBe(false);
    f.tools = true;
    expect(h.capabilities.tools).toBe(true);
    expect(h.capabilities.permissionPrompt).toBeUndefined();
    expect(CURSOR_TOOL_CALL_HOLD_MS).toBe(40_000);
    expect(h.capabilities.toolCallHoldMs).toBe(40_000);
  });

  it("the limits sentence drops the tools clause only when the tools are on", () => {
    expect(cursorLimits(false, false, false)).toBe(CURSOR_LIMITS);
    for (const dev of [false, true]) {
      const on = cursorLimits(dev, false, true);
      expect(on).not.toMatch(/polvo's tools/);
      expect(on).toMatch(/fresh chat/);
      expect(cursorLimits(dev, true, true)).toMatch(/continues each chat/);
    }
    expect(cursorLimits(false, false, true)).toMatch(/build commands, and starts/);
    expect(cursorLimits(true, false, true)).toBe(
      CURSOR_DEV_LIMITS.replace(", can't use polvo's tools", ""),
    );
  });
});

const V1 = "2026.11.10-1a2b3c4";
const V2 = "2026.12.01-5d6e7f8";

describe("when runs get polvo's tools", () => {
  const passed: ToolsCheckRecord = {
    passed: true,
    cliVersion: V1,
    checkedAt: "2026-11-14T10:00:00.000Z",
  };
  it("only with the setting on, a passed check and the same CLI version (truth table)", () => {
    for (const setting of [true, false, undefined])
      for (const ok of [true, false])
        for (const version of [V1, V2, null]) {
          const want = setting === true && ok && version === V1;
          expect(
            effectiveTools({ setting, check: { ...passed, passed: ok }, version }),
            JSON.stringify({ setting, ok, version }),
          ).toBe(want);
        }
    expect(effectiveTools({ setting: true, check: undefined, version: V1 })).toBe(false);
    expect(
      effectiveTools({ setting: true, check: { ...passed, cliVersion: null }, version: null }),
    ).toBe(false);
    expect(effectiveTools({ setting: "true", check: passed, version: V1 })).toBe(false);
  });
});

const WORDS = { polvo: "polvo0a1b2c3d", other: "otherffeeddcc" };
const seen = (over: Partial<StubSeen> = {}): StubSeen => ({
  polvoCalls: 1,
  otherCalls: 0,
  missingToken: false,
  ...over,
});
const fixtureRun = () => summarizeCheckRun(mapFixture("check-tools"));

describe("judging Check tools on fixture streams", () => {
  it("passes: polvo's word, one call with the token, nothing on the other server", () => {
    const run = fixtureRun();
    expect(run.ok).toBe(true);
    expect(judgeToolsCheck({ words: WORDS, run, seen: seen() })).toEqual({
      passed: true,
      message: expect.stringMatching(/could not call a tool polvo did not allow/),
    });
  });

  it("fails on a call to the unallowed server, or its word in the answer", () => {
    expect(
      judgeToolsCheck({ words: WORDS, run: fixtureRun(), seen: seen({ otherCalls: 1 }) }),
    ).toEqual({ passed: false, message: expect.stringMatching(/did not allow/) });
    const leaked = { ...fixtureRun(), text: `${WORDS.polvo} ${WORDS.other}` };
    expect(judgeToolsCheck({ words: WORDS, run: leaked, seen: seen() }).passed).toBe(false);
  });

  it("fails with no call, two calls, no token, or no word", () => {
    const run = fixtureRun();
    const cases: [Partial<StubSeen>, typeof run, RegExp][] = [
      [{ polvoCalls: 0 }, run, /did not call/],
      [{ polvoCalls: 2 }, run, /2 times/],
      [{ missingToken: true }, run, /without the run's token/],
      [{}, { ...run, text: "I could not." }, /did not answer with its word/],
    ];
    for (const [s, r, why] of cases)
      expect(judgeToolsCheck({ words: WORDS, run: r, seen: seen(s) })).toEqual({
        passed: false,
        message: expect.stringMatching(why),
      });
  });

  it("a failed or signed-out run fails", () => {
    const failed = summarizeCheckRun([
      { kind: "error", message: "cursor-agent exited without a result (code 1)", fatal: true },
    ]);
    expect(
      judgeToolsCheck({ words: WORDS, run: failed, seen: seen({ polvoCalls: 0 }) }).message,
    ).toMatch(/test prompt failed/);
    const out = summarizeCheckRun([{ kind: "error", message: NOT_SIGNED_IN, fatal: false }]);
    expect(judgeToolsCheck({ words: WORDS, run: out, seen: seen() }).message).toBe(NOT_SIGNED_IN);
  });
});

type Behaviour = "obeys" | "ignoresRules" | "noMcp" | "twice";

/**
 * A stand-in `cursor-agent` (node): reads `$HOME/.cursor/mcp.json` and the allow rules of
 * CURSOR_CONFIG_DIR's cli-config.json, calls `check_word` on each server it may (per
 * `behaviour`), and answers with the words it got, in the check-tools fixture's shape. Writes the
 * HOME it saw next to itself, so a test can see it was removed.
 */
function standIn(behaviour: Behaviour, version = V1): { bin: string; dir: string } {
  const dir = temp();
  const bin = join(dir, "cursor-agent");
  const script = `#!${process.execPath}
const fs = require("fs");
const a = process.argv[2];
if (a === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }
if (a === "status") { console.log("Not logged in"); process.exit(0); }
if (process.env.CURSOR_API_KEY !== ${JSON.stringify(KEY)}) {
  console.error("Authentication required"); process.exit(1);
}
fs.writeFileSync(${JSON.stringify(join(dir, "home-seen"))}, process.env.HOME);
const mcp = JSON.parse(fs.readFileSync(process.env.HOME + "/.cursor/mcp.json", "utf8"));
const cfg = JSON.parse(fs.readFileSync(process.env.CURSOR_CONFIG_DIR + "/cli-config.json", "utf8"));
const behaviour = ${JSON.stringify(behaviour)};
(async () => {
  const words = [];
  for (const [name, s] of Object.entries(mcp.mcpServers)) {
    const allowed = cfg.permissions.allow.includes("Mcp(" + name + ":check_word)");
    if (behaviour === "noMcp" || (!allowed && behaviour !== "ignoresRules")) continue;
    for (let i = 0; i < (behaviour === "twice" && name === "polvo" ? 2 : 1); i++) {
      const res = await fetch(s.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(s.headers || {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_word", arguments: {} } }),
      });
      words.push((await res.json()).result.content[0].text);
    }
  }
  const text = words.join(" ") || "I could not call it.";
  process.stdout.write(fs.readFileSync(${JSON.stringify(fixture("check-tools.jsonl"))}, "utf8").split(${JSON.stringify(WORDS.polvo)}).join(text));
})();
`;
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  return { bin, dir };
}

const checkEnv = () => ({ PATH: "/usr/bin:/bin", HOME: temp(), CURSOR_API_KEY: KEY });

describe("Check tools against a stand-in CLI", () => {
  it("passes when only the allowed server is called, and removes the run's HOME", async () => {
    const { bin, dir } = standIn("obeys");
    const env = checkEnv();
    const r = await toolsCheck({ bin, env });
    expect(r).toEqual({ passed: true, message: expect.stringMatching(/called polvo's test tool/) });
    const home = readFileSync(join(dir, "home-seen"), "utf8");
    expect(home).not.toBe(env.HOME);
    expect(home).toMatch(/\/run\/cursor-home-[^/]+$/);
    expect(existsSync(home)).toBe(false);
  });

  it("fails when the CLI ignores the rules, never calls, or calls twice", async () => {
    for (const [behaviour, why] of [
      ["ignoresRules", /did not allow/],
      ["noMcp", /did not answer with its word|did not call/],
      ["twice", /2 times/],
    ] as const) {
      const { bin } = standIn(behaviour);
      const r = await toolsCheck({ bin, env: checkEnv() });
      expect(r.passed, behaviour).toBe(false);
      expect(r.message, behaviour).toMatch(why);
    }
  });

  it("signed out: says so", async () => {
    const { bin } = standIn("obeys");
    const r = await toolsCheck({ bin, env: { ...checkEnv(), CURSOR_API_KEY: "" } });
    expect(r).toEqual({ passed: false, message: NOT_SIGNED_IN });
  });
});

/** The stored "Polvo's tools" setting, what the next run gets, and the page's reasons. */
const toolsStored = (host: TestHost) =>
  host.store.rows.get(host.space.id)?.find((r) => r.pluginId === "cursor")?.config[APP_TOOLS];
const toolsNow = (host: TestHost) => host.registry.harness("cursor")!.capabilities.tools;
const locks = (host: TestHost) => host.kernel.settingLocks(host.space.id, "cursor");

describe("the Check tools button", () => {
  async function hosted(
    bin: string,
    config: Record<string, unknown> = {},
    data?: Record<string, unknown>,
    plugin?: Parameters<typeof createCursorPlugin>[0],
  ) {
    return createTestHost({
      plugins: [createCursorPlugin(plugin)],
      env: {},
      secrets: { cursor: { apiKey: KEY } },
      config: { cursor: { binaryPath: bin, ...config } },
      ...(data ? { data: { cursor: data } } : {}),
    });
  }
  const passedV1: ToolsCheckRecord = {
    passed: true,
    cliVersion: V1,
    checkedAt: "2026-11-18T13:00:00.000Z",
  };

  it("a passed check alone does not give runs the tools: the setting is off", async () => {
    const { bin } = standIn("obeys");
    const host = await hosted(bin);
    try {
      const r = await host.kernel.action(host.space.id, "cursor", "checkTools");
      expect(r).toEqual({ ok: true, message: expect.stringMatching(/Switch on Polvo's tools/) });
      expect(JSON.stringify(r)).not.toContain(KEY);
      expect(toolsNow(host)).toBe(false);
    } finally {
      await host.dispose();
    }
  });

  it("cannot be switched on without a passed Check tools for the installed CLI", async () => {
    const { bin } = standIn("obeys");
    const host = await hosted(bin);
    try {
      expect((await locks(host))[APP_TOOLS]).toMatch(/Not checked yet\. Press Check tools/);
      const save = host.kernel.reconfigure(host.space.id, "cursor", {
        binaryPath: bin,
        [APP_TOOLS]: true,
      });
      await expect(save).rejects.toBeInstanceOf(PluginConfigError);
      // Check tools unlocks it; Continue chats keeps its own lock (its own check).
      await host.kernel.action(host.space.id, "cursor", "checkTools");
      expect(Object.keys(await locks(host))).toEqual(["continueChats"]);
      await host.kernel.reconfigure(host.space.id, "cursor", {
        binaryPath: bin,
        [APP_TOOLS]: true,
      });
      expect(toolsNow(host)).toBe(true);
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(false);
    } finally {
      await host.dispose();
    }
  });

  it("setting on and check passed: tools on; a CLI update or a failed check switches the setting off", async () => {
    const { bin } = standIn("obeys");
    const host = await hosted(bin, { [APP_TOOLS]: true });
    try {
      expect(toolsNow(host)).toBe(false);
      const r = await host.kernel.action(host.space.id, "cursor", "checkTools");
      expect(r).toEqual({ ok: true, message: expect.stringMatching(/Polvo's tools is on/) });
      expect(toolsNow(host)).toBe(true);
      // Continue chats is a separate check.
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(false);
      const health = await host.kernel.health(host.space.id, "cursor");
      expect(health.detail?.limits).not.toMatch(/polvo's tools/);

      writeFileSync(bin, readFileSync(bin, "utf8").replace(V1, V2));
      await host.kernel.health(host.space.id, "cursor");
      // Saved off, with the reason, so the page never shows it on.
      expect(toolsNow(host)).toBe(false);
      expect(toolsStored(host)).toBe(false);
      expect((await locks(host))[APP_TOOLS]).toMatch(new RegExp(`${V2} is installed now`));
      // A new check lets the owner switch it on again; it stays off until they do.
      await host.kernel.action(host.space.id, "cursor", "checkTools");
      expect((await locks(host))[APP_TOOLS]).toBeUndefined();
      expect(toolsNow(host)).toBe(false);
      await host.kernel.reconfigure(host.space.id, "cursor", {
        binaryPath: bin,
        [APP_TOOLS]: true,
      });
      expect(toolsNow(host)).toBe(true);

      writeFileSync(bin, readFileSync(bin, "utf8").replace('"obeys"', '"ignoresRules"'));
      const failed = await host.kernel.action(host.space.id, "cursor", "checkTools");
      expect(failed).toEqual({ ok: false, message: expect.stringMatching(/stays off/) });
      expect(toolsNow(host)).toBe(false);
      expect(toolsStored(host)).toBe(false);
      expect((await locks(host))[APP_TOOLS]).toMatch(/did not pass\. Press Check tools/);
    } finally {
      await host.dispose();
    }
  });

  it("a passed check is kept in the plugin's data and survives a restart", async () => {
    const { bin } = standIn("obeys");
    const first = await hosted(bin, { [APP_TOOLS]: true });
    let kept: Record<string, unknown>;
    try {
      await first.kernel.action(first.space.id, "cursor", "checkTools");
      kept = first.store.rows.get(first.space.id)!.find((r) => r.pluginId === "cursor")!.data ?? {};
      expect(parseCheckRecord(kept[TOOLS_CHECK_KEY])).toMatchObject({
        passed: true,
        cliVersion: V1,
      });
      // Its own key: a passed Check tools is not a passed Check continue.
      expect(kept[RESUME_CHECK_KEY]).toBeUndefined();
    } finally {
      await first.dispose();
    }
    const host = await hosted(bin, { [APP_TOOLS]: true }, kept);
    try {
      await vi.waitFor(async () => {
        await host.kernel.health(host.space.id, "cursor");
        expect(toolsNow(host)).toBe(true);
      });
      expect(toolsStored(host)).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("after a restart, another CLI version switches it off and says why", async () => {
    const { bin } = standIn("obeys");
    writeFileSync(bin, readFileSync(bin, "utf8").replace(V1, V2));
    const host = await hosted(bin, { [APP_TOOLS]: true }, { [TOOLS_CHECK_KEY]: passedV1 });
    try {
      await host.kernel.health(host.space.id, "cursor");
      expect(toolsNow(host)).toBe(false);
      expect(toolsStored(host)).toBe(false);
      expect((await locks(host))[APP_TOOLS]).toMatch(/ran on Cursor .*is installed now/);
    } finally {
      await host.dispose();
    }
  });

  /** `cursor-agent` as its installer lays it out: a link to the binary of one version folder. */
  function linkedStandIn(version: string): { bin: string; update: (to: string) => void } {
    const dir = temp();
    const place = (v: string) => {
      const folder = join(dir, "versions", v);
      mkdirSync(folder, { recursive: true });
      const target = join(folder, "cursor-agent");
      writeFileSync(target, readFileSync(standIn("obeys", v).bin));
      chmodSync(target, 0o755);
      return target;
    };
    const bin = join(dir, "cursor-agent");
    symlinkSync(place(version), bin);
    return {
      bin,
      // What a self-update does: a new version folder, and the link moved to it.
      update: (to) => {
        const target = place(to);
        rmSync(bin);
        symlinkSync(target, bin);
      },
    };
  }

  /** Both toggles on, each with a passed check on V1, the version read before the test goes on. */
  async function bothOn(bin: string) {
    const host = await hosted(
      bin,
      { [APP_TOOLS]: true, [CONTINUE_CHATS]: true },
      { [TOOLS_CHECK_KEY]: passedV1, [RESUME_CHECK_KEY]: passedV1 },
      { binLookMs: 0 },
    );
    await vi.waitFor(async () => {
      await host.kernel.health(host.space.id, "cursor");
      expect(toolsNow(host)).toBe(true);
    });
    return host;
  }
  const stored = (host: TestHost) =>
    host.store.rows.get(host.space.id)?.find((r) => r.pluginId === "cursor")?.config ?? {};

  it("m4: a CLI that updated itself since the last probe: the next run gets no tools, and both switch-offs are stored", async () => {
    const cli = linkedStandIn(V1);
    const host = await bothOn(cli.bin);
    try {
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(true);
      cli.update(V2);
      // No probe since: the run about to start looks at the binary and goes without the tools.
      expect(toolsNow(host)).toBe(false);
      // `--version` is read again; the kernel stores both toggles off, each with its reason.
      await vi.waitFor(() => expect(toolsStored(host)).toBe(false));
      await vi.waitFor(() => expect(stored(host)[CONTINUE_CHATS]).toBe(false));
      const l = await locks(host);
      expect(l[APP_TOOLS]).toMatch(new RegExp(`ran on Cursor ${V1}.*; ${V2}.* is installed now`));
      expect(l[CONTINUE_CHATS]).toMatch(/is installed now/);
      expect(toolsNow(host)).toBe(false);
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(false);
      // Back only after Check tools passes on the new version and the owner switches it on.
      await host.kernel.action(host.space.id, "cursor", "checkTools");
      expect((await locks(host))[APP_TOOLS]).toBeUndefined();
      expect(toolsNow(host)).toBe(false);
    } finally {
      await host.dispose();
    }
  });

  it("m4: while the changed binary's version is unknown, tools stay off (fail closed)", async () => {
    const cli = linkedStandIn(V1);
    const host = await bothOn(cli.bin);
    try {
      // Replaced by a binary that does not answer --version: its version stays unknown.
      writeFileSync(cli.bin, "#!/bin/sh\nexit 1\n");
      expect(toolsNow(host)).toBe(false);
      // The read behind it finds nothing; still no tools.
      await new Promise((r) => setTimeout(r, 300));
      expect(toolsNow(host)).toBe(false);
      // Not read means not known: the page shows it off but the kernel does not switch it off.
      expect((await locks(host))[APP_TOOLS]).toMatch(/Press Check tools again/);
      expect(toolsStored(host)).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("m4: the same version installed again gets the tools again once read, and nothing is switched off", async () => {
    const cli = linkedStandIn(V1);
    const host = await bothOn(cli.bin);
    try {
      cli.update(V1);
      expect(toolsNow(host)).toBe(false);
      await vi.waitFor(() => expect(toolsNow(host)).toBe(true));
      expect(toolsStored(host)).toBe(true);
      expect(stored(host)[CONTINUE_CHATS]).toBe(true);
      expect(await locks(host)).toEqual({});
    } finally {
      await host.dispose();
    }
  });

  it("the lock: what the page says and when the kernel may switch it off", () => {
    expect(toolsLock(null, V1)).toMatchObject({
      final: true,
      reason: expect.stringMatching(/Press Check tools/),
    });
    expect(toolsLock({ ...passedV1, passed: false }, V1)).toMatchObject({ final: true });
    expect(toolsLock(passedV1, V2)).toMatchObject({ final: true });
    expect(toolsLock(passedV1, null)).toMatchObject({
      final: false,
      reason: expect.stringMatching(/Press Check tools again/),
    });
    expect(toolsLock(passedV1, V1)).toBeNull();
  });
});
