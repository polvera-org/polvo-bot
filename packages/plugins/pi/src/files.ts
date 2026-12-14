// The folders and files a pi run reads, all polvo's: pi never sees the user's `~/.pi`. Per run, in
// `req.runDir`, so two runs of one space never share one: HOME (`pi-user`; none for a computer run,
// which keeps the computer's HOME), pi's agent dir (`pi-agent`: models.json, mcp.json, system.md;
// pi writes its own auth.json, models-store.json and mcp.log there too) and the host's extension
// folder (`pi-ext`), and the key file the gate takes and removes (`pi-key`, #367). Per space, in
// `req.stateDir`:
// the sessions pi resumes (`pi/sessions`) and the agents' skills (`pi/skills/<hash>`). Before
// the run, `.pi` is removed from the run's folders: a project's `.pi` can name extensions,
// settings and MCP servers that start programs.
//
// Modes, with the host owning every folder and the run's group (`runAs.gid`) on it:
//   pi-user, pi/sessions            2770  the run user writes in them
//   pi-agent                        3770  the same, sticky: pi writes its own files there, but the
//                                         run user cannot remove or replace the host's
//   pi-agent/bin                    2750  empty, the run user reads only: pi puts it first on its
//                                         commands' PATH and looks for `fd`/`rg` there (#345), so
//                                         nothing may ever be put in it; made before pi-agent
//                                         opens, and the sticky bit keeps it from being replaced
//   pi-key                          2770  the run user writes in it, not sticky: the gate (pi, as the
//                                         run user) removes the key file before any command runs
//   pi-ext, pi/                     2750  the run user reads only
//   pi/skills/                      2710  passed through, never listed; `<hash>` 2750, files 0640
//   mcp.json                        0600  the run user's alone (the MCP token)
//   key.json                        0600  the run user's alone (the model credential's headers)
//   models.json, system.md, gate.mjs 0640 the host's, the run's group reading: the run cannot point
//                                         its model traffic elsewhere or change its own gate
import { chmod, chown, lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  acpComputerRun,
  placeSkillFiles,
  removePerRunFolder,
  skillFiles,
  skillsRootOf,
  stripControlFiles,
  type LocalOps,
  type SkillFile,
} from "@polvo/acp";
import { errorMessage, isCodedError } from "@polvo/base";
import { isAuxiliaryPurpose, type Logger, type RunRequest } from "@polvo/kernel";

import { PiError } from "./errors.js";
import { GATE_FILE, gateExtensionSource } from "./gate-extension.js";
import type { HarnessModel } from "@polvo/kernel";
import { PI_MODELS, directModelsJsonFor, modelsJsonFor } from "./models.js";
import { PI_RECIPE_ID } from "./pin.js";
import type { PiProviderId } from "./providers.js";

/** The harness id, also the folder under `stateDir`. */
export const PI_HARNESS_ID = PI_RECIPE_ID;
/** What pi reads from a project folder and polvo removes before every run. */
export const PI_CONTROL_FILES: readonly string[] = [".pi"];

const HOME_DIR = "pi-user";
const AGENT_DIR = "pi-agent";
/** pi's `getBinDir()` in the agent dir (1.8.0, `dist/config.js`). */
const AGENT_BIN_DIR = "bin";
const EXT_DIR = "pi-ext";
const KEY_DIR = "pi-key";
const KEY_FILE = "key.json";
const RUN_SKILLS_DIR = "pi-skills";
const RUN_SESSIONS_DIR = "pi-sessions";

const SHARED_MODE = 0o2770;
const AGENT_DIR_MODE = 0o3770;
const READ_DIR_MODE = 0o2750;
const SKILLS_PARENT_MODE = 0o2710;
const PRIVATE_FILE = 0o600;
const READ_FILE = 0o640;

