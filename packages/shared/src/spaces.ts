import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * Users and spaces. Ported from dex (`apps/web/src/api/types.ts`, there web-only) into shared so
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
