import { z } from "zod";

/**
 * PROVISIONAL (frozen at `contract-freeze`). Space-level settings that are not their own domain:
 * the spending limit and the "about this install" facts. Workspaces and credentials have their
 * own files.
 */

export const budgetAgentSpend = z.object({
  agentId: z.uuid(),
  spentUsd: z.number().nonnegative(),
});
export type BudgetAgentSpend = z.infer<typeof budgetAgentSpend>;

/** How much the space may spend on agent runs, and how much it has spent. */
export const budgetSchema = z.object({
  /** Monthly limit in USD. Null = no limit. */
  monthlyLimitUsd: z.number().nonnegative().nullable(),
  /** Limit for a single run in USD. Null = no limit. */
  perRunLimitUsd: z.number().nonnegative().nullable(),
  /** Spent so far this calendar month. */
  spentThisMonthUsd: z.number().nonnegative(),
  /** True when some of the spend is estimated (the harness reported no cost). */
  estimated: z.boolean(),
  /** This month's spend split by agent, largest first. Empty when the server cannot split it. */
  byAgent: z.array(budgetAgentSpend).default([]),
});
export type BudgetDto = z.infer<typeof budgetSchema>;

export const budgetPatch = z
  .object({
    monthlyLimitUsd: z.number().nonnegative().max(100_000).nullable(),
    perRunLimitUsd: z.number().nonnegative().max(10_000).nullable(),
  })
  .partial();
export type BudgetPatch = z.input<typeof budgetPatch>;

/** Facts about this install, for Settings › About. */
export const aboutSchema = z.object({
  version: z.string(),
  /** The commit the running image was built from (12 hex), or null (a build from a checkout). */
  build: z.string().nullable(),
  /**
   * `none` = agents run as the current user of this machine (development); `user` = per-space OS
   * users; `sandcrab` = per-space OS users, each harness run in a Sandcrab sandbox of its own.
   */
  isolation: z.enum(["none", "user", "sandcrab"]),
  /** Where the server runs, in plain words ("This Mac"). */
  host: z.string(),
  /** True while the app talks to the in-browser demo instead of a server. */
  demo: z.boolean(),
});
export type AboutDto = z.infer<typeof aboutSchema>;

/**
 * The boot self-test of the walls (`GET /api/instance/isolation`, owner only; `polvo verify`).
 * `not_applicable`: isolation `none`, or not started by the workspace container. Only `passed`
 * means the walls were tested and held in the running server.
 */
export const isolationReportSchema = z.object({
  status: z.enum(["not_run", "not_applicable", "passed", "failed"]),
  ran: z.boolean(),
  ranAt: z.string().nullable(),
  passed: z.boolean(),
  probeUid: z.number().int().nullable(),
  reason: z.string().nullable(),
  lines: z.array(
    z.object({
      // The engine's ISOLATION_CHECK_IDS (packages/engine/src/isolation/self-test.ts), in order.
      id: z.enum([
        "child-caps",
        "api-bounding-set",
        "loopback-refused",
        "loopback-others-refused",
        "dns-refused",
        "gateway-refused",
        "userns-refused",
        "sandbox-refused",
        "login-refused",
        "egress-reachable",
      ]),
      name: z.string(),
      ok: z.boolean(),
      reason: z.string(),
    }),
  ),
  /**
   * The agent's computer lines (the engine's COMPUTER_CHECK_IDS), apart from `lines`: a failure
   * here shuts the computer only. Empty or absent when they did not run.
   */
  computerLines: z
    .array(
      z.object({
        id: z.enum(["api-environ-refused", "db-refused", "api-port-refused", "data-not-readable"]),
        name: z.string(),
        ok: z.boolean(),
        reason: z.string(),
      }),
    )
    .optional(),
  /** True when the server runs with `POLVO_COMPUTER` on, so the computer lines were asked for. */
  computerOn: z.boolean().optional(),
  /**
   * `POLVO_ISOLATION=sandcrab`: the Sandcrab server harness runs start in, as it answered when this
   * report was read. Absent with `users` or `none`.
   */
  sandcrab: z
    .object({
      socketPath: z.string(),
      template: z.string(),
      reachable: z.boolean(),
      backend: z.string().nullable(),
      selftestOk: z.boolean().nullable(),
      reason: z.string().nullable(),
    })
    .optional(),
});
export type IsolationReportDto = z.infer<typeof isolationReportSchema>;