export interface PiRunFiles {
  /**
   * HOME for the run, made and removed with it; null for a computer run (`acpComputerRun`), which
   * keeps the computer's HOME (`req.home`), never made, emptied or removed here.
   */
  home: string | null;
  /** `--agent-dir`. */
  agentDir: string;
  /** The host's extension folder. */
  extDir: string;
  /** polvo's gate extension (`-e <gateFile>`), the host's. */
  gateFile: string;
  /** `--session-dir`; kept by `cleanup` when in the state folder. */
  sessionsDir: string;
  /**
   * A fork's `--session-dir` (`<runDir>/pi-sessions`, removed by `cleanup`): pi writes its copy of
   * the conversation there, so the copy goes with the run however it ends. Null when the run forks
   * nothing (no state folder, no conversation or no `fork`).
   */
  forkSessionsDir: string | null;
  modelsFile: string | null;
  mcpFile: string | null;
  /**
   * The model credential's headers for the gate (`POLVO_GATE_KEY_FILE`), which removes it when pi
   * loads it; null without a key. Removed by `cleanup` too, with its folder.
   */
  keyFile: string | null;
  /** `--append-system-prompt <file>`. */
  systemFile: string | null;
  /** `--skill <dir>`: a folder of skill folders. */
  skillsDir: string | null;
  /** The control files removed before the run. */
  stripped: string[];
  /**
   * Removes the run's own folders, what the run user made in them first, as that user; never the
   * space's sessions or skills. Idempotent. Never throws: a folder left is logged.
   */
  cleanup(): Promise<void>;
}

export interface PiFilesOptions {
  /** The provider the run's model traffic is for; required when `req.modelProxy` is set. */
  provider?: PiProviderId | null;
  models?: readonly HarnessModel[];
  /**
   * The headers that carry the run's model credential (`keyHeadersOf`), for the gate; never in
   * pi's env or models.json (#367). Null or absent: no key file.
   */
  key?: Record<string, string> | null;
  log?: Logger;
  /** Tests: the ACP base's seam for skill placement, control-file and per-run folder removal. */
  ops?: Partial<LocalOps>;
}

const quiet: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

/**
 * Gives `path` its owner and mode: the run user's (`run`) or the host's, always in the run's
 * group. The host's: the owner first, so a mode's setgid bit is not cleared by the chown. The run
 * user's (files only, no setgid bit): the mode first, since the host has no CAP_FOWNER (the
 * workspace container) and may not change the mode of a file it no longer owns (#478).
 */
async function own(
  path: string,
  req: RunRequest,
  mode: number,
  owner: "run" | "host",
): Promise<void> {
  if (!req.runAs || typeof process.getuid !== "function") return chmod(path, mode);
  if (owner === "run") {
    await chmod(path, mode);
    await chown(path, req.runAs.uid, req.runAs.gid);
    return;
  }
  await chown(path, process.getuid(), req.runAs.gid);
  await chmod(path, mode);
}

async function makeDir(path: string, req: RunRequest, mode: number): Promise<void> {
  await mkdir(path, { mode: 0o700 });
  await own(path, req, mode, "host");
}

/** A folder the space keeps: made when missing (another run may make it at the same time). */
async function keptDir(path: string, req: RunRequest, mode: number, reown: boolean): Promise<void> {
  let made = false;
  try {
    await mkdir(path, { mode: 0o700 });
    made = true;
  } catch (err) {
    if (!isErrno(err, "EEXIST")) throw err;
  }
  const st = await lstat(path);
  if (!st.isDirectory())
    throw new PiError(
      "refused_run",
      `polvo's pi folder ${path} is not a folder, so the run was not started.`,
    );
  if (made || reown) await own(path, req, mode, "host");
}

async function writeOwned(
  path: string,
  content: string,
  req: RunRequest,
  mode: number,
  owner: "run" | "host",
): Promise<void> {
  await writeFile(path, content, { mode: 0o600, flag: "wx" });
  await own(path, req, mode, owner);
}

function isErrno(err: unknown, ...codes: string[]): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && codes.includes(code);
}

/** A value pi's config would otherwise interpolate (`$VAR`, a leading `!command`), as written. */
function literal(value: string): string {
  const escaped = value.replace(/\$/g, "$$$$");
  return escaped.startsWith("!") ? `$${escaped}` : escaped;
}

/**
 * pi's `mcp.json` for polvo's tool proxy: Streamable HTTP with the run's bearer token, every tool
 * declared to the model (`exposure: "direct"`; pi's default `codemode` declares none). Checked on
 * 1.8.0 against a loopback MCP fake: with `--no-extensions -e builtin:mcp` the tools reach the
 * model as `mcp__polvo__<tool>`, and the header arrives as written.
 */
