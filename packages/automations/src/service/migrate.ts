// Steps that call a tool the app no longer has (#643). Until v0.5.4 the Work loop and the Morning
// brief read `work_status`, a tool made for them alone; the core read steps replace it. When a
// space opens, each automation that still calls a retired tool is moved on:
//
// - a copy of a bundled routine the owner never changed takes the plugin's current version, as
//   Update would, recorded as saved by whoever saved it last: the new text ships with this release,
//   as the old one did, so an owner's routine keeps running as theirs. Its skills come along
//   (`refreshSkills`): the old Work loop skill tells the agent to call the retired tool, and
//   without it to stop. A skill the owner edited is kept as it is, and the routine is switched
//   off with a reason that names it, rather than run under the old instructions;
// - anything else (a copy the owner edited, one made by hand) is switched off with a reason that
//   says what to do, so it never fails every hour. The owner's edits stay as they are.
//
// Nothing is done twice: an updated copy calls the tool no more, and one switched off stays off.
import { listAutomations, setAutomationEnabled, type Automation } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import { bundledAutomations, sourceStatus } from "../bundles.js";
import { readGraph } from "../graph/validate.js";
import { emitChanged, rearm, type AutomationsCtx } from "./ctx.js";
import { bundlesOf, replaceWithSource } from "./installs.js";

/** Tools a step may still name from an older install, though no plugin offers them any more. */
export const RETIRED_TOOLS: readonly string[] = ["work_status"];

/** Why a copy that calls a retired tool was switched off. */
export const RETIRED_TOOL_REASON =
  "Switched off: its Work status step calls a tool this version no longer has. Update it from the Market, or replace that step with the Agents working now, Agent runs today and Waiting on you steps and a branch.";

/** Why an updated copy was switched off: a skill it runs under is the owner's edit of an old one. */
export function editedSkillReason(names: readonly string[]): string {
  const which = names.map((n) => `"${n}"`).join(", ");
  const one = names.length === 1;
  return `Switched off: it was updated, but its ${one ? "skill" : "skills"} ${which} ${one ? "is your edited copy" : "are your edited copies"} of an older version that calls a tool this version no longer has. Update ${one ? "that skill" : "them"} from the Market, or remove that step from ${one ? "it" : "them"}, then switch the routine on.`;
}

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

/**
 * Brings the skills of the bundled automation up to their source (`refreshSkills`). Answers the
 * names of the copies the owner edited, which stay as they are. No hook: nothing to do.
 */
async function refreshSkillsOf(
  c: AutomationsCtx,
  space: SpaceRef,
  pluginId: string,
  key: string,
): Promise<string[]> {
  const refresh = c.deps.refreshSkills;
  if (!refresh) return [];
  const entry = bundledAutomations(bundlesOf(c, space)).find(
    (b) => b.pluginId === pluginId && b.entry.key === key,
  )?.entry;
  const skills = entry?.skills ?? [];
  if (skills.length === 0) return [];
  const { updated, edited } = await refresh(space, { pluginId, skills });
  if (updated.length > 0)
    c.log.info(
      { spaceId: space.id, pluginId, key, skills: updated },
      "automations: updated a routine's skills off a retired tool",
    );
  return edited;
}

async function migrateOne(
  c: AutomationsCtx,
  space: SpaceRef,
  row: Automation,
  status: ReturnType<typeof sourceStatus>,
): Promise<void> {
  let reason = RETIRED_TOOL_REASON;
  if (status && !status.edited && status.updateAvailable) {
    // The skills first: a routine updated under an old skill would follow the old steps.
    const edited = await refreshSkillsOf(c, space, status.plugin, status.key);
    const by = row.updatedBy ? { userId: row.updatedBy } : undefined;
    const { saved } = await replaceWithSource(c, space, row, undefined, by);
    if (!callsRetiredTool(saved.graph) && edited.length === 0) {
      c.log.info(
        { spaceId: space.id, automationId: row.id, version: saved.sourceVersion },
        "automations: updated a copy off a retired tool",
      );
      return;
    }
    if (edited.length > 0) reason = editedSkillReason(edited);
  }
  if (!row.enabled) return;
  const off = await setAutomationEnabled(space, row.id, false, reason);
  if (!off) return;
  await rearm(c, space, row.id);
  emitChanged(c, space, row.id);
  c.log.info(
    { spaceId: space.id, automationId: row.id },
    "automations: switched off a copy that calls a retired tool",
  );
}
