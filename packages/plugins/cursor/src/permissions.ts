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
//   allow we could add, so edit runs add none for the cwd. The agent's other folders
//   (`--add-dir`, 2026.x) are outside the cwd: each gets a Write allow plus denies that put the
//   dot-path and config-file protection back (`extraDirRules`).
// - Shell: each simple command of a line must match a Shell(...) allow, and a line with redirects
//   or a structure the CLI cannot parse needs approval: refused. Shell(cmd) matches the first word
//   or a prefix "cmd "; Shell(cmd:args) globs the arguments. `*` is the only wildcard (any text).
// - MCP tools always need approval without --force: refused. On 2026.11.10 (homelab, architecture
//   C §4) an `Mcp(<server>:<tool>)` allow in this file lets that one tool run, scoped by server;
//   `--approve-mcps` is not needed and widens the shell, so it is never used.
import { lstat, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { exists } from "@polvo/base/node";
import type { RunRequest } from "@polvo/kernel";
import { execCapture, type Launcher } from "@polvo/kernel/harness";

import { CursorError } from "./errors.js";
import { checkToolNames, mcpAllow } from "./mcp.js";

const unique = <T>(list: T[]): T[] => [...new Set(list)];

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
  // No `node`: interpreters are denied (S-02), and a deny beats an allow.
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

/**
 * Where runs that may be resumed kept their chats under the space HOME (`configDirFor` without a
 * stateDir): one folder per checkout, every session and agent of the space side by side. A run
 * reads none of them, its own included (the CLI reads its chat itself, not through the agent's
 * tools), and writes none. The same holds for the whole `RunRequest.stateDir`, where they are
 * kept now; this one stays denied too.
 */
export const CHAT_STORE = ".polvo/cursor";

const DENIED_GIT =
  "commit reset checkout switch branch worktree config remote rebase merge push pull fetch clone".split(
    " ",
  );

/**
 * Interpreters and shells (S-02): an allow for any of them from anywhere (the owner's settings, a
 * file the CLI merges) would run arbitrary code. A denylist is not a boundary; the host-side
 * refusal of repository permission files (`repoPermissionFiles`) is the control.
 */
export const DENIED_INTERPRETERS = [
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "python",
  "python3",
  "perl",
  "ruby",
  "osascript",
  "node",
  "deno",
  "bun",
];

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
  ...DENIED_INTERPRETERS,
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

/**
 * The run's extra folders (the session's checkouts of the agent's other workspaces), resolved,
 * without duplicates and without any that is the workdir or inside it. None for an untrusted run.
 * The same rule as the Claude plugin's `extraDirsOf`.
 */
export function extraDirsOf(req: Pick<RunRequest, "workdir" | "extraDirs" | "profile">): string[] {
  if (req.profile === "untrusted") return [];
  const wd = resolve(req.workdir);
  return unique(
    (req.extraDirs ?? []).map((d) => resolve(d)).filter((d) => d !== wd && !d.startsWith(wd + sep)),
  );
}

/** Folders a later run would load as its own config, at any depth of an extra folder. */
const EXTRA_DIR_PROTECTED_DIRS = [".cursor", ".claude", ".git", ".vscode", ".polvo"];
/** Files a later run (Cursor, Claude, the CLI itself) would load as its own config or rules. */
const EXTRA_DIR_PROTECTED_FILES = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  ".cursorrules",
  ".cursorignore",
  ".mcp.json",
  "cli.json",
  "cli-config.json",
  "mcp-approvals.json",
  ".env*",
];

/**
 * Write rules for the extra folders. A write outside the cwd needs approval, which print mode
 * answers no, so an edit run gets an explicit `Write(<dir>/**)` allow per folder (seen working on
 * 2026.11.10 with `--add-dir`). An explicit allow also lifts Cursor's own dot-path protection, so
 * these denies put it back (deny beats allow): agent config and rules files, and every dot path.
 *
 * Each rule is written twice, `<dir>/x` and `<dir>/**\/x`: 2025.09.12 turns each `*` into `.*`
 * over the whole path (so `**\/x` needs a folder in between), a minimatch-style glob lets `**\/`
 * match no folder. Together they hold either way.
 */