export function mcpJsonFor(mcp: NonNullable<RunRequest["mcp"]>): string {
  return JSON.stringify({
    mcpServers: {
      [mcp.name]: {
        url: mcp.url,
        headers: { Authorization: literal(`Bearer ${mcp.token}`) },
        exposure: "direct",
      },
    },
  });
}

/** Whether the run gets the agent's skills: it has some and is neither a summary nor untrusted. */
function hasSkills(req: Pick<RunRequest, "skills" | "purpose" | "profile">): boolean {
  return req.skills.length > 0 && !isAuxiliaryPurpose(req.purpose) && req.profile !== "untrusted";
}

/** The skills as `<name>/SKILL.md` folders. Throws `PiError("bad_path")` on a file that escapes. */
function piSkillFiles(req: Pick<RunRequest, "skills">): SkillFile[] {
  try {
    return skillFiles(req.skills, "");
  } catch (err) {
    if (isCodedError(err, "bad_path")) throw new PiError("bad_path", err.message, { cause: err });
    throw err;
  }
}

/**
 * The run's skills folder, or null: `<stateDir>/pi/skills/<hash>`, shared by the space's runs with
 * the same skills, else (no state folder) the run's own `<runDir>/pi-skills`.
 */
export function piSkillsDirOf(
  req: Pick<RunRequest, "skills" | "purpose" | "profile" | "stateDir" | "runDir">,
): string | null {
  if (!hasSkills(req)) return null;
  if (!req.stateDir) return join(req.runDir, RUN_SKILLS_DIR);
  return skillsRootOf(resolve(req.stateDir), PI_HARNESS_ID, piSkillFiles(req));
}

/** The run's own copy of its skills: every folder 2750 and file 0640, the host's. */
async function writeRunSkills(dir: string, files: SkillFile[], req: RunRequest): Promise<void> {
  await makeDir(dir, req, READ_DIR_MODE);
  for (const f of files) {
    const path = join(dir, f.path);
    let d = dir;
    for (const part of relative(dir, dirname(path)).split(sep).filter(Boolean)) {
      d = join(d, part);
      await keptDir(d, req, READ_DIR_MODE, false);
    }
    await writeOwned(path, f.content, req, READ_FILE, "host");
  }
}

/** Removes `.pi` from the run's folders, as the run user; one that stays refuses the run. */
async function stripPiControl(
  req: RunRequest,
  ops: Partial<LocalOps> | undefined,
): Promise<string[]> {
  try {
    return await stripControlFiles({
      roots: [req.workdir, ...(req.extraDirs ?? [])],
      paths: [...PI_CONTROL_FILES],
      runAs: req.runAs,
      ...(ops ? { ops } : {}),
    });
  } catch (err) {
    if (isCodedError(err, "refused_run"))
      throw new PiError("refused_run", err.message, { cause: err });
    throw err;
  }
}

/**
 * models.json: through the proxy, or straight to the provider when the run has a key for the gate.
 * Without either pi keeps its built-in provider, finds no key and stops before sending anything.
 */
function modelsJsonOf(
  req: RunRequest,
  provider: PiProviderId | null,
  hasKey: boolean,
  selectedModels?: readonly HarnessModel[],
): string | null {
  if (!provider) return null;
  if (req.modelProxy) return modelsJsonFor(provider, req.modelProxy.url, selectedModels ?? PI_MODELS[provider]);
  return hasKey ? directModelsJsonFor(provider, selectedModels) : null;
}

/** models.json, mcp.json and system.md in the agent dir, each when the run needs it. */
async function writeAgentFiles(
  files: PiRunFiles,
  req: RunRequest,
  provider: PiProviderId | null,
  hasKey: boolean,
  selectedModels?: readonly HarnessModel[],
): Promise<void> {
  const models = modelsJsonOf(req, provider, hasKey, selectedModels);
  if (models) {
    // No secret in it (the key is a placeholder the gate replaces), so the host's (#313).
    files.modelsFile = join(files.agentDir, "models.json");
    await writeOwned(files.modelsFile, models, req, READ_FILE, "host");
  }
  if (req.mcp) {
    files.mcpFile = join(files.agentDir, "mcp.json");
    await writeOwned(files.mcpFile, mcpJsonFor(req.mcp), req, PRIVATE_FILE, "run");
  }
  if (req.instructions.trim()) {
    files.systemFile = join(files.agentDir, "system.md");
    await writeOwned(files.systemFile, req.instructions, req, READ_FILE, "host");
  }
}

