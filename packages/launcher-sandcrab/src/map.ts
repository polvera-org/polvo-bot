// How a launcher spec becomes a Sandcrab sandbox and process, and how a Sandcrab exit becomes a
// launcher exit. Pure functions: nothing here talks to the server. Design:
// docs/plans/sandcrab-launcher.design.md, sections 4.2 and 4.3.
import type { ProcessExit, SandboxSpec, SpawnOptions } from "@sandcrab/sdk";

import { errorMessage } from "@polvo/base";
import {
  LauncherError,
  type ExecSpec,
  type LaunchExit,
  type LaunchFolder,
  type LaunchSpec,
} from "@polvo/kernel/harness";

/** `RUN_OOM_SCORE` of the local launcher: a run goes before the app under memory pressure. */
const RUN_OOM_SCORE = 800;
/** The SDK refuses an `RLIMIT_DATA` below this. */
const MIN_DATA_BYTES = 32 * 1024 * 1024;
/** The guest keeps at most this much stderr tail. */
const MAX_TAIL_BYTES = 65_536;
export const DEFAULT_STDERR_CHARS = 4096;
export const LOST_LINE =
  "polvo: the sandbox server went away while this ran; how it ended is not known";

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
  sandboxUser: "runAs" | "peer";
  maxMounts: number;
  /** `host_uid` (Docker): RLIMIT_NPROC counts every process of the uid, so it goes to `pidsMax`. */
  nprocScope: string;
  ttlMs: number;
}

const invalid = (message: string) => new LauncherError("invalid_spec", message);

/** `path` is `dir` or inside it. */
const within = (dir: string, path: string) =>
  path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

/** The spec's folders plus the program folders (read-only), minus a program folder inside a declared one. */
export function mountsOf(
  folders: readonly LaunchFolder[] | undefined,
  shape: SandboxShape,
): LaunchFolder[] {
  const declared = [...(folders ?? [])];
  const program = shape.programDirs
    .filter((p) => !declared.some((f) => within(f.path, p)))
    .map((path) => ({ path, mode: "ro" as const }));
  const all = [...declared, ...program];
  if (all.length > shape.maxMounts)
    throw invalid(
      `${all.length} folders (with the program folders) is over the sandbox's cap of ${shape.maxMounts} mounts`,
    );
  return all;
}

/** The sandbox a spec runs in. Throws `invalid_spec` for what the server would refuse anyway. */
export function sandboxSpecOf(
  spec: LaunchSpec | ExecSpec,
  group: string,
  label: string,
  shape: SandboxShape,
): SandboxSpec {
  const net = spec.network ?? { kind: "none" };
  const out: SandboxSpec = {
    template: shape.template,
    labels: { "polvo.owner": shape.owner, "polvo.group": group, "polvo.label": label },
    ttlMs: shape.ttlMs,
    mounts: mountsOf(spec.folders, shape),
    network: net.kind === "open" ? "unrestricted" : "disabled",
    tmpExec: true,
  };
  if (net.kind === "endpoints")
    out.forwards = net.endpoints.map((e) => ({
      guestPort: e.port,
      target: e.socket ? { socketPath: e.socket } : { port: e.port, host: "127.0.0.1" as const },
    }));
  const runAs = spec.as.kind === "run" ? spec.as.runAs : null;
  if (shape.sandboxUser === "runAs" && runAs) out.user = { uid: runAs.uid, gid: runAs.gid };
  const l = spec.limits;
  if (l) {
    out.resources = { nofile: l.openFiles };
    if (shape.nprocScope === "host_uid") out.resources.pidsMax = l.processes;
  }
  return out;
}

/** What every process gets, spawn or exec. */
export function processOf(spec: LaunchSpec | ExecSpec, shape: SandboxShape): SpawnOptions {
  const out: SpawnOptions = { argv: spec.argv, env: spec.env, cwd: spec.cwd };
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
