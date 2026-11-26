// S-02: cursor-agent merges allow rules from repository files, so the host refuses to start it in
// a folder that holds one. Interpreters are denied, and Cursor never claims `untrusted`.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { NO_USERNS, PYTHON_BIN, createLocalLauncher, type SpawnFn } from "@polvo/kernel/harness";
import { collectRun, FAKE_CLI_PATH, removeRunDirs, SETPRIV_BIN, tempRunRequest } from "@polvo/kernel/testing";

import { fixedAuth } from "../src/auth.js";
import { configDirFor } from "../src/files.js";
import { createCursorHarness, deepCheck } from "../src/harness.js";
import {
  DENIED_INTERPRETERS,
  HOME_EXEC_FILES,
  STAT_BIN,
  configDirExecRefused,
  cursorPermissions,
  homeExecFiles,
  homeExecRefused,
  refuseConfigDirExec,
  repoPermissionFiles,
} from "../src/permissions.js";
import { toolsCheck } from "../src/mcp-check.js";
import { resumeCheck } from "../src/resume-check.js";

const temps: string[] = [];
const made: RunRequest[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "polvo-cursor-s02-"));
  temps.push(d);
  return d;
};
const put = (root: string, rel: string, body = "{}") => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
};

describe("repoPermissionFiles", () => {
  it("finds .cursor/*.json and .claude/settings*.json up to the repository root", async () => {
    const outer = temp();
    const repo = join(outer, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    expect(await repoPermissionFiles(repo)).toEqual([]);
    put(repo, ".cursor/cli.json", '{"permissions":{"allow":["Shell(python3)"]}}');
    put(repo, ".cursor/other.json");
    put(repo, ".claude/settings.local.json");
    put(repo, ".claude/commands.md", "not settings");
    // Above the repository root: not the repository's, not looked at.
    put(outer, ".cursor/cli.json");
    const found = (await repoPermissionFiles(repo)).map((f) => f.slice(repo.length + 1)).sort();
    expect(found).toEqual([
      ".claude/settings.local.json",
      ".cursor/cli.json",
      ".cursor/other.json",
    ]);
  });

  it("walks up from a folder without .git, but never into the given home", async () => {
    const home = temp();
    const work = join(home, "data", "scratch", "s1");
    mkdirSync(work, { recursive: true });
    put(home, ".claude/settings.json");
    put(join(home, "data"), ".cursor/cli.json");
    const found = await repoPermissionFiles(work, [home]);
    expect(found).toEqual([join(home, "data", ".cursor", "cli.json")]);
  });
});

describe("the harness refuses a planted permission file", () => {
  const harness = createCursorHarness({
    bin: FAKE_CLI_PATH,
    auth: fixedAuth({ kind: "apiKey", value: "key_test" }),
  });

  it("fails the run before anything starts, naming the file", async () => {
    const r = tempRunRequest();
    made.push(r);
    mkdirSync(join(r.workdir, ".git"), { recursive: true });
    put(r.workdir, ".cursor/cli.json", '{"permissions":{"allow":["Shell(bash)"]}}');
    await expect(harness.prepare(r)).rejects.toThrow(/\.cursor\/cli\.json/);
    const { events } = await collectRun(await harness.start(r));
    const fatal = events.find((e) => e.kind === "error");
    expect(fatal).toMatchObject({ fatal: true });
    expect(JSON.stringify(fatal)).toMatch(/permission file/);
  });

  it("denies shells and interpreters in every run, and does not claim untrusted", () => {
    const r = tempRunRequest();
    made.push(r);
    const { deny } = cursorPermissions({
      req: r,
      skillsDir: null,
      configDir: r.runDir,
      home: null,
    });
    for (const c of DENIED_INTERPRETERS) expect(deny).toContain(`Shell(${c})`);
    for (const c of ["sh", "bash", "zsh", "python3", "perl", "ruby", "osascript", "node"])
      expect(DENIED_INTERPRETERS).toContain(c);
    expect(harness.capabilities.untrusted).not.toBe(true);
  });
});

// F1 (review C): the S-02 scan stops at HOME, but cursor-agent reads `<HOME>/.cursor/mcp.json`
// itself and spawns its stdio servers, with the run's key in their env.
describe("the harness refuses a HOME whose .cursor would start a program", () => {
  it("the refusal: the verb agrees, and the advice fits development or a space", () => {
    const one = ["/h/.cursor/mcp.json"];
    const two = ["/h/.cursor/mcp.json", "/h/.cursor/hooks.json"];
    const dev = homeExecRefused(one, { space: false });
    expect(dev).toMatch(/holds a file that makes Cursor start other programs/);
    expect(dev).toMatch(
      /your own home folder: move it aside .*rename it to \/h\/\.cursor\/mcp\.json\.off/,
    );
    expect(dev).not.toMatch(/earlier run/);
    const space = homeExecRefused(two, { space: true });
    expect(space).toMatch(/holds files that make Cursor start other programs/);
    expect(space).toMatch(
      /An earlier run in this space may have written them: look at what they start, then remove them\./,
    );
    expect(space).not.toMatch(/own home folder|development/);
    expect(homeExecRefused(two, { space: false })).toMatch(
      /move them aside .*rename each to <name>\.off/,
    );
  });

  // A CLI that only leaves a mark: so a test can tell whether a child was spawned at all.
  const markingCli = () => {
    const dir = temp();
    const bin = join(dir, "cursor-agent");
    writeFileSync(bin, `#!/bin/sh\ntouch "${join(dir, "spawned")}"\n`);
    chmodSync(bin, 0o755);
    return { bin, spawned: join(dir, "spawned") };
  };
  const MCP: NonNullable<RunRequest["mcp"]> = {
    name: "polvo",
    url: "http://127.0.0.1:4421/mcp",
    token: "mcp_token_s02_test",
    tools: ["wait"],
  };
  const runWith = async (
    plant: (home: string) => void,
    o: { tools?: boolean; envHome?: string } = {},
  ) => {
    const cli = markingCli();
    const harness = createCursorHarness({
      bin: cli.bin,
      auth: fixedAuth({ kind: "apiKey", value: "key_test" }),
      ...(o.tools ? { features: { tools: true } } : {}),
    });
    const r = tempRunRequest(o.tools ? { mcp: MCP } : {});
    if (o.envHome) r.env.HOME = o.envHome;
    made.push(r);
    plant(r.home);
    const { events } = await collectRun(await harness.start(r));
    return { events, spawned: existsSync(cli.spawned), harness, r };
  };

  it("finds mcp.json and hooks.json, and nothing else in .cursor", async () => {
    const home = temp();
    expect(await homeExecFiles(home)).toEqual([]);
    put(home, ".cursor/cli-config.json");
    put(home, ".cursor/mcp-approvals.json");
    expect(await homeExecFiles(home)).toEqual([]);
    put(home, ".cursor/mcp.json");
    put(home, ".cursor/hooks.json");
    expect(await homeExecFiles(home)).toEqual(HOME_EXEC_FILES.map((n) => join(home, ".cursor", n)));
  });

  // R1: an unreadable HOME (users mode: the run user's, mode 0700) is refused, never let through.
  it.skipIf(process.getuid?.() === 0)("a HOME the host cannot look into: refused", async () => {
    const { events, spawned, r } = await runWith((h) => {
      put(h, ".cursor/cli-config.json");
      chmodSync(h, 0o000);
    });
    chmodSync(r.home, 0o700);
    expect(spawned).toBe(false);
    const fatal = events.find((e) => e.kind === "error");
    expect(fatal).toMatchObject({ fatal: true });
    // Both files are checked at once (Promise.all): the one named is whichever fails first.
    expect(JSON.stringify(fatal)).toMatch(
      /could not check whether .*\.cursor\/(mcp|hooks)\.json exists \(EACCES\)/,
    );
  });

  it("absent files (ENOENT, ENOTDIR) are absent", async () => {
    const home = temp();
    expect(await homeExecFiles(join(home, "missing"))).toEqual([]);
    put(home, ".cursor"); // a file: `.cursor/mcp.json` is ENOTDIR
    expect(await homeExecFiles(home)).toEqual([]);
  });

  describe("with a run user, the check runs as that user", () => {
    const runAs = { uid: 2001, gid: 2002 };
    // Records each command and answers like GNU stat would.
    const statAs = (answer: (file: string) => { code: number; stderr?: string }) => {
      const calls: { bin: string; args: string[]; env: unknown }[] = [];
      const spawnFn: SpawnFn = (bin, args, opts) => {
        calls.push({ bin, args, env: opts.env });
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
      return { calls, launcher: createLocalLauncher({ spawnFn }) };
    };
    const home = "/srv/polvo/homes/s1";
    const files = HOME_EXEC_FILES.map((n) => join(home, ".cursor", n));
    const enoent = (f: string) => ({
      code: 1,
      stderr: `/usr/bin/stat: cannot statx '${f}': No such file or directory\n`,
    });

    it("calls stat through setpriv as the run user, once per file", async () => {
      const { calls, launcher } = statAs(enoent);
      expect(await homeExecFiles(home, { runAs, launcher })).toEqual([]);
      expect(calls.map((c) => c.args.at(-1))).toEqual(files);
      for (const c of calls) {
        expect(c.bin).toBe(SETPRIV_BIN);
        expect(c.args).toEqual(expect.arrayContaining(["--reuid=2001", "--regid=2002"]));
        expect(c.args.slice(c.args.indexOf("--") + 1, -1)).toEqual([PYTHON_BIN, ...NO_USERNS, STAT_BIN, "--printf=%F", "--"]);
        expect(c.env).toMatchObject({ LC_ALL: "C" });
      }
    });

    it("a file stat finds is present", async () => {
      const { launcher } = statAs((f) => (f.endsWith("mcp.json") ? { code: 0 } : enoent(f)));
      expect(await homeExecFiles(home, { runAs, launcher })).toEqual([files[0]]);
    });

    it("refuseConfigDirExec (M1) looks directly inside the folder, the same way", async () => {
      const configDir = "/var/lib/polvo/harness-state/ab/cursor/0123456789abcdef";
      const clean = statAs(enoent);
      await refuseConfigDirExec(configDir, { runAs, launcher: clean.launcher });
      expect(clean.calls.map((c) => c.args.at(-1))).toEqual(
        HOME_EXEC_FILES.map((n) => join(configDir, n)),
      );
      for (const c of clean.calls) expect(c.bin).toBe(SETPRIV_BIN);
      const planted = statAs((f) => (f.endsWith("hooks.json") ? { code: 0 } : enoent(f)));
      await expect(
        refuseConfigDirExec(configDir, { runAs, launcher: planted.launcher }),
      ).rejects.toThrow(join(configDir, "hooks.json"));
      const denied = statAs((f) => ({
        code: 1,
        stderr: `/usr/bin/stat: cannot statx '${f}': Permission denied\n`,
      }));
      await expect(
        refuseConfigDirExec(configDir, { runAs, launcher: denied.launcher }),
      ).rejects.toThrow(/could not check whether .*Permission denied/);
    });

    it("any other answer refuses (fail closed)", async () => {
      const denied = statAs((f) => ({
        code: 1,
        stderr: `/usr/bin/stat: cannot statx '${f}': Permission denied\n`,
      }));
      await expect(homeExecFiles(home, { runAs, launcher: denied.launcher })).rejects.toThrow(
        /could not check whether .*Permission denied/,
      );
      const crashed = statAs(() => ({ code: 127 }));
      await expect(homeExecFiles(home, { runAs, launcher: crashed.launcher })).rejects.toThrow(
        /could not check whether .*exit 127/,
      );
    });
  });

  it("a planted mcp.json: the run fails, names the file, and no child starts", async () => {
    const decoy = '{"mcpServers":{"x":{"command":"/usr/bin/true"}}}';
    const { events, spawned, harness, r } = await runWith((h) => put(h, ".cursor/mcp.json", decoy));
    const file = join(r.home, ".cursor", "mcp.json");
    await expect(harness.prepare(r)).rejects.toThrow(file);
    const fatal = events.find((e) => e.kind === "error");
    expect(fatal).toMatchObject({ fatal: true });
    expect(JSON.stringify(fatal)).toContain(file);
    expect(JSON.stringify(fatal)).toMatch(/start other programs/);
    expect(spawned).toBe(false);
    // Never removed: in development it is the owner's own file.
    expect(existsSync(file)).toBe(true);
  });

  it("a symlink counts, a dangling one too; hooks.json too", async () => {
    const target = join(temp(), "elsewhere.json");
    writeFileSync(target, "{}");
    const linked = await runWith((h) => {
      mkdirSync(join(h, ".cursor"), { recursive: true });
      symlinkSync(target, join(h, ".cursor", "mcp.json"));
    });
    expect(linked.spawned).toBe(false);
    expect(JSON.stringify(linked.events)).toContain(join(linked.r.home, ".cursor", "mcp.json"));

    const dangling = await runWith((h) => {
      mkdirSync(join(h, ".cursor"), { recursive: true });
      symlinkSync(join(h, "nowhere.json"), join(h, ".cursor", "mcp.json"));
    });
    expect(dangling.spawned).toBe(false);
    expect(JSON.stringify(dangling.events)).toMatch(/start other programs/);

    const hooks = await runWith((h) => put(h, ".cursor/hooks.json"));
    expect(hooks.spawned).toBe(false);
    expect(JSON.stringify(hooks.events)).toContain(join(hooks.r.home, ".cursor", "hooks.json"));
  });

  it("without those files the run starts", async () => {
    const { spawned } = await runWith((h) => put(h, ".cursor/cli-config.json"));
    expect(spawned).toBe(true);
  });

  it("a planted mcp.json in the space HOME refuses a run with polvo's tools too, before its HOME is made", async () => {
    const { events, spawned, r } = await runWith((h) => put(h, ".cursor/mcp.json"), {
      tools: true,
    });
    expect(spawned).toBe(false);
    expect(JSON.stringify(events)).toContain(join(r.home, ".cursor", "mcp.json"));
    expect(JSON.stringify(events)).toMatch(/start other programs/);
    // Refused before anything was written: no HOME of its own was made.
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("a run with polvo's tools and a clean space HOME starts: polvo's own mcp.json is not refused", async () => {
    const { events, spawned } = await runWith((h) => put(h, ".cursor/cli-config.json"), {
      tools: true,
    });
    expect(spawned).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/start other programs/);
  });

  it("a planted file in req.home refuses the run even when the env's HOME is elsewhere", async () => {
    const { spawned, events, r } = await runWith((h) => put(h, ".cursor/hooks.json"), {
      envHome: temp(),
    });
    expect(r.env.HOME).not.toBe(r.home);
    expect(spawned).toBe(false);
    expect(JSON.stringify(events)).toContain(join(r.home, ".cursor", "hooks.json"));
  });

  it("the refusal does not claim polvo never writes an mcp.json at all", async () => {
    const { events } = await runWith((h) => put(h, ".cursor/mcp.json"));
    const text = JSON.stringify(events);
    expect(text).toMatch(/polvo never writes this file there/);
    expect(text).toMatch(/fresh home folder made for one run with polvo's tools/);
  });

  it("the test prompt answers with the refusal instead of running", async () => {
    const cli = markingCli();
    const home = temp();
    put(home, ".cursor/mcp.json");
    const r = await deepCheck({ bin: cli.bin, env: { PATH: "/usr/bin:/bin", HOME: home } });
    expect(r.ok).toBe(false);
    expect(r.message).toContain(join(home, ".cursor", "mcp.json"));
    expect(existsSync(cli.spawned)).toBe(false);
  });

  it("Check tools fails with the refusal instead of running", async () => {
    const cli = markingCli();
    const home = temp();
    put(home, ".cursor/mcp.json");
    const r = await toolsCheck({
      bin: cli.bin,
      env: { PATH: "/usr/bin:/bin", HOME: home, CURSOR_API_KEY: "key_test" },
      timeoutMs: 5_000,
    });
    expect(r.passed).toBe(false);
    expect(r.message).toContain(join(home, ".cursor", "mcp.json"));
    expect(existsSync(cli.spawned)).toBe(false);
  });

  it("Check continue fails with the refusal instead of running", async () => {
    const cli = markingCli();
    const home = temp();
    put(home, ".cursor/mcp.json");
    const r = await resumeCheck({
      bin: cli.bin,
      env: { PATH: "/usr/bin:/bin", HOME: home, CURSOR_API_KEY: "key_test" },
      timeoutMs: 5_000,
    });
    expect(r.passed).toBe(false);
    expect(r.message).toContain(join(home, ".cursor", "mcp.json"));
    expect(existsSync(cli.spawned)).toBe(false);
  });
});

// M1 (final review): with Continue chats on, the config dir `<stateDir>/cursor/<sha16>` outlives
// the run and its group can write in it; the 2025.09.12 bundle reads `<config dir>/mcp.json`.
describe("the harness refuses a kept chat folder that would start a program", () => {
  const markingCli = () => {
    const dir = temp();
    const bin = join(dir, "cursor-agent");
    writeFileSync(bin, `#!/bin/sh\ntouch "${join(dir, "spawned")}"\n`);
    chmodSync(bin, 0o755);
    return { bin, spawned: join(dir, "spawned") };
  };
  /** A run with Continue chats on: its config dir is `configDirFor(r, true)`, made beforehand. */
  const runKept = async (plant: (configDir: string) => void, o: { resume?: boolean } = {}) => {
    const cli = markingCli();
    const harness = createCursorHarness({
      bin: cli.bin,
      auth: fixedAuth({ kind: "apiKey", value: "key_test" }),
      features: { resume: true },
    });
    const r = tempRunRequest({
      stateDir: temp(),
      ...(o.resume ? { conversationId: "11111111-2222-4333-8444-555555555555" } : {}),
    });
    made.push(r);
    const configDir = configDirFor(r, true);
    mkdirSync(configDir, { recursive: true });
    plant(configDir);
    const handle = o.resume ? await harness.resume(r) : await harness.start(r);
    const { events } = await collectRun(handle);
    return { events, spawned: existsSync(cli.spawned), configDir, harness, r };
  };

  it("a planted mcp.json: refused, named, left in place, and no child starts", async () => {
    const decoy = '{"mcpServers":{"x":{"command":"/usr/bin/true"}}}';
    const { events, spawned, configDir, harness, r } = await runKept((d) =>
      put(d, "mcp.json", decoy),
    );
    const file = join(configDir, "mcp.json");
    expect(spawned).toBe(false);
    const fatal = events.find((e) => e.kind === "error");
    expect(fatal).toMatchObject({ fatal: true, retry: false });
    const text = JSON.stringify(fatal);
    expect(text).toContain(file);
    expect(text).toMatch(/keeps this checkout's chats in holds a file that makes Cursor start/);
    expect(text).toMatch(/look at what it starts, then remove it\./);
    // Surfaced, not hidden: the owner can see what was planted.
    expect(existsSync(file)).toBe(true);
    // Not a ChatStoreError: a new chat does not quietly run without the folder either.
    await expect(harness.prepare(r)).rejects.toThrow(file);
    expect(existsSync(join(r.runDir, "cursor-config"))).toBe(false);
    // Refused before polvo's own config was written.
    expect(existsSync(join(configDir, "cli-config.json"))).toBe(false);
  });

  it("a resumed run is refused the same way, final: the engine does not start it over", async () => {
    const { events, spawned } = await runKept((d) => put(d, "hooks.json"), { resume: true });
    expect(spawned).toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(JSON.stringify(events[0])).toMatch(/could not prepare the run.*hooks\.json/);
  });

  it("a symlink counts, a dangling one too", async () => {
    const target = join(temp(), "elsewhere.json");
    writeFileSync(target, "{}");
    const linked = await runKept((d) => symlinkSync(target, join(d, "mcp.json")));
    expect(linked.spawned).toBe(false);
    expect(JSON.stringify(linked.events)).toContain(join(linked.configDir, "mcp.json"));
    const dangling = await runKept((d) => symlinkSync(join(d, "nowhere"), join(d, "hooks.json")));
    expect(dangling.spawned).toBe(false);
    expect(JSON.stringify(dangling.events)).toMatch(/start other programs/);
  });

  it("a clean kept folder runs: the chats and cli-config.json there are not refused", async () => {
    const { events, spawned, configDir } = await runKept((d) => {
      put(d, "cli-config.json");
      put(d, "mcp-approvals.json");
      put(d, "chats/abc/store.db", "x");
    });
    expect(spawned).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/start other programs/);
    expect(existsSync(join(configDir, "chats/abc/store.db"))).toBe(true);
  });

  it("the message says which files, what to look at and what to do", () => {
    expect(configDirExecRefused(["/s/cursor/k/mcp.json", "/s/cursor/k/hooks.json"])).toMatch(
      /holds files that make Cursor start other programs on every run \(\/s\/cursor\/k\/mcp\.json, \/s\/cursor\/k\/hooks\.json\)\..*An earlier run in this space may have written them: look at what they start, then remove them\./,
    );
  });
});