/** The key file, in its own folder the run user may remove it from (the gate does, #367). */
async function writeKeyFile(
  files: PiRunFiles,
  req: RunRequest,
  headers: Record<string, string>,
): Promise<void> {
  const dir = join(req.runDir, KEY_DIR);
  await makeDir(dir, req, SHARED_MODE);
  files.keyFile = join(dir, KEY_FILE);
  await writeOwned(files.keyFile, JSON.stringify({ headers }), req, PRIVATE_FILE, "run");
}

/**
 * The agent dir, the host's alone (0700) while its empty `bin` and the host's files go in, then
 * opened to the run's group, sticky. pi 1.8.0 reads `<agent dir>/bin` first on every `bash`
 * command's PATH (`getShellEnv`) and for `find`/`grep`'s `fd`/`rg` (`getToolPath`): the host's
 * empty 2750 folder, which the run user can neither write in nor (sticky) remove or rename, so no
 * program the run plants there is ever started in front of the agent's shims (#345).
 */
async function makeAgentDir(
  files: PiRunFiles,
  req: RunRequest,
  provider: PiProviderId | null,
  hasKey: boolean,
  selectedModels?: readonly HarnessModel[],
): Promise<void> {
  await mkdir(files.agentDir, { mode: 0o700 });
  await makeDir(join(files.agentDir, AGENT_BIN_DIR), req, READ_DIR_MODE);
  await writeAgentFiles(files, req, provider, hasKey, selectedModels);
  await own(files.agentDir, req, AGENT_DIR_MODE, "host");
}

/** Where pi keeps what outlives a run in this space (`<stateDir>/pi`); null without a state dir. */
function piStateDirOf(req: RunRequest): string | null {
  return req.stateDir ? join(resolve(req.stateDir), PI_HARNESS_ID) : null;
}

/** The run's paths, before anything is made; `cleanup` is filled in by `writePiRunFiles`. */
function runFilesOf(req: RunRequest, state: string | null, stripped: string[]): PiRunFiles {
  return {
    home: acpComputerRun(req) ? null : join(req.runDir, HOME_DIR),
    agentDir: join(req.runDir, AGENT_DIR),
    extDir: join(req.runDir, EXT_DIR),
    gateFile: join(req.runDir, EXT_DIR, GATE_FILE),
    sessionsDir: state ? join(state, "sessions") : join(req.runDir, RUN_SESSIONS_DIR),
    forkSessionsDir:
      state && req.fork && req.conversationId ? join(req.runDir, RUN_SESSIONS_DIR) : null,
    modelsFile: null,
    mcpFile: null,
    keyFile: null,
    systemFile: null,
    skillsDir: piSkillsDirOf(req),
    stripped,
    cleanup: () => Promise.resolve(),
  };
}

/** The folders that belong to this run alone: made fresh, removed after it. */
function perRunFoldersOf(files: PiRunFiles, req: RunRequest, state: string | null): string[] {
  const perRun = [
    ...(files.home ? [files.home] : []),
    files.agentDir,
    files.extDir,
    join(req.runDir, KEY_DIR),
  ];
  if (!state) perRun.push(files.sessionsDir, join(req.runDir, RUN_SKILLS_DIR));
  if (files.forkSessionsDir) perRun.push(files.forkSessionsDir);
  return perRun;
}

/** Skills kept by hash in the space's state folder (`kept`), else written for this run only. */
async function placeRunSkills(
  root: string,
  skills: SkillFile[],
  req: RunRequest,
  o: { kept: boolean; log: Logger; ops: PiFilesOptions["ops"] },
): Promise<void> {
  if (!o.kept) return writeRunSkills(root, skills, req);
  await placeSkillFiles({
    root,
    files: skills,
    req,
    log: o.log,
    parentMode: SKILLS_PARENT_MODE,
    ...(o.ops ? { ops: o.ops } : {}),
  });
}

/**
 * Writes what the run needs and removes `.pi` from its folders. Refuses a proxy run without a
 * provider (`provider`) and a bad skill file (`bad_path`) before anything is written; a write that
 * fails later removes the run's folders again. What an earlier attempt of the run left is removed
 * first, never reused.
 */
