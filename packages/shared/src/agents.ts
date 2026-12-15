import { z } from "zod";

import { actorKind, isoDate, SLUG_RE } from "./common.js";

/**
 * Agent definitions: single source for API validation and web types.
 * Ported from ref-a `packages/shared/src/definitions.ts` (split from skills, one file per domain).
 *
 * PROVISIONAL additions (frozen at `contract-freeze`): `job`, `defaultWorkspaceId`, `harness`,
 * and `model` becoming nullable (null = the router picks per segment from the first prompt).
 */

export const AGENT_SLUG_RE = SLUG_RE;

/** Longest avatar seed, after normalising. */
export const AVATAR_SEED_MAX = 64;

/**
 * An avatar seed as it is saved and drawn: accents dropped, lowercase, every run of anything but
 * letters and digits (any script) one dash, no dash at either end, at most 64 characters. So
 * "Polvo", " polvo " and "POLVO" are one agent. `@polvo/character`'s `normalizeSeed` is the same
 * function (apps/web tests that they agree); the seed is the one source of how an agent looks.
 */
export function normalizeAvatarSeed(seed: string): string {
  const slug = seed
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  /* capped by whole characters, so an astral one is never cut in half */
  return Array.from(slug).slice(0, AVATAR_SEED_MAX).join("").replace(/-+$/, "");
}

/** The seed of Polvo itself: the lagoon octopus, the main bot, the app icon. */
export const POLVO_AVATAR_SEED = "polvo";

/**
 * A fresh seed: 8 random lowercase letters and digits (Web Crypto, in the browser and in Node).
 * Already normalised; the editor's "Randomize" and the API's default for a new agent.
 */
export function randomAvatarSeed(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let seed = "";
  for (const b of bytes) seed += abc[b % abc.length];
  return seed;
}

/**
 * The seed an agent is drawn from: its saved one, else its slug (what the API saves on create),
 * else its name. Normalised, so every view that holds the agent draws the same character.
 */
export function avatarSeedOf(agent: {
  avatarSeed?: string | null;
  slug?: string | null;
  name?: string | null;
}): string {
  for (const s of [agent.avatarSeed, agent.slug, agent.name]) {
    const seed = s ? normalizeAvatarSeed(s) : "";
    if (seed) return seed;
  }
  return "";
}

/**
 * A seed the owner may save: up to 100 characters typed, normalised on the way in. Blank → null
 * (the agent's slug). One with no letter or digit at all is refused rather than silently blanked.
 */
export const avatarSeedInput = z
  .string()
  .max(100)
  .nullable()
  .refine((v) => v === null || v.trim() === "" || normalizeAvatarSeed(v) !== "", {
    message: "An avatar seed needs at least one letter or digit",
  })
  .transform((v) => (v ? normalizeAvatarSeed(v) || null : null));

/** Longest system prompt (`agents.instructions`). */
export const AGENT_INSTRUCTIONS_MAX = 50_000;

/** An agent's compaction target (#644), in whole percent of the model's context window. */
export const COMPACT_AT_PCT_MIN = 1;
export const COMPACT_AT_PCT_MAX = 100;

