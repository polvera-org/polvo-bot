// DTO gaps: what the API needs or sends that `packages/shared` does not have yet. Each is a zod
// schema with a one-line note. They move to shared at `contract-freeze`; until then the API
// validates with these, and every one is a strict superset of shared's shape, so the web app's
// existing calls keep working.
import {
  credentialSchema,
  isoDate,
  pluginActionResultSchema,
} from "@polvo/shared";
import { z } from "zod";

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
