// Small helpers every part of the plugin uses: its id, whether a pull request comes from a fork,
// whose words on GitHub come from inside the repository, and an error as the short text a ledger
// row or a health line shows.
import { errorMessage } from "@polvo/base";

import type { GhPull } from "./api.js";

export const PLUGIN_ID = "github";

export const isFork = (p: GhPull) => !p.head.repo || p.head.repo.full_name !== p.base.repo?.full_name;

/**
 * GitHub's `author_association` values of people inside the repository: its owner, a member of the
 * organisation that owns it, or an account added as a collaborator. Anyone else (a contributor, a
 * first-timer, nobody) is outside it, and so is a comment GitHub sent without the field.
 */
const INSIDE = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
export const isInsider = (association: string | null | undefined): boolean => INSIDE.has(association ?? "");

/** An error's message, cut to 300 characters: what a ledger row or a health line says of it. */
export const shortError = (err: unknown) => errorMessage(err).slice(0, 300);
