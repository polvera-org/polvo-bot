// Path confinement, sensitive-path and CI-path rules, slugs.
import { randomBytes } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

import { slugify } from "@polvo/base";
import { exists } from "@polvo/base/node";

import { WorkspaceError } from "./errors.js";

export const isInside = (child: string, parent: string): boolean =>
  child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/**
 * Real path of an existing directory that must not itself be a symlink and, when `root` is given,
 * must sit strictly inside it. Agents can write next to their own checkout, so a checkout path
 * replaced by a symlink is refused rather than followed.
 */
export async function realDir(p: string, root: string | null, what = "directory"): Promise<string> {
  if (!path.isAbsolute(p)) throw new WorkspaceError("confinement", `${what} path must be absolute`);
  let st;
  try {
    st = await lstat(p);
  } catch (err) {
    throw new WorkspaceError("notfound", `${what} does not exist`, { cause: err });
  }
  if (st.isSymbolicLink()) throw new WorkspaceError("confinement", `${what} is a symlink`);
  if (!st.isDirectory()) throw new WorkspaceError("notfound", `${what} is not a directory`);
  const real = await realpath(p);
  if (root !== null && (!isInside(real, root) || real === root)) {
    throw new WorkspaceError("confinement", `${what} is outside the data directory`);
  }
  return real;
}

/** A path that does not exist yet: its parent must be a real directory inside `root`. */
export async function newPath(p: string, root: string | null, what: string): Promise<string> {
  if (!path.isAbsolute(p)) throw new WorkspaceError("confinement", `${what} path must be absolute`);
  const parent = await realDir(path.dirname(p), null, `parent of ${what}`);
  const full = path.join(parent, path.basename(p));
  if (root !== null && (!isInside(full, root) || full === root)) {
    throw new WorkspaceError("confinement", `${what} is outside the data directory`);
  }
  if (await exists(full)) throw new WorkspaceError("conflict", `${what} already exists`);
  return full;
}

/** Repo-relative path for git: no absolute paths, no `..`, no option-looking names. */
export function safeRepoRel(rel: string): string {
  const clean = String(rel ?? "")
    .replaceAll("\\", "/")
    .replace(/\/+$/, "");
  if (
    !clean ||
    clean.includes("\0") ||
    clean.startsWith("/") ||
    clean.startsWith("-") ||
    clean.split("/").includes("..")
  ) {
    throw new WorkspaceError("confinement", "invalid repository path");
  }
  return clean;
}

/** Literal pathspec for one path, immune to glob and magic interpretation. */
export const literal = (p: string): string => `:(literal)${p}`;
export const excludeLiteral = (p: string): string => `:(exclude,literal)${p}`;

// ---- sensitive files (SAFE-5): listed in diffs, never shown, never committed --------------------

// H-21: the one sensitive-path list. The engine's redactor re-exports this function, so diffs,
// commits, the redactor and publishing all hide the same files.
const SENSITIVE_NAME_RES = [
  /^\.env/i,
  /\.(pem|key|p12|pfx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.netrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.pgpass$/i,
  /^\.git-credentials$/i,
  // `credentials`, `credentials.json`, `credentials.env`; not `credentials.ts`: source is no secret.
  /^credentials(?!.*\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|swift|php|cs|md)$)/i,
  /^service[-_]?account.*\.json$/i,
];
/** Folders whose every file is a secret. */
const SENSITIVE_DIRS = new Set([".ssh", ".gnupg", ".aws"]);

/** Code points some file systems ignore when comparing names (HFS+ ignorables, BOM, bidi marks). */
const IGNORABLE_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

/**
 * One name as the file systems we run on compare it: Unicode-normalised (NFC, so NFD from macOS
 * matches), lower case, ignorable code points dropped, trailing dots and spaces dropped. Every
 * name-based deny goes through this, so no spelling of a denied name gets past it.
 */
export function foldName(name: string): string {
  const folded = String(name).normalize("NFC").replace(IGNORABLE_RE, "").toLowerCase();
  return folded.replace(/[. ]+$/, "") || folded;
}

/** Whether one path segment names `.git` in any spelling the file system folds to it. */
export const isGitName = (name: string): boolean => foldName(name) === ".git";

/** Whether any segment of a `/`-separated path names `.git`. */
export const hasGitSegment = (p: string): boolean => String(p).replaceAll("\\", "/").split("/").some(isGitName);

/** True for a file whose content is never shown in a diff or committed (SAFE-5). Path only. */
export function isSensitivePath(p: string): boolean {
  const parts = String(p).replaceAll("\\", "/").split("/").filter(Boolean).map(foldName);
  const name = parts.at(-1) ?? "";
  if (parts.slice(0, -1).some((d) => SENSITIVE_DIRS.has(d))) return true;
  return SENSITIVE_NAME_RES.some((re) => re.test(name));
}

