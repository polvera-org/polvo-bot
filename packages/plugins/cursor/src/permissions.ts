// The per-run `cli-config.json`: the only place cursor-agent takes permission rules from besides
// project files. It is written to a directory of ours and pointed to with CURSOR_CONFIG_DIR, so
// nothing is ever written to ~/.cursor or the checkout.
//
// How cursor-agent 2025.09.12 decides, read from its bundle (not observed in a run; the CLI on
// this machine is signed out):
// - Print mode (-p) without --force answers every "needs approval" with no. Nothing can prompt.
// - Rules from these files are merged (allow ∪ allow, deny ∪ deny; deny wins): CURSOR_CONFIG_DIR's
//   cli-config.json, every `.cursor/cli.json` from the repository root down to the cwd,
//   `<repo>/.claude/settings.json` and `~/.claude/settings.json` (Bash(...) entries count as Shell).
// - Reads are never blocked unless a Read(...) deny matches. Anywhere.
// - Writes: a deny blocks; an explicit Write(...) allow permits anything, dot files and the CLI's
//   own config files included; otherwise a write inside the cwd is allowed unless it touches a dot
//   path (other than .cursor/.vscode) or cli.json, cli-config.json, mcp-approvals.json; a write
//   outside the cwd needs approval, so it is refused. That default is narrower than any Write
//   allow we could add, so edit runs add none.
// - Shell: each simple command of a line must match a Shell(...) allow, and a line with redirects
//   or a structure the CLI cannot parse needs approval: refused. Shell(cmd) matches the first word
//   or a prefix "cmd "; Shell(cmd:args) globs the arguments. `*` is the only wildcard (any text).
// - MCP tools always need approval without --force: refused. So app tools cannot work.
import { resolve, sep } from "node:path";

import type { RunRequest } from "@polvo/kernel";

/**
 * Commands an edit run may use: what building and checking a small site needs. Read-only file
 * listing is the CLI's own default (`Shell(ls)`).
 */
export const DEFAULT_SHELL_ALLOW = [
  "ls",
  "pwd",
  "npm",
  "npx",
  "pnpm",
  "node",
  "polvo-site",
  "git:status*",
  "git:diff*",
  "git:log*",
];

/**
 * Dropped from the defaults in development (`POLVO_ISOLATION=none`): Cursor has no shell sandbox,
 * so these would run any code as the owner. Extra commands the owner adds in settings still apply.
 */
export const DEV_SHELL_DROPPED = ["node", "npm", "npx", "pnpm"];

/** Home paths no run may read, whatever the mode. Cursor's own sign-in lives in the first two. */
export const SENSITIVE_HOME = [
  ".cursor",
  ".cursor-agent",
  ".config/cursor",
  ".ssh",
  ".aws",
  ".config",
  ".gnupg",
  ".docker",
  ".kube",
  ".claude",
  ".claude.json",
  ".netrc",
  ".npmrc",
  "Library/Keychains",
];

const DENIED_GIT =
  "commit reset checkout switch branch worktree config remote rebase merge push pull fetch clone".split(
    " ",
  );

const DENIED_SHELL = [
  ...DENIED_GIT.map((v) => `git:*${v}*`),
  "git:*--output*", // `git diff --output=<file>` writes anywhere
  "curl",
  "wget",
  "ssh",
  "scp",
  "nc",
  "security", // the macOS keychain tool
  "cursor-agent",
  "agent",
];

const DENIED_READ = ["*/.env*", "*.pem", "*.key", "*/id_*"];
/** Files a later run would load as its own config: never agent-writable. */
const DENIED_WRITE = ["*/.cursor/*", "*/.claude/*", "*/.git/*", "*/.env*"];

const OUTSIDE_ROOTS = [
  "/etc",
  "/root",
  "/home",
  "/Users",
  "/var",
  "/srv",
  "/opt",
  "/proc",
  "/sys",
  "/tmp",
  "/private",
];
const MAC_LINKS: Record<string, string[]> = {
  "/tmp": ["/private/tmp"],
  "/var": ["/private/var"],
  "/etc": ["/private/etc"],
};