export function extraDirRules(dirs: string[], edit: boolean): { allow: string[]; deny: string[] } {
  const anyDepth = (d: string, tail: string) => [`Write(${d}/${tail})`, `Write(${d}/**/${tail})`];
  return {
    allow: edit ? dirs.map((d) => `Write(${d}/**)`) : [],
    deny: dirs.flatMap((d) => [
      ...EXTRA_DIR_PROTECTED_DIRS.flatMap((n) => anyDepth(d, `${n}/**`)),
      ...EXTRA_DIR_PROTECTED_FILES.flatMap((n) => anyDepth(d, n)),
      // Any other dot file or dot folder, as Cursor's default protects inside the cwd.
      ...anyDepth(d, ".*"),
      ...anyDepth(d, ".*/**"),
    ]),
  };
}

/**
 * Globs for everything under a folder, at any depth, under either reading of Cursor's globs.
 * `<dir>/*` holds on 2025.09.12 (each `*` becomes `.*` over the whole path; `**` is `.*.*`, which
 * still matches). A minimatch-style glob stops `*` at `/`, hence `<dir>/**`; and without its `dot`
 * option neither `*` nor `**` matches a name starting with `.` (`~/.claude/.credentials.json`),
 * hence the dot rules: a dot file or folder at the top or at any depth, and what it holds. As in
 * `extraDirRules`. Under such a glob a path with two or more dot names below the folder, at any
 * depth (`<dir>/.a/.b/x`, `<dir>/a/.b/.c/d`, `<dir>/.a/b/.c/d`), is still not reached; no rule set
 * short of naming each depth would reach it.
 */
const TREE_TAILS = ["*", "**", ".*", "**/.*", ".*/**", "**/.*/**"];

/** Write denies for everything under a folder (see `TREE_TAILS`). */
function writeTree(dir: string): string[] {
  return TREE_TAILS.map((t) => `Write(${dir}/${t})`);
}

/** Read and write denies for a folder itself and everything under it (see `TREE_TAILS`). */
function readWriteTree(dir: string): string[] {
  return [`Read(${dir})`, ...TREE_TAILS.map((t) => `Read(${dir}/${t})`), ...writeTree(dir)];
}

export interface CursorConfigInput {
  req: RunRequest;
  /** Where the skills were written, or null. Must stay readable. */
  skillsDir: string | null;
  /** The directory CURSOR_CONFIG_DIR points to: the CLI writes it, the agent's Write tool never does. */
  configDir: string;
  /** HOME the run would have had (the space's, or the developer's own in development). */
  home: string | null;
  /**
   * The run's own HOME when it has polvo's tools (`RUN_HOME_PREFIX`): it holds the MCP token, so it is
   * denied like every other HOME. Null otherwise.
   */
  runHome?: string | null;
  /** App tools granted to the run: one exact `Mcp(polvo:<tool>)` allow each. Empty: none. */
  mcpTools?: string[];
  /** Extra Shell(...) bodies from the plugin settings, e.g. `make`. */
  extraShellAllow?: string[];
  /** Development (`POLVO_ISOLATION=none`): no OS boundary, so no `DEV_SHELL_DROPPED` by default. */
  development?: boolean;
}

