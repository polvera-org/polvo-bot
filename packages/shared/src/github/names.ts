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
 * fix pull requests already open are never reviewed or fixed again. So is a base sync's merge
 * branch, `polvo/sync_<pr>` (`githubSyncBranch`, #414): its pull request holds the base's commits.
 */
export const GITHUB_FIX_BRANCH_RE = /^(?:(?:polvo|agent)\/fix-[1-9][0-9]*-[0-9a-f]{12}|polvo\/sync_[1-9][0-9]*)$/;

/**
 * The branch of a base sync's merge pull request into a head the loop may not push to (#414): one
 * per pull request, at the base commit, moved forward (never forced) when the base moves on. The
 * underscore is a character a chat's or proposal's branch slug never has (it is `[a-z0-9-]`), so
 * `polvo/sync`, `polvo/sync-2` or a "Sync 2" chat's branch is never taken for this one.
 */
export const githubSyncBranch = (prNumber: number): string => `polvo/sync_${prNumber}`;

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
