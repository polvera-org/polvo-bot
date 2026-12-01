import { z } from "zod";

import { GITHUB_OWNER_RE } from "./names.js";

// --- answerers ----------------------------------------------------------------------------------

/** The most answerers a repo can list. */
export const GITHUB_MAX_ANSWERERS = 20;

/** A GitHub user login. Same shape as an owner's. */
export const githubLogin = z.string().regex(GITHUB_OWNER_RE);

/**
 * Someone whose resolved thread answers the bot's question. Matched by `id` (a login can be
 * renamed or re-registered); `login` is for display, as it was when saved.
 */
export const githubAnswererSchema = z.strictObject({
  id: z.number().int().positive(),
  login: githubLogin,
});
export type GithubAnswerer = z.infer<typeof githubAnswererSchema>;

/**
 * Empty means the repository's own people: a resolve counts on GitHub's own gate (write or triage
 * access, or the pull request's author), and only comments whose `author_association` is OWNER,
 * MEMBER or COLLABORATOR are read (#116).
 */
export const answerersField = z.array(githubAnswererSchema).max(GITHUB_MAX_ANSWERERS);
