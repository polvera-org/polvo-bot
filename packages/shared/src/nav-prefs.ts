import { z } from "zod";

/**
 * Sidebar preferences per user and space (`docs/plans/ui-qol-pass-nav.contract.md`): section
 * order, agent order and each agent's dropdown. Open chat tabs stay in the browser.
 */

/** Sections the owner may reorder. Settings is not one: it is pinned last and never stored. */
export const NAV_SECTION_IDS = [
  "overview",
  "chats",
  "review",
  "automations",
  "folders",
  "github",
] as const;
export type NavSectionId = (typeof NAV_SECTION_IDS)[number];

/** Upper bound on every list, stored or sent. */
export const NAV_PREFS_MAX = 200;

const unique =
  <T>(key: (v: T) => string) =>
  (list: T[]) =>
    new Set(list.map(key)).size === list.length;

export const navSectionIdSchema = z.enum(NAV_SECTION_IDS);

export const navAgentOpenSchema = z.object({ agentId: z.uuid(), open: z.boolean() }).strict();

export const navPrefsSchema = z.object({
  sectionOrder: z.array(navSectionIdSchema).max(NAV_PREFS_MAX),
  agentOrder: z.array(z.uuid()).max(NAV_PREFS_MAX),
  agentOpen: z.array(navAgentOpenSchema).max(NAV_PREFS_MAX),
  /** ISO time of the last save; null when the user never saved in this space. */
  updatedAt: z.string().nullable(),
});
export type NavPrefsDto = z.infer<typeof navPrefsSchema>;

/** PUT body. Each list is optional; a list that is present replaces the stored one whole. */
export const navPrefsPutSchema = z
  .object({
    sectionOrder: z
      .array(navSectionIdSchema)
      .max(NAV_PREFS_MAX)
      .refine(unique<string>((s) => s), "duplicate section id")
      .optional(),
    agentOrder: z
      .array(z.uuid())
      .max(NAV_PREFS_MAX)
      .refine(unique<string>((s) => s), "duplicate agent id")
      .optional(),
    agentOpen: z
      .array(navAgentOpenSchema)
      .max(NAV_PREFS_MAX)
      .refine(unique<{ agentId: string }>((e) => e.agentId), "duplicate agent id")
      .optional(),
  })
  .strict();
export type NavPrefsPut = z.infer<typeof navPrefsPutSchema>;

export const EMPTY_NAV_PREFS: NavPrefsDto = {
  sectionOrder: [],
  agentOrder: [],
  agentOpen: [],
  updatedAt: null,
};
