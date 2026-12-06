// An agent's skills for a profile with `skills: "extraRoot"`: the SKILL.md folders as Claude lays
// them out, written under the space's state folder (never the run's), the host's and only
// readable by the run's group, one folder per set of skills (a change is a new folder, the same
// skills the same path), old folders swept, none for a summary or untrusted run, and the folder
// handed to the agent as a session folder on new and resume.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import { isCodedError } from "@polvo/base";
import { isErrno } from "@polvo/base/node";
import type { RunAs, RunRequest, RunSkill } from "@polvo/kernel";
import { collectRun, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { prepareAcpRun } from "../src/local.js";
import {
  SKILLS_KEEP_MS,
  acpSkillsRoot,
  createAcpHarness,
  placeSkillFiles,
  skillFiles,
  skillsRootOf,
  type AcpProfile,
} from "../src/index.js";
import { FAKE_ACP_TURNS, fakeAcpRecord, fakeAcpRequest } from "../src/testing.js";
import { TEST_PROFILE, testOptions } from "./support.js";

/** The next `randomUUID` (the temporary folder's name), when a test sets it; used once. */
const uuid = vi.hoisted(() => ({ next: null as string | null }));
vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return {
    ...crypto,
    randomUUID: () => {
      const fixed = uuid.next;
      uuid.next = null;
      return (fixed ?? crypto.randomUUID()) as ReturnType<typeof crypto.randomUUID>;
    },
  };
});

const PROFILE: AcpProfile = { ...TEST_PROFILE, skills: "extraRoot" };
const made: RunRequest[] = [];
const states: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  for (const s of states) rmSync(s, { recursive: true, force: true });
});

const RESEARCH: RunSkill = {
  name: "Research brief",
  description: "Write a research brief.\nUse when asked to research.",
  body: "Read the sources, then write.\n",
  files: [{ path: "templates/brief.md", content: "# Brief" }],
};
const TIDY: RunSkill = { name: "Keep memory tidy", description: "Tidy the memory folder.", body: "Merge duplicates." };

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "polvo-acp-state-"));
  states.push(dir);
  return dir;
}

function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest({ stateDir: stateDir(), skills: [RESEARCH, TIDY], ...over });
  made.push(r);
  return r;
}

/** A run user with this process's group, so the modes polvo sets hold without privileges. */
const fakeRunAs = (): RunAs => ({ uid: 12345, gid: process.getgid?.() ?? 0 });
const mode = (p: string) => statSync(p).mode & 0o7777;
const prepare = (r: RunRequest, profile: AcpProfile = PROFILE, chown?: (fh: FileHandle, uid: number, gid: number) => Promise<void>) =>
  prepareAcpRun({ req: r, profile, options: testOptions(), auth: { kind: "none" }, ...(chown ? { ops: { chown } } : {}) });
const skillsBase = (r: RunRequest) => join(r.stateDir!, PROFILE.id, "skills");

describe("skillFiles", () => {
  it("lays skills out as Claude's plugin does: slug folders, front matter, bundled files", () => {
    const files = skillFiles([RESEARCH, TIDY, { ...TIDY, files: [{ path: "SKILL.md", content: "ignored" }] }]);
    expect(files.map((f) => f.path)).toEqual([
      ".agents/skills/research-brief/SKILL.md",
      ".agents/skills/research-brief/templates/brief.md",
      ".agents/skills/keep-memory-tidy/SKILL.md",
      ".agents/skills/keep-memory-tidy-2/SKILL.md",
    ]);
    expect(files[0]!.content).toBe(
      '---\nname: research-brief\ndescription: "Write a research brief. Use when asked to research."\n---\n\nRead the sources, then write.\n',
    );
    expect(files[3]!.content).toContain("name: keep-memory-tidy-2\n");
  });

  it("skips a bundled file that resolves to the skill's SKILL.md, however it is spelt", () => {
    for (const path of ["SKILL.md", "./SKILL.md", "templates/../SKILL.md"]) {
      const files = skillFiles([{ ...TIDY, files: [{ path, content: "planted" }] }]);
      expect(files.map((f) => f.path), path).toEqual([".agents/skills/keep-memory-tidy/SKILL.md"]);
      expect(files[0]!.content, path).not.toContain("planted");
    }
  });

  it("refuses a bundled file that escapes its skill folder", () => {
    for (const path of ["../x", "/etc/passwd", "a/../../x", "."])
      expect(() => skillFiles([{ ...TIDY, files: [{ path, content: "x" }] }])).toThrow(/escapes its skill directory/);
  });

  it("puts the skill folders where it is told inside the root; the default is `.agents/skills`", () => {
    const files = skillFiles([RESEARCH, TIDY], "skills");
    expect(files.map((f) => f.path)).toEqual([
      "skills/research-brief/SKILL.md",
      "skills/research-brief/templates/brief.md",
      "skills/keep-memory-tidy/SKILL.md",
    ]);
    expect(files.map((f) => f.content)).toEqual(skillFiles([RESEARCH, TIDY]).map((f) => f.content));
  });
});

