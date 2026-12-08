import { z } from "zod";

import { AGENT_TRAITS } from "./agentStyle.js";
import { normalizeAvatarSeed } from "./agents.js";
import { timeZoneName, userSchema } from "./spaces.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). First-run setup and sign-in for the single owner.
 *
 * A fresh install has no owner: `GET /setup` answers `needed: true` and the app shows the setup
 * flow (owner account, first space, harness check, first agent). Afterwards the owner signs in
 * with email and password. On loopback in development no setup token is asked for.
 */

/** The shortest password setup and a password change take. */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * The longest new password a change takes: BetterAuth's own limit, which the API sets from this
 * same constant (`emailAndPassword.maxPasswordLength`), so the schema and the server agree.
 */
export const MAX_PASSWORD_LENGTH = 128;

/** A harness CLI found (or not) on the host, for the setup's "what can run here" step. */
export const harnessCheckSchema = z.object({
  /** Harness plugin id (`claude`, `cursor`). */
  id: z.string(),
  name: z.string(),
  installed: z.boolean(),
  /** CLI version when installed. */
  version: z.string().nullable(),
  /** Signed in and ready to run. False = installed but needs a login in a terminal. */
  ready: z.boolean(),
  /** One plain line on what to do when not ready. */
  hint: z.string().nullable(),
});
export type HarnessCheck = z.infer<typeof harnessCheckSchema>;

/**
 * A bundled catalog agent offered as the first teammate. Host-level (there is no space yet), so
 * the setup status carries them instead of `GET /market`. `id` is the catalog entry id that
 * `SetupInput.firstAgent` takes.
 */
export const starterAgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** One line on what it is for, in the owner's words. */
  job: z.string(),
  /** Seed for its octopus, so the face in setup is the face in the chat list. */
  avatarSeed: z.string(),
  /** A first message worth sending to it, offered at the end of setup. */
  firstMessage: z.string(),
});
export type StarterAgent = z.infer<typeof starterAgentSchema>;

export const setupStatusSchema = z.object({
  /** True on a fresh install: no owner account yet. */
  needed: z.boolean(),
  /** True when the server wants the one-time setup token (never on loopback in development). */
  tokenRequired: z.boolean(),
  harnesses: z.array(harnessCheckSchema),
  /** Three or four bundled agents to start with: the main agent's team. Empty = skip that step. */
  starters: z.array(starterAgentSchema),
  /**
   * The main agent's template: the one the owner talks to, which hands work to the team. Its
   * `firstMessage` opens with "Hi" so the screen can put the chosen name after it. Null when the
   * catalog has none (or setup is done).
   */
  lead: starterAgentSchema.nullable(),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;

/**
 * `GET /setup?recheck=1` looks for the harness CLIs again instead of answering from the last
 * look (the owner just installed one or signed in).
 */
export const setupStatusQuery = z.object({ recheck: z.enum(["1"]).optional() });

const knownTraits = new Set(AGENT_TRAITS.map((t) => t.id));

/** The main agent as the owner made it in setup. Its personality is a set of editor trait ids. */
export const setupLeadInput = z.object({
  name: z.string().trim().min(1).max(80),
  avatarSeed: z
    .string()
    .max(100)
    .refine((v) => normalizeAvatarSeed(v) !== "", {
      message: "An avatar seed needs at least one letter or digit",
    })
    .transform(normalizeAvatarSeed),
  traits: z
    .array(z.string())
    .max(10)
    .refine((ids) => ids.every((id) => knownTraits.has(id)), { message: "Unknown trait" })
    .default([]),
});
export type SetupLeadInput = z.input<typeof setupLeadInput>;

export const setupInput = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.email().max(200),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
  spaceName: z.string().trim().min(1).max(80),
  /**
   * Make the main agent (`SetupStatus.lead`) with this name, face and personality. It gets a
   * line to every agent in `team`, and its chat is the one the app opens.
   */
  lead: setupLeadInput.optional(),
  /** Starter ids (`SetupStatus.starters[].id`) to add as the main agent's team. */
  team: z.array(z.string().max(100)).max(20).optional(),
  /**
   * Older clients: one bundled catalog entry to add as the first agent. Read as `team: [it]`
   * when `team` is absent. Omitted = start with none.
   */
  firstAgent: z.string().max(100).optional(),
  /** `POLVO_SETUP_TOKEN`. Wrong or missing when required: 403 `forbidden`. */
  setupToken: z.string().max(200).optional(),
  /** The browser's time zone, stored on the first space. Omitted: the server's default. */
  timeZone: timeZoneName.optional(),
});
export type SetupInput = z.input<typeof setupInput>;

export const setupResult = z.object({
  user: userSchema,
  spaceId: z.uuid(),
  /**
   * The agent whose chat the app opens: the main agent when one was made, else the first agent
   * picked. Its thread exists from the start, and so does every team member's.
   */
  agentId: z.uuid().nullable(),
});
export type SetupResult = z.infer<typeof setupResult>;

/** Wrong email or password: 401 `unauthenticated`, the same answer for both. */
export const signInInput = z.object({
  email: z.email().max(200),
  password: z.string().min(1).max(200),
});
export type SignInInput = z.infer<typeof signInInput>;

/**
 * `POST /api/account/password`: the signed-in user's own password. A wrong `currentPassword` is
 * 403 `forbidden` with `details.reason: "password"`; a `newPassword` under
 * {@link MIN_PASSWORD_LENGTH} or over {@link MAX_PASSWORD_LENGTH} is 400 `validation_error`. On
 * success (204) every other session of the user is signed out and this one gets a fresh cookie.
 * `currentPassword` keeps the wider limit so any password in use can still be typed.
 */
export const passwordChangeInput = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
});
export type PasswordChangeInput = z.infer<typeof passwordChangeInput>;

/** How long a sign-in lasts on a device unless the owner signs out (AUTH-7). */
export const SESSION_DAYS = 30;
