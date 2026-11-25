// Process plumbing: the privilege drop, a bounded child-process runner, and the hardened git env.
// Every child gets an env built from scratch, never process.env.
import { spawn } from "node:child_process";

import type { RunAs } from "@polvo/kernel";
import { dropPrivileges, holdRunUser, SETPRIV_BIN } from "@polvo/kernel/harness";

import { WorkspaceError } from "./errors.js";

/** The harness OS user a command runs as. `null` means the current user (POLVO_ISOLATION=none). */
export type { RunAs } from "@polvo/kernel";

export { SETPRIV_BIN };
export const SAFE_PATH = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin";
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * The command line that runs `bin args` as `runAs`: the kernel's `dropPrivileges`, the one setpriv
 * line every run-user child gets (its comment gives the flags and why), after refusing an id that
 * is not a non-negative integer. Linux only: `setpriv` does not exist on macOS, where runAs is
 * always null.
 */
export function privilegedCommand(
  bin: string,
  args: string[],
  runAs: RunAs | null,
  setprivBin = SETPRIV_BIN,
  o: { allowUserNamespace?: boolean } = {},
): { bin: string; args: string[] } {
  if (!runAs) return { bin, args };
  if (
    !Number.isInteger(runAs.uid) ||
    !Number.isInteger(runAs.gid) ||
    runAs.uid < 0 ||
    runAs.gid < 0
  ) {
    throw new WorkspaceError("config", "invalid runAs");
  }
  return dropPrivileges(bin, args, runAs, setprivBin, o);
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Stdout as bytes (a pack), the same output as `stdout`. */
  raw: Buffer;
  /** Stdout went over its cap: the child was killed and `code` is -1. */
  overflow: boolean;
}

export interface ExecOptions {
  cwd?: string;
  env: Record<string, string>;
  runAs?: RunAs | null;
  timeoutMs?: number;
  input?: string | Buffer;
  setprivBin?: string;
  /** Called with each stderr line (clone progress). */
  onStderrLine?: (line: string) => void;
  /** Kill the child once stdout passes this many bytes. Default 64 MB. */
  maxOutputBytes?: number;
}

/**
 * Spawn without a shell. Resolves on exit with the code; never rejects on a non-zero exit. As a
 * run user, it holds that user from before the spawn until the process has closed, so the
 * engine's sweep of a space's run user never stops it (review N2).
 */
export async function exec(bin: string, args: string[], o: ExecOptions): Promise<ExecResult> {
  const cmd = privilegedCommand(bin, args, o.runAs ?? null, o.setprivBin);
  const release = await holdRunUser(o.runAs);
  try {
    return await spawnExec(cmd, o);
  } finally {
    release();
  }
}

function spawnExec(cmd: { bin: string; args: string[] }, o: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let settled = false;
    let lineBuf = "";
    let overflow = false;
    const maxOut = o.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    const finish = (code: number, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const raw = Buffer.concat(out);
      resolve({
        code,
        stdout: raw.toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8") + extra,
        raw,
        overflow,
      });
    };
    const child = spawn(cmd.bin, cmd.args, {
      cwd: o.cwd,
      env: o.env,
      stdio: [o.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(-1, `\ntimed out after ${o.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`);
    }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.stdout!.on("data", (b: Buffer) => {
      size += b.length;
      if (size > maxOut) {
        overflow = true;
        child.kill("SIGKILL");
        finish(-1, "\noutput too large");
        return;
      }
      out.push(b);
    });
    child.stderr!.on("data", (b: Buffer) => {
      if (err.reduce((n, x) => n + x.length, 0) < 1024 * 1024) err.push(b);
      if (o.onStderrLine) {
        lineBuf += b.toString("utf8");
        const lines = lineBuf.split(/[\r\n]/);
        lineBuf = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) o.onStderrLine(line.trim());
      }
    });
    child.on("error", (e: NodeJS.ErrnoException) =>
      finish(-1, `spawn failed: ${e.code ?? e.message}`),
    );
    child.on("close", (code) => finish(code ?? -1));
    if (o.input !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(o.input);
    }
  });
}

/** Run a fixed system utility (mkdir, ln, rm, chmod, tee), optionally as the harness user. */
export async function util(
  bin: string,
  args: string[],
  o: { runAs: RunAs | null; input?: string | Buffer; setprivBin?: string; ok?: number[] },
): Promise<ExecResult> {
  const res = await exec(bin, args, {
    // From /: the child never starts in a folder of the host's (every path given is absolute).
    cwd: "/",
    env: { PATH: SAFE_PATH, LC_ALL: "C", HOME: "/nonexistent" },
    runAs: o.runAs,
    input: o.input,
    setprivBin: o.setprivBin,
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
  setprivBin?: string;
  onStderrLine?: (line: string) => void;
  maxOutputBytes?: number;
}

/**
 * git in a folder of the host's that is neither a mirror nor a checkout (the owner's project
 * folder, a new empty project): the hardened env of `git` (no system or global config, no hooks, no
 * prompt), run in `cwd`. `path` and `home` replace PATH and HOME when given, so git is found where
 * the host has it. A non-zero exit not in `ok` throws WorkspaceError('git').
 */
export function hostGit(
  cwd: string,
  args: string[],
  o: { home?: string | null; path?: string | null; timeoutMs?: number; ok?: number[] } = {},
): Promise<ExecResult> {
  const extraEnv: Record<string, string> = {};
  if (o.home) extraEnv.HOME = o.home;
  if (o.path) extraEnv.PATH = o.path;
  return git(args, { cwd, extraEnv, timeoutMs: o.timeoutMs, ok: o.ok });
}

/** Run git with the hardened env. A non-zero exit not in `ok` throws WorkspaceError('git'). */
export async function git(args: string[], c: GitCall = {}): Promise<ExecResult> {
  const pre: string[] = [];
  if (c.gitDir) pre.push(`--git-dir=${c.gitDir}`);
  if (c.workTree) pre.push(`--work-tree=${c.workTree}`);
  const safeDirs = [...(c.safeDirs ?? [])];
  if (c.gitDir) safeDirs.push(c.gitDir);
  if (c.workTree) safeDirs.push(c.workTree);
  const res = await exec("git", ["--no-pager", ...pre, ...args], {
    cwd: c.cwd ?? "/",
    env: buildGitEnv({ safeDirs, protocols: c.protocols, extra: c.extraEnv }),
    runAs: c.runAs ?? null,
    input: c.input,
    timeoutMs: c.timeoutMs,
    setprivBin: c.setprivBin,
    onStderrLine: c.onStderrLine,
    maxOutputBytes: c.maxOutputBytes,
  });
  if (!(c.ok ?? [0]).includes(res.code)) {
    const detail = (res.stderr || res.stdout).trim().split("\n").slice(-3).join(" ").slice(0, 400);
    throw new WorkspaceError("git", `git ${args[0]} failed (exit ${res.code}): ${detail}`);
  }
  return res;
}
