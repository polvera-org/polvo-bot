import { z } from "zod";

import { isoDate } from "./common.js";
import { diffFileSchema } from "./sessions.js";

/**
 * The agent's computer (docs/plans/agent-computer.design.md): a chat folder's work as GitHub has
 * it (the Work strip, design 8.5) and where runs' network went (design 10). The closed sets have
 * the same values as `@polvo/db`'s tenant schema (a db test compares them).
 */

/** A pull request's state on GitHub. Draft is a separate flag. */
export const WORK_PR_STATES = ["open", "merged", "closed"] as const;
export type WorkPrState = (typeof WORK_PR_STATES)[number];

/** The checks on the branch's head. `unknown`: not readable with this token, or not read yet. */
export const WORK_CHECKS_STATES = ["passing", "failing", "running", "none", "unknown"] as const;
export type WorkChecksState = (typeof WORK_CHECKS_STATES)[number];

/** Why the egress proxy refused a connection. */
export const EGRESS_REFUSALS = [
  "auth",
  "method",
  "bad_target",
  "port",
  "local_name",
  "not_allowlisted",
  "dns",
  "private_address",
  "limit",
  "connect",
] as const;
export type EgressRefusal = (typeof EGRESS_REFUSALS)[number];

/** One row of a chat's Work strip: one chat folder with pushed or unpushed work. */
export const sessionWorkSchema = z.object({
  sessionId: z.uuid(),
  /** The chat the session is a segment of: the lead's own, or one of its helpers'. */
  threadId: z.uuid(),
  workspaceId: z.uuid(),
  workspaceName: z.string().nullable(),
  /** The branch on GitHub, `polvo/<slug>` by default. Null: nothing pushed yet. */
  remoteBranch: z.string().nullable(),
  remoteSha: z.string().nullable(),
  /** The chat's tip in the host's record. */
  tipSha: z.string().nullable(),
  /** Commits GitHub does not have yet. */
  unpushed: z.number().int().nonnegative(),
  /** The branch was pushed with a prefix other than `polvo/`. */
  outsidePrefix: z.boolean(),
  pr: z
    .object({
      number: z.number().int().positive(),
      url: z.string(),
      state: z.enum(WORK_PR_STATES),
      draft: z.boolean(),
      title: z.string(),
      base: z.string(),
    })
    .nullable(),
  checks: z.object({ state: z.enum(WORK_CHECKS_STATES), url: z.string().nullable() }),
  /** Set when the host saw the agent rewrite history it had already recorded. */
  rewrittenAt: isoDate.nullable(),
  /** The last read of GitHub. */
  seenAt: isoDate.nullable(),
});
export type SessionWorkDto = z.infer<typeof sessionWorkSchema>;

/** `GET /api/sessions/:id/work/diff?workspaceId=`: what the folder's branch changes, base to tip. */
export const workDiffQuery = z.object({ workspaceId: z.uuid() });
export type WorkDiffQuery = z.infer<typeof workDiffQuery>;

/**
 * A Work row's "View changes": the folder's branch as the host's mirror has it, from the chat's
 * base commit to the tip the host recorded. Committed work only; patches are redacted and capped.
 */
export const workDiffSchema = z.object({
  sessionId: z.uuid(),
  workspaceId: z.uuid(),
  /** The branch on GitHub when pushed, else the chat's own branch. */
  branch: z.string(),
  base: z.string(),
  baseSha: z.string(),
  tipSha: z.string(),
  files: z.array(diffFileSchema),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Some patches were left out: too many files, or too large. */
  truncated: z.boolean(),
});
export type WorkDiff = z.infer<typeof workDiffSchema>;

/** A chat's Work strip: its own rows, then its children's. */
export const sessionWorkListSchema = z.object({ items: z.array(sessionWorkSchema) });
export type SessionWorkList = z.infer<typeof sessionWorkListSchema>;

/** One host a run reached or was refused, with how often. */
export const runEgressSchema = z.object({
  host: z.string(),
  port: z.number().int().min(0).max(65535),
  allowed: z.boolean(),
  /** Null when allowed. */
  reason: z.enum(EGRESS_REFUSALS).nullable(),
  connects: z.number().int().nonnegative(),
  firstAt: isoDate,
  lastAt: isoDate,
});
export type RunEgressDto = z.infer<typeof runEgressSchema>;

/** GET /api/runs/:id/egress: the run's hosts, most connections first. */
export const runEgressListSchema = z.object({ items: z.array(runEgressSchema) });
export type RunEgressList = z.infer<typeof runEgressListSchema>;

/** One host across the space's runs. */
export const spaceEgressSchema = z.object({
  host: z.string(),
  port: z.number().int().min(0).max(65535),
  allowed: z.boolean(),
  /** The last refusal's reason. Null when allowed. */
  reason: z.enum(EGRESS_REFUSALS).nullable(),
  connects: z.number().int().nonnegative(),
  runs: z.number().int().nonnegative(),
  lastAt: isoDate,
});
export type SpaceEgressDto = z.infer<typeof spaceEgressSchema>;

/** Days of history GET /api/space/egress may ask for. Rows older than 30 days are swept. */
export const EGRESS_DAYS_MAX = 30;

/** GET /api/space/egress?days=7&refused=true. */
export const spaceEgressQuery = z.object({
  days: z.coerce.number().int().min(1).max(EGRESS_DAYS_MAX).default(7),
  refused: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
export type SpaceEgressQuery = z.input<typeof spaceEgressQuery>;

/** GET /api/space/egress: the space's hosts, most connections first. */
export const spaceEgressListSchema = z.object({ items: z.array(spaceEgressSchema) });
export type SpaceEgressList = z.infer<typeof spaceEgressListSchema>;

/**
 * The Work loop's goals (work loop first run design 2.4): what `work-loop.md` in the space's
 * shared memory folder holds, as the routine's page shows it. The states have the same values as
 * `@polvo/engine`'s `WORK_GOAL_STATES` (an api test compares them). Read-only: goals change only in
 * the owner's chat with the main agent.
 */
export const WORK_LOOP_GOAL_STATES = ["set", "missing", "empty", "placeholder", "unreadable"] as const;
export type WorkLoopGoalState = (typeof WORK_LOOP_GOAL_STATES)[number];

export const workLoopGoalsSchema = z.object({
  state: z.enum(WORK_LOOP_GOAL_STATES),
  /** In order; empty unless `state` is `set`. Plain text, never rendered as markdown. */
  goals: z.array(z.string()),
  /** The note's last change; null when it is missing or its date was not read. */
  modifiedAt: isoDate.nullable(),
});
export type WorkLoopGoalsDto = z.infer<typeof workLoopGoalsSchema>;
