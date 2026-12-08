import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * The agent profile screen's read (`GET /agents/:id/profile`): the facts an owner wants about an
 * agent, already joined (skill names, workspace name, tool labels, helpers both ways, spend,
 * recent work), so the screen needs no five other requests. The screen turns the raw facts into
 * sentences ("Can read and write files in polvera-site"). Provisional (`ui-agent-profile`).
 *
 * Presence (working, waiting, error) is not here: the screen reads it from the agent's thread.
 */

/** Can it work right now? Shared by the profile and the list (`GET /agent-status`). */
export const agentReadinessSchema = z.object({
  status: z.enum(["ready", "paused", "blocked"]),
  /** Plain words, why it cannot work: "Its program, Cursor, isn't signed in." */
  reason: z.string().nullable(),
  /** Label of the button that fixes it, and where it goes (an in-app path). */
  fixLabel: z.string().nullable(),
  fixTo: z.string().nullable(),
});
export type AgentReadiness = z.infer<typeof agentReadinessSchema>;

/** `GET /agent-status`: one entry per agent, so the list can say "Paused" or "Can't start". */
export const agentStatusSchema = z.object({
  agentId: z.uuid(),
  paused: z.boolean(),
  readiness: agentReadinessSchema,
});
export type AgentStatusDto = z.infer<typeof agentStatusSchema>;

/** Someone the agent can ask, or who can ask it. */
export const agentProfilePersonSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  job: z.string(),
  /** The seed it is drawn from (its slug when it has none of its own); draw it with the web's `agentSeed`. */
  avatarSeed: z.string().nullable(),
});
export type AgentProfilePerson = z.infer<typeof agentProfilePersonSchema>;

export const agentProfileSchema = z.object({
  agentId: z.uuid(),
  /** Paused by the owner: takes no new work until resumed. Its chat stays. */
  paused: z.boolean(),
  /**
   * Can it work right now? `blocked` carries a reason in plain words ("Its program, Cursor,
   * isn't signed in.") and, when there is one, where to fix it (an in-app path).
   */
  readiness: agentReadinessSchema,
  /** Skills it has, by name and one line. */
  skills: z.array(z.object({ id: z.uuid(), name: z.string(), summary: z.string() })),
  /** What it is allowed to touch, as facts. */
  access: z.object({
    /** The folder or code project it works in; null = a private scratch folder. */
    workspace: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    /** The other folders it may use besides `workspace` (its default). Absent = none. */
    otherWorkspaces: z.array(z.object({ id: z.uuid(), name: z.string() })).optional(),
    /** Tools it may use. `asksFirst`: each use waits for the owner's OK. */
    tools: z.array(
      z.object({
        id: z.string(),
        /** Short, owner words: "Change files". */
        label: z.string(),
        /** A sentence fragment: "write and edit files". */
        does: z.string(),
        asksFirst: z.boolean(),
      }),
    ),
    /** Saved logins it may use. Names only, never a secret. */
    logins: z.array(z.object({ id: z.uuid(), name: z.string() })),
  }),
  /** Agents it may hand work to. */
  canAsk: z.array(agentProfilePersonSchema),
  /** Agents that may hand work to it. */
  askedBy: z.array(agentProfilePersonSchema),
  /** The program and model it prefers. Null = polvo picks for each task. */
  thinksWith: z
    .object({
      harness: z.string(),
      harnessName: z.string(),
      model: z.string().nullable(),
      modelName: z.string().nullable(),
    })
    .nullable(),
  /** This week's spend against its limit. */
  spend: z.object({
    weekUsd: z.number().nonnegative(),
    /** Null = no limit applies. */
    limitUsd: z.number().nonnegative().nullable(),
    /** Whose limit `limitUsd` is: its own, or the space's. */
    limitFrom: z.enum(["agent", "space", "none"]),
    /** Spend is an estimate when a program does not report cost. */
    estimated: z.boolean(),
  }),
  /** A few recent pieces of work, newest first. */
  recentWork: z.array(
    z.object({
      id: z.string(),
      /** Plain, short: "Outline for lesson 4". */
      title: z.string(),
      outcome: z.enum(["done", "failed", "stopped", "working", "waiting"]),
      at: isoDate,
    }),
  ),
  /** Where it came from. */
  source: z.object({
    kind: z.enum(["yours", "marketplace"]),
    /** Marketplace id of the listing (contains `/`), when it came from there. */
    entryId: z.string().nullable(),
    version: z.string().nullable(),
    /** The owner changed it after adding it. */
    edited: z.boolean(),
    updateAvailable: z.boolean(),
    /** One line on what the update changes. */
    updateNote: z.string().nullable(),
  }),
});
export type AgentProfileDto = z.infer<typeof agentProfileSchema>;

/** `POST /agents/:id/pause`. */
export const agentPauseInput = z.object({ paused: z.boolean() });
export type AgentPauseInput = z.infer<typeof agentPauseInput>;
