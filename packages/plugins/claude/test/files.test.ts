// The skills plugin as the run user finds it under users isolation: every folder the host's and
// the run's group (0750), every file the run user's (0600), one folder per skill named for it.
// `chown` is recorded, not done: the test runs as any user.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { isCodedError } from "@polvo/base";
import type { RunRequest } from "@polvo/kernel";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { acpSkillsDir } from "../src/acp.js";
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

  it("in the state folder: the plugin and its shared parents are the host's, the run's group may only pass", async () => {
    const r = req({ skills: [REVIEW] });
    r.stateDir = join(r.workdir, "..", "state");
    mkdirSync(r.stateDir);
    const files = await writeRunFiles(r, { withSkills: true, withMcp: false, settings: {} });
    const plugin = join(r.stateDir, "claude", "run-skills", r.runId);
    expect(files.pluginDir).toBe(plugin);
    expect(acpSkillsDir(r)).toBe(plugin);
    // Every folder the host's, in the run's group, 0750; every file the host's too, 0640: no run
    // of the space (they share one uid) can change another's copy.
    const { dirs, files: written } = tree(plugin);
    for (const d of dirs) {
      expect({ d, mode: statSync(d).mode & 0o777 }).toEqual({ d, mode: 0o750 });
      expect({ d, owner: chowns.get(d) }).toEqual({ d, owner: { uid: HOST_UID, gid: RUN_AS.gid } });
    }
    expect(written.length).toBe(3);
    for (const f of written) {
      expect({ f, mode: statSync(f).mode & 0o777 }).toEqual({ f, mode: 0o640 });
      expect({ f, owner: chowns.get(f) }).toEqual({ f, owner: { uid: HOST_UID, gid: RUN_AS.gid } });
    }
    expectDiscoverable(plugin, "review-a-change", REVIEW.description);
    // `claude/` may be listed; `run-skills/` only passed through: its names are run ids.
    const parents: [string, number][] = [
      [join(r.stateDir, "claude"), 0o750],
      [join(r.stateDir, "claude", "run-skills"), 0o710],
    ];
    for (const [d, mode] of parents) {
      expect({ d, mode: statSync(d).mode & 0o777 }).toEqual({ d, mode });
      expect({ d, owner: chowns.get(d) }).toEqual({ d, owner: { uid: HOST_UID, gid: RUN_AS.gid } });
    }
    // Nothing of it in the run folder; a stale folder of the same run is replaced, not merged.
    expect(readdirSync(r.runDir)).not.toContain("claude-plugin");
    writeFileSync(join(plugin, "stale.md"), "x");
    await writeRunFiles(r, { withSkills: true, withMcp: false, settings: {} });
    expect(existsSync(join(plugin, "stale.md"))).toBe(false);
    await removeRunFiles(files);
    expect(existsSync(plugin)).toBe(false);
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
  it("are made new: a link planted at a file's place is never written through", async () => {
    const r = req({ skills: [REVIEW] });
    r.stateDir = join(r.workdir, "..", "state");
    const outside = join(r.workdir, "..", "outside.md");
    writeFileSync(outside, "mine");
    const plugin = join(r.stateDir, "p");
    mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
    symlinkSync(outside, join(plugin, ".claude-plugin", "plugin.json"));
    await expect(writeSkillsPlugin(plugin, r.skills, r, { shared: true })).rejects.toThrow();
    expect(readFileSync(outside, "utf8")).toBe("mine");
  });
});
