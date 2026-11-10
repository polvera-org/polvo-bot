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
  createdAt: isoDate,
});
export type SpaceDto = z.infer<typeof spaceSchema>;

export const spaceCreateInput = z.object({ name: z.string().trim().min(1).max(80) });
export type SpaceCreateInput = z.infer<typeof spaceCreateInput>;

export const spacePatchInput = spaceCreateInput;
export type SpacePatchInput = z.infer<typeof spacePatchInput>;
