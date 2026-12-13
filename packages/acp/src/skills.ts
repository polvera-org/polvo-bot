// An agent's skills (`req.skills`) as SKILL.md folders, for an agent that loads
// `<folder>/.agents/skills/<name>/SKILL.md` from every folder of its session's
// `additionalDirectories` (`AcpProfile.skills: "extraRoot"`). Probed 2026-11-26 on Codex 0.171.0
// through adapter 2.12.0 (`refreshSkills` sets Codex's skill extra roots from them) and on
// Antigravity 1.5.17: a skill planted there is listed, its SKILL.md read and followed, on
// session/new and on session/resume alike, and a folder dropped on the next resume takes its
// skills with it.
//
// `AcpProfile.skills: "index"` (crabagent, #488): for an agent that loads no skills itself. The
// same folder is staged and added to the session, and `skillsIndex` (each skill's name, the path
// of its SKILL.md and its description) is appended to the run's instructions; the agent reads a
// SKILL.md with its own file tool. Bodies are not inlined. The index is a function of the folder's
// path and the skills, so it is the same bytes whenever the folder is the same.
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
import { isAuxiliaryPurpose, type RunRequest, type RunSkill } from "@polvo/kernel";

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

/** A skill's description on one line, as SKILL.md's front matter and the index carry it. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Each skill's folder name, in order: `skillDirName`, with `-2`, `-3` for a repeat. */
function skillDirNames(skills: RunSkill[]): string[] {
  const used = new Set<string>();
  return skills.map((skill) => {
    let name = skillDirName(skill.name);
    for (let i = 2; used.has(name); i += 1) name = `${skillDirName(skill.name)}-${i}`;
    used.add(name);
    return name;
  });
}

/** SKILL.md with front matter. JSON strings are valid YAML scalars, so values are quoted that way. */
export function skillMarkdown(skill: RunSkill, dirName: string): string {
  return [
    "---",
    `name: ${dirName}`,
    `description: ${JSON.stringify(oneLine(skill.description))}`,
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
  const names = skillDirNames(skills);
  const files: SkillFile[] = [];
  for (const [i, skill] of skills.entries()) {
    const name = names[i]!;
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
    profile.skills !== undefined &&
    req.skills.length > 0 &&
    !isAuxiliaryPurpose(req.purpose) &&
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

type SkillsProfile = Pick<AcpProfile, "id" | "skills" | "skillsStateDir">;

/**
 * The run's skills folder (the session's extra root), or null: `skillsRootOf` the profile's
 * `skillsStateDir`, else its id. Throws as `skillFiles` does.
 */
export function acpSkillsRoot(req: RunRequest, profile: SkillsProfile): string | null {
  if (!acpHasSkills(req, profile)) return null;
  return skillsRootOf(req.stateDir!, profile.skillsStateDir ?? profile.id, skillFiles(req.skills));
}

/** The index's first line: what the agent does with a skill. */
export const SKILLS_INDEX_HEAD =
  "Your skills are below. Before you use one, read its SKILL.md with your file tool and follow it. A path a SKILL.md names is relative to its folder.";

/**
 * The longest description the index carries, in characters (code points): it is in the system
 * prompt of every run, so a long one is cut there and read whole in its SKILL.md.
 */
export const SKILLS_INDEX_DESCRIPTION_MAX = 300;

/** A description as the index carries it: one line, cut to the limit with `…`, never inside a character. */
function indexedDescription(text: string): string {
  const chars = Array.from(oneLine(text));
  return chars.length <= SKILLS_INDEX_DESCRIPTION_MAX ? chars.join("") : `${chars.slice(0, SKILLS_INDEX_DESCRIPTION_MAX - 1).join("")}…`;
}

/**
 * The skills of the folder at `root` (`skillsRootOf`) for the run's instructions: one line per
 * skill, `- <folder name> (<its SKILL.md>): <description>` (`indexedDescription`), in the order `skillFiles` writes them.
 */
export function skillsIndex(root: string, skills: RunSkill[]): string {
  const names = skillDirNames(skills);
  const lines = skills.map((skill, i) => {
    const description = indexedDescription(skill.description);
    const path = join(root, SKILLS_IN_ROOT, names[i]!, "SKILL.md");
    return `- ${names[i]} (${path})${description ? `: ${description}` : ""}`;
  });
  return [SKILLS_INDEX_HEAD, ...lines].join("\n");
}

/**
 * The run's skills index for an `index` agent (`skillsIndex` of `acpSkillsRoot`), or null: no
 * folder, or an agent that finds its skills in the folder itself. Throws as `skillFiles` does.
 */
export function acpSkillsIndex(req: RunRequest, profile: SkillsProfile): string | null {
  if (profile.skills !== "index") return null;
  const root = acpSkillsRoot(req, profile);
  return root ? skillsIndex(root, req.skills) : null;
}
