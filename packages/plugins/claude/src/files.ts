// Per-run files the CLI reads: the settings, the MCP config (holds the bearer token), the agent's instructions
// and the skills plugin. They live in `req.runDir`, never in the checkout (SKL-6); the skills plugin
// lives in the space's state folder instead, where the run may read it (`readableSkillsDirOf`),
// placed by the ACP base's `placeSkillFiles` and shared by the space's runs with the same skills.
import { chmod, chown, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { placeSkillFiles, skillDirName, skillMarkdown, type LocalOps } from "@polvo/acp";
import type { Logger, RunRequest, RunSkill } from "@polvo/kernel";

import { claudeSkillFiles, readableSkillsDirOf, SKILLS_PLUGIN_NAME, skillsPluginDirOf } from "./args.js";

const FILE_MODE = 0o600;
const DIR_MODE = 0o750;
/**
 * `claude/skills/`: the run's group may pass through to the folder it was told about, never list
 * the others (the base's own `skills/` is 2750; here a run sees only its own agent's skills).
 */
const SKILLS_PARENT_MODE = 0o2710;
/** Where an earlier version wrote one plugin folder per run. Removed by path: no run writes there. */
const OLD_SKILLS_STATE_DIR = join("claude", "run-skills");

export { SKILLS_PLUGIN_NAME };

export interface RunFiles {
  settingsFile: string;
  mcpConfigFile: string | null;
  instructionsFile: string | null;
  pluginDir: string | null;
  /** Top-level paths written, for cleanup. Never the shared skills folder. */
  written: string[];
}

/** How the skills plugin is placed in the state folder: the log for what never fails the run; `ops` for tests. */
export interface SkillsPlacement {
  log?: Logger;
  ops?: Partial<LocalOps>;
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

/**
 * The skills as a CLI plugin in `dir` (`claudeSkillFiles`), the run's own copy in its runDir: every
 * file the run user's (0600). Used without a state folder only. Throws on a bad skill file path
 * before anything is written.
 */
export async function writeSkillsPlugin(dir: string, skills: RunSkill[], req: RunRequest): Promise<void> {
  const files = claudeSkillFiles(skills);
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  for (const f of files) await writePrivate(join(dir, f.path), f.content, req);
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

const quiet: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

/**
 * The run's skills plugin at `skillsPluginDirOf(req)`, both transports; null when the run gets
 * none. In the space's state folder (`readableSkillsDirOf`) it is placed by the ACP base's
 * `placeSkillFiles`: `claude/` 2750 when made (an earlier version's stays 0750), `skills/` 2710, the hashed folder and its folders 2750, files
 * 0640, all the host's in the run's group; kept for every run with the same skills and swept when
 * unused. The folder an earlier version left (`claude/run-skills`) is removed. Without a state
 * folder: the run's own copy in its runDir (`writeSkillsPlugin`), removed with the run's files.
 */
export async function placeSkillsPlugin(
  req: RunRequest,
  o: SkillsPlacement = {},
): Promise<{ dir: string; perRun: boolean } | null> {
  const dir = skillsPluginDirOf(req);
  if (!dir) return null;
  if (dir !== readableSkillsDirOf(req)) {
    await writeSkillsPlugin(dir, req.skills, req);
    return { dir, perRun: true };
  }
  const log = o.log ?? quiet;
  await placeSkillFiles({
    root: dir,
    files: claudeSkillFiles(req.skills),
    req,
    log,
    parentMode: SKILLS_PARENT_MODE,
    ...(o.ops ? { ops: o.ops } : {}),
  });
  await rm(join(resolve(req.stateDir!), OLD_SKILLS_STATE_DIR), { recursive: true, force: true }).catch(
    (err: unknown) => log.warn({ err, runId: req.runId }, "claude: the old run-skills folder could not be removed"),
  );
  return { dir, perRun: false };
}

/**
 * Writes what the run needs into `req.runDir`, and places its skills plugin (`placeSkillsPlugin`).
 * Throws on a bad skill file path, leaving none of the run's files behind.
 */
export async function writeRunFiles(
  req: RunRequest,
  o: { withSkills: boolean; withMcp: boolean; settings: object } & SkillsPlacement,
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
    if (o.withSkills) {
      // The runDir copy is the run's: listed before it is written, so a failure removes it too.
      const own = skillsPluginDirOf(req);
      if (own && own !== readableSkillsDirOf(req)) files.written.push(own);
      files.pluginDir = (await placeSkillsPlugin(req, o))?.dir ?? null;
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
