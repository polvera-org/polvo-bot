import { z } from "zod";

import { actorKind, isoDate } from "./common.js";

/**
 * Skill definitions (SKILL.md): single source for API validation and web types.
 * Ported from ref-a `packages/shared/src/definitions.ts` (split from agents, one file per domain).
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
  /** A bundled (marketplace) skill the owner has changed since it was added. Provisional. */
  editedSinceInstall: z.boolean().optional(),
  createdByKind: actorKind,
  createdById: z.string(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type SkillDto = z.infer<typeof skillSchema>;

/**
 * "Help me write it": the owner's answers to three or four plain questions. Every one is optional
 * except the first. Provisional (the real helper needs a model key; see `POST /skill-editor/draft`).
 */
export const skillDraftInput = z.object({
  /** What should the agent be able to do? */
  purpose: z.string().trim().min(1).max(400),
  /** What does a good result look like? */
  goodResult: z.string().trim().max(600).default(""),
  /** Rules, or things to avoid. */
  rules: z.string().trim().max(600).default(""),
  /** An example, if there is one. */
  example: z.string().trim().max(2000).default(""),
});
export type SkillDraftInput = z.input<typeof skillDraftInput>;

/** What the helper sends back: a whole first version for the owner to accept, edit or discard. */
export const skillDraftResult = z.object({
  name: z.string(),
  description: z.string(),
  body: z.string(),
  /** One plain sentence on what was written and from what. */
  summary: z.string(),
});
export type SkillDraftResult = z.infer<typeof skillDraftResult>;

/**
 * One of an agent's skills as the composer offers it after "/": `GET /agents/:id/skills`. The
 * name is what is typed (`/<name>`); the body stays on the server.
 */
export const agentSkillSchema = z.object({ name: z.string(), description: z.string() });
export type AgentSkillDto = z.infer<typeof agentSkillSchema>;
