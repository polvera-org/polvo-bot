// Small helpers every part of the plugin uses: its id, whether a pull request comes from a fork,
// and an error as the short text a ledger row or a health line shows.
import { errorMessage } from "@polvo/base";

import type { GhPull } from "./api.js";

export const PLUGIN_ID = "github";

export const isFork = (p: GhPull) => !p.head.repo || p.head.repo.full_name !== p.base.repo?.full_name;

/** An error's message, cut to 300 characters: what a ledger row or a health line says of it. */
export const shortError = (err: unknown) => errorMessage(err).slice(0, 300);
