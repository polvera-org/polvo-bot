// S-02: cursor-agent merges allow rules from repository files, so the host refuses to start it in
// a folder that holds one. Interpreters are denied, and Cursor never claims `untrusted`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { collectRun, FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { fixedAuth } from "../src/auth.js";
import { createCursorHarness } from "../src/harness.js";
import { DENIED_INTERPRETERS, cursorPermissions, repoPermissionFiles } from "../src/permissions.js";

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
    expect(found).toEqual([".claude/settings.local.json", ".cursor/cli.json", ".cursor/other.json"]);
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
    const { deny } = cursorPermissions({ req: r, skillsDir: null, configDir: r.runDir, home: null });
    for (const c of DENIED_INTERPRETERS) expect(deny).toContain(`Shell(${c})`);
    for (const c of ["sh", "bash", "zsh", "python3", "perl", "ruby", "osascript", "node"])
      expect(DENIED_INTERPRETERS).toContain(c);
    expect(harness.capabilities.untrusted).not.toBe(true);
  });
});