describe("skillsRootOf", () => {
  it("is `<stateDir>/<harness id>/skills/<hash of the files>`, as the base's own folder", () => {
    const a = req();
    const files = skillFiles(a.skills);
    expect(skillsRootOf(a.stateDir!, PROFILE.id, files)).toBe(acpSkillsRoot(a, PROFILE));
    const other = skillsRootOf("/state", "claude", files);
    expect(other).toMatch(/^\/state\/claude\/skills\/[0-9a-f]{32}$/);
    expect(skillsRootOf("/state", "claude", skillFiles([RESEARCH]))).not.toBe(other);
  });
});

describe("acpSkillsRoot", () => {
  it("is a folder of the space's state named for the skills: the same skills, the same path", () => {
    const a = req();
    const root = acpSkillsRoot(a, PROFILE)!;
    expect(root.startsWith(join(a.stateDir!, "test-acp", "skills") + "/")).toBe(true);
    expect(acpSkillsRoot({ ...a, runId: "another" }, PROFILE)).toBe(root);
    expect(acpSkillsRoot({ ...a, skills: [RESEARCH] }, PROFILE)).not.toBe(root);
    expect(acpSkillsRoot({ ...a, skills: [{ ...TIDY, body: "changed" }, RESEARCH] }, PROFILE)).not.toBe(root);
  });

  it("is null for a summary or untrusted run, no skills, no state folder, or a profile without skills", () => {
    const a = req();
    expect(acpSkillsRoot({ ...a, purpose: "summary" }, PROFILE)).toBeNull();
    expect(acpSkillsRoot({ ...a, profile: "untrusted" }, PROFILE)).toBeNull();
    expect(acpSkillsRoot({ ...a, skills: [] }, PROFILE)).toBeNull();
    const noState: RunRequest = { ...a };
    delete noState.stateDir;
    expect(acpSkillsRoot(noState, PROFILE)).toBeNull();
    expect(acpSkillsRoot(a, TEST_PROFILE)).toBeNull();
  });
});

