// Per-run files: the CLI's config directory (CURSOR_CONFIG_DIR, holding cli-config.json) and the
// skills. Nothing goes into the checkout or into ~/.cursor. No file holds a secret: the API key
// travels in the env, and no MCP config is written (app tools are off, see permissions.ts).
import { createHash } from "node:crypto";
import { chmod, chown, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { RunRequest, RunSkill } from "@polvo/kernel";

const FILE_MODE = 0o640;
const DIR_MODE = 0o750;
// The CLI writes into its config dir as the run user: it replaces cli-config.json (temp file +
// rename) on every start and keeps chats, projects/ (trust) and statsig-cache.json there. So the
// dir is the host's, shared with the run's group and writable by it (setgid keeps new entries in
// that group). The agent's own Write tool is still denied there (permissions.ts).
const CONFIG_DIR_MODE = 0o2770;

export interface RunFiles {
  /** CURSOR_CONFIG_DIR and CURSOR_DATA_DIR for the run. */
  configDir: string;
  skillsDir: string | null;
  /** Skill name, its description and the path of its SKILL.md, for the prompt. */
  skills: { name: string; description: string; path: string }[];
  /** Paths to remove at the end. */
  written: string[];
}

async function own(path: string, req: RunRequest, mode: number): Promise<void> {
  await chmod(path, mode);
  if (req.runAs && typeof process.getuid === "function")
    await chown(path, process.getuid(), req.runAs.gid);
}

/** Owner = the host, group = the run's, then the mode (chown first: it may clear setgid). */
async function shareWithRun(path: string, req: RunRequest, mode: number): Promise<void> {
  await mkdir(path, { recursive: true, mode });
  if (req.runAs && typeof process.getuid === "function")
    await chown(path, process.getuid(), req.runAs.gid);
  await chmod(path, mode);
}

async function writePrivate(path: string, content: string, req: RunRequest): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: DIR_MODE });
  await writeFile(path, content, { mode: FILE_MODE });
  await own(path, req, FILE_MODE);
}

/**
 * Where the CLI keeps its config and chats for a run. Chats live under
 * `<config dir>/chats/<md5 of the cwd>/<chat id>` (read from the 2025.09.12 bundle), so a run
 * that can be resumed needs a directory that outlives it: one per checkout under the space's
 * harness HOME. A run that cannot be resumed gets one inside its runDir, removed at the end.
 */
export function configDirFor(req: RunRequest, persistent: boolean): string {
  if (!persistent) return join(req.runDir, "cursor-config");
  const key = createHash("sha256").update(resolve(req.workdir)).digest("hex").slice(0, 16);
  return join(req.home, ".polvo", "cursor", key);
}

export function skillDirName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "skill";
}

function insideDir(root: string, path: string): string {
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || rel.startsWith(sep) || resolve(root, rel) !== target)
    throw new Error(`skill file "${path}" escapes its skill directory`);
  return target;
}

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

/** Writes the run's files. `config` is built once the paths are known. Throws on a bad skill path. */
export async function writeRunFiles(
  req: RunRequest,
  o: {
    persistentConfig: boolean;
    withSkills: boolean;
    config: (paths: { configDir: string; skillsDir: string | null }) => object;
  },
): Promise<RunFiles> {
  const configDir = configDirFor(req, o.persistentConfig);
  const withSkills = o.withSkills && req.skills.length > 0;
  const files: RunFiles = {
    configDir,
    skillsDir: withSkills ? join(req.runDir, "cursor-skills") : null,
    skills: [],
    written: [],
  };
  try {
    if (!o.persistentConfig) files.written.push(configDir);
    await shareWithRun(configDir, req, CONFIG_DIR_MODE);
    const configFile = join(configDir, "cli-config.json");
    if (o.persistentConfig) files.written.push(configFile);
    await writePrivate(
      configFile,
      `${JSON.stringify(o.config({ configDir, skillsDir: files.skillsDir }), null, 2)}\n`,
      req,
    );
    if (files.skillsDir) {
      files.written.push(files.skillsDir);
      const used = new Set<string>();
      for (const skill of req.skills) {
        let name = skillDirName(skill.name);
        for (let i = 2; used.has(name); i += 1) name = `${skillDirName(skill.name)}-${i}`;
        used.add(name);
        const root = join(files.skillsDir, name);
        await writePrivate(join(root, "SKILL.md"), skillMarkdown(skill, name), req);
        for (const f of skill.files ?? []) {
          if (f.path === "SKILL.md") continue;
          await writePrivate(insideDir(root, f.path), f.content, req);
        }
        files.skills.push({
          name: skill.name,
          description: skill.description,
          path: join(root, "SKILL.md"),
        });
      }
      await own(files.skillsDir, req, DIR_MODE);
    }
  } catch (err) {
    await removeRunFiles(files);
    throw err;
  }
  return files;
}

/**
 * Best effort: the run user may have left folders the host cannot empty (its umask), and a
 * cleanup error must not turn a finished run into a failed one.
 */
export async function removeRunFiles(files: RunFiles): Promise<void> {
  for (const p of files.written.splice(0))
    await rm(p, { recursive: true, force: true }).catch(() => undefined);
}
