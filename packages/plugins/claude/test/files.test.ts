// The skills plugin as the run user finds it under users isolation: every folder the host's and
// the run's group (0750), every file the run user's (0600), one folder per skill named for it.
// `chown` is recorded, not done: the test runs as any user.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SKILLS_KEEP_MS } from "@polvo/acp";
import { isCodedError } from "@polvo/base";
import type { Logger, RunRequest } from "@polvo/kernel";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { acpSkillsDir } from "../src/acp.js";
import { readableSkillsDirOf } from "../src/args.js";
import { removeRunFiles, SKILLS_PLUGIN_NAME, writeRunFiles, writeSkillsPlugin } from "../src/files.js";

const chowns = vi.hoisted(() => new Map<string, { uid: number; gid: number }>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    chown: (path: string, uid: number, gid: number) => {
      chowns.set(path, { uid, gid });
      return Promise.resolve();
    },
  };
});

const RUN_AS = { uid: 61001, gid: 61001 };
const HOST_UID = process.getuid?.() ?? 0;

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));
beforeEach(() => chowns.clear());
function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest({ runAs: RUN_AS, ...over });
  made.push(r);
  return r;
}

const REVIEW = {
  name: "Review a change",
  description: "Use when asked to review a pull request or a diff.",
  body: "# Review\nRead the diff first.",
  files: [{ path: "refs/checklist.md", content: "- tests" }],
};

/** Every folder and file under `dir`, `dir` included. */
function tree(dir: string): { dirs: string[]; files: string[] } {
  const out = { dirs: [dir], files: [] as string[] };
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const sub = tree(p);
      out.dirs.push(...sub.dirs);
      out.files.push(...sub.files);
    } else out.files.push(p);
  }
  return out;
}