describe("writing the skills", () => {
  it("writes them where the profile says, the host's, the run's group reading only", async () => {
    const r = { ...req(), runAs: fakeRunAs() };
    const owners: number[] = [];
    const chown = (_fh: FileHandle, uid: number) => {
      owners.push(uid);
      return Promise.resolve();
    };
    const { prepared } = await prepare(r, PROFILE, chown);
    const root = acpSkillsRoot(r, PROFILE)!;
    const skill = join(root, ".agents", "skills", "research-brief");
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toContain('description: "Write a research brief. Use when asked to research."');
    expect(readFileSync(join(skill, "templates", "brief.md"), "utf8")).toBe("# Brief");
    expect(readdirSync(join(root, ".agents", "skills")).sort()).toEqual(["keep-memory-tidy", "research-brief"]);
    for (const d of [join(r.stateDir!, "test-acp"), skillsBase(r), root, join(root, ".agents"), skill, join(skill, "templates")])
      expect(mode(d)).toBe(0o2750);
    expect(mode(join(skill, "SKILL.md"))).toBe(0o640);
    expect(mode(join(skill, "templates", "brief.md"))).toBe(0o640);
    // Owned by the host, never by the run user.
    expect(owners.length).toBeGreaterThan(0);
    expect(owners.every((uid) => uid === process.getuid?.())).toBe(true);
    // Kept after the run: another run with the same skills uses it.
    await prepared.cleanup();
    expect(existsSync(join(skill, "SKILL.md"))).toBe(true);
  });

  it("a changed set is a new folder without the removed skill; the same set reuses its folder", async () => {
    const r = req();
    await prepare(r);
    const first = acpSkillsRoot(r, PROFILE)!;
    const fewer = { ...r, runId: "run-2", skills: [RESEARCH] };
    await prepare(fewer);
    const second = acpSkillsRoot(fewer, PROFILE)!;
    expect(second).not.toBe(first);
    expect(readdirSync(join(second, ".agents", "skills"))).toEqual(["research-brief"]);
    const old = new Date(Date.now() - 60_000);
    utimesSync(first, old, old);
    await prepare({ ...r, runId: "run-3" });
    expect(statSync(first).mtimeMs).toBeGreaterThan(old.getTime());
    expect(readdirSync(skillsBase(r)).sort()).toEqual([first, second].map((p) => p.slice(skillsBase(r).length + 1)).sort());
  });

  it("sweeps folders no run used for a week, and leftovers of a write that never finished", async () => {
    const r = req();
    await prepare({ ...r, skills: [TIDY] });
    const stale = acpSkillsRoot({ ...r, skills: [TIDY] }, PROFILE)!;
    const leftover = join(skillsBase(r), ".new-crashed");
    mkdirSync(leftover);
    const long = new Date(Date.now() - SKILLS_KEEP_MS - 60_000);
    utimesSync(stale, long, long);
    utimesSync(leftover, long, long);
    await prepare(r);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(acpSkillsRoot(r, PROFILE)!)).toBe(true);
  });

  it("writes nothing for a summary or untrusted run, or without skills", async () => {
    for (const over of [{ purpose: "summary" as const }, { profile: "untrusted" as const }, { skills: [] }]) {
      const r = req(over);
      await prepare(r);
      expect(existsSync(join(r.stateDir!, "test-acp"))).toBe(false);
    }
  });

  it("a skill file that escapes refuses the run", async () => {
    const r = req({ skills: [{ ...TIDY, files: [{ path: "../../x", content: "x" }] }] });
    await expect(prepare(r)).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
  });

  it("refuses a skills folder inside one of the agent's writable homes", async () => {
    const r = req();
    const homes: AcpProfile = { ...PROFILE, homes: (q) => ({ env: {}, args: [], make: [join(q.stateDir!, "test-acp")], perRun: [] }) };
    await expect(prepare(r, homes)).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
  });
});

