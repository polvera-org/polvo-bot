// The one place a run's request becomes a `LaunchSpec`, and the shape every launcher checks a spec
// against before it starts anything. Nothing here starts a process.
import { isAbsolute, relative, resolve } from "node:path";

import type { PreparedRun, RunRequest } from "../points/harness.js";
import {
  LauncherError,
  runIdentity,
  type ExecSpec,
  type HostEndpoint,
  type LaunchFolder,
  type LaunchNetwork,
  type LaunchSpec,
} from "./launcher.js";

/**
 * Refuses a bare binary name when the child's PATH has a folder inside its HOME (G4). A computer
 * run puts tool homes on PATH, and HOME is shared with the space's untrusted runs, so a name looked
 * up there could be a program a run planted. Harness CLIs come from `/opt/polvo-harness` by
 * absolute path. Returns the reason, or null when `bin` is safe to start. Moved from proc.ts.
 */
export function binOutsideHomeError(bin: string, env: Record<string, string>): string | null {
  if (isAbsolute(bin)) return null;
  const home = env.HOME;
  if (!home) return null;
  const inHome = (env.PATH ?? "")
    .split(":")
    .some((dir) => dir === home || dir.startsWith(home.endsWith("/") ? home : `${home}/`));
  return inHome
    ? `"${bin}" is not an absolute path and the child's PATH reaches into its HOME`
    : null;
}

/** `path` is `dir` or inside it. */
const within = (dir: string, path: string): boolean => {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** The loopback port a URL names, or null for any other host (or no URL). */
function loopbackPort(url: string | null | undefined): number | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (!LOOPBACK.has(u.hostname)) return null;
    if (u.port) return Number(u.port);
    return u.protocol === "https:" ? 443 : 80;
  } catch {
    // ignore: not a URL, so it names no endpoint
    return null;
  }
}

/**
 * What a process may reach, from its env and the host URLs it was told to use. No proxy in the env
 * (development, `POLVO_ISOLATION=none`): `open`. Else `endpoints`: the loopback ports of the URLs
 * and of `HTTPS_PROXY` and `HTTP_PROXY`, so a run can reach exactly what it was told to use.
 */
export function launchNetworkOf(
  env: Readonly<Record<string, string>>,
  urls: readonly (string | null | undefined)[] = [],
): LaunchNetwork {
  const proxies = [env.HTTPS_PROXY, env.HTTP_PROXY].filter((v): v is string => !!v);
  if (proxies.length === 0) return { kind: "open" };
  const ports = new Set<number>();
  for (const url of [...urls, ...proxies]) {
    const port = loopbackPort(url);
    if (port !== null) ports.add(port);
  }
  const endpoints: HostEndpoint[] = [...ports].sort((a, b) => a - b).map((port) => ({ port }));
  return { kind: "endpoints", endpoints };
}

/** Absolute paths, each folder once; a folder inside another one is dropped (folders do not nest). */
function outermost(paths: readonly (string | null | undefined)[]): LaunchFolder[] {
  const all = [...new Set(paths.filter((p): p is string => !!p).map((p) => resolve(p)))];
  return all
    .filter((p) => !all.some((q) => q !== p && within(q, p)))
    .map((path) => ({ path, mode: "rw" as const }));
}

/** A harness run's spec: `runHarnessProcess` (`stdin: "end"`) and `runHarnessDuplex` (`"open"`). */
export function launchSpecOf(
  req: RunRequest,
  prepared: PreparedRun,
  o: { stdin: "end" | "open" },
): LaunchSpec {
  return {
    label: `run:${req.runId}`,
    argv: prepared.argv,
    env: prepared.env,
    cwd: resolve(req.workdir),
    as: runIdentity(req.runAs),
    folders: outermost([
      req.workdir,
      ...(req.extraDirs ?? []),
      req.memoryDir,
      req.knowledgeDir,
      req.home,
      req.runDir,
      req.stateDir,
    ]),
    network: launchNetworkOf(prepared.env, [req.mcp?.url, req.modelProxy?.url]),
    limits: req.processLimits ?? null,
    oomVictim: req.runAs != null,
    stderr: "tail",
    stdin: o.stdin,
    ...(o.stdin === "end" && prepared.stdin !== undefined ? { input: prepared.stdin } : {}),
  };
}

const invalid = (message: string) => new LauncherError("invalid_spec", message);

function checkNetwork(network: LaunchNetwork | undefined): void {
  if (!network || network.kind !== "endpoints") return;
  for (const e of network.endpoints)
    if (!Number.isInteger(e.port) || e.port < 1 || e.port > 65535)
      throw invalid(`endpoint port ${e.port} is not a port`);
}

function checkFolders(spec: LaunchSpec | ExecSpec, kind: "spawn" | "exec"): void {
  const folders = spec.folders;
  if (!folders) {
    if (kind === "spawn" && spec.as.kind === "run")
      throw invalid("a spawn as a run identity must declare its folders");
    return;
  }
  for (const f of folders)
    if (!isAbsolute(f.path)) throw invalid(`folder ${f.path} is not an absolute path`);
  for (const f of folders)
    if (folders.some((g) => g !== f && within(g.path, f.path)))
      throw invalid(`folder ${f.path} is inside another declared folder`);
  if (spec.cwd !== "/" && !folders.some((f) => within(f.path, spec.cwd)))
    throw invalid(`cwd ${spec.cwd} is not inside a declared folder`);
}

/**
 * Throws `LauncherError("invalid_spec")` for a spec no launcher may start: an empty or non-string
 * argv, a relative cwd, folders that are relative or nest or leave out the cwd, a missing folder
 * list on a `run` spawn, a port that is not one, a bare binary that PATH would find inside HOME.
 */
export function checkLaunchSpec(spec: LaunchSpec | ExecSpec, kind: "spawn" | "exec"): void {
  const [bin] = spec.argv;
  if (!bin || !spec.argv.every((a) => typeof a === "string"))
    throw invalid("argv must be a non-empty list of strings");
  if (!isAbsolute(spec.cwd)) throw invalid(`cwd ${spec.cwd} is not an absolute path`);
  const unsafe = binOutsideHomeError(bin, spec.env);
  if (unsafe) throw invalid(unsafe);
  checkFolders(spec, kind);
  checkNetwork(spec.network);
  if (kind === "exec") {
    const e = spec as ExecSpec;
    if (!Number.isFinite(e.timeoutMs) || e.timeoutMs <= 0)
      throw invalid("exec needs a positive timeoutMs");
  }
}