// Field schemas carry no defaults: zod applies defaults inside `.partial()` too, which
// would make a PATCH silently reset omitted fields. Defaults live on the create schemas.
const agentFields = {
  name: z.string().trim().min(1).max(80),
  /** One line: what this agent is for ("Writes and reviews lessons"). Provisional. */
  job: z.string().trim().max(200),
  instructions: z.string().max(AGENT_INSTRUCTIONS_MAX),
  /** Preferred harness plugin id (`claude`, `cursor`). Null = the router decides. Provisional. */
  harness: z.string().trim().min(1).max(64).nullable(),
  /** Model id within the harness. Null = the router decides. */
  model: z.string().trim().min(1).max(200).nullable(),
  /**
   * The default folder: where a new session with this agent starts (its current directory). Null =
   * per-space scratch dir. Provisional.
   */
  defaultWorkspaceId: z.uuid().nullable(),
  /**
   * Every folder the agent may use, default included (first in the DTO). The agent picks among them
   * from the conversation. Writing it with no default in the body keeps the current default when
   * listed, else makes the first one it; a null default is scratch, with every listed folder an extra.
   */
  workspaceIds: z.array(z.uuid()).max(50),
  /** Free list of tool names (validated as strings only for now). */
  allowedTools: z.array(z.string().trim().min(1).max(100)).max(200),
  /** Skill ids attached to the agent. */
  skills: z.array(z.uuid()).max(200),
  /**
   * What the agent looks like: the seed every view draws it from (normalised, see
   * `normalizeAvatarSeed`). None on create → `polvo` for the space's first agent, else a random
   * seed; blank on a patch → null (drawn from the slug). Renaming never changes it.
   */
  avatarSeed: avatarSeedInput,
  /** Offered in the chat picker. False = delegate-only. */
  directChat: z.boolean(),
  /** Ids of the friendly traits chosen in the editor (tone, thoroughness, check-ins). Provisional. */
  traits: z.array(z.string().trim().min(1).max(40)).max(20),
  /** Saved logins (credential ids) the agent's tools may use. Never the secret. Provisional (AGT-5). */
  credentialIds: z.array(z.uuid()).max(200),
  /** Most one run may cost, in USD. Null = the space's limit applies. Provisional (AGT-7). */
  perRunLimitUsd: z.number().nonnegative().max(10_000).nullable(),
  /** Most this agent may spend in a week, in USD. Null = the space's limit applies. Provisional. */
  weeklyLimitUsd: z.number().nonnegative().max(100_000).nullable(),
  /** May start child chats (`spawn`) and lead them. Owner-written only. */
  canLead: z.boolean(),
  /**
   * Work without asking (workspace container design 9.3): its harness skips its own permission
   * prompts, when the server's gate allows. Off by default. The space owner's only, audited;
   * refused for a harness that cannot (Cursor).
   */
  autonomy: z.boolean(),
  canReadDiagnostics: z.boolean(),
  /**
   * Character style id, kept as saved; the app no longer writes one. Null, `polvo`, the removed
   * `dither` or an unknown id: drawn as `silhouette`.
   */
  characterStyle: z.string().trim().min(1).max(64).nullable(),
  /** The style's look for this agent (a JSON object only the style reads). Null: from the seed. */
  characterLook: z.record(z.string(), z.unknown()).nullable(),
  /** Voice id for calls. Null: the voice plugin's default voice. */
  voiceId: z.string().trim().min(1).max(100).nullable(),
  /**
   * When the agent's harness compacts the conversation (#644): a whole percent of the model's
   * context window, 1 to 100. Null: the model's default. A harness that takes no target ignores it.
   */
  compactAtPct: z.number().int().min(COMPACT_AT_PCT_MIN).max(COMPACT_AT_PCT_MAX).nullable(),
};

