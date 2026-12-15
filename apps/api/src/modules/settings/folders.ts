// Workspace folders on this machine: `~` paths, the "new empty folder" option, and the plain
// words for "can polvo open it?" (`POST /workspaces/:id/check`).
import { mkdir, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { readGithubAddress, type WorkspaceCheckDto } from "@polvo/shared";
import { EMPTY_REPOSITORY, hostGit, isWorkspaceError, remoteFailureCause } from "@polvo/workspaces";

/**
 * The host's HOME and PATH (`ApiConfig.hostEnv`). Unset: the user's home directory, and git looked
 * for in the usual system folders.
 */
export interface HostDirs {
  home?: string | null;
  path?: string | null;
}

/** Where "A new empty folder" puts projects: `~/polvo-workspaces/<name>`. */
export const NEW_FOLDERS = "polvo-workspaces";

export const homeDir = (env: HostDirs): string => env.home || os.homedir();

/** `~` and `~/x` become absolute; anything else is left as written. */
export function expandHome(p: string, env: HostDirs = {}): string {
  if (p === "~") return homeDir(env);
  if (p.startsWith("~/")) return path.join(homeDir(env), p.slice(2));
  return p;
}

/** True for the path the screen sends for "A new empty folder". */
export const isNewFolderPath = (raw: string): boolean => raw.startsWith(`~/${NEW_FOLDERS}/`);

/** git with no system or user config (no hooks, no signing), so the result is the same everywhere. */
async function git(cwd: string, args: string[], env: HostDirs): Promise<{ ok: boolean; out: string }> {
  try {
    const r = await hostGit(cwd, args, { home: homeDir(env), path: env.path, timeoutMs: 30_000 });
    return { ok: true, out: r.stdout.trim() };
  } catch (err) {
    // A failed git command is the answer here (not a project, no commits); anything else is a bug.
    if (isWorkspaceError(err, "git")) return { ok: false, out: "" };
    throw err;
  }
}

/**
 * "A new empty folder": makes the folder and a git project in it with one empty commit on `branch`,
 * which is what the workspaces package needs to mirror it. A folder that is there already and not
 * empty is left as it is (the check then says what is wrong with it, if anything).
 */
export async function makeEmptyProject(dir: string, branch: string, env: HostDirs = {}): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o755 });
  if ((await readdir(dir)).length > 0) return;
  const id = ["-c", "user.name=polvo", "-c", "user.email=polvo@localhost", "-c", "commit.gpgsign=false"];
  if (!(await git(dir, ["init", "-q", "-b", branch], env)).ok) throw new Error("git init failed");
  if (!(await git(dir, [...id, "commit", "-q", "--allow-empty", "-m", "Start"], env)).ok)
    throw new Error("the first commit failed");
}

export const checkOk: WorkspaceCheckDto = { ok: true, message: null, fix: null };

const notGit: WorkspaceCheckDto = {
  ok: false,
  message: "That folder is not a git project.",
  fix: "Run `git init` in it and make a first commit, or pick another folder.",
};
const noCommits: WorkspaceCheckDto = {
  ok: false,
  message: "The project has no commits yet.",
  fix: "Make a first commit in it, then check again.",
};

/** A path workspace's folder, as it is now. Null = fine. */
export async function folderProblem(dir: string, env: HostDirs = {}): Promise<WorkspaceCheckDto | null> {
  // ignore: any stat failure reads as "not there", which is what the screen tells the owner
  const st = await stat(dir).catch(() => null);
  if (!st) return { ok: false, message: `The folder is not there any more (${dir}).`, fix: "Check the path, or remove this workspace." };
  if (!st.isDirectory()) return { ok: false, message: `${dir} is a file, not a folder.`, fix: "Pick the folder the project is in." };
  const inside = await git(dir, ["rev-parse", "--is-inside-work-tree"], env);
  if (!inside.ok) return notGit;
  const head = await git(dir, ["rev-parse", "--verify", "-q", "HEAD"], env);
  if (!head.ok) return noCommits;
  return null;
}

/** The fix for a clone that failed for no reason polvo knows better than git does. */
export const CLONE_FIX = "Check the address and your connection, or remove this workspace.";

/**
 * A repository with no commits yet (one just created on GitHub, #125): there is nothing to start a
 * chat's copy from, and no base branch for a pull request to go into, so polvo waits for a first
 * commit rather than making one in the owner's repository.
 */
const emptyRepository = (branch: string): WorkspaceCheckDto => ({
  ok: false,
  message: "This repository has no commits yet.",
  fix: `Add a first commit to its ${branch} branch (on GitHub, adding a README is enough), then check it again.`,
});

type ProblemSource = { sourceKind: string; sourcePath: string | null; cloneUrl: string | null; baseBranch: string | null; statusDetail: string | null };

/** What a failed prepare left in `status_detail`, in the screen's words. */
export function problemOf(w: ProblemSource): WorkspaceCheckDto {
  const detail = w.statusDetail ?? "";
  if (w.sourceKind === "clone") {
    // Ends with: the engine may put the error's class name first (#232).
    if (detail.endsWith(EMPTY_REPOSITORY)) return emptyRepository(w.baseBranch ?? "main");
    // The cause git gave, in plain words when polvo knows them (#227); git's own output stays in the log.
    const cause = remoteFailureCause(detail);
    return {
      ok: false,
      message: `Couldn't copy it from ${w.cloneUrl ?? "that address"}${cause ? `: ${cause}` : ""}.`,
      // GitHub's refusals were put in the owner's words when the clone failed (engine `cloneProblem`).
      fix: /^(Your GitHub token can't read|polvo can't read)/.test(detail) ? detail : CLONE_FIX,
    };
  }
  if (/not a git repository/i.test(detail)) return notGit;
  if (/not readable by the service|permission/i.test(detail))
    return { ok: false, message: "polvo can't read that folder.", fix: "Check who may read it, or pick another folder." };
  if (/must be absolute/i.test(detail))
    return { ok: false, message: "The path has to be a full one, like /Users/you/project.", fix: "Remove this workspace and add it again with the full path." };
  if (/does not exist|not a (readable )?directory/i.test(detail))
    return { ok: false, message: `There is no folder at ${w.sourcePath ?? "that path"}.`, fix: "Check the path, or remove this workspace." };
  if (/HEAD|commit|branch/i.test(detail)) return noCommits;
  return { ok: false, message: "polvo couldn't open that folder.", fix: "Check the folder, or remove this workspace." };
}

/** A folder's `problem` for the list: why its last prepare failed, or null while ready or copying. */
export function folderProblemOf(w: ProblemSource & { status: string }): { message: string; fix: string | null } | null {
  if (w.status !== "error" && w.status !== "missing") return null;
  const { message, fix } = problemOf(w);
  return { message: message ?? "polvo couldn't open it.", fix };
}

/**
 * The address polvo clones a pasted one from. A GitHub repository's address, in any form the owner
 * pastes (`https://github.com/o/r`, `git@github.com:o/r.git`, …), is its HTTPS one: polvo holds no
 * SSH key, signs in to GitHub with the plugin's token over HTTPS when there is one, and a public
 * repository needs no login at all (#627). An address on github.com that names no repository is
 * `{ problem }`, in the owner's words. Other addresses come back as they are, for git to read.
 */
export function cloneAddress(url: string): { url: string } | { problem: string } {
  const github = readGithubAddress(url);
  if (!github) return { url: url.trim() };
  return "problem" in github ? github : { url: github.cloneUrl };
}
