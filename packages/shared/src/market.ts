import { z } from "zod";

import { automationEdgeSchema, automationNodeSchema } from "./automations.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * The v1 marketplace is the list of bundled manifests: agents, skills and automations shipped
 * with the app or with a plugin. No online registry, no third-party code. Adding copies the
 * entry into the space as an ordinary record (`isBundled: true`); it is then the owner's.
 *
 * Mirrors `@polvo/bundles`: an entry here is one `Listing` (`key` is `id`, `title` is `name`,
 * `pitch`, `adds`, `addsText`, `needsPlugins`, `tags`, `traits`, `suggested`, `whenOn`) plus what
 * the space knows about it (`installed`, `edited`, `updateAvailable`). Ids are the bundle keys
 * (`core/juno`); clients percent-encode them in paths.
 */

export const MARKET_KINDS = ["agent", "skill", "automation"] as const;
export const marketKind = z.enum(MARKET_KINDS);
export type MarketKind = z.infer<typeof marketKind>;

/** One thing adding an entry puts in the space, the entry itself first. */
export const marketAddItem = z.object({
  kind: marketKind,
  /** Catalog id of the item. */
  entryId: z.string(),
  name: z.string(),
  /** Already in this space (so adding does not make a second one). */
  inSpace: z.boolean(),
  /** Agents only: the seed it is drawn from, the same as once added (the space's copy's, if any). */
  avatarSeed: z.string().nullable().default(null),
});
export type MarketAddItem = z.infer<typeof marketAddItem>;

/** A plugin the entry needs. */
export const marketNeed = z.object({
  pluginId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  /** Switching the plugin on adds this entry by itself (the plugin ships it). */
  bringsIt: z.boolean(),
});
export type MarketNeed = z.infer<typeof marketNeed>;

/** How an agent behaves: the four groups of the bundle, one choice each. */
export const marketTraits = z.object({
  role: z.string(),
  tone: z.string(),
  autonomy: z.string(),
  detail: z.string(),
  expertise: z.array(z.string()),
});
export type MarketTraits = z.infer<typeof marketTraits>;

export const marketEntrySchema = z.object({
  id: z.string(),
  kind: marketKind,
  name: z.string(),
  /** One line for cards. */
  summary: z.string(),
  /** One line: why you would want it. */
  pitch: z.string(),
  description: z.string(),
  /** Bundle version: a whole number as text (`"2"`) or dotted (`"1.1.0"`). */
  version: z.string(),
  /** Plugin that ships it; null = bundled with the app. */
  pluginId: z.string().nullable(),
  /** Plugin ids that must be switched on for it to work. */
  needsPlugins: z.array(z.string()).default([]),
  tags: z.array(z.string()),
  /**
   * Agents only: the seed it is drawn from. The space's copy's once added (its own, else its slug),
   * else the bundled one an add saves: the face every other screen shows for that agent.
   */
  avatarSeed: z.string().nullable().default(null),
  /** Exactly what adding it puts in the space, the entry itself first. */
  adds: z.array(marketAddItem).default([]),
  /** The same as one plain sentence. */
  addsText: z.string().default(""),
  /** The plugins it needs and whether each is on in this space. */
  needs: z.array(marketNeed).default([]),
  /** Agents only. */
  traits: marketTraits.nullable().default(null),
  /** Agents only: suggested limits, in micro-USD. */
  suggested: z
    .object({ runCapMicrousd: z.number(), weeklyCapMicrousd: z.number() })
    .nullable()
    .default(null),
  /** Automations only: what starts it ("Weekdays at 8", "Run by hand"). */
  trigger: z
    .object({ kind: z.enum(["schedule", "manual", "event"]), label: z.string() })
    .nullable()
    .default(null),
  /** Automations only: what happens when it is on, in plain words. */
  whenOn: z.string().nullable().default(null),
  /** Added to the active space, and the record it became. */
  installed: z.boolean(),
  installedId: z.string().nullable(),
  /** Version the space has (null when not added). */
  installedVersion: z.string().nullable().default(null),
  /** The owner changed their copy since it was added. */
  edited: z.boolean().default(false),
  /** The catalog has a newer version than the space's copy. */
  updateAvailable: z.boolean().default(false),
  /** One line on what the newer version changes. Null when there is none. */
  whatChanged: z.string().nullable().default(null),
});
export type MarketEntryDto = z.infer<typeof marketEntrySchema>;