export const agentInputSchema = z.object({
  ...agentFields,
  /** Derived from `name` when omitted on create. Immutable afterwards. */
  slug: z.string().regex(AGENT_SLUG_RE).optional(),
  job: agentFields.job.default(""),
  instructions: agentFields.instructions.default(""),
  harness: agentFields.harness.default(null),
  model: agentFields.model.default(null),
  /** Absent: the first listed folder, or scratch when none. Null: scratch. */
  defaultWorkspaceId: agentFields.defaultWorkspaceId.optional(),
  workspaceIds: agentFields.workspaceIds.optional(),
  allowedTools: agentFields.allowedTools.default([]),
  skills: agentFields.skills.default([]),
  avatarSeed: agentFields.avatarSeed.optional().transform((v) => v ?? null),
  directChat: agentFields.directChat.default(true),
  traits: agentFields.traits.default([]),
  credentialIds: agentFields.credentialIds.default([]),
  perRunLimitUsd: agentFields.perRunLimitUsd.default(null),
  weeklyLimitUsd: agentFields.weeklyLimitUsd.default(null),
  canLead: agentFields.canLead.optional(),
  autonomy: agentFields.autonomy.optional(),
  canReadDiagnostics: agentFields.canReadDiagnostics.optional(),
  characterStyle: agentFields.characterStyle.default(null),
  characterLook: agentFields.characterLook.default(null),
  voiceId: agentFields.voiceId.default(null),
  compactAtPct: agentFields.compactAtPct.default(null),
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
  /** Every folder the agent may use, the default first. Absent on rows built before it: `[default]`. */
  workspaceIds: z.array(z.uuid()).optional(),
  allowedTools: z.array(z.string()),
  skills: z.array(z.uuid()),
  avatarSeed: z.string().nullable(),
  directChat: z.boolean(),
  // Added by the editor. Optional on the DTO so rows built before them still type-check; the
  // API always sends them, and a reader treats absent as `[]` / `null`.
  traits: z.array(z.string()).optional(),
  credentialIds: z.array(z.uuid()).optional(),
  perRunLimitUsd: z.number().nullable().optional(),
  weeklyLimitUsd: z.number().nullable().optional(),
  /** May start child chats. Optional in the type so older rows (the web mock) compile; the API sends it. */
  canLead: z.boolean().default(false),
  /** Work without asking. Optional in the type, like `canLead`; the API sends it. */
  autonomy: z.boolean().default(false),
  canReadDiagnostics: z.boolean().default(false),
  // Character and voice (null: the `silhouette` style, the look from the seed, the default voice;
  // `polvo`, `dither` or an unknown style is drawn as `silhouette` too, its look unread).
  // Optional so rows built before them type-check; the API always sends them.
  characterStyle: z.string().nullable().optional(),
  characterLook: z.record(z.string(), z.unknown()).nullable().optional(),
  voiceId: z.string().nullable().optional(),
  /** Optional so rows built before it type-check; the API always sends it. */
  compactAtPct: z.number().int().nullable().optional(),
  isBundled: z.boolean(),
  bundledVersion: z.string().nullable(),
  /** Bundled copy is unedited and a newer bundled version exists. */
  updateAvailable: z.boolean().optional(),
  /** A bundled (marketplace) agent the owner has changed since it was added. Provisional. */
  editedSinceInstall: z.boolean().optional(),
  createdByKind: actorKind,
  createdById: z.string(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type AgentDto = Omit<z.infer<typeof agentSchema>, "canLead" | "autonomy" | "canReadDiagnostics"> & {
  canLead?: boolean | undefined;
  autonomy?: boolean | undefined;
  canReadDiagnostics?: boolean | undefined;
};
/** What the API serves: every field present. */
export type AgentDtoOutput = z.infer<typeof agentSchema>;

/**
 * Writing help for the editor (AGT-4). `POST /agent-editor/draft` and `POST /agent-editor/revise`.
 * The helper sees only what is in the request: no secrets, no workspace content. Without a key it
 * answers 503 `not_configured` and the editor falls back to hand-writing. Provisional.
 */
export const agentDraftInput = z.object({
  name: z.string().trim().min(1).max(80),
  job: z.string().trim().min(1).max(200),
  /** One plain sentence per chosen trait ("Keep a warm, friendly tone."). */
  traitLines: z.array(z.string().max(300)).max(20).default([]),
});
export type AgentDraftInput = z.input<typeof agentDraftInput>;

export const agentReviseInput = z.object({
  name: z.string().trim().min(1).max(80),
  job: z.string().trim().max(200).default(""),
  instructions: z.string().max(50_000),
  /** What the owner asked for: "shorter", "add a rule about tone". */
  request: z.string().trim().min(1).max(500),
});
export type AgentReviseInput = z.input<typeof agentReviseInput>;

export const agentHelpResult = z.object({
  /** The proposed instructions, markdown, without the traits block (the editor keeps that). */
  instructions: z.string(),
  /** One line saying what was done, for the proposal card. */
  summary: z.string(),
});
export type AgentHelpResult = z.infer<typeof agentHelpResult>;

/** `GET /agent-editor/options`: what the Advanced section can offer. Provisional. */
export const agentToolOption = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  /** Needs a saved login to be useful ("Send email"). */
  needsLogin: z.boolean().default(false),
  /** Every agent has it ("Search the web"): shown switched on, and it cannot be switched off. */
  alwaysOn: z.boolean().default(false),
});
export type AgentToolOption = z.infer<typeof agentToolOption>;

/**
 * A program an agent can think with (a harness plugin), as this machine has it right now: switched
 * on in the space, installed, signed in. `ready: false` says why in `reason` (plain words), so the
 * editor can offer it honestly or leave it out.
 */
export const agentProgramOption = z.object({
  id: z.string(),
  name: z.string(),
  /** Switched on in this space (its plugin). */
  enabled: z.boolean(),
  /** Switched on, and its last check passed. */
  ready: z.boolean(),
  /** Why it is not ready, in plain words. Null when ready. */
  reason: z.string().nullable(),
  /**
   * `contextWindowTokens`: the model's context window, when the harness says. `compactAtPct`: the
   * model's own compaction target (#644), only from a harness that takes one, so the editor shows
   * what an agent with no target of its own gets.
   */
  models: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      contextWindowTokens: z.number().int().positive().optional(),
      compactAtPct: z.number().int().min(COMPACT_AT_PCT_MIN).max(COMPACT_AT_PCT_MAX).optional(),
    }),
  ),
  /** It can be given more than one folder (Claude `--add-dir`). False or absent: the default only. */
  manyFolders: z.boolean().optional(),
  /** Can work without asking. False or absent: its runs always ask. */
  autonomy: z.boolean().optional(),
  /** Why it cannot, in plain words, when `autonomy` is not true. */
  autonomyReason: z.string().nullable().optional(),
  /**
   * What working without asking costs on this harness (it holds the space's sign-in), shown under
   * the switch, on or off. Null or absent: nothing to warn about.
   */
  autonomyWarning: z.string().nullable().optional(),
});
export type AgentProgramOption = z.infer<typeof agentProgramOption>;

