// How a launcher spec becomes a Sandcrab sandbox and process, and how a Sandcrab exit becomes a
// launcher exit. Pure functions: nothing here talks to the server. Design:
// docs/plans/sandcrab-launcher.design.md, sections 3.2, 4.2, 4.3 and 5;
// docs/plans/sandcrab-adoption.design.md, phase 3.
import type { ForwardSpec, ProcessExit, SandboxSpec, SpawnOptions } from "@sandcrab/sdk";

import { errorMessage } from "@polvo/base";
import {
  LauncherError,
  type ExecSpec,
  type LaunchExit,
  type LaunchNetwork,
  type LaunchSpec,
} from "@polvo/kernel/harness";

import { mountsOf, type MountRoot } from "./mounts.js";

/** `RUN_OOM_SCORE` of the local launcher: a run goes before the app under memory pressure. */
const RUN_OOM_SCORE = 800;
/** The SDK refuses an `RLIMIT_DATA` below this. */
const MIN_DATA_BYTES = 32 * 1024 * 1024;
/** The guest keeps at most this much stderr tail. */
const MAX_TAIL_BYTES = 65_536;
/** Sandcrab's cap on forwards per sandbox (the SDK's `MAX_FORWARDS`). */
export const MAX_FORWARDS = 16;

/** The labels on every sandbox the launcher makes. */
export const LABELS = {
  /** This install (`SandcrabLauncherOptions.owner`): what `close` and `recoverSandboxes` find. */
  owner: "polvo.owner",
  /** `groupOf(as)`: what `sweep` stops. For a run, `uid:<uid>`: the space, by its own uid. */
  group: "polvo.group",
  /** The spec's label for a spawn (`run:<runId>`), `pool` for an exec: what `reap` finds. */
  label: "polvo.label",
  /** The run id, when the spec's label is `run:<runId>`. */
  run: "polvo.run",
} as const;
export const DEFAULT_STDERR_CHARS = 4096;
export const LOST_LINE =
  "polvo: the sandbox server went away while this ran; how it ended is not known";
export const GONE_LINE =
  "polvo: the sandbox was gone (a restart of the Sandcrab server ends every sandbox); how the run ended is not known";
export const RESTART_LINE =
  "polvo: the Sandcrab server stopped (a restart or an upgrade) and ended this run; how it would have ended is not known";
/** The umask of a process the local launcher starts (inherited from polvo's own, 0007). */
export const DEFAULT_UMASK = "0007";

/** Answers that mean nothing ran and trying again may work. */
const RETRYABLE = new Set([
  "UNAVAILABLE",
  "LIMIT_EXCEEDED",
  "SHUTTING_DOWN",
  "NOT_CONNECTED",
  "CONNECTION_LOST",
  "CLOSED",
]);

export interface SandboxShape {
  template: string;
  owner: string;
  programDirs: readonly string[];
  mountRoots: readonly MountRoot[];
  sandboxUser: "runAs" | "peer";
  /** Set in the sandbox before the program starts; null: the sandbox's own (022). */
  umask: string | null;
  maxMounts: number;
  /** `host_uid` (Docker): RLIMIT_NPROC counts every process of the uid, so it goes to `pidsMax`. */
  nprocScope: string;
  ttlMs: number;
}

const invalid = (message: string) => new LauncherError("invalid_spec", message);

/** The labels of a sandbox: this install, the group, the label, and the run id when it is a run. */
export function labelsOf(
  spec: LaunchSpec | ExecSpec,
  group: string,
  label: string,
  owner: string,
): Record<string, string> {
  const labels: Record<string, string> = {
    [LABELS.owner]: owner,
    [LABELS.group]: group,
    [LABELS.label]: label,
  };
  const run = /^run:(.+)$/.exec(spec.label)?.[1];
  if (run) labels[LABELS.run] = run;
  return labels;
}

