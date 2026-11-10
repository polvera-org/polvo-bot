// The per-run settings file handed to the CLI with `--settings`. It applies even with
// `--setting-sources ""` (verified on 2.1.322), so it is the only settings layer a run sees.
import { basename, dirname, join, resolve } from "node:path";

import type { RunRequest } from "@polvo/kernel";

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

/** Under HOME: package-manager caches builds read and write (corepack, npm, pnpm store). */
const HOME_CACHES = [".npm", ".cache", "Library/pnpm", "Library/Caches/pnpm"];
/** Under HOME: read-only files tools need to start. */
const HOME_READ = [".gitconfig", ".config/git"];

/** A `.../bin` directory brings its install root (node's npm lives in `../lib`). */
function toolRoots(dirs: string[]): string[] {
  return dirs.map((d) => resolve(d)).map((d) => (basename(d) === "bin" ? dirname(d) : d));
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
  const caches = HOME_CACHES.map((p) => join(home, p));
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
        ...toolRoots(sandbox.buildPath),
        ...caches,
        ...HOME_READ.map((p) => join(home, p)),
      ]),
      allowWrite: unique([workdir, ...caches]),
      denyWrite: [runDir, join(workdir, ".claude")],
    },
    network: {
      allowedDomains: req.network ? (sandbox.allowedDomains ?? DEFAULT_SANDBOX_DOMAINS) : [],
    },
  };
  return settings;
}
