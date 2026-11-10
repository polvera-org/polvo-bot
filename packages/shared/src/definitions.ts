import { z } from "zod";

import { actorKind, isoDate, SLUG_RE } from "./common.js";

/**
 * Agent + skill definitions: single source for API validation and web types.
 * Ported from dex `packages/shared/src/definitions.ts`.
 *
 * PROVISIONAL additions (frozen at `contract-freeze`): `job`, `defaultWorkspaceId`, `harness`,
 * and `model` becoming nullable (null = the router picks per session from the first prompt).
 */

export const AGENT_SLUG_RE = SLUG_RE;
/** SKILL.md frontmatter `name`: lowercase words joined by single hyphens. */
export const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Field schemas carry no defaults: zod applies defaults inside `.partial()` too, which
// would make a PATCH silently reset omitted fields. Defaults live on the create schemas.
const agentFields = {
  name: z.string().trim().min(1).max(80),
  /** One line: what this agent is for ("Writes and reviews lessons"). Provisional. */
  job: z.string().trim().max(200),
  instructions: z.string().max(50_000),
  /** Preferred harness plugin id (`claude`, `cursor`). Null = the router decides. Provisional. */
  harness: z.string().trim().min(1).max(64).nullable(),
  /** Model id within the harness. Null = the router decides. */
  model: z.string().trim().min(1).max(200).nullable(),
  /** Workspace a new session with this agent starts in. Null = per-space scratch dir. Provisional. */
  defaultWorkspaceId: z.uuid().nullable(),
  /** Free list of tool names (validated as strings only for now). */
  allowedTools: z.array(z.string().trim().min(1).max(100)).max(200),
  /** Skill ids attached to the agent. */
  skills: z.array(z.uuid()).max(200),
  /** Avatar generator seed. Null (or blank) → the UI seeds from `name`. */
  avatarSeed: z
    .string()
    .trim()
    .max(100)
    .nullable()
    .transform((v) => (v ? v : null)),
  /** Offered in the chat picker. False = delegate-only. */
  directChat: z.boolean(),
};

export const agentInputSchema = z.object({
  ...agentFields,
  /** Derived from `name` when omitted on create. Immutable afterwards. */
  slug: z.string().regex(AGENT_SLUG_RE).optional(),
  job: agentFields.job.default(""),
  instructions: agentFields.instructions.default(""),
  harness: agentFields.harness.default(null),
  model: agentFields.model.default(null),
  defaultWorkspaceId: agentFields.defaultWorkspaceId.default(null),
  allowedTools: agentFields.allowedTools.default([]),
  skills: agentFields.skills.default([]),
  avatarSeed: agentFields.avatarSeed.optional().transform((v) => v ?? null),
  directChat: agentFields.directChat.default(true),
});
export type AgentInput = z.infer<typeof agentInputSchema>;
/** What a client sends on create (before server defaults). */
export type AgentCreateInput = z.input<typeof agentInputSchema>;

/** PATCH body: every field optional, slug not changeable. */
export const agentPatchSchema = z
  .object(agentFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });
export type AgentPatch = z.input<typeof agentPatchSchema>;

export const agentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  job: z.string(),
  instructions: z.string(),
  harness: z.string().nullable(),
  model: z.string().nullable(),
  defaultWorkspaceId: z.uuid().nullable(),
  allowedTools: z.array(z.string()),
  skills: z.array(z.uuid()),
  avatarSeed: z.string().nullable(),
  directChat: z.boolean(),
  isBundled: z.boolean(),
  bundledVersion: z.string().nullable(),
  /** Bundled copy is unedited and a newer bundled version exists. */
  updateAvailable: z.boolean().optional(),
  createdByKind: actorKind,
  createdById: z.string(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type AgentDto = z.infer<typeof agentSchema>;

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
