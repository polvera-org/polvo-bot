import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * Users and spaces. Ported from ref-a (`apps/web/src/api/types.ts`, there web-only) into shared so
 * web and API agree. v1 is single-owner: one user, the owner of every space. `role` stays in the
 * shape so teammates are a later feature, not a migration.
 */

export const spaceRole = z.enum(["owner", "member"]);
export type SpaceRole = z.infer<typeof spaceRole>;

export const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
});
export type User = z.infer<typeof userSchema>;

export const meResult = z.object({ user: userSchema });
export type MeResult = z.infer<typeof meResult>;

export const spaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  shortId: z.string(),
  role: spaceRole.optional(),
  /** IANA name; schedules, budgets and "today" run in it. */
  timeZone: z.string().optional(),
  createdAt: isoDate,
});
export type SpaceDto = z.infer<typeof spaceSchema>;

/**
 * An IANA time zone name ("Europe/Lisbon"), as the browser reports it
 * (`Intl.DateTimeFormat().resolvedOptions().timeZone`). Schedules, budgets and "today" run in it.
 */
export const timeZoneName = z
  .string()
  .min(1)
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return true;
    } catch {
      // ignore: a RangeError here means the name is not a time zone
      return false;
    }
  }, "Not a time zone the server knows.");

export const spaceCreateInput = z.object({
  name: z.string().trim().min(1).max(80),
  /** The owner's time zone. Omitted: the server's default. */
  timeZone: timeZoneName.optional(),
});
export type SpaceCreateInput = z.infer<typeof spaceCreateInput>;

export const spacePatchInput = spaceCreateInput.pick({ name: true });
export type SpacePatchInput = z.infer<typeof spacePatchInput>;

// ── Hard delete (a space, or the whole account) ─────────────────────────────

/**
 * What the owner types to confirm a hard delete: `sudo delete <space name>`, the name of the
 * space being deleted (for the account: the space open when they asked). Exact and
 * case-sensitive; only the ends of what was typed are trimmed.
 */
export const deletePhrase = (spaceName: string): string => `sudo delete ${spaceName.trim()}`;

/** True when `typed` is exactly the phrase for `spaceName`. The server checks it again. */
export const matchesDeletePhrase = (typed: string, spaceName: string): boolean =>
  typed.trim() === deletePhrase(spaceName);

const deleteConfirm = z.string().max(400);
const deletePassword = z.string().min(1).max(200);

/**
 * `DELETE /api/spaces/:id`. A phrase that does not match: 400 `validation_error`. A wrong
 * password: 403 `forbidden`. Too many tries: 429 `rate_limited`.
 */
export const spaceDeleteInput = z.object({ confirm: deleteConfirm, password: deletePassword });
export type SpaceDeleteInput = z.infer<typeof spaceDeleteInput>;

/** `DELETE /api/account`: the phrase names `spaceId`'s space; errors as for a space. */
export const accountDeleteInput = z.object({
  confirm: deleteConfirm,
  password: deletePassword,
  spaceId: z.uuid(),
});
export type AccountDeleteInput = z.infer<typeof accountDeleteInput>;

/**
 * The answer to a hard delete. The data is gone from the database either way; `leftovers` names
 * the folders (relative to the server's data folder) that could not be removed from disk, so the
 * owner can be told. Empty when everything went.
 */
export const deleteResult = z.object({ leftovers: z.array(z.string()) });
export type DeleteResult = z.infer<typeof deleteResult>;
