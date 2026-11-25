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

/** Empty means anyone who can resolve a thread (GitHub's own gate: the author, write or triage). */
export const answerersField = z.array(githubAnswererSchema).max(GITHUB_MAX_ANSWERERS);