/**
 * The network of a sandbox. `none`: disabled. `endpoints`: disabled, and each endpoint a forward
 * from the same loopback port in the sandbox to the same port on polvo's loopback (or its Unix
 * socket), so the URLs in the env work unchanged. `open`: unrestricted.
 */
export function networkOf(
  network: LaunchNetwork | undefined,
): Pick<SandboxSpec, "network" | "forwards"> {
  const net = network ?? { kind: "none" };
  if (net.kind === "open") return { network: "unrestricted" };
  if (net.kind === "none") return { network: "disabled" };
  if (net.endpoints.length > MAX_FORWARDS)
    throw invalid(
      `${net.endpoints.length} endpoints is over the sandbox's cap of ${MAX_FORWARDS} forwards`,
    );
  const forwards: ForwardSpec[] = net.endpoints.map((e) => ({
    guestPort: e.port,
    target: e.socket ? { socketPath: e.socket } : { port: e.port, host: "127.0.0.1" },
  }));
  return { network: "disabled", forwards };
}

/**
 * The sandbox's user. `runAs`: the spec's uid and gid, the ones the local launcher would use, so
 * files keep their owners; a run identity with no run user is refused. `peer`: the server's default.
 */
export function userOf(
  spec: LaunchSpec | ExecSpec,
  sandboxUser: SandboxShape["sandboxUser"],
): SandboxSpec["user"] {
  if (sandboxUser === "peer" || spec.as.kind !== "run") return undefined;
  const runAs = spec.as.runAs;
  if (!runAs)
    throw invalid(
      "the Sandcrab launcher runs a sandbox as the space's uid, and this run identity has none",
    );
  return { uid: runAs.uid, gid: runAs.gid };
}

/** The sandbox a spec runs in. Throws `invalid_spec` for what the server would refuse anyway. */
export function sandboxSpecOf(
  spec: LaunchSpec | ExecSpec,
  group: string,
  label: string,
  shape: SandboxShape,
): SandboxSpec {
  const out: SandboxSpec = {
    template: shape.template,
    labels: labelsOf(spec, group, label, shape.owner),
    ttlMs: shape.ttlMs,
    mounts: mountsOf(spec.folders, shape),
    ...networkOf(spec.network),
    tmpExec: true,
  };
  const user = userOf(spec, shape.sandboxUser);
  if (user) out.user = user;
  const l = spec.limits;
  if (l) {
    out.resources = { nofile: l.openFiles };
    if (shape.nprocScope === "host_uid") out.resources.pidsMax = l.processes;
  }
  return out;
}

/**
 * The argv with the umask set first. The SDK has no umask option and a sandbox starts with 022, so
 * a shell sets it and `exec`s the program in its place: the same process, files with the modes the
 * local launcher gives them. A missing program then exits 127 instead of a `spawnError`. The shell
 * exports a `PWD` of its own; it is unset again unless the spec's env has one (`env`), so the
 * program sees exactly the env it was given. A `PWD` in the env that does not name the cwd is
 * corrected to the cwd by the shell.
 */
export function withUmask(
  argv: readonly string[],
  umask: string | null,
  env: Readonly<Record<string, string>> = {},
): readonly string[] {
  if (umask === null) return argv;
  const pwd = "PWD" in env ? "" : "unset PWD && ";
  return ["/bin/sh", "-c", `umask ${umask} && ${pwd}exec "$@"`, "polvo-umask", ...argv];
}

/** What every process gets, spawn or exec. */
export function processOf(spec: LaunchSpec | ExecSpec, shape: SandboxShape): SpawnOptions {
  const out: SpawnOptions = {
    argv: withUmask(spec.argv, shape.umask, spec.env),
    env: spec.env,
    cwd: spec.cwd,
  };
  const l = spec.limits;
  if (l) {
    if (l.dataBytes < MIN_DATA_BYTES)
      throw invalid(
        `limits.dataBytes ${l.dataBytes} is below Sandcrab's floor of ${MIN_DATA_BYTES}`,
      );
    out.limits = { dataBytes: l.dataBytes, fsizeBytes: l.fileBytes, nofile: l.openFiles };
    if (shape.nprocScope !== "host_uid") out.limits.nproc = l.processes;
  }
  if (spec.oomVictim && spec.as.kind === "run") out.oomScoreAdj = RUN_OOM_SCORE;
  if (spec.stderr) out.stderr = spec.stderr;
  return out;
}