/** Where a listing's full content lives, by kind. */
export const marketContent = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("agent"),
    instructions: z.string(),
    /** Skills it brings, as catalog ids. */
    skills: z.array(z.object({ entryId: z.string(), name: z.string() })),
    /** A first message it suggests; null when the catalog has none. */
    firstMessage: z.string().nullable(),
  }),
  z.object({ kind: z.literal("skill"), description: z.string(), body: z.string() }),
  z.object({
    kind: z.literal("automation"),
    nodes: z.array(automationNodeSchema),
    edges: z.array(automationEdgeSchema),
    /** The agent it brings, by catalog id. */
    agents: z.array(z.object({ entryId: z.string(), name: z.string(), avatarSeed: z.string() })),
  }),
]);
export type MarketContent = z.infer<typeof marketContent>;

/** What removing an added entry does, worked out from the space. */
export const marketRemoval = z.object({
  /** Plain phrases for what goes ("Iza and your conversation with it"). */
  goes: z.array(z.string()),
  /** Plain phrases for what stays ("The skill Keep memory tidy, which Vero still uses"). */
  stays: z.array(z.string()),
});
export type MarketRemoval = z.infer<typeof marketRemoval>;

/** `GET /market/:id`: the listing in full. */
export const marketEntryDetail = marketEntrySchema.extend({
  content: marketContent,
  /** The space's own copy, for comparing with the catalog's. Null when not added. */
  yours: marketContent.nullable().default(null),
  removal: marketRemoval.nullable().default(null),
});
export type MarketEntryDetail = z.infer<typeof marketEntryDetail>;

/** One item a call created, left alone, or changed. */
export const marketChange = z.object({
  kind: marketKind,
  entryId: z.string(),
  /** Record id in the space. */
  id: z.string(),
  name: z.string(),
  /** It was already in the space, so nothing was created. */
  alreadyHad: z.boolean(),
});
export type MarketChange = z.infer<typeof marketChange>;

/** `POST /market/:id/install` (no body needed). */
export const marketInstallInput = z.object({}).default({});
export type MarketInstallInput = z.input<typeof marketInstallInput>;

export const marketInstallResult = z.object({
  entry: marketEntrySchema,
  kind: marketKind,
  /** Id of the agent, skill or automation created in the space for the entry itself. */
  id: z.string(),
  /** Everything it put in the space, the entry itself first. */
  added: z.array(marketChange).default([]),
});
export type MarketInstallResult = z.infer<typeof marketInstallResult>;

/** `POST /market/:id/update`. `keepCopy`: keep the owner's version as a copy before replacing it. */
export const marketUpdateInput = z.object({ keepCopy: z.boolean().default(false) });
export type MarketUpdateInput = z.input<typeof marketUpdateInput>;
export const marketUpdateResult = z.object({
  entry: marketEntrySchema,
  /** Record id of the copy that was kept, if any. */
  copyId: z.string().nullable(),
});
export type MarketUpdateResult = z.infer<typeof marketUpdateResult>;

/** `DELETE /market/:id`: take an added entry out of the space. Answers what went. */
export const marketRemoveResult = z.object({ entry: marketEntrySchema, removal: marketRemoval });
export type MarketRemoveResult = z.infer<typeof marketRemoveResult>;

/** A first-run pick: an agent with a one-line blurb and a suggested first message. */
export const marketStarter = z.object({
  entryId: z.string(),
  blurb: z.string(),
  firstMessage: z.string(),
});
export type MarketStarter = z.infer<typeof marketStarter>;

/** One suggested line "may hand work to". */
export const marketTeamLine = z.object({
  from: z.string(),
  to: z.string(),
  why: z.string(),
});
export type MarketTeamLine = z.infer<typeof marketTeamLine>;

/**
 * `GET /market/extras`: the starter picks and the suggested team shape. The team lines are all
 * of them; the client keeps those whose two agents it is adding or has.
 */
export const marketExtras = z.object({
  starters: z.array(marketStarter),
  team: z.array(marketTeamLine),
});
export type MarketExtras = z.infer<typeof marketExtras>;

/** `POST /market/team`: let the added bundled agents hand work to each other, as suggested. */
export const marketTeamInput = z.object({ entryIds: z.array(z.string()).max(50).default([]) });
export type MarketTeamInput = z.input<typeof marketTeamInput>;
export const marketTeamResult = z.object({ added: z.number().int() });
export type MarketTeamResult = z.infer<typeof marketTeamResult>;

/** `POST /market/:id/undo`: take back what an add just put in the space (only those records). */
export const marketUndoInput = z.object({ ids: z.array(z.string()).max(50) });
export type MarketUndoInput = z.input<typeof marketUndoInput>;
