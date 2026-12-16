// Process plumbing: a bounded command through the launcher (@polvo/kernel/harness), and the
// hardened git env. Every child gets an env built from scratch, never process.env.
import { accessSync, constants } from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

import type { RunAs } from "@polvo/kernel";
import {
  HOST,
  LauncherError,
  currentLauncher,
  runIdentity,
  type ExecOutcome,
  type ExecSpec,
  type Launcher,
} from "@polvo/kernel/harness";

import { WorkspaceError } from "./errors.js";

/** The harness OS user a command runs as. `null` means the current user (POLVO_ISOLATION=none). */
export type { RunAs } from "@polvo/kernel";

export const SAFE_PATH = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin";
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/** Stderr kept for the result: the last 1 MiB of characters. */
const MAX_STDERR_CHARS = 1024 * 1024;

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Stdout as bytes (a pack), the same output as `stdout`. */
  raw: Buffer;
  /** Stdout went over its cap: the command was killed and `code` is -1. */
  overflow: boolean;
}

export interface ExecOptions {
  cwd?: string;
  env: Record<string, string>;
  runAs?: RunAs | null;
  timeoutMs?: number;
  /** Written to stdin, which is then closed. A stream is piped, never held whole. */
  input?: string | Buffer | Readable;
  /** Stdout goes here instead of being captured (`raw` and `stdout` stay empty). */
  output?: Writable;
  /** Default: the bound launcher (`currentLauncher()`). Tests pass a stand-in. */
  launcher?: Launcher;
  /** Called with each stderr line (clone progress). */
  onStderrLine?: (line: string) => void;
  /** Kill the command once stdout passes this many bytes. Default 64 MB. */
  maxOutputBytes?: number;
}

/**
 * Refuses a run user whose ids are not non-negative integers: they become setpriv arguments. A
 * config error, thrown before anything starts.
 */
export function assertRunAs(runAs: RunAs | null | undefined): void {
  if (!runAs) return;
  if (
    !Number.isInteger(runAs.uid) ||
    !Number.isInteger(runAs.gid) ||
    runAs.uid < 0 ||
    runAs.gid < 0
  ) {
    throw new WorkspaceError("config", "invalid runAs");
  }
}

/** Each complete stderr line, trimmed and non-empty, as chunks arrive. */
function stderrLines(onLine: (line: string) => void) {
  const decoder = new TextDecoder();
  let buf = "";
  return (chunk: Uint8Array) => {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split(/[\r\n]/);
    buf = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) onLine(line.trim());
  };
}

/**
 * Runs `bin args` without a shell through the launcher (`launcher.exec`): as `runAs` when given
 * (the launcher holds that user from before the start until the command is gone, so the engine's
 * sweep of a space's run user never stops it, review N2), else as the app. The command leads its
 * own process group, and at the timeout, the output cap and its own exit the whole group is
 * killed. Resolves on exit with the code; never rejects on a non-zero exit. A command that could
 * not start, or that the launcher refused, resolves with `code: -1` and the reason in `stderr`.
 * Throws WorkspaceError('config') for a run user with invalid ids.
 */
export async function exec(bin: string, args: string[], o: ExecOptions): Promise<ExecResult> {
  assertRunAs(o.runAs);
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const onStderr = o.onStderrLine ? stderrLines(o.onStderrLine) : null;
  const spec: ExecSpec = {
    label: `workspaces:${path.basename(bin)}`,
    argv: [bin, ...args],
    env: o.env,
    // A relative or absent cwd is the app's own, as before the launcher.
    cwd: path.resolve(o.cwd ?? process.cwd()),
    as: o.runAs ? runIdentity(o.runAs) : HOST,
    timeoutMs,
    killGraceMs: 0,
    maxOutputBytes: o.maxOutputBytes ?? MAX_OUTPUT_BYTES,
    overflow: "kill",
    maxStderrChars: MAX_STDERR_CHARS,
    ...(o.input !== undefined ? { input: o.input } : {}),
    ...(o.output ? { output: o.output } : {}),
    ...(onStderr
      ? {
          onOutput(chunk: Uint8Array, stream: "stdout" | "stderr") {
            if (stream === "stderr") onStderr(chunk);
          },
        }
      : {}),
  };
  let r: ExecOutcome;
  try {
    r = await (o.launcher ?? currentLauncher()).exec(spec);
  } catch (err) {
    if (!(err instanceof LauncherError)) throw err;
    return { code: -1, stdout: "", stderr: `refused: ${err.message}`, raw: Buffer.alloc(0), overflow: false };
  }
  return resultOf(r, timeoutMs);
}

