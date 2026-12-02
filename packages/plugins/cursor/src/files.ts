// Per-run files: the CLI's config directory (CURSOR_CONFIG_DIR, holding cli-config.json), the
// skills and, for a run with polvo's tools, a fresh HOME holding `.cursor/mcp.json`. Nothing goes
// into the checkout or into the space's own HOME. The API key travels in the env; the one file
// with a secret is the per-run `mcp.json` (the run's MCP token), removed with the run.
import {
  chmod,
  chown,
  mkdir,
  mkdtemp,
  open,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { errorMessage } from "@polvo/base";
import { sha256Hex } from "@polvo/base/node";
import type { Logger, RunRequest, RunSkill } from "@polvo/kernel";

import { CursorError } from "./errors.js";

import { checkMcpServer, mcpJson, RUN_HOME_PREFIX } from "./mcp.js";
import {
  pathPresent,
  PathUncheckedError,
  refuseConfigDirExec,
  type HomeCheckOptions,
} from "./permissions.js";

const FILE_MODE = 0o640;
const DIR_MODE = 0o750;
// The CLI writes into its config dir as the run user: it replaces cli-config.json (temp file +
// rename) on every start and keeps chats, projects/ (trust) and statsig-cache.json there. So the
// dir is the host's, shared with the run's group and writable by it (setgid keeps new entries in
// that group). The agent's own Write tool is still denied there (permissions.ts).
const CONFIG_DIR_MODE = 0o2770;
// The per-run HOME and its `.cursor`: the CLI (the run user) may write there, so the run's group
// can; the sticky bit keeps it from renaming or replacing what the host wrote (`mcp.json`).
const RUN_HOME_MODE = 0o3770;
/** `<stateDir>/cursor`: the run's group passes through to its checkout's folder, never writes. */
const STORE_DIR_MODE = 0o2750;

export interface RunFiles {
  /** CURSOR_CONFIG_DIR and CURSOR_DATA_DIR for the run. */
  configDir: string;
  skillsDir: string | null;
  /** Skill name, its description and the path of its SKILL.md, for the prompt. */
  skills: { name: string; description: string; path: string }[];
  /** The attempt's own HOME (`<runDir>/cursor-home-<random>`) when it has polvo's tools; else null. */
  home: string | null;
  /** Paths to remove at the end. */
  written: string[];
  /** Users mode: the run user writes in these folders, so none is deleted recursively here. */
  shared: boolean;
}

/**
 * Removes one entry without following or walking it: a file or link with `unlink`, a folder only
 * when empty. Gone already is fine. For a place the run user can write (review N1): a recursive
 * delete by path there could be steered out of it by a folder swapped for a link mid-walk.
 */
async function removeEntry(path: string): Promise<void> {
  await unlink(path).catch(async (e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return;
    if (e.code !== "EISDIR" && e.code !== "EPERM") throw e;
    await rmdir(path);
  });
}

/** The MCP server a run with polvo's tools gets, and where the sign-in is linked from. */
export interface RunTools {
  mcp: NonNullable<RunRequest["mcp"]>;
  /**
   * The HOME the run would have had (the space's, or the developer's in development), when the
   * sign-in is a stored login rather than an API key: its login files are linked into the run's
   * HOME. Null with an API key, which the CLI exchanges for tokens under the run's HOME.
   */
  signInFrom: string | null;
}

/**
 * Where a stored Cursor login lives under HOME, read from the 2025.09.12 bundle
 * (`getAuthFilePath`): `~/.config/cursor/auth.json` on Linux (unless XDG_CONFIG_HOME says
 * otherwise), `~/.cursor/auth.json` on macOS. The macOS login keychain does not follow HOME.
 */
export const SIGN_IN_PATHS = [".config/cursor", ".cursor/auth.json"];

/**
 * Links the stored login of `from` into the run's HOME; the CLI then finds it as before. In users
 * mode `from` is the space HOME, the run user's and mode 0700, so it is looked into as the run
 * user (`pathPresent`). A login that cannot be checked fails the run with the reason, rather than
 * starting it signed out.
 */
export async function linkSignIn(
  from: string,
  home: string,
  req: Pick<RunRequest, "runAs">,
  o: Pick<HomeCheckOptions, "launcher"> = {},
): Promise<void> {
  for (const rel of SIGN_IN_PATHS) {
    const target = join(from, rel);
    const exists = await pathPresent(target, { runAs: req.runAs, ...o }).catch((err: unknown) => {
      if (err instanceof PathUncheckedError)
        throw new CursorError(
          "path_unchecked",
          `polvo could not check for a Cursor sign-in at ${err.path} (${err.why}), so it does not start a run with polvo's tools signed out.`,
          { cause: err },
        );
      throw err;
    });
    if (!exists) continue;
    const parent = dirname(join(home, rel));
    if (parent !== home) await shareWithRun(parent, req, RUN_HOME_MODE);
    await symlink(target, join(home, rel));
  }
}

/**
 * A new, empty HOME for this attempt: `<runDir>/cursor-home-<random>`. Never an earlier one,
 * which the host may not be able to empty (users mode) and whose contents are not ours to trust.
 */
export async function makeRunHome(req: Pick<RunRequest, "runDir">): Promise<string> {
  await mkdir(req.runDir, { recursive: true });
  return mkdtemp(join(req.runDir, RUN_HOME_PREFIX));
}

/** Fills the run's HOME: `.cursor/mcp.json` (mode 0640, the host's, the run's group). */
async function writeRunHome(home: string, req: RunRequest, tools: RunTools): Promise<void> {
  await shareWithRun(home, req, RUN_HOME_MODE);
  await shareWithRun(join(home, ".cursor"), req, RUN_HOME_MODE);
  await writePrivate(join(home, ".cursor", "mcp.json"), mcpJson(tools.mcp), req);
  if (tools.signInFrom) await linkSignIn(tools.signInFrom, home, req);
}

async function own(path: string, req: RunRequest, mode: number): Promise<void> {
  await chmod(path, mode);
  if (req.runAs && typeof process.getuid === "function")
    await chown(path, process.getuid(), req.runAs.gid);
}

/** Owner = the host, group = the run's, then the mode (chown first: it may clear setgid). */
async function shareWithRun(
  path: string,
  req: Pick<RunRequest, "runAs">,
  mode: number,
): Promise<void> {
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
  await removeEntry(path);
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
export class ChatStoreError extends CursorError {
  constructor(
    readonly configDir: string,
    cause: unknown,
  ) {
    super(
      "chat_store",
      `the folder Cursor keeps its chats in could not be prepared (${errorMessage(cause)})`,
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
  const key = sha256Hex(resolve(req.workdir)).slice(0, 16);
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
    throw new CursorError("bad_path", `skill file "${path}" escapes its skill directory`);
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
    /** Polvo's tools for this run, or null: no `mcp.json` and no HOME of its own. */
    tools?: RunTools | null;
    config: (paths: { configDir: string; skillsDir: string | null; home: string | null }) => object;
  },
): Promise<RunFiles> {
  // Before anything is written: a bad tool or server name never reaches a file.
  if (o.tools) checkMcpServer(o.tools.mcp);
  const configDir = configDirFor(req, o.persistentConfig);
  const withSkills = o.withSkills && req.skills.length > 0;
  const files: RunFiles = {
    configDir,
    skillsDir: withSkills ? join(req.runDir, "cursor-skills") : null,
    skills: [],
    home: null,
    written: [],
    shared: req.runAs != null,
  };
  try {
    if (o.tools) {
      files.home = await makeRunHome(req);
      // Listed first and always: removed at the end even when the config dir is persistent.
      files.written.push(files.home);
      await writeRunHome(files.home, req, o.tools);
    }
    const config = `${JSON.stringify(o.config({ configDir, skillsDir: files.skillsDir, home: files.home }), null, 2)}\n`;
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
          const target = insideDir(root, f.path);
          // Compared once normalised: "./SKILL.md" or "x/../SKILL.md" must not replace it either.
          if (relative(root, target) === "SKILL.md") continue;
          await writePrivate(target, f.content, req);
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
  } catch (err) {
    throw new ChatStoreError(configDir, err);
  }
  // M1: the folder outlives the run and the run's group writes in it. A file there that starts a
  // program refuses the run (not a ChatStoreError: no run without the chat, no fresh retry), and
  // is left in place for the owner to look at. Looked at as the host, not the run user: the host
  // made the folder just above and owns it (a run cannot replace it: `cursor/` is the host's).
  await refuseConfigDirExec(configDir);
  try {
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
    tools?: RunTools | null;
    config: (paths: { configDir: string; skillsDir: string | null; home: string | null }) => object;
  },
): Promise<{ files: RunFiles; resumable: boolean; notice: string | null }> {
  const write = (persistentConfig: boolean) =>
    writeRunFiles(req, {
      persistentConfig,
      withSkills: o.withSkills,
      tools: o.tools ?? null,
      config: o.config,
    });
  try {
    return { files: await write(o.keep), resumable: o.keep, notice: null };
  } catch (err) {
    if (!(err instanceof ChatStoreError) || o.resuming) throw err;
    o.log?.warn(
      { runId: req.runId, err },
      "cursor: the chat folder could not be prepared; the run starts a chat that is not kept",
    );
    return { files: await write(false), resumable: false, notice: chatNotKept(err) };
  }
}

/**
 * Best effort: a cleanup error must not turn a finished run into a failed one. In users mode the
 * run user writes in these folders (and may still, from another run of the space): each entry
 * goes only when it is a file or an empty folder, never by a recursive delete (review N1). What
 * stays is inside the runDir, which the engine empties as the run user (`removeRunDir`).
 */
export async function removeRunFiles(files: RunFiles): Promise<void> {
  for (const p of files.written.splice(0))
    await (files.shared ? removeEntry(p) : rm(p, { recursive: true, force: true })).catch(
      () => undefined, // ignore: best effort, as said above; the engine empties the runDir
    );
}