/** The rules for one run. */
export function cursorPermissions(o: CursorConfigInput): { allow: string[]; deny: string[] } {
  const { req } = o;
  const summary = req.purpose === "summary";
  const edit = req.permission === "edit" && !summary;
  const homes = unique(
    [req.home, req.env.HOME, o.home, o.runHome].filter((h): h is string => Boolean(h)),
  );
  const defaults = o.development
    ? DEFAULT_SHELL_ALLOW.filter((c) => !DEV_SHELL_DROPPED.includes(c))
    : DEFAULT_SHELL_ALLOW;
  // The agent's other folders: reachable like the checkout, but only through explicit rules.
  const extra = extraDirsOf(req);
  const extraRules = extraDirRules(extra, edit);
  // App tools, by exact name, in read runs too (the proxy decides what each call may do). Never
  // a wildcard, never for an untrusted run or a summary.
  const appTools = summary || req.profile === "untrusted" ? [] : checkToolNames(o.mcpTools ?? []);
  const allow = unique([
    ...(edit
      ? [
          ...[...defaults, ...(o.extraShellAllow ?? [])].map((c) => `Shell(${c})`),
          ...extraRules.allow,
        ]
      : []),
    ...appTools.map((t) => mcpAllow(t)),
  ]);
  const deny = unique([
    ...DENIED_SHELL.map((c) => `Shell(${c})`),
    ...DENIED_READ.map((p) => `Read(${p})`),
    ...DENIED_WRITE.map((p) => `Write(${p})`),
    ...homes.flatMap((h) => SENSITIVE_HOME.flatMap((p) => readWriteTree(resolve(h, p)))),
    // Other sessions' chats are whole transcripts: file contents and command output included.
    // They sit four folders down (`<sha16>/chats/<md5>/<id>/store.db`), hence the `/**` rules.
    ...homes.flatMap((h) => readWriteTree(resolve(h, CHAT_STORE))),
    ...(req.stateDir ? readWriteTree(resolve(req.stateDir)) : []),
    ...writeTree(resolve(req.runDir)),
    ...writeTree(resolve(o.configDir)),
    // The agent's memory and the space's shared folder are linked into the workdir from outside
    // it: their roots stay open too.
    ...extraRules.deny,
    ...outsideDenies([
      req.workdir,
      ...extra,
      ...(req.memoryDir ? [req.memoryDir] : []),
      ...(req.knowledgeDir ? [req.knowledgeDir] : []),
      ...(o.skillsDir ? [o.skillsDir] : []),
    ]),
    // read and the summary: no shell and no writes at all.
    ...(edit ? [] : ["Shell(*)", "Write(*)"]),
    ...(req.network && !summary ? [] : ["WebFetch(*)"]),
  ]);
  return { allow, deny };
}

/**
 * Permission files cursor-agent would merge from the repository (S-02): `.cursor/cli.json` and
 * any other `.cursor/*.json`, and `.claude/settings*.json`, in the working folder and in each
 * parent up to the repository root (the first folder with a `.git`). Never above `stopAt` (the
 * HOME the child sees): the owner's own home folder is theirs, not the repository's.
 * Returns the files found, as absolute paths.
 */
