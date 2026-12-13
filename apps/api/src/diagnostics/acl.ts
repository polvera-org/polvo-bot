import type { Agent } from "@polvo/db";
import type { Origin, SpaceRef } from "@polvo/kernel";

export type DiagnosticResourceKind =
  "server_log" | "runs" | "automations" | "system_state" | "usage" | "scorecard";

export interface DiagnosticActor {
  kind: "agent";
  agentId: string;
  spaceId: string;
  runId: string;
  origin: Origin;
  untrusted: boolean;
}

export interface DiagnosticResource {
  kind: DiagnosticResourceKind;
  spaceId: string;
  targetId?: string;
}

export type DiagnosticAccessResult =
  | { allowed: true }
  | {
      allowed: false;
      reason: "untrusted" | "disabled" | "cross_space" | "forbidden";
      message: string;
    };

export async function checkDiagnosticAccess(
  deps: {
    getAgent(
      space: SpaceRef,
      agentId: string,
    ): Promise<Pick<Agent, "canReadDiagnostics" | "deletedAt"> | null>;
  },
  space: SpaceRef,
  actor: DiagnosticActor,
  resource: DiagnosticResource,
): Promise<DiagnosticAccessResult> {
  if (actor.untrusted)
    return { allowed: false, reason: "untrusted", message: "This run cannot read diagnostics." };
  if (space.id !== actor.spaceId || resource.spaceId !== actor.spaceId)
    return {
      allowed: false,
      reason: "cross_space",
      message: "Diagnostics are limited to this space.",
    };
  const agent = await deps.getAgent(space, actor.agentId);
  if (!agent?.canReadDiagnostics || agent.deletedAt)
    return { allowed: false, reason: "disabled", message: "This agent cannot read diagnostics." };
  return { allowed: true };
}
