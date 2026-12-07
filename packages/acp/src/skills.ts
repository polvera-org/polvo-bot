// An agent's skills (`req.skills`) as SKILL.md folders, for an agent that loads
// `<folder>/.agents/skills/<name>/SKILL.md` from every folder of its session's
// `additionalDirectories` (`AcpProfile.skills: "extraRoot"`). Probed 2026-11-26 on Codex 0.171.0
// through adapter 2.12.0 (`refreshSkills` sets Codex's skill extra roots from them) and on
// Antigravity 1.5.17: a skill planted there is listed, its SKILL.md read and followed, on
// session/new and on session/resume alike, and a folder dropped on the next resume takes its
// skills with it.
//
// Pure: paths and text only. `local.ts` writes the folder, `session.ts` adds it to the session.
// The folder lives in the space's state folder, not the run's: Codex reads a file with a shell
// command the host is asked about, and the host refuses any request naming the run's folder
// (bridge, "polvo's run folder"). Its name is a hash of what is in it, so a run with the same
// skills finds the same path (the agent's skill list, and the prompt cache, stay as they were),
// runs of other agents of the space never share one that differs, and a changed or removed skill
// is a new folder without the old one.
import { isAbsolute, join, relative, resolve } from "node:path";

import { sha256Hex } from "@polvo/base/node";
import type { RunRequest, RunSkill } from "@polvo/kernel";

import { AcpError } from "./errors.js";
import type { AcpProfile } from "./profile.js";

/** Under `<stateDir>/<profile id>/`: one folder per distinct set of skills. */
export const SKILLS_STATE_DIR = "skills";
/** Where in the root the agent looks: `<root>/.agents/skills/<name>/SKILL.md`. */
export const SKILLS_IN_ROOT = join(".agents", "skills");

/** Skill directory names the CLIs accept: lowercase, digits and hyphens. */
export function skillDirName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "skill";
}

/** SKILL.md with front matter. JSON strings are valid YAML scalars, so values are quoted that way. */
export function skillMarkdown(skill: RunSkill, dirName: string): string {
  return [
    "---",
    `name: ${dirName}`,
    `description: ${JSON.stringify(skill.description.replace(/\s+/g, " ").trim())}`,
    "---",
    "",
    skill.body.trimEnd(),
    "",
  ].join("\n");
}

export interface SkillFile {
  /** Relative to the root: `.agents/skills/<name>/SKILL.md`, `.agents/skills/<name>/<file>`. */
  path: string;
  content: string;
}

/** A stand-in for a skill folder: bundled paths are checked against it, as Claude's `insideDir` does. */
const SKILL_DIR = resolve("/", "skill");

/** A bundled file's path inside its skill folder, normalised, or a refusal when it escapes. */
function bundledPath(path: string): string {
  const target = resolve(SKILL_DIR, path);
  const rel = relative(SKILL_DIR, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || resolve(SKILL_DIR, rel) !== target)
    throw new AcpError("bad_path", `skill file "${path}" escapes its skill directory`);
  return rel;
}

/**
 * Every file of the skills, under `dir` in the root (the Claude plugin passes `skills`): one folder
 * per skill named by `skillDirName` (`-2`, `-3` for a repeat), its SKILL.md, then its bundled
 * files (a bundled SKILL.md is skipped). Throws `AcpError("bad_path")` on a file that escapes.
 */
export function skillFiles(skills: RunSkill[], dir: string = SKILLS_IN_ROOT): SkillFile[] {
  const used = new Set<string>();
  const files: SkillFile[] = [];
  for (const skill of skills) {
    let name = skillDirName(skill.name);
    for (let i = 2; used.has(name); i += 1) name = `${skillDirName(skill.name)}-${i}`;
    used.add(name);
    const folder = join(dir, name);
    files.push({ path: join(folder, "SKILL.md"), content: skillMarkdown(skill, name) });
    for (const f of skill.files ?? []) {
      const rel = bundledPath(f.path);
      // Compared once normalised: "./SKILL.md" or "x/../SKILL.md" must not replace it either.
      if (rel === "SKILL.md") continue;
      files.push({ path: join(folder, rel), content: f.content });
    }
  }
  return files;
}

/** Whether the run gets its skills from the base: never a summary or untrusted run, as on Claude. */
export function acpHasSkills(req: RunRequest, profile: Pick<AcpProfile, "skills">): boolean {
  return (
    profile.skills === "extraRoot" &&
    req.skills.length > 0 &&
    req.purpose !== "summary" &&
    req.profile !== "untrusted" &&
    req.stateDir !== undefined
  );
}

/**
 * The folder that holds `files`: `<stateDir>/<harnessId>/skills/<hash>`, the hash of every file
 * (path and content). The same files, the same folder, for every run of the space.
 */
export function skillsRootOf(stateDir: string, harnessId: string, files: SkillFile[]): string {
  const key = sha256Hex(JSON.stringify(files)).slice(0, 32);
  return join(stateDir, harnessId, SKILLS_STATE_DIR, key);
}

/**
 * The run's skills folder (the session's extra root), or null: `skillsRootOf` the profile's id.
 * Throws as `skillFiles` does.
 */
export function acpSkillsRoot(req: RunRequest, profile: Pick<AcpProfile, "id" | "skills">): string | null {
  if (!acpHasSkills(req, profile)) return null;
  return skillsRootOf(req.stateDir!, profile.id, skillFiles(req.skills));
}