export async function writePiRunFiles(
  req: RunRequest,
  o: PiFilesOptions = {},
): Promise<PiRunFiles> {
  if (req.modelProxy && !o.provider)
    throw new PiError(
      "provider",
      "This pi run has no model provider, so it was not started. Choose one on the pi plugin page.",
    );
  const skills = hasSkills(req) ? piSkillFiles(req) : null;
  const stripped = await stripPiControl(req, o.ops);

  const state = piStateDirOf(req);
  const files = runFilesOf(req, state, stripped);
  const perRun = perRunFoldersOf(files, req, state);
  const remove = (path: string) =>
    removePerRunFolder({ path, runAs: req.runAs, ...(o.ops ? { ops: o.ops } : {}) });
  const log = o.log ?? quiet;
  // Never throws: a cleanup error must not fail a finished run, nor replace the error of one that
  // failed; the engine's `removeRunDir` and the next attempt's reset try again.
  const cleanup = async () => {
    for (const p of perRun)
      await remove(p).catch((err: unknown) =>
        log.warn({ err, runId: req.runId, path: p }, "pi per-run folder not removed"),
      );
  };
  files.cleanup = cleanup;

  // What an earlier attempt left: one that stays refuses the run, never reused.
  for (const p of perRun) {
    try {
      await remove(p);
    } catch (err) {
      throw new PiError(
        "refused_run",
        `polvo could not remove ${p}, left by an earlier attempt of this run, so it was not started: ${errorMessage(err)}.`,
        { cause: err },
      );
    }
  }
  try {
    if (files.home) await makeDir(files.home, req, SHARED_MODE);
    const key = o.key && Object.keys(o.key).length > 0 ? o.key : null;
    await makeAgentDir(files, req, o.provider ?? null, key !== null, o.models);
    if (key) await writeKeyFile(files, req, key);
    await makeDir(files.extDir, req, READ_DIR_MODE);
    await writeOwned(files.gateFile, gateExtensionSource(), req, READ_FILE, "host");
    if (state) await keptDir(state, req, READ_DIR_MODE, false);
    await keptDir(files.sessionsDir, req, SHARED_MODE, true);
    if (files.forkSessionsDir) await makeDir(files.forkSessionsDir, req, SHARED_MODE);
    if (skills && files.skillsDir)
      await placeRunSkills(files.skillsDir, skills, req, { kept: state !== null, log, ops: o.ops });
  } catch (err) {
    await cleanup();
    throw err;
  }
  return files;
}

/** Whether `path` (absolute, real) is `base` or inside it. */
function inside(base: string, path: string): boolean {
  const rel = relative(base, path);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/** The real path of `path`, or of its nearest folder that exists, for a file not made yet. */
async function realOrParent(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if (!isErrno(err, "ENOENT", "ENOTDIR")) throw err;
    const parent = dirname(path);
    if (parent === path) throw err;
    return realOrParent(parent);
  }
}

/**
 * The session file a conversation id names: a `.jsonl` path relative to the sessions folder (pi's
 * `--session <path>`; never `--session-id`, which is scoped to the cwd). Refuses a path that leaves
 * the folder, by its text (`..`, absolute) or through a link, for the file or a folder on the way.
 */
export async function resolveSessionPath(
  sessionsDir: string,
  conversationId: string,
): Promise<string> {
  const bad = (why: string) =>
    new PiError("bad_path", `The pi session "${conversationId}" ${why}.`);
  if (!conversationId || conversationId.includes("\0") || isAbsolute(conversationId))
    throw bad("is not a relative path");
  if (conversationId.split("/").some((s) => s === "" || s === "." || s === ".."))
    throw bad("leaves its folder or names none");
  if (!conversationId.endsWith(".jsonl")) throw bad("is not a session file");
  const path = join(sessionsDir, conversationId);
  const base = await realpath(sessionsDir);
  if (!inside(base, await realOrParent(path))) throw bad("leads out of the sessions folder");
  return path;
}

/** The conversation id of a session file pi reported (`get_state`): its path relative to the folder. */
export function conversationIdOf(sessionsDir: string, sessionFile: string): string {
  const rel = isAbsolute(sessionFile) ? relative(resolve(sessionsDir), resolve(sessionFile)) : "";
  if (!rel || rel.startsWith("..") || isAbsolute(rel))
    throw new PiError(
      "bad_path",
      `pi reported a session file outside its sessions folder: ${sessionFile}`,
    );
  return rel.split(sep).join("/");
}
