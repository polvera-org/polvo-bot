import { z } from "zod";

/**
 * PROVISIONAL (frozen at `contract-freeze`). Space-level settings that are not their own domain:
 * the spending limit and the "about this install" facts. Workspaces and credentials have their
 * own files.
 */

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
  /** `none` = agents run as the current user of this machine (development); `user` = per-space OS users. */
  isolation: z.enum(["none", "user"]),
  /** Where the server runs, in plain words ("This Mac"). */
  host: z.string(),
  /** True while the app talks to the in-browser demo instead of a server. */
  demo: z.boolean(),
});
export type AboutDto = z.infer<typeof aboutSchema>;