/**
 * `POLVO_EGRESS_TRUSTED_HOSTS` as the running server holds it (`GET /api/space/trusted-hosts`,
 * the space's owner only, read-only): exact `host:port` targets every run may reach through the egress proxy,
 * private-network addresses included when listed. Set in the host's configuration only.
 */
export const trustedHostsSchema = z.object({
  items: z.array(z.object({ host: z.string(), port: z.number().int().min(1).max(65535) })),
});
export type TrustedHostsDto = z.infer<typeof trustedHostsSchema>;

/**
 * Settings of the active space that the spaces list does not carry (`GET/PATCH /space/settings`,
 * space-scoped). The time zone is the one schedules read in.
 */
// Orchestration limits. Field schemas carry no defaults (a default inside `.partial()` would
// make a PATCH reset omitted fields); the defaults sit on `spaceSettingsSchema`.
const orchestrationFields = {
  /** Past this many changed lines (additions plus deletions), a child's merge goes to review. */
  mergeMaxLines: z.number().int().min(0).max(100_000),
  /** Past this many changed files, a child's merge goes to review. */
  mergeMaxFiles: z.number().int().min(0).max(1000),
  /** Past this many conflicted files, a merge is refused instead of written with markers. */
  mergeMaxConflictFiles: z.number().int().min(0).max(100),
  /** Live children per lead chat. 0 turns spawning off. */
  maxChildren: z.number().int().min(0).max(20),
};

/**
 * The orchestration limits a space starts with, written once: the schema below defaults to them,
 * and Settings counts how many of them the owner changed.
 */
export const ORCHESTRATION_DEFAULTS = {
  maxChildren: 5,
  mergeMaxLines: 1000,
  mergeMaxFiles: 25,
  mergeMaxConflictFiles: 5,
} as const satisfies Record<keyof typeof orchestrationFields, number>;

export const spaceSettingsSchema = z.object({
  /** IANA name, e.g. `America/Sao_Paulo`. */
  timezone: z.string().min(1).max(64),
  mergeMaxLines: orchestrationFields.mergeMaxLines.default(ORCHESTRATION_DEFAULTS.mergeMaxLines),
  mergeMaxFiles: orchestrationFields.mergeMaxFiles.default(ORCHESTRATION_DEFAULTS.mergeMaxFiles),
  mergeMaxConflictFiles: orchestrationFields.mergeMaxConflictFiles.default(
    ORCHESTRATION_DEFAULTS.mergeMaxConflictFiles,
  ),
  maxChildren: orchestrationFields.maxChildren.default(ORCHESTRATION_DEFAULTS.maxChildren),
  /**
   * On: a computer run cannot push to a production branch or merge a pull request through Polvo.
   * Off: it can, when its GitHub key and GitHub allow it. The key stays on the host either way.
   */
  protectProduction: z.boolean().default(true),
  /**
   * The space's main agent: the one routines and channels ask and team lines start from. Read
   * only here; `POST /api/agents/:id/main` sets it. Null when no live agent qualifies.
   */
  mainAgentId: z.uuid().nullable(),
});
type OrchestrationSettings = keyof typeof orchestrationFields;
/** The orchestration numbers are optional in the type only; the schema fills them in. */
export type SpaceSettingsDto = Omit<z.infer<typeof spaceSettingsSchema>, OrchestrationSettings> &
  Partial<Pick<z.infer<typeof spaceSettingsSchema>, OrchestrationSettings>>;
/** What the API serves: every field present. */
export type SpaceSettingsDtoOutput = z.infer<typeof spaceSettingsSchema>;

export const spaceSettingsPatch = z
  .object({
    timezone: z.string().min(1).max(64),
    ...orchestrationFields,
    protectProduction: z.boolean(),
  })
  .partial();
export type SpaceSettingsPatch = z.input<typeof spaceSettingsPatch>;
