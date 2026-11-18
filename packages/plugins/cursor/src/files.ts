// Per-run files: the CLI's config directory (CURSOR_CONFIG_DIR, holding cli-config.json) and the
// skills. Nothing goes into the checkout or into ~/.cursor. No file holds a secret: the API key
// travels in the env, and no MCP config is written (app tools are off, see permissions.ts).
import { createHash } from "node:crypto";
import { chmod, chown, mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { Logger, RunRequest, RunSkill } from "@polvo/kernel";

const FILE_MODE = 0o640;
const DIR_MODE = 0o750;
// The CLI writes into its config dir as the run user: it replaces cli-config.json (temp file +
// rename) on every start and keeps chats, projects/ (trust) and statsig-cache.json there. So the
// dir is the host's, shared with the run's group and writable by it (setgid keeps new entries in
// that group). The agent's own Write tool is still denied there (permissions.ts).
const CONFIG_DIR_MODE = 0o2770;
/** `<stateDir>/cursor`: the run's group passes through to its checkout's folder, never writes. */
const STORE_DIR_MODE = 0o2750;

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
 * `cli-config.json`, in a folder the run user can write (a kept config dir outlives runs): what
 * is there is removed, never followed, and the file is made new (O_EXCL), so a link left in its
 * place cannot turn the host's write, chmod or chown on another file. A race fails the run.
 */
async function writeConfigFile(path: string, content: string, req: RunRequest): Promise<void> {
  await rm(path, { recursive: true, force: true });
  const fh = await open(path, "wx", FILE_MODE);
  try {
    await fh.writeFile(content);
    if (req.runAs && typeof process.getuid === "function")
      await fh.chown(process.getuid(), req.runAs.gid);
    await fh.chmod(FILE_MODE);
  } finally {
    await fh.close();
  }
}

/**
 * The kept config dir could not be made or written (`writeRunFiles`). The harness then runs
 * without it: a fresh chat that is not continued later, instead of no run at all.
 */
export class ChatStoreError extends Error {
  constructor(
    readonly configDir: string,
    cause: unknown,
  ) {
    super(
      `the folder Cursor keeps its chats in could not be prepared (${cause instanceof Error ? cause.message : String(cause)})`,
      { cause },
    );
    this.name = "ChatStoreError";
  }
}

/**
 * Where the CLI keeps its config and chats for a run. Chats live under
 * `<config dir>/chats/<md5 of the cwd>/<chat id>` (read from the 2025.09.12 bundle), so a run
 * that can be resumed needs a directory that outlives it: one per checkout,
 * `<stateDir>/cursor/<sha256(workdir)[:16]>`, in the space's harness state folder (host-owned,
 * outside HOME; see `RunRequest.stateDir`). Without a stateDir (development before it, an engine
 * that predates it) it is under the space's harness HOME as before; in users mode the host cannot
 * make folders there (HOME is the run user's, 0700), so such a run goes without (`ChatStoreError`).
 * No chat was ever kept under HOME in users mode (every such run failed with EACCES), so nothing
 * is moved from there. A run that cannot be resumed gets one inside its runDir, removed at the end.
 */
export function configDirFor(req: RunRequest, persistent: boolean): string {
  if (!persistent) return join(req.runDir, "cursor-config");
  const key = createHash("sha256").update(resolve(req.workdir)).digest("hex").slice(0, 16);
  return req.stateDir ? join(req.stateDir, "cursor", key) : join(req.home, ".polvo", "cursor", key);
}

/** Whether a run keeps its config dir (and so its chat) past its end: never an untrusted one. */
export const keepsChats = (req: RunRequest, resume: boolean): boolean =>
  resume && req.profile !== "untrusted";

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
    const config = `${JSON.stringify(o.config({ configDir, skillsDir: files.skillsDir }), null, 2)}\n`;
    await writeConfigDir(req, files, o.persistentConfig, config);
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

/** The config dir and its cli-config.json; a kept one that fails throws `ChatStoreError`. */
async function writeConfigDir(
  req: RunRequest,
  files: RunFiles,
  persistent: boolean,
  config: string,
): Promise<void> {
  const { configDir } = files;
  const configFile = join(configDir, "cli-config.json");
  if (!persistent) {
    files.written.push(configDir);
    await shareWithRun(configDir, req, CONFIG_DIR_MODE);
    await writeConfigFile(configFile, config, req);
    return;
  }
  try {
    // `cursor/` first: the host's, in the host's stateDir; the run's group only passes through.
    if (req.stateDir) await shareWithRun(dirname(configDir), req, STORE_DIR_MODE);
    await shareWithRun(configDir, req, CONFIG_DIR_MODE);
    files.written.push(configFile);
    await writeConfigFile(configFile, config, req);
  } catch (err) {
    throw new ChatStoreError(configDir, err);
  }
}

export const CHAT_NOT_KEPT =
  "Cursor starts a fresh chat for this message that will not be continued";

/** The notice of a run whose chat folder could not be prepared (`ChatStoreError`). */
export const chatNotKept = (err: Error): string => `${CHAT_NOT_KEPT}: ${err.message}.`;

/**
 * `writeRunFiles` with the chat kept when `keep`. When its folder cannot be prepared, a resume
 * fails (the chat is in that folder; the engine then starts a fresh chat that carries the
 * conversation so far), and a new chat runs without it instead of not at all: logged, told to the
 * owner (`notice`), its chat not kept (`resumable` false).
 */
export async function writeRunFilesKeeping(
  req: RunRequest,
  o: {
    keep: boolean;
    resuming: boolean;
    log?: Pick<Logger, "warn"> | undefined;
    withSkills: boolean;
    config: (paths: { configDir: string; skillsDir: string | null }) => object;
  },
): Promise<{ files: RunFiles; resumable: boolean; notice: string | null }> {
  const write = (persistentConfig: boolean) =>
    writeRunFiles(req, { persistentConfig, withSkills: o.withSkills, config: o.config });
  try {
    return { files: await write(o.keep), resumable: o.keep, notice: null };
  } catch (err) {
    if (!(err instanceof ChatStoreError) || o.resuming) throw err;
    o.log?.warn(
      { runId: req.runId, err: err.message },
      "cursor: the chat folder could not be prepared; the run starts a chat that is not kept",
    );
    return { files: await write(false), resumable: false, notice: chatNotKept(err) };
  }
}

/**
 * Best effort: the run user may have left folders the host cannot empty (its umask), and a
 * cleanup error must not turn a finished run into a failed one.
 */
export async function removeRunFiles(files: RunFiles): Promise<void> {
  for (const p of files.written.splice(0))
    await rm(p, { recursive: true, force: true }).catch(() => undefined);
}