/** `GET /agent-editor/options`. */
export const agentEditorOptions = z.object({
  /** Whether the signed-in person can change diagnostics access for agents in this space. */
  canManageDiagnostics: z.boolean().optional(),
  tools: z.array(agentToolOption),
  programs: z.array(agentProgramOption).default([]),
  /**
   * Whether this server lets any agent work without asking (the host's half of the gate). Absent
   * on older servers: treat as unavailable.
   */
  autonomy: z
    .object({
      available: z.boolean(),
      /** Why not, in a sentence. Null when available. */
      reason: z.string().nullable(),
    })
    .optional(),
});
export type AgentEditorOptions = z.infer<typeof agentEditorOptions>;

/**
 * Where a saved system prompt came from. Same set, same order as `PROMPT_VERSION_SOURCES` of
 * `@polvo/db` (pinned by its parity test).
 */
export const PROMPT_VERSION_SOURCES = ["initial", "owner", "proposal", "rollback"] as const;

/** One saved system prompt of an agent (`GET /api/agents/:id/prompt-versions`), newest first. */
export const promptVersionSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  /** 1, 2, 3 … per agent; a rollback adds a new number, never reuses one. */
  version: z.number().int().min(1),
  instructions: z.string(),
  contentHash: z.string(),
  source: z.enum(PROMPT_VERSION_SOURCES),
  proposalId: z.uuid().nullable(),
  note: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: isoDate,
});
export type PromptVersion = z.infer<typeof promptVersionSchema>;
export const promptVersionsSchema = z.object({ items: z.array(promptVersionSchema) });
