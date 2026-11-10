import { z } from "zod";

import { actorKind, isoDate } from "./common.js";

/**
 * Skill definitions (SKILL.md): single source for API validation and web types.
 * Ported from dex `packages/shared/src/definitions.ts` (split from agents, one file per domain).
 */

/** SKILL.md frontmatter `name`: lowercase words joined by single hyphens. */
export const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Max SKILL.md body. */
export const SKILL_BODY_MAX = 100_000;

const skillFields = {
  name: z.string().trim().min(1).max(64).regex(SKILL_NAME_RE, "lowercase letters, digits, hyphens"),
  description: z.string().trim().min(1).max(1024),
  /** SKILL.md body (markdown), frontmatter stripped. */
  body: z.string().max(SKILL_BODY_MAX),
};

export const skillInputSchema = z.object({ ...skillFields, body: skillFields.body.default("") });
export type SkillInput = z.infer<typeof skillInputSchema>;
export type SkillCreateInput = z.input<typeof skillInputSchema>;

export const skillPatchSchema = z
  .object(skillFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });
export type SkillPatch = z.input<typeof skillPatchSchema>;

export const skillSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  body: z.string(),
  isBundled: z.boolean(),
  bundledVersion: z.string().nullable(),
  createdByKind: actorKind,
  createdById: z.string(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type SkillDto = z.infer<typeof skillSchema>;