/** The launcher's outcome as `ExecResult`: `code: -1` and a suffix for a start failure, the bound and the cap. */
function resultOf(r: ExecOutcome, timeoutMs: number): ExecResult {
  const raw = Buffer.from(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength);
  const extra = r.spawnError
    ? `spawn failed: ${r.spawnError}`
    : r.timedOut
      ? `\ntimed out after ${timeoutMs}ms`
      : r.overflow
        ? "\noutput too large"
        : "";
  return {
    code: extra ? -1 : (r.code ?? -1),
    stdout: raw.toString("utf8"),
    stderr: r.stderr + extra,
    raw,
    overflow: r.overflow,
  };
}

/** Run a fixed system utility (mkdir, ln, rm, chmod, tee), optionally as the harness user. */
export async function util(
  bin: string,
  args: string[],
  o: {
    runAs: RunAs | null;
    input?: string | Buffer | Readable;
    output?: Writable;
    launcher?: Launcher;
    ok?: number[];
    timeoutMs?: number;
  },
): Promise<ExecResult> {
  const res = await exec(bin, args, {
    // From /: the child never starts in a folder of the host's (every path given is absolute).
    cwd: "/",
    env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
    runAs: o.runAs,
    input: o.input,
    ...(o.output ? { output: o.output } : {}),
    ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}),
    launcher: o.launcher,
  });
  if (!(o.ok ?? [0]).includes(res.code)) {
    throw new WorkspaceError(
      "git",
      `${bin} failed (exit ${res.code}): ${res.stderr.trim().slice(0, 300)}`,
    );
  }
  return res;
}

/** `http` only for a loopback remote under `allowLoopbackHttp` (dev and test fake GitHub). */
export type Protocol = "file" | "https" | "ssh" | "http";

/**
 * Config every git command runs with. Command scope (GIT_CONFIG_COUNT) beats repository config, and
 * it is "protected" config, so `safe.directory` set here is honoured. This is what makes it safe to
 * run git where an agent could have written `.git/config`: hooks, fsmonitor, pagers, editors,
 * credential helpers, signing programs and auto-gc are all switched off from the command line.
 */
