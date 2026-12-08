// "Work without asking" on a new agent (design 9.3, #372): the one rule every path that creates an
// agent for a person follows, and the audit row of a setting it turns on. The agents route, the
// marketplace's add and keep-a-copy, and setup use it.
import type { AgentOps } from "@polvo/db";
import { harnessAutonomyRefusal } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import type { FastifyRequest } from "fastify";

import type { ApiDeps } from "./deps.js";
import { isSpaceOwner, userOf } from "./http/context.js";

/** Who creates the agent: the person, and whether they own the space. */
export interface AgentCreator {
  userId: string;
  owner: boolean;
}

/** The signed-in person behind a request, as the creator of the agents it adds. */
export async function creatorOf(req: FastifyRequest): Promise<AgentCreator> {
  return { userId: userOf(req).id, owner: await isSpaceOwner(req) };
}

/**
 * Why "Work without asking" cannot be on with this program, or null when it can (design 9.3).
 * "Polvo picks" (no harness) is allowed: the run's gate decides after the harness is picked, so a
 * run on Claude Code works without asking and a run on a harness without the capability asks as
 * usual and says so in the chat.
 */
export function autonomyRefusal(deps: Pick<ApiDeps, "kernel">, space: SpaceRef, harnessId: string | null): string | null {
  if (!harnessId) return null;
  const h = deps.kernel.registry(space.id).harnesses().find((x) => x.value.id === harnessId)?.value;
  if (!h) return `The harness "${harnessId}" is switched off in this space. Switch it on in Plugins first.`;
  return harnessAutonomyRefusal(h);
}

/**
 * The setting of a new agent that nobody set: on (owner's decision, 2026-11-23, widened to every
 * creation path in #372) unless the harness refuses it or the space's owner is not the one creating
 * it. A member's new agent asks until the owner turns it on.
 */
export function autonomyByDefault(deps: Pick<ApiDeps, "kernel">, space: SpaceRef, harness: string | null, by: { owner: boolean }): boolean {
  return by.owner && autonomyRefusal(deps, space, harness) === null;
}

/**
 * Every change of the setting is in the space's audit log, with who and on which harness. Written
 * in the transaction that changes it: the change and its row are stored together or not at all.
 */
export async function auditAutonomy(
  tx: AgentOps,
  deps: Pick<ApiDeps, "redactor">,
  userId: string,
  agentId: string,
  on: boolean,
  harness: string | null,
): Promise<void> {
  await tx.writeAudit({
    actor: { kind: "owner", ref: userId },
    action: "agent.autonomy",
    target: agentId,
    detail: deps.redactor.redactJson({ on, harness }),
  });
}
