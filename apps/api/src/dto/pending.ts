// DTO gaps: what the API needs or sends that `packages/shared` does not have yet. Each is a zod
// schema with a one-line note. They move to shared at `contract-freeze`; until then the API
// validates with these, and every one is a strict superset of shared's shape, so the web app's
// existing calls keep working.
import {
  automationEdgeSchema,
  automationInput,
  automationNodeSchema,
  automationPatch,
  credentialSchema,
  isoDate,
  pluginActionResultSchema,
} from "@polvo/shared";
import { z } from "zod";

/** Edges carry the branch port (`sourcePort`, default `out`); without it a branch is lost on save. */
export const automationEdgeExt = automationEdgeSchema.extend({ sourcePort: z.string().min(1).max(64).optional() });

/** Node ids must match the engine's `^[a-z][a-z0-9_]{0,31}$`; shared allows any 1-64 chars. */
export const automationNodeExt = automationNodeSchema;

export const automationInputExt = automationInput.extend({
  edges: z.array(automationEdgeExt).max(200).default([]),
  /** Micro-USD per day. Null: the space's default. */
  dailyCapMicrousd: z.number().int().nonnegative().nullable().optional(),
});
export const automationPatchExt = automationPatch.extend({
  edges: z.array(automationEdgeExt).max(200).optional(),
  dailyCapMicrousd: z.number().int().nonnegative().nullable().optional(),
});

/** Extra fields on `AutomationDto`: the saved graph's problems and when it fires next. */
export const automationFactsExt = z.object({
  issues: z.array(
    z.object({
      code: z.string(),
      severity: z.enum(["error", "warning"]),
      message: z.string(),
      nodeId: z.string().optional(),
      edgeId: z.string().optional(),
      field: z.string().optional(),
    }),
  ),
  runnable: z.boolean(),
  triggerSummary: z.string(),
  nextRunAt: isoDate.nullable(),
  updateAvailable: z.boolean(),
  edited: z.boolean(),
});

/** `POST /automation-runs/:id/cancel` and `/retry` (architecture 12.2) answer an `AutomationRunDto`; no input. */
export const automationRunActionInput = z.object({}).optional();

/** Credentials: `notes` and the store's own types (`token`, `ssh_key`) are not in shared yet; `oauth` is stored as `token`. */
export const credentialSchemaExt = credentialSchema;

/** `PluginActionResult` as the kernel answers it (`ok`, `message`); `fix`, `reply`, `tookMs` stay unset for now. */
export const pluginActionResultExt = pluginActionResultSchema;

/** Agent `traits` have no column yet: accepted and answered back as `[]`. */
export const agentTraitsPending = z.array(z.string()).max(20);

/** `DELETE /team/edges/:id`: edges have a composite key; the API derives a stable uuid from the pair. */
export const delegationEdgeIdPending = z.object({ fromAgentId: z.uuid(), toAgentId: z.uuid() });

// --- Mapping decisions with no schema change (noted so contract-freeze can settle them) ----------

/** Budget: the DB stores weekly caps; `monthlyLimitUsd` is weekly x 52/12, and "no limit" is stored as a 100,000 USD sentinel. */
export const budgetMonthlyNote = z.object({ monthlyLimitUsd: z.number().nonnegative().nullable(), weeklyStoredMicrousd: z.number().int() });

/** `POST /credentials` accepts `pluginId` but ignores it: plugin secrets go through `PATCH /plugins/:id { secrets }`. */
export const credentialCreatePluginIdNote = z.object({ pluginId: z.string().nullable().optional() });

/** Plugin `abilities`, `needs` and `contributes` are empty while a plugin is disabled: the registry only knows enabled plugins. */
export const pluginContributesWhenDisabledNote = z.object({ contributes: z.object({}).loose() });

/** Plugin health `checkedAt` is kept in memory per process; it resets on restart. */
export const pluginHealthCheckedAtNote = z.object({ checkedAt: isoDate.nullable() });
