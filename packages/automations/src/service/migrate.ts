// Steps that call a tool the app no longer has (#643). Until v0.5.4 the Work loop and the Morning
// brief read `work_status`, a tool made for them alone; the core read steps replace it. When a
// space opens, each automation that still calls a retired tool is moved on:
//
// - a copy of a bundled routine the owner never changed takes the plugin's current version, as
//   Update would, recorded as saved by whoever saved it last: the new text ships with this release,
//   as the old one did, so an owner's routine keeps running as theirs;
// - anything else (a copy the owner edited, one made by hand) is switched off with a reason that
//   says what to do, so it never fails every hour. The owner's edits stay as they are.
//
// Nothing is done twice: an updated copy calls the tool no more, and one switched off stays off.
import { listAutomations, setAutomationEnabled, type Automation } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import { sourceStatus } from "../bundles.js";
import { readGraph } from "../graph/validate.js";
import { emitChanged, rearm, type AutomationsCtx } from "./ctx.js";
import { bundlesOf, replaceWithSource } from "./installs.js";

/** Tools a step may still name from an older install, though no plugin offers them any more. */
export const RETIRED_TOOLS: readonly string[] = ["work_status"];

/** Why a copy that calls a retired tool was switched off. */
export const RETIRED_TOOL_REASON =
  "Switched off: its Work status step calls a tool this version no longer has. Update it from the Market, or replace that step with the Agents working now, Agent runs today and Waiting on you steps and a branch.";

/** Whether a step of the graph calls a retired tool. A graph that cannot be read calls none. */
export function callsRetiredTool(graph: unknown): boolean {
  let nodes;
  try {
    nodes = readGraph(graph).nodes;
  } catch {
    // ignore: an unreadable graph is shown as broken elsewhere; it calls no tool here
    return false;
  }
  return nodes.some(
    (n) =>
      n.type === "core.call_tool" &&
      typeof n.config.tool === "string" &&
      RETIRED_TOOLS.includes(n.config.tool),
  );
}

/** Moves every automation of the space off retired tools. Never throws for one automation. */
export async function migrateRetiredTools(c: AutomationsCtx, space: SpaceRef): Promise<void> {
  const rows = (await listAutomations(space)).filter((a) => callsRetiredTool(a.graph));
  if (rows.length === 0) return;
  const bundles = bundlesOf(c, space);
  for (const row of rows) {
    try {
      await migrateOne(c, space, row, sourceStatus(row, bundles));
    } catch (err) {
      c.log.warn(
        { err, spaceId: space.id, automationId: row.id },
        "automations: could not move a step off a retired tool",
      );
    }
  }
}

async function migrateOne(
  c: AutomationsCtx,
  space: SpaceRef,
  row: Automation,
  status: ReturnType<typeof sourceStatus>,
): Promise<void> {
  if (status && !status.edited && status.updateAvailable) {
    const by = row.updatedBy ? { userId: row.updatedBy } : undefined;
    const { saved } = await replaceWithSource(c, space, row, undefined, by);
    if (!callsRetiredTool(saved.graph)) {
      c.log.info(
        { spaceId: space.id, automationId: row.id, version: saved.sourceVersion },
        "automations: updated a copy off a retired tool",
      );
      return;
    }
  }
  if (!row.enabled) return;
  const off = await setAutomationEnabled(space, row.id, false, RETIRED_TOOL_REASON);
  if (!off) return;
  await rearm(c, space, row.id);
  emitChanged(c, space, row.id);
  c.log.info(
    { spaceId: space.id, automationId: row.id },
    "automations: switched off a copy that calls a retired tool",
  );
}
