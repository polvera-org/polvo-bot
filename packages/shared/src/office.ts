// GET /api/office: the team at work right now. Each agent with active runs, how many hold a slot
// and how many wait for one, and who they are working for. Polled by the /office page.
import { z } from "zod";

import { capacitySchema } from "./orchestration.js";

/** Who a run works for: the owner ("you") or the agent that handed the work over. */
export const officeAskerSchema = z.object({
  kind: z.enum(["owner", "agent"]),
  agentId: z.string().nullable(),
  name: z.string(),
});
export type OfficeAsker = z.infer<typeof officeAskerSchema>;

export const officeAgentSchema = z.object({
  agentId: z.string(),
  /** Runs started now. */
  running: z.number().int().nonnegative(),
  /** Runs queued for a slot. */
  waiting: z.number().int().nonnegative(),
  /** Deduped: the owner first, then agents by name. */
  workingFor: z.array(officeAskerSchema),
});
export type OfficeAgentDto = z.infer<typeof officeAgentSchema>;

export const officeSchema = z.object({
  /** Only agents with running or waiting runs. */
  agents: z.array(officeAgentSchema),
  /** The same numbers as /api/instance/capacity. */
  capacity: capacitySchema,
});
export type OfficeDto = z.infer<typeof officeSchema>;