export function hardenedConfig(safeDirs: string[], protocols: Protocol[]): Array<[string, string]> {
  const allowed = new Set(protocols);
  return [
    ...safeDirs.map((d): [string, string] => ["safe.directory", d]),
    ["protocol.allow", "never"],
    ...(["file", "http", "https", "ssh", "git", "ext"] as const).map((p): [string, string] => [
      `protocol.${p}.allow`,
      allowed.has(p as Protocol) ? "always" : "never",
    ]),
    ["core.hooksPath", "/dev/null"],
    ["core.fsmonitor", "false"],
    ["core.untrackedCache", "false"],
    ["core.pager", "cat"],
    ["core.editor", "false"],
    ["core.askPass", ""],
    ["core.sshCommand", "false"],
    ["core.alternateRefsCommand", "true"],
    // A commit-graph file is trusted for parents and trees without reading the commit: a forged
    // one in a checkout's `.git` would add commits (another branch's) to a walk.
    ["core.commitGraph", "false"],
    // GIT_GRAFT_FILE is /dev/null (see buildGitEnv); git would warn about it on every call.
    ["advice.graftFileDeprecated", "false"],
    ["credential.helper", ""],
    ["commit.gpgSign", "false"],
    ["tag.gpgSign", "false"],
    ["gpg.program", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["submodule.recurse", "false"],
    ["fetch.recurseSubmodules", "false"],
    ["push.recurseSubmodules", "no"],
    ["push.followTags", "false"],
    ["color.ui", "false"],
    ["log.showSignature", "false"],
    ["advice.detachedHead", "false"],
  ];
}

/** One shell word: `sh` reads it back as exactly `s`. */
const shellWord = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * `--upload-pack` for a clone or fetch whose source is a local repository: `safe.directory` for
 * exactly that source, in the upload-pack process itself.
 *
 * Why: over the local transport git starts upload-pack in the source with the repository-local
 * variables removed from its env (`local_repo_env`), and GIT_CONFIG_COUNT and
 * GIT_CONFIG_PARAMETERS are among them, so the command-scope `safe.directory` of `buildGitEnv`
 * never reaches it. Since the fix for CVE-2024-32004 (git 2.45.1, backported to 2.39.4 and the
 * other maintained lines) upload-pack refuses a source another uid owns: "detected dubious
 * ownership". `git -c` puts the setting back at command scope, which git honours for
 * `safe.directory`, for this one process. Only paths the host chose go here (a mirror, the
 * owner's source folder), never a folder an agent can write; a repository at any other path, a
 * `.git` an agent planted inside the source included, is still refused.
 *
 * The value is run by `sh -c` (git appends the source path, quoted), hence the quoting.
 */
export function uploadPackFor(safeDirs: string[]): string {
  const trust = safeDirs.map((d) => `-c ${shellWord(`safe.directory=${d}`)}`).join(" ");
  return `--upload-pack=git ${trust} upload-pack`;
}

/** The git env, from scratch. `extra` adds auth variables or a temporary index. */
export function buildGitEnv(o: {
  safeDirs?: string[];
  protocols?: Protocol[];
  home?: string;
  extra?: Record<string, string>;
}): Record<string, string> {
  const config = hardenedConfig(o.safeDirs ?? [], o.protocols ?? []);
  const env: Record<string, string> = {
    PATH: SAFE_PATH,
    HOME: o.home ?? "/nonexistent",
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "false",
    SSH_ASKPASS: "false",
    GIT_SSH_COMMAND: "false",
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_EDITOR: "false",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    // Not `.git/info/grafts`: a planted graft gives a commit any parents, so a walk from it (the
    // sandbox copy's history) would reach another branch's commits.
    GIT_GRAFT_FILE: "/dev/null",
    GIT_NO_LAZY_FETCH: "1",
    GIT_PROTOCOL_FROM_USER: "0",
    GIT_CONFIG_COUNT: String(config.length),
  };
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return { ...env, ...o.extra };
}

export interface GitCall {
  /** Repository: `--git-dir`. */
  gitDir?: string;
  /** `--work-tree`, used with the mirror as git dir to read a checkout's files. */
  workTree?: string;
  cwd?: string;
  runAs?: RunAs | null;
  safeDirs?: string[];
  protocols?: Protocol[];
  extraEnv?: Record<string, string>;
  input?: string | Buffer;
  timeoutMs?: number;
  ok?: number[];
  launcher?: Launcher;
  onStderrLine?: (line: string) => void;
  maxOutputBytes?: number;
  /** The git program. Default `git`, looked up on the env's PATH by the child. */
  bin?: string;
}

/**
 * `bin` as the first executable of that name on `searchPath`, the lookup the child would make
 * itself; `bin` unchanged when none is found (the start then fails with ENOENT).
 */
function onPath(bin: string, searchPath: string): string {
  for (const dir of searchPath.split(":")) {
    if (!path.isAbsolute(dir)) continue;
    const full = path.join(dir, bin);
    try {
      accessSync(full, constants.X_OK);
      return full;
    } catch {
      // ignore: not here, try the next folder
    }
  }
  return bin;
}

/**
 * git in a folder of the host's that is neither a mirror nor a checkout (the owner's project
 * folder, a new empty project): the hardened env of `git` (no system or global config, no hooks, no
 * prompt), run in `cwd`. `path` and `home` replace PATH and HOME when given, so git is found where
 * the host has it: looked up here on that PATH, because the launcher refuses a bare name when PATH
 * reaches into HOME (a Mac's `~/.local/bin`), a guard meant for run users' children, not the
 * host's own git. A non-zero exit not in `ok` throws WorkspaceError('git').
 */
export function hostGit(
  cwd: string,
  args: string[],
  o: { home?: string | null; path?: string | null; timeoutMs?: number; ok?: number[] } = {},
): Promise<ExecResult> {
  const extraEnv: Record<string, string> = {};
  if (o.home) extraEnv.HOME = o.home;
  if (o.path) extraEnv.PATH = o.path;
  const bin = o.path ? onPath("git", o.path) : "git";
  return git(args, { cwd, extraEnv, timeoutMs: o.timeoutMs, ok: o.ok, bin });
}

/**
 * The last three lines git wrote, as one line of at most 400 characters. Blank lines and the hint
 * git adds to every remote failure ("Please make sure you have the correct access rights and the
 * repository exists.") are left out: kept, they pushed out the line that says why (#227).
 */
export function gitFailureDetail(output: string): string {
  return output
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^(Please make sure you have the correct access rights|and the repository exists\.)$/.test(l))
    .slice(-3)
    .join(" ")
    .slice(0, 400);
}

/** Run git with the hardened env. A non-zero exit not in `ok` throws WorkspaceError('git'). */
export async function git(args: string[], c: GitCall = {}): Promise<ExecResult> {
  const pre: string[] = [];
  if (c.gitDir) pre.push(`--git-dir=${c.gitDir}`);
  if (c.workTree) pre.push(`--work-tree=${c.workTree}`);
  const safeDirs = [...(c.safeDirs ?? [])];
  if (c.gitDir) safeDirs.push(c.gitDir);
  if (c.workTree) safeDirs.push(c.workTree);
  const res = await exec(c.bin ?? "git", ["--no-pager", ...pre, ...args], {
    cwd: c.cwd ?? "/",
    env: buildGitEnv({ safeDirs, protocols: c.protocols, extra: c.extraEnv }),
    runAs: c.runAs ?? null,
    input: c.input,
    timeoutMs: c.timeoutMs,
    launcher: c.launcher,
    onStderrLine: c.onStderrLine,
    maxOutputBytes: c.maxOutputBytes,
  });
  if (!(c.ok ?? [0]).includes(res.code)) {
    const detail = gitFailureDetail(res.stderr || res.stdout);
    throw new WorkspaceError("git", `git ${args[0]} failed (exit ${res.code}): ${detail}`);
  }
  return res;
}
