import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * The delegation hierarchy: a directed edge says `fromAgentId` may delegate work to `toAgentId`.
 * Delegation goes through the host (an MCP tool), which enforces these edges and limits the
 * child to the grants it shares with its parent.
 */

export const delegationEdgeSchema = z.object({
  id: z.uuid(),
  fromAgentId: z.uuid(),
  toAgentId: z.uuid(),
  createdAt: isoDate,
});
export type DelegationEdgeDto = z.infer<typeof delegationEdgeSchema>;

export const delegationEdgeInput = z
  .object({ fromAgentId: z.uuid(), toAgentId: z.uuid() })
  .refine((v) => v.fromAgentId !== v.toAgentId, { message: "An agent cannot delegate to itself" });
export type DelegationEdgeInput = z.infer<typeof delegationEdgeInput>;
