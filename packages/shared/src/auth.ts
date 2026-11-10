import { z } from "zod";

import { userSchema } from "./spaces.js";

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

export const setupStatusSchema = z.object({
  /** True on a fresh install: no owner account yet. */
  needed: z.boolean(),
  /** True when the server wants the one-time setup token (never on loopback in development). */
  tokenRequired: z.boolean(),
  harnesses: z.array(harnessCheckSchema),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;

export const setupInput = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.email().max(200),
  password: z.string().min(8).max(200),
  spaceName: z.string().trim().min(1).max(80),
  /** Bundled catalog entry to add as the first agent. Omitted = start with none. */
  firstAgent: z.string().max(100).optional(),
  setupToken: z.string().max(200).optional(),
});
export type SetupInput = z.input<typeof setupInput>;

export const setupResult = z.object({ user: userSchema, spaceId: z.uuid() });
export type SetupResult = z.infer<typeof setupResult>;

export const signInInput = z.object({
  email: z.email().max(200),
  password: z.string().min(1).max(200),
});
export type SignInInput = z.infer<typeof signInInput>;
