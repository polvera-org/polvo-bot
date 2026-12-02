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
 * access, or the pull request's author), and only the resolver's, the pull request author's and
 * comments whose `author_association` is OWNER, MEMBER or COLLABORATOR are read (#116). The same
 * list also lets the reviewer read those people's comments on the pull request: GitHub gives the
 * association as the token sees it, so a member whose organisation membership is private reads
 * as CONTRIBUTOR unless listed.
 */
export const answerersField = z.array(githubAnswererSchema).max(GITHUB_MAX_ANSWERERS);