/**
 * Read and write denies for the system roots that hold none of `keep` (the workdir, the agent's
 * memory folder, and the skills folder the run must read). A deny beats any allow in Cursor, so a root that holds one of
 * them cannot be denied; in development that root is the rest of /Users.
 */
export function outsideDenies(keep: string[]): string[] {
  const paths = keep.map((p) => resolve(p));
  const holds = (root: string) => paths.some((p) => p === root || p.startsWith(root + sep));
  const linked = (root: string) =>
    holds(root) ||
    (MAC_LINKS[root] ?? []).some(holds) ||
    (root === "/private" && Object.keys(MAC_LINKS).some(holds));
  return OUTSIDE_ROOTS.filter((r) => !linked(r)).flatMap((r) => [`Read(${r}/*)`, `Write(${r}/*)`]);
}

export interface CursorConfigInput {
  req: RunRequest;
  /** Where the skills were written, or null. Must stay readable. */
  skillsDir: string | null;
  /** The directory CURSOR_CONFIG_DIR points to: never agent-writable. */
  configDir: string;
  /** HOME the child sees (the developer's own in development). */
  home: string | null;
  /** Extra Shell(...) bodies from the plugin settings, e.g. `make`. */
  extraShellAllow?: string[];
  /** Development (`POLVO_ISOLATION=none`): no OS boundary, so no `DEV_SHELL_DROPPED` by default. */
  development?: boolean;
}

const unique = <T>(list: T[]): T[] => [...new Set(list)];

/** The rules for one run. */
export function cursorPermissions(o: CursorConfigInput): { allow: string[]; deny: string[] } {
  const { req } = o;
  const summary = req.purpose === "summary";
  const edit = req.permission === "edit" && !summary;
  const homes = unique([req.home, req.env.HOME, o.home].filter((h): h is string => Boolean(h)));
  const defaults = o.development
    ? DEFAULT_SHELL_ALLOW.filter((c) => !DEV_SHELL_DROPPED.includes(c))
    : DEFAULT_SHELL_ALLOW;
  const allow = edit
    ? unique([...defaults, ...(o.extraShellAllow ?? [])].map((c) => `Shell(${c})`))
    : [];
  const deny = unique([
    ...DENIED_SHELL.map((c) => `Shell(${c})`),
    ...DENIED_READ.map((p) => `Read(${p})`),
    ...DENIED_WRITE.map((p) => `Write(${p})`),
    ...homes.flatMap((h) =>
      SENSITIVE_HOME.flatMap((p) => [
        `Read(${resolve(h, p)})`,
        `Read(${resolve(h, p)}/*)`,
        `Write(${resolve(h, p)}/*)`,
      ]),
    ),
    `Write(${resolve(req.runDir)}/*)`,
    `Write(${resolve(o.configDir)}/*)`,
    // The agent's memory is linked into the workdir from outside it: its root stays open too.
    ...outsideDenies([
      req.workdir,
      ...(req.memoryDir ? [req.memoryDir] : []),
      ...(o.skillsDir ? [o.skillsDir] : []),
    ]),
    // read and the summary: no shell and no writes at all.
    ...(edit ? [] : ["Shell(*)", "Write(*)"]),
    ...(req.network && !summary ? [] : ["WebFetch(*)"]),
  ]);
  return { allow, deny };
}

/**
 * The whole file. `channel: "static"` turns off the CLI's background update check during runs
 * (the bundle skips it for that channel); the schema accepts static | prod | lab.
 */
export function cursorCliConfig(o: CursorConfigInput): object {
  return {
    version: 1,
    editor: { vimMode: false },
    hasChangedDefaultModel: false,
    channel: "static",
    permissions: cursorPermissions(o),
  };
}
