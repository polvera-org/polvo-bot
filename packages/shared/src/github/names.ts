import { z } from "zod";

export const GITHUB_PLUGIN_ID = "github";

// --- names ---------------------------------------------------------------------------------------

/** A GitHub user or organisation login. */
export const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** A repository name. `.` and `..` are refused separately. */
export const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
/** `owner/repo`. */
export const GITHUB_FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
/** A full commit id, lowercase. */
export const GIT_SHA_RE = /^[0-9a-f]{40}$/;
/**
 * A stacked fix branch on GitHub: `polvo/fix-<pr>-<first 12 of the head sha>`, the prefix chat
 * proposals use too. `agent/fix-…`, the name before, is still recognised as polvo's own, so the
 * fix pull requests already open are never reviewed or fixed again.
 */
export const GITHUB_FIX_BRANCH_RE = /^(?:polvo|agent)\/fix-[1-9][0-9]*-[0-9a-f]{12}$/;

export const githubFullName = z
  .string()
  .regex(GITHUB_FULL_NAME_RE)
  .refine((s) => !/\/\.{1,2}$/.test(s), "Not a repository name.");
export const gitSha = z.string().regex(GIT_SHA_RE);

const fixSlug = (prNumber: number, headSha: string) => `fix-${prNumber}-${headSha.slice(0, 12).toLowerCase()}`;

/** The fix branch for a PR and its pinned head, as GitHub has it: `polvo/fix-<pr>-<sha12>`. */
export const githubFixBranch = (prNumber: number, headSha: string): string => `polvo/${fixSlug(prNumber, headSha)}`;

/**
 * The fix's local branch in the edit checkout, `agent/fix-<pr>-<sha12>`: every local branch is
 * `agent/*` (the workspace guards). Publishing pushes it as `githubFixBranch`.
 */
export const githubFixCheckoutBranch = (prNumber: number, headSha: string): string => `agent/${fixSlug(prNumber, headSha)}`;
