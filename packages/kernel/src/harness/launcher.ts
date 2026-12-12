// The one way polvo starts a process: a `Launcher`. The local launcher (`local/`) runs it on this
// host as a run user (setpriv, prlimit, choom, the user-namespace filter, holds, sweeps); a
// sandbox launcher can take its place later without a caller changing. Callers say what they
// start and as whom, and declare the folders and network it needs; never how. The local launcher
// checks that declaration's shape and does not enforce it: on this host the walls are file modes,
// one uid per space and the firewall (docs/security.md). This file is the contract only.
import type { Readable, Writable } from "node:stream";

import type { ProcessLimits, RunAs } from "../points/harness.js";

/**
 * Who a process runs as. Made by the engine and passed on unread by everything else.
 * `host`: polvo itself, with polvo's files, network and privileges. For trusted programs on
 * input polvo chose (tar on a verified download, git in a mirror). Never isolated by any launcher.
 * `run`: something an agent controls or wrote. A launcher isolates it as far as it can and says
 * how far in `capabilities()`.
 */
export type LaunchIdentity =
  | { kind: "host" }
  | {
      kind: "run";
      /** Local launcher only: the OS user. Null: no run users (development). A sandbox launcher ignores it. */
      runAs: RunAs | null;
      /** What `sweep` stops together. Default: `uid:<runAs.uid>`. Never a secret. The local launcher ignores it. */
      group?: string;
    };

export const HOST: LaunchIdentity = { kind: "host" };
export const runIdentity = (runAs: RunAs | null | undefined, group?: string): LaunchIdentity => ({
  kind: "run",
  runAs: runAs ?? null,
  ...(group !== undefined ? { group } : {}),
});

/** `as.group`, else `uid:<runAs.uid>`, else null (the host, or a run identity with neither). */
export function groupOf(as: LaunchIdentity): string | null {
  if (as.kind !== "run") return null;
  return as.group ?? (as.runAs ? `uid:${as.runAs.uid}` : null);
}

/** What a folder of a harness run is (`launchSpecOf`). For a sandbox launcher's limits and messages. */
export type LaunchFolderRole =
  | "workdir"
  | "extra"
  | "mirror"
  | "memory"
  | "shared"
  | "home"
  | "run"
  | "state"
  | "authority";

/** A host folder the process may use, seen at the same absolute path. Folders do not nest. */
export interface LaunchFolder {
  path: string;
  mode: "ro" | "rw";
  /** Set by `launchSpecOf` only. The local launcher ignores it. */
  role?: LaunchFolderRole;
}

/** A service of the host the process may reach at `127.0.0.1:<port>`. */
export interface HostEndpoint {
  port: number;
  /** The host unix socket behind the port, when the service listens on one (the egress proxy for sandbox steps). */
  socket?: string;
}

export type LaunchNetwork =
  | { kind: "none" }
  | { kind: "endpoints"; endpoints: readonly HostEndpoint[] }
  | { kind: "open" };

interface LaunchBase {
  /** For logs and `reap`: `run:<runId>`, `check:<sessionId>`, `sign-in:<harness>`. Never a secret. */
  label: string;
  /** argv[0] is the program. No shell. Carries no secret. */
  argv: readonly string[];
  /** The exact environment. Nothing is inherited or added. */
  env: Readonly<Record<string, string>>;
  /** Absolute. Inside one of `folders`, or `/`. */
  cwd: string;
  as: LaunchIdentity;
  /**
   * What the process may read and write besides its program files. Required for `spawn` with a
   * `run` identity. Absent on `exec`: the launcher's whole view, which only the local launcher has.
   */
  folders?: readonly LaunchFolder[];
  /** Default `none`. What the process may reach, at most. */
  network?: LaunchNetwork;
  limits?: ProcessLimits | null;
  /** True: under memory pressure this process goes before the app. */
  oomVictim?: boolean;
  /** `tail` (default): the last 4096 characters arrive in the exit. `merge`: stderr is part of stdout. */
  stderr?: "tail" | "merge";
  /** Local launcher only; any other launcher ignores it. */
  local?: {
    /** The child may create a user namespace (the sandbox step launcher, `netns.ts`). Default false. */
    userNamespace?: boolean;
  };
}

export interface LaunchSpec extends LaunchBase {
  /** Written to stdin, which is then closed. Absent with `stdin: "open"`. */
  input?: string;
  /** `open`: stdin stays open and the caller writes through the handle. Default `end`. */
  stdin?: "end" | "open";
}

export interface LaunchExit {
  code: number | null;
  signal: string | null;
  /** Raw; the caller redacts. Empty with `stderr: "merge"`. */
  stderrTail: string;
  /** The program could not be started: `ENOENT`, `EACCES`. Null when it ran. */
  spawnError: string | null;
  /** The launcher's backend could not start anything. The process never ran; trying again may work. */
  unavailable: boolean;
}

