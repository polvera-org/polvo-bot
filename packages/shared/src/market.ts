import { z } from "zod";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * The v1 marketplace is the list of bundled manifests: agents, skills and automations shipped
 * with the app or with a plugin. No online registry, no third-party code. Installing copies the
 * entry into the space as an ordinary record (`isBundled: true`).
 */

export const MARKET_KINDS = ["agent", "skill", "automation"] as const;
export const marketKind = z.enum(MARKET_KINDS);
export type MarketKind = z.infer<typeof marketKind>;

export const marketEntrySchema = z.object({
  id: z.string(),
  kind: marketKind,
  name: z.string(),
  summary: z.string(),
  description: z.string(),
  version: z.string(),
  /** Plugin that ships it; null = bundled with the app. */
  pluginId: z.string().nullable(),
  tags: z.array(z.string()),
  /** Installed in the active space, and the record it became. */
  installed: z.boolean(),
  installedId: z.string().nullable(),
});
export type MarketEntryDto = z.infer<typeof marketEntrySchema>;

export const marketInstallResult = z.object({
  entry: marketEntrySchema,
  kind: marketKind,
  /** Id of the agent, skill or automation created in the space. */
  id: z.string(),
});
export type MarketInstallResult = z.infer<typeof marketInstallResult>;
