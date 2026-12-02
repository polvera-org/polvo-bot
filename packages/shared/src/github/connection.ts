import { z } from "zod";

import { isoDate } from "../common.js";

// --- connection ----------------------------------------------------------------------------------

export const GITHUB_TOKEN_STATUSES = [
  /** No token saved. */
  "missing",
  "ok",
  /** Works, but expires within `GITHUB_EXPIRING_DAYS`. */
  "expiring",
  "expired",
  /** GitHub refused it (401): revoked, mistyped, or not a token. */
  "invalid",
  /** Works, but lacks a permission an enabled automation needs (see `missing`). */
  "insufficient_scopes",
] as const;
export const githubTokenStatus = z.enum(GITHUB_TOKEN_STATUSES);
export type GithubTokenStatus = z.infer<typeof githubTokenStatus>;

export const GITHUB_EXPIRING_DAYS = 7;

/** Fine-grained token permissions the plugin uses. */
/**
 * The repository permissions the bot's token is checked for. `statuses` (Commit statuses) is
 * wanted, not required: without it the Work strip's checks line says "not readable". `actions`
 * read is not required by the connection either, but the review loop needs it (`loopMissing`):
 * without it the loop cannot see whether CI ran, and an agent cannot read why CI failed.
 * `actions` write is wanted: it lets the review loop re-run a failed CI job once per head.
 */
export const GITHUB_PERMISSIONS = [
  "metadata",
  "contents",
  "pull_requests",
  "issues",
  "statuses",
  "actions",
] as const;
export const githubPermission = z.enum(GITHUB_PERMISSIONS);
export type GithubPermission = z.infer<typeof githubPermission>;

/**
 * One permission and the access the token was found to have. `unknown`: not probed yet (a
 * fine-grained token does not list its permissions; the plugin learns them from GitHub's
 * `x-accepted-github-permissions` answers and from probes).
 */
export const githubScopeSchema = z.object({
  permission: githubPermission,
  access: z.enum(["none", "read", "write", "unknown"]),
});
export type GithubScope = z.infer<typeof githubScopeSchema>;

/**
 * `GET /api/plugins/github/connection`. The token belongs to a bot machine-user; its numeric id is
 * what loop prevention matches (never a login or display name).
 */
export const githubConnectionSchema = z.object({
  status: githubTokenStatus,
  /** One honest sentence: "Connected as polvo-bot. The token expires in 5 days." */
  message: z.string(),
  /** What to do, when there is something to do. */
  fix: z.string().optional(),
  /** The bot account's login. Null while `missing` or `invalid`. */
  login: z.string().nullable(),
  /** The bot account's numeric GitHub id. */
  userId: z.number().int().positive().nullable(),
  avatarUrl: z.url().nullable(),
  /** From the token's prefix: `github_pat_` fine-grained, `ghp_` classic. */
  tokenKind: z.enum(["fine_grained", "classic", "unknown"]).nullable(),
  /** What the token was found to have. */
  scopes: z.array(githubScopeSchema),
  /** What an enabled automation needs and the token lacks (contents write once a fix is possible). */
  missing: z.array(githubScopeSchema),
  /**
   * What the review loop needs and the token is known to lack (Actions read, learned from a 403).
   * Not part of `status`: the token still works for chat tools and Work. While it is not empty the
   * loop holds every pull request: it calls none ready, starts no CI fix and re-runs no job. Where
   * GitHub CI checks the fixes, a fix of the review's findings and a base sync wait too; elsewhere
   * they run on the repository's own checks in the sandbox. Empty when the permission is there or
   * was never probed.
   */
  loopMissing: z.array(githubScopeSchema),
  /** From `github-authentication-token-expiration`. Null: never expires, or not known. */
  expiresAt: isoDate.nullable(),
  /** GitHub's token page with the permissions prefilled where GitHub allows it. */
  tokenPageUrl: z.url(),
  checkedAt: isoDate.nullable(),
});
export type GithubConnectionDto = z.infer<typeof githubConnectionSchema>;

/** The two prefixes GitHub gives personal access tokens. */
export const GITHUB_TOKEN_PREFIXES = ["github_pat_", "ghp_"] as const;
/** What the token field says when the text is not a GitHub token (the same shape as a refusal). */
export const GITHUB_TOKEN_FORMAT_MESSAGE =
  "That doesn't look like a GitHub token. It starts with github_pat_ or ghp_.";

/**
 * `POST /api/plugins/github/connection`: checked against GitHub before it is saved. A token that
 * fails this check, or that GitHub refuses, is answered `400 validation_error` with
 * `details.issues: [{ key: "token", message }]` (see `githubTokenProblem`), never a bare 400.
 */
export const githubConnectInput = z.object({
  token: z
    .string()
    .trim()
    .min(20)
    .max(255)
    .regex(/^[A-Za-z0-9_]+$/, "That does not look like a GitHub token."),
});
export type GithubConnectInput = z.input<typeof githubConnectInput>;

/**
 * Why a pasted token cannot be a GitHub token, or null when it might be. The API and the mock
 * both answer this as the `token` issue, so the field shows the same words either way.
 */
export function githubTokenProblem(token: unknown): string | null {
  const parsed = githubConnectInput.safeParse({ token });
  if (!parsed.success) return GITHUB_TOKEN_FORMAT_MESSAGE;
  return GITHUB_TOKEN_PREFIXES.some((p) => parsed.data.token.startsWith(p))
    ? null
    : GITHUB_TOKEN_FORMAT_MESSAGE;
}