/** What the CLI needs to list a plugin skill as `polvo:<folder>`. */
function expectDiscoverable(plugin: string, folder: string, description: string): void {
  expect(JSON.parse(readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8"))).toMatchObject(
    { name: SKILLS_PLUGIN_NAME },
  );
  expect(folder).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  const md = readFileSync(join(plugin, "skills", folder, "SKILL.md"), "utf8");
  const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(md);
  expect(front?.[1]).toBe(folder);
  expect(JSON.parse(front![2]!)).toBe(description);
}

/** The run user (only in the run's group) can enter every folder and read every file. */
function expectRunUserReads(plugin: string): void {
  const { dirs, files } = tree(plugin);
  for (const d of dirs) {
    expect({ d, mode: statSync(d).mode & 0o777 }).toEqual({ d, mode: 0o750 });
    expect({ d, owner: chowns.get(d) }).toEqual({ d, owner: { uid: HOST_UID, gid: RUN_AS.gid } });
  }
  for (const f of files) {
    expect({ f, mode: statSync(f).mode & 0o777 }).toEqual({ f, mode: 0o600 });
    expect({ f, owner: chowns.get(f) }).toEqual({ f, owner: RUN_AS });
  }
}

describe("skills plugin folders", () => {
  it("a skill with a human name is a folder named for it, with valid front matter", async () => {
    const r = req({ skills: [REVIEW] });
    const plugin = join(r.runDir, "claude-plugin");
    await writeSkillsPlugin(plugin, r.skills, r);
    expect(readdirSync(join(plugin, "skills"))).toEqual(["review-a-change"]);
    expectDiscoverable(plugin, "review-a-change", REVIEW.description);
    expect(readFileSync(join(plugin, "skills", "review-a-change", "refs", "checklist.md"), "utf8")).toBe(
      "- tests",
    );
  });

  it("cli: every folder gets the run's group, not just the top one", async () => {
    const r = req({ skills: [REVIEW, { name: "keep-memory-tidy", description: "Tidy.", body: "b" }] });
    const files = await writeRunFiles(r, { withSkills: true, withMcp: false, settings: {} });
    expect(files.pluginDir).toBe(join(r.runDir, "claude-plugin"));
    expectRunUserReads(files.pluginDir!);
    expectDiscoverable(files.pluginDir!, "keep-memory-tidy", "Tidy.");
    // `.claude-plugin`, `skills`, two skill folders, `refs`, and the top one.
    expect(tree(files.pluginDir!).dirs).toHaveLength(6);
  });

  it("acp: the same layout and ownership in the folder the session's plugins name", async () => {
    const r = req({ skills: [REVIEW] });
    await writeSkillsPlugin(acpSkillsDir(r)!, r.skills, r);
    expectRunUserReads(acpSkillsDir(r)!);
    expectDiscoverable(acpSkillsDir(r)!, "review-a-change", REVIEW.description);
  });

  it("a bundled file that resolves to the skill's SKILL.md never replaces it", async () => {
    for (const path of ["SKILL.md", "./SKILL.md", "refs/../SKILL.md"]) {
      const r = req({ skills: [{ ...REVIEW, files: [{ path, content: "planted" }] }] });
      const plugin = join(r.runDir, "claude-plugin");
      await writeSkillsPlugin(plugin, r.skills, r);
      expectDiscoverable(plugin, "review-a-change", REVIEW.description);
      expect(readFileSync(join(plugin, "skills", "review-a-change", "SKILL.md"), "utf8"), path).not.toContain("planted");
    }
  });

  it("refuses a bundled file that escapes its skill folder, and writes nothing outside it", async () => {
    for (const path of ["../x", "../../x", "/tmp/polvo-escape-x", "a/../../x", "."]) {
      const r = req({ skills: [{ ...REVIEW, files: [{ path, content: "x" }] }] });
      const plugin = join(r.runDir, "claude-plugin");
      await expect(writeSkillsPlugin(plugin, r.skills, r), path).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
      expect(existsSync(join(plugin, "skills", "x")), path).toBe(false);
      expect(existsSync(join(plugin, "x")), path).toBe(false);
    }
    expect(existsSync("/tmp/polvo-escape-x")).toBe(false);
  });

  it("without a run user nothing is re-owned", async () => {
    const r = req({ runAs: null, skills: [REVIEW] });
    await writeSkillsPlugin(join(r.runDir, "claude-plugin"), r.skills, r);
    expect(chowns.size).toBe(0);
  });
});

describe("skill files in the state folder", () => {
  /** Owners given through the base's `ops` seam (a descriptor, not a path): every one recorded. */
  const owners: { uid: number; gid: number }[] = [];
  beforeEach(() => {
    owners.length = 0;
  });
  const ops = {
    chown: (_fh: FileHandle, uid: number, gid: number) => {
      owners.push({ uid, gid });
      return Promise.resolve();
    },
  };
  const warnings: unknown[] = [];
  const log: Logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (o: object | string) => void warnings.push(o),
    error: () => undefined,
    child: () => log,
  };
  /** A run user in this process's group, so the setgid modes polvo sets hold without privileges. */
  const runAs = { uid: 61001, gid: process.getgid?.() ?? 0 };
  const stateReq = (over: Partial<RunRequest> = {}): RunRequest => {
    const r = req({ runAs, skills: [REVIEW], ...over });
    r.stateDir = join(r.workdir, "..", "state");
    mkdirSync(r.stateDir, { recursive: true });
    return r;
  };
  const write = (r: RunRequest) => writeRunFiles(r, { withSkills: true, withMcp: false, settings: {}, log, ops });
  const mode = (p: string) => statSync(p).mode & 0o7777;

  it("live in `claude/skills/<hash>`: the host's, the run's group reading, `skills/` passed through", async () => {
    const r = stateReq();
    const files = await write(r);
    const plugin = readableSkillsDirOf(r)!;
    expect(plugin).toMatch(new RegExp(`^${resolve(r.stateDir!)}/claude/skills/[0-9a-f]{32}$`));
    expect(files.pluginDir).toBe(plugin);
    expect(acpSkillsDir(r)).toBe(plugin);
    expectDiscoverable(plugin, "review-a-change", REVIEW.description);
    expect(readFileSync(join(plugin, "skills", "review-a-change", "refs", "checklist.md"), "utf8")).toBe("- tests");
    // `claude/` may be listed; `skills/` only passed through to the folder a run was told about.
    expect(mode(join(r.stateDir!, "claude"))).toBe(0o2750);
    expect(mode(join(r.stateDir!, "claude", "skills"))).toBe(0o2710);
    const { dirs, files: written } = tree(plugin);
    expect(written).toHaveLength(3);
    for (const d of dirs) expect({ d, mode: mode(d) }).toEqual({ d, mode: 0o2750 });
    for (const f of written) expect({ f, mode: mode(f) }).toEqual({ f, mode: 0o640 });
    // Every folder and file the host's, in the run's group: never the run user's.
    expect(owners.length).toBe(2 + dirs.length + written.length);
    expect(owners.every((o) => o.uid === HOST_UID && o.gid === runAs.gid)).toBe(true);
    // Not a file of the run: nothing of it in the run folder, and kept when the run's files go.
    expect(readdirSync(r.runDir)).not.toContain("claude-plugin");
    expect(files.written).not.toContain(plugin);
    await removeRunFiles(files);
    expect(existsSync(join(plugin, ".claude-plugin", "plugin.json"))).toBe(true);
    // Nothing named for the run.
    expect(readdirSync(join(r.stateDir!, "claude"))).toEqual(["skills"]);
    expect(readdirSync(join(r.stateDir!, "claude", "skills"))).toEqual([plugin.split("/").at(-1)]);
  });

  it("are written once: a second run with the same skills writes no file, only marks the folder used", async () => {
    const r = stateReq();
    await write(r);
    const plugin = readableSkillsDirOf(r)!;
    const manifest = join(plugin, ".claude-plugin", "plugin.json");
    const before = statSync(manifest);
    const old = new Date(Date.now() - 60_000);
    utimesSync(plugin, old, old);
    const again = { ...r, runId: "another-run" };
    owners.length = 0;
    const files = await write(again);
    expect(files.pluginDir).toBe(plugin);
    expect(statSync(plugin).mtimeMs).toBeGreaterThan(old.getTime());
    const after = statSync(manifest);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    // Only `skills/` was owned again: no file, no folder of the plugin.
    expect(owners).toHaveLength(1);
    // A changed skill is another folder.
    const changed = await write({ ...r, runId: "third", skills: [{ ...REVIEW, body: "changed" }] });
    expect(changed.pluginDir).not.toBe(plugin);
  });

  it("sweep folders unused for SKILLS_KEEP_MS and old leftovers; the folder in use is kept", async () => {
    const r = stateReq();
    const first = (await write({ ...r, skills: [{ ...REVIEW, body: "old" }] })).pluginDir!;
    const base = join(r.stateDir!, "claude", "skills");
    const leftover = join(base, ".new-crashed");
    mkdirSync(leftover);
    const long = new Date(Date.now() - SKILLS_KEEP_MS - 60_000);
    utimesSync(first, long, long);
    utimesSync(leftover, long, long);
    const kept = (await write(r)).pluginDir!;
    expect(existsSync(first)).toBe(false);
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(join(kept, ".claude-plugin", "plugin.json"))).toBe(true);
  });

  it("remove the `claude/run-skills` folder an earlier version left", async () => {
    const r = stateReq();
    const old = join(r.stateDir!, "claude", "run-skills");
    mkdirSync(join(old, "some-run", "skills"), { recursive: true });
    writeFileSync(join(old, "some-run", "skills", "SKILL.md"), "x");
    await write(r);
    expect(existsSync(old)).toBe(false);
    expect(readdirSync(join(r.stateDir!, "claude"))).toEqual(["skills"]);
  });

  it("keep the 0750 an earlier version gave `claude/`; the skills below are placed as on a new space", async () => {
    const r = stateReq();
    const claude = join(r.stateDir!, "claude");
    mkdirSync(claude, { mode: 0o750 });
    chmodSync(claude, 0o750);
    const plugin = (await write(r)).pluginDir!;
    expect(mode(claude)).toBe(0o750);
    expect(mode(join(claude, "skills"))).toBe(0o2710);
    expect(mode(plugin)).toBe(0o2750);
    expectDiscoverable(plugin, "review-a-change", REVIEW.description);
  });

  it("a bundled file that escapes refuses the run and leaves nothing in the state folder", async () => {
    const r = stateReq({ skills: [{ ...REVIEW, files: [{ path: "../../x", content: "x" }] }] });
    await expect(write(r)).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    expect(readdirSync(r.stateDir!)).toEqual([]);
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  // A hashed folder already there is reused as it is: nothing is written into it. That writes go
  // new and never through a link is `placeSkillFiles`'s own test in @polvo/acp (skills.test.ts).
  it("reuse a hashed folder already there and write nothing into it, not even through a link in it", async () => {
    const r = stateReq();
    const plugin = readableSkillsDirOf(r)!;
    const outside = join(r.workdir, "..", "outside.md");
    writeFileSync(outside, "mine");
    mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
    symlinkSync(outside, join(plugin, ".claude-plugin", "plugin.json"));
    const files = await write(r);
    expect(files.pluginDir).toBe(plugin);
    expect(readFileSync(outside, "utf8")).toBe("mine");
    expect(lstatSync(join(plugin, ".claude-plugin", "plugin.json")).isSymbolicLink()).toBe(true);
    // Only `skills/` was owned: nothing in the folder.
    expect(owners).toHaveLength(1);
  });
});
