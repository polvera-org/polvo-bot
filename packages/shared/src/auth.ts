import { z } from "zod";

import { timeZoneName, userSchema } from "./spaces.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). First-run setup and sign-in for the single owner.
 *
 * A fresh install has no owner: `GET /setup` answers `needed: true` and the app shows the setup
 * flow (owner account, first space, harness check, first agent). Afterwards the owner signs in
 * with email and password. On loopback in development no setup token is asked for.
 */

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
  /** Three or four bundled agents to start with. Empty = skip that step. */
  starters: z.array(starterAgentSchema),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;

/**
 * `GET /setup?recheck=1` looks for the harness CLIs again instead of answering from the last
 * look (the owner just installed one or signed in).
 */
export const setupStatusQuery = z.object({ recheck: z.enum(["1"]).optional() });

export const setupInput = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.email().max(200),
  password: z.string().min(8).max(200),
  spaceName: z.string().trim().min(1).max(80),
  /** Bundled catalog entry to add as the first agent. Omitted = start with none. */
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
  /** The first agent, when one was picked. Its thread exists from the start. */
  agentId: z.uuid().nullable(),
});
export type SetupResult = z.infer<typeof setupResult>;

/** Wrong email or password: 401 `unauthenticated`, the same answer for both. */
export const signInInput = z.object({
  email: z.email().max(200),
  password: z.string().min(1).max(200),
});
export type SignInInput = z.infer<typeof signInInput>;

/** How long a sign-in lasts on a device unless the owner signs out (AUTH-7). */
export const SESSION_DAYS = 30;
