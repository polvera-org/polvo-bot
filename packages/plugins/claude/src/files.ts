// Per-run files the CLI reads: the settings, the MCP config (holds the bearer token), the agent's instructions
// and the skills plugin. They live in `req.runDir`, never in the checkout (SKL-6); the skills plugin
// lives in the space's state folder instead, where the run may read it (`readableSkillsDirOf`).
import { chmod, chown, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { skillDirName, skillMarkdown } from "@polvo/acp";
import type { RunRequest, RunSkill } from "@polvo/kernel";

import { skillsPluginDirOf } from "./args.js";
import { ClaudeError } from "./errors.js";

const FILE_MODE = 0o600;
const DIR_MODE = 0o750;

/** The plugin name; skills appear to the model as `polvo:<name>`. */
export const SKILLS_PLUGIN_NAME = "polvo";

export interface RunFiles {
  settingsFile: string;
  mcpConfigFile: string | null;
  instructionsFile: string | null;
  pluginDir: string | null;
  /** Top-level paths written, for cleanup. */
  written: string[];
}

/**
 * S-03: a file is the run user's alone (0600, owner = the harness uid), so neither the group nor
 * another uid of the space's group (an untrusted slot) reads the MCP token or the settings. The
 * host still removes it: the folders stay the host's, group-readable only (0750).
 */
async function own(path: string, req: RunRequest, mode: number): Promise<void> {
  await chmod(path, mode);
  if (req.runAs && typeof process.getuid === "function")
    await chown(path, mode === FILE_MODE ? req.runAs.uid : process.getuid(), req.runAs.gid);
}

async function writePrivate(path: string, content: string, req: RunRequest): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: DIR_MODE });
  await writeFile(path, content, { mode: FILE_MODE });
  await own(path, req, FILE_MODE);
}

/** `{ mcpServers: { polvo: { type: 'http', url, headers } } }`. Verified with an HTTP MCP server on 2.1.322. */
export function mcpConfigJson(mcp: NonNullable<RunRequest["mcp"]>): string {
  return JSON.stringify({
    mcpServers: {
      [mcp.name]: { type: "http", url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } },
    },
  });
}

// The skill folder's name and SKILL.md are the ones every agent gets (`@polvo/acp`'s `skills.ts`).
export { skillDirName, skillMarkdown };

function insideDir(root: string, path: string): string {
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || rel.startsWith(sep) || resolve(root, rel) !== target)
    throw new ClaudeError("bad_path", `skill file "${path}" escapes its skill directory`);
  return target;
}

/** The skills as a CLI plugin in `dir` (`.claude-plugin/plugin.json`, `skills/<slug>/`). */
export async function writeSkillsPlugin(dir: string, skills: RunSkill[], req: RunRequest): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await writePrivate(
    join(dir, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: SKILLS_PLUGIN_NAME,
      version: "1.0.0",
      description: "Skills of this polvo agent",
    }),
    req,
  );
  const used = new Set<string>();
  for (const skill of skills) {
    let name = skillDirName(skill.name);
    for (let i = 2; used.has(name); i += 1) name = `${skillDirName(skill.name)}-${i}`;
    used.add(name);
    const root = join(dir, "skills", name);
    await writePrivate(join(root, "SKILL.md"), skillMarkdown(skill, name), req);
    for (const f of skill.files ?? []) {
      const target = insideDir(root, f.path);
      // Compared once normalised: "./SKILL.md" or "refs/../SKILL.md" must not replace it either.
      if (relative(root, target) === "SKILL.md") continue;
      await writePrivate(target, f.content, req);
    }
  }
  // Every folder, not just the top one: the run user (users isolation) is only in the run's
  // group, so a folder left with the host's group shuts it out of the skills inside, and the CLI
  // drops the plugin without a word.
  for (const d of await foldersIn(dir)) await own(d, req, DIR_MODE);
}

/** `dir` and every folder under it. Written by the host just now: no links to follow. */
async function foldersIn(dir: string): Promise<string[]> {
  const found = [dir];
  for (const e of await readdir(dir, { withFileTypes: true }))
    if (e.isDirectory()) found.push(...(await foldersIn(join(dir, e.name))));
  return found;
}

/**
 * The run's skills plugin at `dir` (`skillsPluginDirOf`), both transports. In the space's state
 * folder its parents (`claude/run-skills`) are shared by the space's runs: made by the host, in
 * the run's group, 0750, so a run user can pass through and never write. A folder already there
 * (a crashed run's) is replaced: the folder is this run's alone.
 */
export async function writeSkillsPluginFolder(dir: string, req: RunRequest): Promise<void> {
  const root = req.stateDir ? resolve(req.stateDir) : null;
  if (root && resolve(dir).startsWith(root + sep)) {
    let p = root;
    for (const part of relative(root, dirname(resolve(dir))).split(sep)) {
      p = join(p, part);
      await mkdir(p, { mode: DIR_MODE }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
      await own(p, req, DIR_MODE);
    }
    await rm(dir, { recursive: true, force: true });
  }
  await writeSkillsPlugin(dir, req.skills, req);
}

/**
 * Writes what the run needs into `req.runDir`, and its skills plugin into the space's state folder
 * (`readableSkillsDirOf`; the runDir without one). Throws on a bad skill file path.
 */
export async function writeRunFiles(
  req: RunRequest,
  o: { withSkills: boolean; withMcp: boolean; settings: object },
): Promise<RunFiles> {
  const files: RunFiles = {
    settingsFile: join(req.runDir, "claude-settings.json"),
    mcpConfigFile: null,
    instructionsFile: null,
    pluginDir: null,
    written: [],
  };
  try {
    files.written.push(files.settingsFile);
    await writePrivate(files.settingsFile, JSON.stringify(o.settings), req);
    if (o.withMcp && req.mcp) {
      files.mcpConfigFile = join(req.runDir, "claude-mcp.json");
      files.written.push(files.mcpConfigFile);
      await writePrivate(files.mcpConfigFile, mcpConfigJson(req.mcp), req);
    }
    if (req.instructions.trim()) {
      files.instructionsFile = join(req.runDir, "claude-instructions.md");
      files.written.push(files.instructionsFile);
      await writePrivate(files.instructionsFile, req.instructions, req);
    }
    const plugin = o.withSkills ? skillsPluginDirOf(req) : null;
    if (plugin) {
      files.pluginDir = plugin;
      files.written.push(files.pluginDir);
      await writeSkillsPluginFolder(plugin, req);
    }
  } catch (err) {
    await removeRunFiles(files);
    throw err;
  }
  return files;
}

export async function removeRunFiles(files: RunFiles): Promise<void> {
  for (const p of files.written.splice(0)) await rm(p, { recursive: true, force: true });
}
