// S-02: cursor-agent merges allow rules from repository files, so the host refuses to start it in
// a folder that holds one. Interpreters are denied, and Cursor never claims `untrusted`.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { collectRun, FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { fixedAuth } from "../src/auth.js";
import { createCursorHarness, deepCheck } from "../src/harness.js";
import {
  DENIED_INTERPRETERS,
  HOME_EXEC_FILES,
  cursorPermissions,
  homeExecFiles,
  repoPermissionFiles,
} from "../src/permissions.js";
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
  // A CLI that only leaves a mark: so a test can tell whether a child was spawned at all.
  const markingCli = () => {
    const dir = temp();
    const bin = join(dir, "cursor-agent");
    writeFileSync(bin, `#!/bin/sh\ntouch "${join(dir, "spawned")}"\n`);
    chmodSync(bin, 0o755);
    return { bin, spawned: join(dir, "spawned") };
  };
  const runWith = async (plant: (home: string) => void) => {
    const cli = markingCli();
    const harness = createCursorHarness({
      bin: cli.bin,
      auth: fixedAuth({ kind: "apiKey", value: "key_test" }),
    });
    const r = tempRunRequest();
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

  it("the test prompt answers with the refusal instead of running", async () => {
    const cli = markingCli();
    const home = temp();
    put(home, ".cursor/mcp.json");
    const r = await deepCheck({ bin: cli.bin, env: { PATH: "/usr/bin:/bin", HOME: home } });
    expect(r.ok).toBe(false);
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
