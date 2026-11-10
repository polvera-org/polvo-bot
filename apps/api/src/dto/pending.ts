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
  threadResetInput,
  threadSettingsInput,
} from "@polvo/shared";
import { z } from "zod";

const workDecision = z.enum(["commit", "discard", "carry"]);

/** `POST /threads/:id/reset` also takes the owner's answer to "unsaved work" (the engine's `WorkDecision`). */
export const threadResetInputExt = threadResetInput.extend({
  decision: workDecision.optional(),
  commitMessage: z.string().trim().min(1).max(2000).optional(),
});

/** `PATCH /threads/:id` takes the same answer: a program or workspace change starts a new segment. */
export const threadSettingsInputExt = threadSettingsInput.extend({
  decision: workDecision.optional(),
  commitMessage: z.string().trim().min(1).max(2000).optional(),
});

/** 409 `conflict` details for `/new`, `/clear` and settings changes: what the unsaved work is. */
export const unsavedWorkDetails = z.object({
  reason: z.literal("unsaved_work"),
  files: z.number().int(),
  additions: z.number().int(),
  deletions: z.number().int(),
  appCommits: z.number().int(),
  options: z.array(workDecision),
});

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

/** `GET /health` (architecture 12.2 `HealthDto`). */
export const healthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  version: z.string(),
  database: z.enum(["ok", "unavailable"]),
});

/** `POST /approvals/:id/decision` may also say "always allow" (the engine's `RememberChoice`). */
export const approvalDecisionInputExt = z.object({
  decision: z.enum(["approve", "deny"]),
  remember: z.object({ scope: z.enum(["agent", "workspace"]) }).optional(),
});

/** `POST /sessions/:id/discard`: discarding app commits needs `confirm` (the engine answers `needsConfirm`). */
export const discardInput = z.object({ confirm: z.boolean().optional() }).optional();

/** Agent `traits` have no column yet: accepted and answered back as `[]`. */
export const agentTraitsPending = z.array(z.string()).max(20);

/**
 * Attachments: the stored record is `{ path, mime }`, so a message's attachment answers its file
 * name as `name`, `sizeBytes: 0` and no dimensions. Shared should carry what the upload answered.
 */
export const storedAttachmentPending = z.object({ path: z.string(), mime: z.string() });

/** Thread `clearedAt`: the thread keeps the cleared sequence number, not a time; the API answers the thread's `updatedAt`. */
export const threadClearedPending = z.object({ clearedBefore: z.number().int().nullable() });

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

/** Thread `lastMessage.from` is inferred from the message role ("you" for user, the agent's name otherwise). */
export const lastMessageFromNote = z.object({ from: z.string() });

/** Typed slash commands (`parseCommand`) have no engine entry point yet; `/new` maps to `POST /threads/:id/reset`. */
export const typedCommandNote = z.object({ command: z.string() });