describe("placeSkillFiles", () => {
  const FILES = [
    { path: "a/one.md", content: "one" },
    { path: "a/b/two.md", content: "two" },
  ];
  const log = testOptions().log;
  const place = (root: string, o: { parentMode?: number; runAs?: RunAs } = {}) =>
    placeSkillFiles({
      root,
      files: FILES,
      req: { runAs: o.runAs ?? null, runId: "r1" },
      log,
      ...(o.parentMode !== undefined ? { parentMode: o.parentMode } : {}),
      ops: { chown: () => Promise.resolve() },
    });

  it("writes the files under the root; the root's parent gets `parentMode`, the folders above it 2750", async () => {
    const state = stateDir();
    const root = skillsRootOf(state, "claude", FILES);
    await place(root, { parentMode: 0o2710, runAs: fakeRunAs() });
    expect(readFileSync(join(root, "a", "b", "two.md"), "utf8")).toBe("two");
    expect(mode(join(state, "claude"))).toBe(0o2750);
    expect(mode(join(state, "claude", "skills"))).toBe(0o2710);
    for (const d of [root, join(root, "a"), join(root, "a", "b")]) expect(mode(d)).toBe(0o2750);
    expect(mode(join(root, "a", "one.md"))).toBe(0o640);
  });

  it("the root's parent is 2750 by default", async () => {
    const state = stateDir();
    const root = skillsRootOf(state, "claude", FILES);
    await place(root);
    expect(mode(join(state, "claude", "skills"))).toBe(0o2750);
  });

  it("a root already there is marked used and not written again", async () => {
    const state = stateDir();
    const root = skillsRootOf(state, "claude", FILES);
    await place(root);
    const file = join(root, "a", "one.md");
    const old = new Date(Date.now() - 60_000);
    utimesSync(root, old, old);
    const written = statSync(file).mtimeMs;
    await place(root);
    expect(statSync(root).mtimeMs).toBeGreaterThan(old.getTime());
    expect(statSync(file).mtimeMs).toBe(written);
  });

  it("sweeps the root's old siblings, never the root", async () => {
    const state = stateDir();
    const root = skillsRootOf(state, "claude", FILES);
    const stale = join(dirname(root), "0".repeat(32));
    mkdirSync(stale, { recursive: true });
    const long = new Date(Date.now() - SKILLS_KEEP_MS - 60_000);
    utimesSync(stale, long, long);
    await place(root);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(join(root, "a", "one.md"))).toBe(true);
  });

  it("never writes through a link planted at a file's place in the temporary folder", async () => {
    const state = stateDir();
    const root = skillsRootOf(state, "claude", FILES);
    const fixed = "00000000-0000-4000-8000-000000000000";
    const tmp = join(dirname(root), `.new-${fixed}`);
    mkdirSync(join(tmp, "a"), { recursive: true });
    const outside = join(state, "outside.md");
    writeFileSync(outside, "mine");
    symlinkSync(outside, join(tmp, "a", "one.md"));
    uuid.next = fixed;
    // O_EXCL refuses any entry at the place (EEXIST); O_NOFOLLOW alone would refuse the link (ELOOP).
    await expect(place(root)).rejects.toSatisfy((e: unknown) => isErrno(e, "EEXIST", "ELOOP"));
    expect(uuid.next).toBeNull();
    expect(readFileSync(outside, "utf8")).toBe("mine");
    expect(existsSync(root)).toBe(false);
    expect(existsSync(tmp)).toBe(false);
  });
});

describe("the session", () => {
  const request = (over: Partial<RunRequest> = {}) =>
    fakeAcpRequest({ profile: PROFILE, turn: FAKE_ACP_TURNS.reply, made, request: { stateDir: stateDir(), skills: [RESEARCH], ...over } });
  const run = async (r: RunRequest) => {
    const h = createAcpHarness(PROFILE, testOptions());
    return collectRun(await (r.conversationId ? h.resume(r) : h.start(r)));
  };
  const opened = (r: RunRequest) =>
    fakeAcpRecord(r).find((m) => ["session/new", "session/resume", "session/load"].includes(m.method as string))!.params as Record<string, unknown>;

  it("adds the skills folder after the extra folders, on new and on resume", async () => {
    const fresh = request({ extraDirs: ["/tmp/other"] });
    await run(fresh);
    const root = acpSkillsRoot(fresh, PROFILE)!;
    expect(opened(fresh).additionalDirectories).toEqual(["/tmp/other", root]);
    expect(existsSync(join(root, ".agents", "skills", "research-brief", "SKILL.md"))).toBe(true);
    const resumed = request({ conversationId: "sess-earlier" });
    await run(resumed);
    expect(opened(resumed).additionalDirectories).toEqual([acpSkillsRoot(resumed, PROFILE)]);
  });

  it("gives none to a summary run, nor without skills", async () => {
    for (const over of [{ purpose: "summary" as const }, { skills: [] }]) {
      const r = request(over);
      await run(r);
      expect(opened(r).additionalDirectories).toBeUndefined();
    }
  });
});