/** The tail asked of the guest for `chars` characters: 4 bytes each, at most the guest's cap. */
export const tailBytesFor = (chars: number) => Math.min(MAX_TAIL_BYTES, 4 * chars);

/** The last `chars` characters of `text`. */
export const lastChars = (text: string, chars: number) => {
  const all = [...text];
  return all.length <= chars ? text : all.slice(-chars).join("");
};

/** A failure before the process ran (the sandbox create, a refused spawn) as an exit. */
export function exitOfError(err: unknown): LaunchExit {
  const code = (err as { code?: unknown } | null)?.code;
  return refused(typeof code === "string" ? code : "ERROR", errorMessage(err));
}

function refused(name: string, message: string): LaunchExit {
  const base = { code: null, signal: null, stderrTail: "" };
  if (RETRYABLE.has(name)) return { ...base, spawnError: null, unavailable: true };
  // The sandbox went with a server restart: a failed run, as a lost one, never a wait.
  if (name === "SANDBOX_NOT_FOUND")
    return { ...base, stderrTail: GONE_LINE, spawnError: null, unavailable: false };
  if (name === "POLICY_UNENFORCEABLE")
    return {
      ...base,
      spawnError: `sandcrab: the server refused this sandbox (its user must be in allow_sandbox_uids and allow_sandbox_gids, never root): ${message}`,
      unavailable: false,
    };
  return { ...base, spawnError: `sandcrab: ${name}: ${message}`, unavailable: false };
}

/** The SDK's own stream failures: the launcher reports them as `outputError`, not as a refusal. */
const STREAM_FAILURES = new Set(["OUTPUT_FAILED", "INPUT_FAILED"]);

/** A Sandcrab exit as the launcher says it. `chars`: the stderr tail's length in characters. */
export function exitOf(e: ProcessExit, chars: number): LaunchExit {
  const tail = lastChars(e.stderrTail, chars);
  if (e.unavailable)
    return { code: null, signal: null, stderrTail: tail, spawnError: null, unavailable: true };
  if (e.spawnError)
    return {
      code: null,
      signal: null,
      stderrTail: tail,
      spawnError: `${e.spawnError.errno}${e.spawnError.what === "cwd" ? " (cwd)" : ""}`,
      unavailable: false,
    };
  if (e.rejected && !STREAM_FAILURES.has(e.rejected.code))
    return refused(e.rejected.code, e.rejected.message);
  if (e.lost)
    return {
      code: null,
      signal: null,
      stderrTail: tail ? `${tail}\n${LOST_LINE}` : LOST_LINE,
      spawnError: null,
      unavailable: false,
    };
  return { code: e.code, signal: e.signal, stderrTail: tail, spawnError: null, unavailable: false };
}

/**
 * The exit of a process the server's stop ended: a signal it did not ask for, or a cancel by the
 * server (`serverCancelled`) that the program answered with an exit code of its own (a CLI that
 * exits 0 on SIGTERM). Lost, as a sandbox gone is: no code, no signal, a line in the stderr tail,
 * so the run fails with a message that says what happened instead of a plain SIGTERM or code 0.
 * Any other exit (one that came before the stop) is handed back as it is.
 */
export function afterServerStop(e: LaunchExit, serverCancelled: boolean): LaunchExit {
  if (e.spawnError || e.unavailable) return e;
  if (e.signal === null && !serverCancelled) return e;
  return {
    code: null,
    signal: null,
    stderrTail: e.stderrTail ? `${e.stderrTail}\n${RESTART_LINE}` : RESTART_LINE,
    spawnError: null,
    unavailable: false,
  };
}
