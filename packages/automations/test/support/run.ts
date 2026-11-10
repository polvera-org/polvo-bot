// Reading a run the way a test wants to assert on it.
import type { SpaceRef } from "@polvo/kernel";

import type { Automations, RunDetail } from "../../src/index.js";

export async function detailOf(a: Automations, space: SpaceRef, runId: string): Promise<RunDetail> {
  const detail = await a.getRun(space, runId);
  if (!detail) throw new Error(`no run ${runId}`);
  return detail;
}

/** `{ nodeId: status }` of a run. */
export const statuses = (d: RunDetail): Record<string, string> =>
  Object.fromEntries(d.nodes.map((n) => [n.nodeId, n.status]));

export const nodeOf = (d: RunDetail, nodeId: string) => {
  const row = d.nodes.find((n) => n.nodeId === nodeId);
  if (!row) throw new Error(`no node ${nodeId} in the run`);
  return row;
};

/** Starts a run by hand and waits until nothing moves any more. */
export async function runNow(
  a: Automations,
  space: SpaceRef,
  automationId: string,
  note?: string,
): Promise<RunDetail> {
  const run = await a.runNow(space, automationId, { userId: "owner", ...(note ? { note } : {}) });
  await a.idle();
  return detailOf(a, space, run.id);
}