export interface LaunchHandle {
  /** The process's output in order. One consumer. Ends when the output ends. */
  stdout: AsyncIterable<Uint8Array>;
  /** With `stdin: "open"`: writes are dropped once the process has gone. Otherwise both do nothing. */
  write(data: string | Uint8Array): void;
  end(): void;
  /**
   * Stops the process and everything it started: ask, wait `graceMs` (default 5000), force.
   * Resolves when nothing is left. Idempotent. Never rejects.
   */
  cancel(graceMs?: number): Promise<void>;
  cancelled(): boolean;
  /** Resolves after the process ended and stdout was fully delivered. Never rejects. */
  exit: Promise<LaunchExit>;
  /** False when the program could not be started. Known as soon as `spawn` returns. */
  started: boolean;
  /**
   * What to store so that `reap` can stop this process after a crash of the host. The one place a
   * pid leaves the launcher: recovery needs a durable name, and `runs.pid` and
   * `runs.harness_command` already hold it. A sandbox launcher returns null and finds orphans by label.
   */
  orphan: { pid: number; command: string } | null;
}

export interface ExecSpec extends LaunchBase {
  /** Required: `exec` is bounded. At the bound the tree is stopped as `cancel(killGraceMs)` does. */
  timeoutMs: number;
  /** Default 500. 0: force at once. */
  killGraceMs?: number;
  input?: string | Uint8Array | Readable;
  /**
   * Stdout goes here instead of being captured. `exec` ends it and resolves after it was flushed.
   * A write that returns false holds the command's output back until `drain`. `exec` listens for
   * its `error` from the start: one stops the tree and is the outcome's `outputError`.
   */
  output?: Writable;
  /** Default 8 MiB of captured stdout. */
  maxOutputBytes?: number;
  /** `kill` (default): over the cap the tree is stopped. `tail`: the last `maxOutputBytes` are kept. */
  overflow?: "kill" | "tail";
  /** Default 4096 characters of stderr tail. */
  maxStderrChars?: number;
  /** Each chunk as it arrives, before any cap. */
  onOutput?(chunk: Uint8Array, stream: "stdout" | "stderr"): void;
  /** Aborting stops the tree like the bound does. */
  signal?: AbortSignal;
}

export interface ExecOutcome {
  code: number | null;
  signal: string | null;
  stdout: Uint8Array;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** Stdout went over `maxOutputBytes`. */
  overflow: boolean;
  spawnError: string | null;
  /**
   * `output` failed (`ENOSPC`, `EIO`, or the error's message); the tree was stopped if it still
   * ran. Null otherwise. Set, the outcome is a failure whatever `code` says: what reached `output`
   * may be cut short.
   */
  outputError: string | null;
  unavailable: boolean;
}

export interface Capability {
  ok: boolean;
  /** Why not, in a sentence the owner reads. Null when `ok`. */
  reason: string | null;
}

export interface LauncherCapabilities {
  /** `local` today. For logs and `polvo verify`. */
  backend: string;
  /**
   * Proven in this process: a `run` process cannot read the app's environment, memory, database
   * or any file outside its folders, cannot reach the app's ports or any address but the host
   * endpoints, and cannot read, signal or change another space's processes and files.
   */
  isolation: Capability;
  /**
   * On top of `isolation`: what the agent's computer needs (shell, tool homes, a test database)
   * is walled off as well. Never ok while `isolation` is not.
   */
  computer: Capability;
}

export type ReapResult = "stopped" | "gone" | "mismatch" | "unknown";

export interface Launcher {
  /** A long-lived process. Throws `LauncherError("invalid_spec")` before anything starts; never otherwise. */
  spawn(spec: LaunchSpec): LaunchHandle;
  /** One bounded command. Rejects only with `LauncherError("invalid_spec")`. */
  exec(spec: ExecSpec): Promise<ExecOutcome>;
  /**
   * Stops everything running as `as`: ask, wait `graceMs`, force until nothing is left
   * (`graceMs: 0`: force at once). True only when confirmed empty. Rejects for `host`, and for a
   * `run` identity with no run user (that is the app's own user).
   */
  sweep(as: LaunchIdentity, o: { graceMs: number }): Promise<boolean>;
  /** After a crash of the host: stops what a `spawn` of an earlier process left for `label`, if it is certainly that. */
  reap(orphan: {
    label: string;
    since: Date;
    graceMs: number;
    pid?: number;
    command?: string;
  }): Promise<ReapResult>;
  /** Read at every decision, never cached by the caller. */
  capabilities(): LauncherCapabilities;
}

export class LauncherError extends Error {
  constructor(
    readonly code: "invalid_spec",
    message: string,
  ) {
    super(message);
    this.name = "LauncherError";
  }
}
