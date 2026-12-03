// The per-run settings file handed to the CLI with `--settings`. It applies even with
// `--setting-sources ""` (verified on 2.1.322), so it is the only settings layer a run sees.
import { basename, dirname, join, resolve } from "node:path";

import type { RunRequest } from "@polvo/kernel";

import { autonomousRun, extraDirsOf, memoryDirsOf, readableSkillsDirOf } from "./args.js";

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
  };
}

/**
 * The child env that moves every cache npm, npx, pnpm and node tools write away from the owner's
 * HOME, into the space's own folders (the only writable place outside the checkout). Node 26 has
 * no corepack: pnpm is the one on the build path, readable and never writable.
 */
export function sandboxCacheEnv(req: Pick<RunRequest, "home">): Record<string, string> {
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
    // The CLI appends "Generated with Claude Code" and a `Co-Authored-By: Claude` trailer to the
    // commits and PR bodies it writes. The owner's history carries no such lines: empty strings
    // turn them off (`includeCoAuthoredBy` is the same switch on older CLIs).
    attribution: { commit: "", pr: "" },
    includeCoAuthoredBy: false,
    // No bypass mode, except on a run the engine's gate let work without asking (design 9.3):
    // there the setting would stand against `--dangerously-skip-permissions`.
    ...(autonomousRun(req) ? {} : { permissions: { disableBypassPermissionsMode: "disable" } }),
  };
  if (!sandbox) return settings;
  const workdir = resolve(req.workdir);
  const runDir = resolve(req.runDir);
  const home = resolve(sandbox.home);
  const caches = sandboxCacheRoot(req);
  // The agent's memory and the space's shared folder: links in the checkout whose targets Seatbelt
  // checks, so they need their own entries (only those two folders, never the memory root with its
  // `.git`).
  const memory = memoryDirsOf(req);
  // The agent's other folders: checkouts like the workdir, with the same entries.
  const extra = extraDirsOf(req);
  // The run's skills folder in the space's state folder: readable (a skill's bundled files),
  // never writable. None for a summary or untrusted run, nor without a state folder.
  const plugin = readableSkillsDirOf(req);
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
        ...(plugin ? [plugin] : []),
        caches,
        ...toolRoots(sandbox.buildPath),
        ...HOME_READ.map((p) => join(home, p)),
      ]),
      // The checkout, the agent's memory and the space's own caches; nothing else of the owner's HOME.
      allowWrite: unique([workdir, ...extra, ...memory, caches]),
      // A memory folder's git history is polvo's record of it: the agent writes notes, never `.git`.
      denyWrite: [
        runDir,
        ...(plugin ? [plugin] : []),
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
