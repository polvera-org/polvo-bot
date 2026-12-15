import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * A workspace is a git repo a space's agents work in, by local path or clone URL. A space has N.
 * Each session gets its own worktree on an `agent/<slug>` branch of its workspace. Chats with no
 * workspace run in a per-space scratch directory.
 */

export const workspaceSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("path"), path: z.string().trim().min(1).max(1024) }),
  z.object({ kind: z.literal("clone"), url: z.string().trim().min(1).max(2048) }),
]);
export type WorkspaceSource = z.infer<typeof workspaceSource>;

/** A GitHub repository named by a pasted address (#627), and the HTTPS address polvo clones. */
export interface GithubAddress {
  owner: string;
  repo: string;
  /** `owner/repo`, as GitHub lists it. */
  fullName: string;
  /** Always `https://github.com/owner/repo.git`: polvo holds no SSH key, and a public repo needs no login. */
  cloneUrl: string;
}

export const GITHUB_ADDRESS_PROBLEM =
  "That isn't a GitHub repository address. Paste one like https://github.com/owner/repo.";
export const GITHUB_ADDRESS_WITH_LOGIN =
  "Leave the login out of the address: polvo signs in with your GitHub connection.";

// A GitHub login (1-39 letters, digits and single hyphens, no hyphen first) and a repository name.
const GITHUB_OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const GITHUB_REPO = /^[A-Za-z0-9._-]{1,100}$/;
// Names github.com as the host: `https://…`, `ssh://…`, `git@github.com:…` or a bare `github.com/…`.
const NAMES_GITHUB = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/\s]*@)?(?:www\.)?github\.com(?=$|[:/?#])/i;

/**
 * A pasted GitHub repository address as the repository and its HTTPS clone address. Reads
 * `https://github.com/o/r` (also `http`, `www.`, no scheme, `.git`, a trailing `/`),
 * `git@github.com:o/r(.git)` and `ssh://git@github.com/o/r(.git)`. An address on github.com that
 * names no repository (a page of it, a login in it, odd characters) is `{ problem }`, in the
 * owner's words. Null: not a github.com address, left to git as written.
 */
export function readGithubAddress(raw: string): GithubAddress | { problem: string } | null {
  const u = raw.trim();
  if (!NAMES_GITHUB.test(u)) return null;
  const path = githubPathOf(u);
  if (typeof path !== "string") return path;
  const m = /^([^/]+)\/([^/]+)$/.exec(path.replace(/\/$/, ""));
  const owner = m?.[1] ?? "";
  const repo = (m?.[2] ?? "").replace(/\.git$/i, "");
  if (!GITHUB_OWNER.test(owner) || !GITHUB_REPO.test(repo) || repo === "." || repo === "..")
    return { problem: GITHUB_ADDRESS_PROBLEM };
  return { owner, repo, fullName: `${owner}/${repo}`, cloneUrl: `https://github.com/${owner}/${repo}.git` };
}

/** The `owner/repo…` part of a github.com address, or why it names nothing polvo can clone. */
function githubPathOf(u: string): string | { problem: string } {
  const refused = { problem: GITHUB_ADDRESS_PROBLEM };
  const scp = /^([^@/:\s]+)@github\.com:(.*)$/i.exec(u);
  if (scp) return scp[1] === "git" ? scp[2]! : refused;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u)?.[1]?.toLowerCase() ?? "";
  let parsed: URL;
  try {
    parsed = new URL(scheme ? u : `https://${u}`);
  } catch {
    // ignore: not a URL at all
    return refused;
  }
  if (scheme !== "ssh" && (parsed.username || parsed.password)) return { problem: GITHUB_ADDRESS_WITH_LOGIN };
  if (!plainUrl(parsed, scheme) || /[?#]/.test(u)) return refused;
  const path = parsed.pathname.replace(/^\//, "");
  // The URL parser folds `..` away: the address must say exactly what it names.
  return u.toLowerCase().endsWith(path.toLowerCase()) ? path : refused;
}

/** A web or SSH address with nothing but a path: no query, no other port, `git@` for SSH. */
function plainUrl(parsed: URL, scheme: string): boolean {
  if (parsed.search || parsed.hash) return false;
  if (scheme === "ssh")
    return parsed.username === "git" && !parsed.password && (parsed.port === "" || parsed.port === "22");
  return ["", "https", "http"].includes(scheme) && parsed.port === "";
}

export const workspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  source: workspaceSource,
  /** Branch sessions start from and PRs target. */
  defaultBranch: z.string(),
  /** Clone or path check state. */
  status: z.enum(["ready", "cloning", "missing", "error"]),
  /**
   * Why the last prepare failed, in the screen's words (the same `message`/`fix` as
   * `POST /workspaces/:id/check`), e.g. "This repository has no commits yet." Null when it is
   * ready or still copying.
   */
  problem: z.object({ message: z.string(), fix: z.string().nullable() }).nullable().default(null),
  /** The plugin id that manages it (a GitHub repo's checkout). Null: the owner's own. Shown read-only. */
  managedBy: z.string().nullable().default(null),
  /** Clones, fetches and pushes with a stored login (the GitHub plugin's token for a GitHub folder). */
  signedIn: z.boolean().default(false),
  /** The command `run_checks` runs in a copy of this folder (e.g. `pnpm test`). Null: none. Owner-written only. */
  checkCommand: z.string().nullable().default(null),
  /**
   * "Open pull requests without asking": a pull request proposed from this folder by an agent's
   * run that works without asking, or by the owner's own "Open a pull request", goes out with no
   * approval card. Polvo still never merges. Owner-written only. Default off.
   */
  openPrsUnasked: z.boolean().default(false),
  createdAt: isoDate,
  updatedAt: isoDate,
});
/**
 * `managedBy` is optional in the type only, so code that builds a DTO without it (the web mock)
 * still compiles. The schema always fills it in (null) when it parses.
 */
export type WorkspaceDto = Omit<
  z.infer<typeof workspaceSchema>,
  "managedBy" | "signedIn" | "checkCommand" | "openPrsUnasked" | "problem"
> & {
  managedBy?: string | null;
  signedIn?: boolean;
  checkCommand?: string | null;
  openPrsUnasked?: boolean;
  problem?: { message: string; fix: string | null } | null;
};
/** What the API serves: every field present. */
export type WorkspaceDtoOutput = z.infer<typeof workspaceSchema>;

/**
 * `PATCH /workspaces/:id`: the folder as saved, and what the screen should warn about. A target
 * branch the remote does not have is refused; one polvo could not check (the remote could not be
 * read, the folder is not ready) is saved, and `warning` says so (#227). Null: nothing to say.
 */
export const workspaceSavedSchema = workspaceSchema.extend({
  warning: z.string().nullable().default(null),
});
export type WorkspaceSavedDto = WorkspaceDto & { warning?: string | null };

export const workspaceCreateInput = z.object({
  name: z.string().trim().min(1).max(80),
  source: workspaceSource,
  defaultBranch: z.string().trim().min(1).max(200).default("main"),
});
export type WorkspaceCreateInput = z.input<typeof workspaceCreateInput>;

export const workspacePatchInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    defaultBranch: z.string().trim().min(1).max(200),
    /** Null or an empty string removes it (saved as null). */
    checkCommand: z.string().trim().max(500).nullable(),
    /** The space owner's alone (403 otherwise); the change is audited. */
    openPrsUnasked: z.boolean(),
  })
  .partial();
