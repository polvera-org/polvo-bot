// The per-run settings file handed to the CLI with `--settings`. It applies even with
// `--setting-sources ""` (verified on 2.1.322), so it is the only settings layer a run sees.
import { basename, dirname, join, resolve } from "node:path";

import type { RunRequest } from "@polvo/kernel";

import { extraDirsOf, memoryDirOf } from "./args.js";

/**
 * Development on the owner's own machine (isolation `none`): runs are the owner, with the real
 * HOME. The CLI's sandbox (Seatbelt on macOS) then confines every Bash command.
 */
export interface DevSandbox {
  /** The owner's home. Shell commands may not read or write it, except the paths below. */
  home: string;
  /** Directories of node, npm/pnpm and git the host uses; readable so builds work. */
  buildPath: string[];
  /** Hosts shell commands may reach when the run has network on (npm registries by default). */
  allowedDomains?: string[];
  /**
   * The owner's corepack folder (default `~/.cache/node/corepack`). Where node's `pnpm` is
   * corepack's shim, the pnpm it runs lives here: readable, never writable, so `pnpm` works
   * offline without a run being able to replace it.
   */
  corepackHome?: string;
}

/** Corepack's own default home under HOME. */
const COREPACK_DEFAULT = ".cache/node/corepack";

/** The owner's corepack folder, read-only inside the sandbox. */
export function corepackHome(sandbox: DevSandbox): string {
  return resolve(sandbox.corepackHome ?? join(sandbox.home, COREPACK_DEFAULT));
}

/** Registries an install needs. Only used when the run's policy allows network. */
export const DEFAULT_SANDBOX_DOMAINS = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
];

/** Under HOME: read-only files tools need to start. */
const HOME_READ = [".gitconfig", ".config/git"];

/**
 * The package-manager caches of a sandboxed run: under the space's harness HOME (`req.home`,
 * inside the app's data directory), one set per space, shared by that space's runs so installs
 * stay fast. Never the owner's own `~/.npm`, `~/.cache` or `~/Library/pnpm`: a shell command that
 * could write those could replace programs the owner runs later (`~/Library/pnpm/pnpm`).
 */
export function sandboxCacheRoot(req: Pick<RunRequest, "home">): string {
  return join(resolve(req.home), "tool-cache");
}

/** The folders `sandboxCacheEnv` points at; all inside `sandboxCacheRoot`. */
export function sandboxCacheDirs(req: Pick<RunRequest, "home">): Record<string, string> {
  const root = sandboxCacheRoot(req);
  return {
    npm: join(root, "npm"),
    pnpmStore: join(root, "pnpm-store"),
    pnpmCache: join(root, "pnpm-cache"),
    pnpmState: join(root, "pnpm-state"),
    xdgCache: join(root, "xdg-cache"),
    xdgState: join(root, "xdg-state"),
    corepack: join(root, "corepack"),
  };
}

/**
 * The child env that moves every cache npm, npx, pnpm and node tools write away from the owner's
 * HOME, into the space's own folders (the only writable place outside the checkout). Corepack
 * keeps the owner's folder, read-only (`corepackHome`), and never looks for a newer version.
 * Without `sandbox`, corepack gets the space's own folder too.
 */
export function sandboxCacheEnv(
  req: Pick<RunRequest, "home">,
  sandbox?: DevSandbox | null,
): Record<string, string> {
  const d = sandboxCacheDirs(req);
  return {
    // npm and npx (npx keeps its packages in `<cache>/_npx`; logs go to `<cache>/_logs`).
    npm_config_cache: d.npm!,
    npm_config_update_notifier: "false",
    // pnpm reads its settings from npm_config_* too: store, metadata cache and state.
    npm_config_store_dir: d.pnpmStore!,
    npm_config_cache_dir: d.pnpmCache!,
    npm_config_state_dir: d.pnpmState!,
    // Anything that follows the XDG layout (pnpm on Linux, many node tools).
    XDG_CACHE_HOME: d.xdgCache!,
    XDG_STATE_HOME: d.xdgState!,
    COREPACK_HOME: sandbox ? corepackHome(sandbox) : d.corepack!,
    COREPACK_DEFAULT_TO_LATEST: "0",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  };
}

/**
 * A `.../bin` directory brings its install root (node's npm lives in `../lib`). Never `/`: the CLI
 * re-denies a `denyRead` entry that sits inside an `allowRead` one (2.1.322), so `/bin` widened to
 * `/` would deny all of HOME again, checkout and memory included.
 */
function toolRoots(dirs: string[]): string[] {
  return dirs
    .map((d) => resolve(d))
    .map((d) => (basename(d) === "bin" && dirname(d) !== "/" ? dirname(d) : d));
}

const unique = <T>(list: T[]): T[] => [...new Set(list)];

export function claudeSettings(req: RunRequest, sandbox: DevSandbox | null): object {
  const settings: Record<string, unknown> = {
    // Auto-memory writes notes under ~/.claude/projects and reads them into later runs.
    autoMemoryEnabled: false,
    permissions: { disableBypassPermissionsMode: "disable" },
  };
  if (!sandbox) return settings;
  const workdir = resolve(req.workdir);
  const runDir = resolve(req.runDir);
  const home = resolve(sandbox.home);
  const caches = sandboxCacheRoot(req);
  // The agent's memory: a link in the checkout whose target Seatbelt checks, so it needs its own
  // entries (only this agent's folder, never the memory root with its `.git`).
  const mem = memoryDirOf(req);
  const memory = mem ? [mem] : [];
  // The agent's other folders: checkouts like the workdir, with the same entries.
  const extra = extraDirsOf(req);
  settings.sandbox = {
    enabled: true,
    // No sandbox means no boundary: refuse to run rather than run open.
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    // Inside the sandbox a command needs no yes; the deny rules still apply.
    autoAllowBashIfSandboxed: true,
    filesystem: {
      denyRead: [home, runDir],
      allowRead: unique([
        workdir,
        ...extra,
        ...memory,
        caches,
        corepackHome(sandbox),
        ...toolRoots(sandbox.buildPath),
        ...HOME_READ.map((p) => join(home, p)),
      ]),
      // The checkout, the agent's memory and the space's own caches; nothing else of the owner's HOME.
      allowWrite: unique([workdir, ...extra, ...memory, caches]),
      // A memory folder's git history is polvo's record of it: the agent writes notes, never `.git`.
      denyWrite: [
        runDir,
        join(workdir, ".claude"),
        ...extra.map((d) => join(d, ".claude")),
        ...memory.flatMap((m) => [join(m, ".claude"), join(m, ".git")]),
      ],
    },
    network: {
      allowedDomains: req.network ? (sandbox.allowedDomains ?? DEFAULT_SANDBOX_DOMAINS) : [],
    },
  };
  return settings;
}