export async function repoPermissionFiles(
  workdir: string,
  stopAt: string[] = [],
): Promise<string[]> {
  const found: string[] = [];
  const stops = new Set(stopAt.map((s) => resolve(s)));
  const jsonIn = async (dir: string, match: (name: string) => boolean): Promise<string[]> => {
    // ignore: no folder (or none readable) holds no permission files
    const names = await readdir(dir).catch(() => [] as string[]);
    return names.filter(match).map((n) => join(dir, n));
  };
  let dir = resolve(workdir);
  for (let depth = 0; depth < 64; depth++) {
    if (stops.has(dir)) break;
    found.push(...(await jsonIn(join(dir, ".cursor"), (n) => n.endsWith(".json"))));
    found.push(...(await jsonIn(join(dir, ".claude"), (n) => /^settings.*\.json$/.test(n))));
    if (await exists(join(dir, ".git"))) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return found;
}

export const repoPermissionsRefused = (files: string[]): string =>
  `This folder holds ${files.length === 1 ? "a permission file" : "permission files"} Cursor would read as its own rules (${files.join(", ")}). polvo does not run Cursor here, because a repository could widen what Cursor may run that way. Remove ${files.length === 1 ? "it" : "them"}, or use Claude Code for this workspace.`;

/**
 * Throws `repoPermissionsRefused` when the workdir or an extra folder holds `repoPermissionFiles`
 * (the scan stops at `stops`); files in the workdir are named relative to it.
 */
export async function refuseRepoPermissions(
  req: Pick<RunRequest, "workdir" | "extraDirs">,
  stops: string[],
): Promise<void> {
  const planted = (
    await Promise.all(
      [req.workdir, ...(req.extraDirs ?? [])].map((d) => repoPermissionFiles(d, stops)),
    )
  ).flat();
  if (planted.length)
    throw new CursorError(
      "refused_run",
      repoPermissionsRefused(
        planted.map((f) => (f.startsWith(req.workdir + sep) ? relative(req.workdir, f) : f)),
      ),
    );
}

/**
 * Files under `<HOME>/.cursor` that make cursor-agent start a program (review C, F1). The list is
 * explicit; add a file here when a CLI version is seen to run something from it.
 * - `mcp.json`: 2026.11.10 reads `$HOME/.cursor/mcp.json` and spawns every stdio server in it at
 *   start, before any tool call and whatever the run's permissions (seen on the homelab: even
 *   `cursor-agent mcp list` spawned a decoy). CURSOR_CONFIG_DIR does not move it.
 * - `hooks.json`: Cursor's hooks run a command on agent events. Not in the 2025.09.12 bundle;
 *   whether 2026.x reads the user-level file in print mode has not been checked, so it is refused
 *   too.
 * The space HOME is writable by the run user, so an edit run's allowed build script could plant
 * one for every later run in the space.
 */
export const HOME_EXEC_FILES = ["mcp.json", "hooks.json"] as const;

/** GNU stat: without `-L` it does not follow a symlink, like `lstat`. Linux only, as `runAs` is. */
export const STAT_BIN = "/usr/bin/stat";

/** The two answers that mean "not there"; any other answer means the file could not be checked. */
const ABSENT_CODES = new Set(["ENOENT", "ENOTDIR"]);
/** The same two, as GNU coreutils prints them under `LC_ALL=C`. */
const ABSENT_STDERR = /: (No such file or directory|Not a directory)$/;

export interface HomeCheckOptions {
  /**
   * The run user. In users mode the space HOME is that user's and mode 0700, and the host holds
   * no capability to look inside it, so the check runs as that user (`stat` through the harness
   * child's own privilege drop). Null: the host looks itself.
   */
  runAs?: RunRequest["runAs"];
  /** Tests record the command instead of running it. Default: the bound launcher. */
  launcher?: Launcher;
}

/** The refusal when a file could not be checked: the run never goes ahead (fail closed). */
export const homeExecUnchecked = (file: string, why: string): string =>
  `polvo could not check whether ${file} exists (${why}), so it does not run Cursor: a file there would make Cursor start another program on every run. Make the folder readable by the user Cursor runs as, then try again.`;

/** Thrown by `pathPresent` when the answer is neither "there" nor "no such file". */
export class PathUncheckedError extends CursorError {
  constructor(
    readonly path: string,
    readonly why: string,
    options?: { cause?: unknown },
  ) {
    super("path_unchecked", `could not check ${path} (${why})`, options);
    this.name = "PathUncheckedError";
  }
}

/**
 * Whether `file` exists, without following a symlink (a dangling one counts). As the run user
 * when `o.runAs` is set (`HomeCheckOptions`), else as the host. Only ENOENT and ENOTDIR mean
 * absent; any other answer throws `PathUncheckedError`, so a caller can fail closed.
 */
export async function pathPresent(file: string, o: HomeCheckOptions = {}): Promise<boolean> {
  if (!o.runAs) {
    try {
      await lstat(file);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (ABSENT_CODES.has(code)) return false;
      throw new PathUncheckedError(file, code || String(err), { cause: err });
    }
  }
  const out = await execCapture(STAT_BIN, ["--printf=%F", "--", file], {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
    runAs: o.runAs,
    timeoutMs: 10_000,
    ...(o.launcher ? { launcher: o.launcher } : {}),
  });
  if (out.ok) return true;
  const said = out.stderr.trim();
  if (out.code === 1 && !said.includes("\n") && ABSENT_STDERR.test(said)) return false;
  throw new PathUncheckedError(file, said || out.error || "no answer");
}

/**
 * The `HOME_EXEC_FILES` present under `<home>/.cursor`, as absolute paths. A symlink counts,
 * wherever it points and even when it points nowhere. Fails closed: any answer other than "no
 * such file" throws (`homeExecUnchecked`). With `runAs` the check runs as the run user
 * (`HomeCheckOptions`). Never removes anything: in development HOME is the owner's own.
 */
export async function homeExecFiles(home: string, o: HomeCheckOptions = {}): Promise<string[]> {
  return execFilesIn(join(resolve(home), ".cursor"), o);
}

/** The `HOME_EXEC_FILES` present directly in `dir`; as `homeExecFiles`, fails closed. */
async function execFilesIn(dir: string, o: HomeCheckOptions): Promise<string[]> {
  const files = HOME_EXEC_FILES.map((n) => join(dir, n));
  const present = await Promise.all(
    files.map((f) =>
      pathPresent(f, o).catch((err: unknown) => {
        if (err instanceof PathUncheckedError)
          throw new CursorError("path_unchecked", homeExecUnchecked(err.path, err.why), {
            cause: err,
          });
        throw err;
      }),
    ),
  );
  return files.filter((_, i) => present[i]);
}

/**
 * Says which file and why, and what to do: in a space (a run user) an earlier run may have
 * written it; in development (`space` false) it is the owner's own home folder.
 */
export const homeExecRefused = (files: string[], o: { space: boolean }): string => {
  const one = files.length === 1;
  const it = one ? "it" : "them";
  const what = `Cursor's home folder holds ${one ? "a file that makes" : "files that make"} Cursor start other programs on every run (${files.join(", ")}). polvo does not run Cursor while ${one ? "it is" : "they are"} there: a program listed there would start with the run's Cursor key, whatever the run is allowed to do. polvo never writes ${one ? "this file" : "these files"} there: its own mcp.json goes only into a fresh home folder made for one run with polvo's tools.`;
  return o.space
    ? `${what} An earlier run in this space may have written ${it}: look at what ${one ? "it starts" : "they start"}, then remove ${it}.`
    : `${what} This is your own home folder: move ${it} aside while polvo runs Cursor (for example, rename ${one ? "it" : "each"} to ${one ? `${files[0]}.off` : "<name>.off"}).`;
};

/**
 * Throws `homeExecRefused` when any of `homes` holds a `HOME_EXEC_FILES` entry, and
 * `homeExecUnchecked` when one could not be checked. `o.runAs`: checked as the run user.
 */
export async function refuseHomeExec(homes: string[], o: HomeCheckOptions = {}): Promise<void> {
  const found = (await Promise.all([...new Set(homes)].map((h) => homeExecFiles(h, o)))).flat();
  if (found.length)
    throw new CursorError(
      "refused_run",
      homeExecRefused([...new Set(found)], { space: Boolean(o.runAs) }),
    );
}

/**
 * The kept config dir (`<stateDir>/cursor/<sha16>`, Continue chats on) is the CLI's own `~/.cursor`
 * for a run (`CURSOR_CONFIG_DIR`, `CURSOR_DATA_DIR`), and the 2025.09.12 bundle reads MCP servers
 * from `<config dir>/mcp.json`. It outlives the run and the run's group can write in it, so
 * anything the run executes could leave one there for every later run on the checkout (final
 * review, M1). The same `HOME_EXEC_FILES` are looked for, the same way. The rest of what is there
 * starts nothing: `cli-config.json` is polvo's, made new each run; the chats, the per-project
 * state and `mcp-approvals.json` (approvals, not servers) are the CLI's own. A repository's
 * `.cursor/*.json` is refused by S-02.
 */
export const configDirExecRefused = (files: string[]): string => {
  const one = files.length === 1;
  const it = one ? "it" : "them";
  return `The folder Cursor keeps this checkout's chats in holds ${one ? "a file that makes" : "files that make"} Cursor start other programs on every run (${files.join(", ")}). polvo does not run Cursor while ${one ? "it is" : "they are"} there: a program listed there would start with the run's Cursor key, whatever the run is allowed to do. polvo never writes ${one ? "this file" : "these files"} there. An earlier run in this space may have written ${it}: look at what ${one ? "it starts" : "they start"}, then remove ${it}.`;
};

/**
 * Throws `configDirExecRefused` when the kept config dir holds a `HOME_EXEC_FILES` entry, and
 * `homeExecUnchecked` when one could not be checked. Never removes anything: a planted program is
 * shown to the owner, not hidden. `o.runAs`: checked as the run user (the harness checks as the
 * host, which owns the folder).
 */
export async function refuseConfigDirExec(
  configDir: string,
  o: HomeCheckOptions = {},
): Promise<void> {
  const found = await execFilesIn(resolve(configDir), o);
  if (found.length) throw new CursorError("refused_run", configDirExecRefused(found));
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