export type WorkspacePatchInput = z.input<typeof workspacePatchInput>;

/**
 * `POST /workspaces/:id/check`: can polvo open it right now? `message` and `fix` are plain words
 * the screen shows as they are ("The folder is not there any more" / "Check the path, or remove
 * this workspace.").
 */
export const workspaceCheckSchema = z.object({
  ok: z.boolean(),
  message: z.string().nullable(),
  fix: z.string().nullable(),
});
export type WorkspaceCheckDto = z.infer<typeof workspaceCheckSchema>;

/** Most folders one `GET /workspaces/browse` answer lists; `truncated` says when there were more. */
export const FOLDER_BROWSE_MAX = 1000;

/**
 * `GET /workspaces/browse`: the folder picker of "A folder I have" (#626). `path` is absolute or
 * starts with `~`; unset is the home folder of the computer running polvo. `showHidden` "1" or
 * "true" lists dot-folders too. The space owner's alone, like adding a folder from this computer.
 */
export const folderBrowseQuery = z.object({
  path: z.string().max(4096).optional(),
  showHidden: z.enum(["0", "1", "false", "true"]).optional(),
});
export type FolderBrowseQuery = z.input<typeof folderBrowseQuery>;

export const folderBrowseEntrySchema = z.object({
  name: z.string(),
  /** Absolute path, for the next browse or for the folder to add. */
  path: z.string(),
});
export type FolderBrowseEntryDto = z.infer<typeof folderBrowseEntrySchema>;

/**
 * One folder's sub-folders, sorted by name. Folders only: files are never listed, and neither are
 * sensitive folders (`.ssh`, `.gnupg`, `.aws`, ...), whatever `showHidden` says; asking for one is
 * refused (403).
 */
export const folderBrowseSchema = z.object({
  /** The folder listed, links resolved. */
  path: z.string(),
  /** The folder above it; null at the top of the disk. */
  parent: z.string().nullable(),
  /** The home folder of the computer running polvo, where browsing starts. */
  home: z.string(),
  folders: z.array(folderBrowseEntrySchema),
  /** More than FOLDER_BROWSE_MAX folders: the first ones by name are listed. */
  truncated: z.boolean(),
});
export type FolderBrowseDto = z.infer<typeof folderBrowseSchema>;