/**
 * True for a folder polvo never lists or opens (the folder picker, #626): a sensitive folder such as
 * `.ssh`, `.gnupg` or `.aws`, or one named like a secret file, or anything under either.
 */
export function isSensitiveDir(p: string): boolean {
  const parts = String(p).replaceAll("\\", "/").split("/").filter(Boolean).map(foldName);
  return parts.some((d) => SENSITIVE_DIRS.has(d) || SENSITIVE_NAME_RES.some((re) => re.test(d)));
}

// ---- CI configuration: runs with repository secrets once pushed, so never pushed -----------------

const CI_PATH_RES = [
  /^\.github\//i,
  /^\.gitlab-ci\.ya?ml$/i,
  /^\.gitlab\//i,
  /^\.circleci\//i,
  /^\.buildkite\//i,
  /^\.travis\.ya?ml$/i,
  /^azure-pipelines\.ya?ml$/i,
  /^Jenkinsfile$/i,
  /^\.drone\.ya?ml$/i,
  /^bitbucket-pipelines\.ya?ml$/i,
  /^\.woodpecker(\.ya?ml|\/)/i,
  /^\.forgejo\//i,
  /^\.gitea\//i,
];

export function ciConfigPaths(paths: string[]): string[] {
  return paths.filter((p) => CI_PATH_RES.some((re) => re.test(p.replaceAll("\\", "/"))));
}

// ---- dependencies: what an install fetches and runs -----------------------------------------------

/** `package.json` fields that choose what an install fetches (a fix that lands may not change them). */
export const PACKAGE_DEPENDENCY_KEYS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
  "bundledDependencies",
  "overrides",
  "resolutions",
  "pnpm",
  "packageManager",
] as const;

/** Lockfiles and dependency manifests, at any depth, other than `package.json` (read by field) and `requirements*.txt`. */
const DEPENDENCY_FILES = new Set([
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Pipfile",
  "Pipfile.lock",
  "poetry.lock",
  "uv.lock",
  "pyproject.toml",
  "Gemfile",
  "Gemfile.lock",
  "go.mod",
  "go.sum",
  "Cargo.toml",
  "Cargo.lock",
  "composer.json",
  "composer.lock",
]);

/** The lockfiles and non-`package.json` dependency manifests among `paths`. */
export function dependencyFilePaths(paths: string[]): string[] {
  return paths.filter((p) => {
    const name = p.replaceAll("\\", "/").split("/").at(-1) ?? "";
    return DEPENDENCY_FILES.has(name) || /^requirements[^/]*\.txt$/.test(name);
  });
}

// ---- what the app keeps out of git ---------------------------------------------------------------

/** Lines for `info/exclude`: the app's own files in a checkout. */
export const POLVO_EXCLUDES = [".polvo/", ".cursor/rules/polvo-*.mdc"];
/** The same as pathspecs, for host-side snapshots (holds even if the repo tracks `.polvo/`). */
export const POLVO_EXCLUDE_PATHSPECS = [
  ":(exclude,glob).polvo/**",
  ":(exclude,glob).cursor/rules/polvo-*.mdc",
];

// ---- slugs and branches ----------------------------------------------------------------------------

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const AGENT_BRANCH_RE = /^agent\/[a-z0-9]+(-[a-z0-9]+)*$/;
/**
 * The name an agent branch gets on the remote when a writeup named it: `polvo/<slug>`. The local
 * branch stays `agent/<slug>`, so the confinement rules never see this name.
 */
export const POLVO_REMOTE_BRANCH_RE = /^polvo\/[a-z0-9]+(-[a-z0-9]+)*$/;
/** Lowercase ascii [a-z0-9-] from free text, at most 40 characters; "task" when nothing is left. */
export { slugify };

/** Session slug (architecture 6.2): the slugified title plus a 6-character id. */
export function makeSlug(title: string): string {
  return `${slugify(title)}-${randomBytes(3).toString("hex")}`;
}

export function assertSlug(slug: string, what = "slug"): void {
  if (typeof slug !== "string" || slug.length > 60 || !SLUG_RE.test(slug)) {
    throw new WorkspaceError("config", `invalid ${what}`);
  }
}

/** Branch names the app reads from config or the owner: a plain ref name, never option-like. */
export function assertBranchName(name: string): void {
  if (
    typeof name !== "string" ||
    !name ||
    name.length > 200 ||
    name.startsWith("-") ||
    name.startsWith("/") ||
    name.endsWith("/") ||
    name.endsWith(".lock") ||
    name.includes("..") ||
    name.includes("@{") ||
    /[\0-\x20\x7f~^:?*[\\]/.test(name)
  ) {
    throw new WorkspaceError("config", "invalid branch name");
  }
}

/** `assertBranchName` without the throw. */
export function isBranchName(name: string): boolean {
  try {
    assertBranchName(name);
    return true;
  } catch {
    // ignore: the answer is "not a branch name"
    return false;
  }
}
