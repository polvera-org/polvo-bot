// Installing one record from a source into the space, and removing one.
import { sourceHash } from "@polvo/bundles";
import type { BundledAgent, BundledSkill } from "@polvo/bundles";
import { inAgentsTx, isUniqueViolation } from "@polvo/db";
import type { Agent, AgentOps, Skill } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { checkDelegationLine } from "@polvo/shared";

import { auditAutonomy, autonomyByDefault } from "../agent-autonomy.js";
import type { AgentCreator } from "../agent-autonomy.js";
import type { ApiDeps } from "../deps.js";
import { conflict, notFound } from "../http/errors.js";
import type { MarketCtx } from "./entries.js";
import { agentSlugOf, freeAgentName, liveEdges, skillNameOf } from "./hashes.js";
import { MARKET_PLUGIN } from "./sources.js";
import type { Source } from "./sources.js";

export async function installSkill(tx: AgentOps, src: Source, key: string): Promise<{ skill: Skill; created: boolean }> {
  const existing = await tx.findSkillBySource(src.plugin, key);
  if (existing) return { skill: existing, created: false };
  const e = src.skills.get(key);
  if (!e) throw notFound(`The skill "${key}"`);
  const hash = sourceHash("skill", e);
  const base = skillNameOf(key);
  for (let n = 1; n < 20; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    try {
      const skill = await tx.attempt(() =>
        tx.createSkill({
          name,
          description: e.description,
          body: e.body,
          files: e.files ?? [],
          sourcePlugin: src.plugin,
          sourceKey: key,
          sourceVersion: String(e.version),
          sourceHash: hash,
          contentHash: hash,
        }),
      );
      return { skill, created: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const raced = await tx.findSkillBySource(src.plugin, key);
      if (raced) return { skill: raced, created: false };
    }
  }
  throw conflict(`No free name for the skill "${base}".`);
}

/** Brings an installed skill to its source entry, as the Market's Update does: text, version, hashes. */
export async function updateSkillFromSource(tx: AgentOps, skillId: string, e: BundledSkill): Promise<void> {
  const hash = sourceHash("skill", e);
  await tx.updateSkill(skillId, {
    description: e.description,
    body: e.body,
    files: e.files ?? [],
    sourceVersion: String(e.version),
    sourceHash: hash,
    contentHash: hash,
  });
}

/** Whether a new agent from a source starts working without asking ("Work without asking"). */
export type NewAgentAutonomy = (src: Source, e: BundledAgent) => boolean;

/**
 * The setting of a core agent a plugin's tool asks for (`BundledAgents.ensure`, `bundleDeps` with
 * `forPlugin`): GitHub's review tool bringing Vero (`core/wren`). Nobody is asked there, so no
 * audit row. Kept as it was before #372: on for a core agent with direct chat, off for a plugin's
 * own; the owner switched GitHub on (decision on #390), and GitHub's runs are untrusted, which
 * never work without asking. Everything else follows `autonomyByDefault` with the acting person: a
 * Market add, copy and setup, and since #390 a routine's install, update or reset and a plugin
 * switched on (with no person behind it, off). GitHub's fixer (Ayan, `core/bram`) comes in through
 * its routine, so it follows the acting person's rule too.
 */
export const unattendedAutonomy: NewAgentAutonomy = (src, e) => src.plugin === MARKET_PLUGIN && e.directChat;

/**
 * How `bundleDeps` installs an agent from `src` that something else needs (#390). `by`, the person
 * whose act it is (a routine's install, update or reset, a plugin switched on), decides "Work
 * without asking" as a Market add does (`autonomyByDefault`; a catalog agent names no harness), and
 * a new agent turned on is audited as theirs in the same transaction. No person: off. "plugin tool"
 * (`BundledAgents.ensure`, GitHub's review tool): `unattendedAutonomy`, no audit row.
 */
export function bundledAgentInstaller(
  deps: Pick<ApiDeps, "kernel" | "redactor">,
  space: SpaceRef,
  src: Source,
  by: AgentCreator | "plugin tool" | undefined,
): (tx: AgentOps, key: string) => ReturnType<typeof installAgent> {
  if (by === "plugin tool") return (tx, key) => installAgent(tx, src, key, unattendedAutonomy);
  const on = by ? autonomyByDefault(deps, space, null, by) : false;
  return async (tx, key) => {
    const r = await installAgent(tx, src, key, () => on);
    if (r.created && on && by) await auditAutonomy(tx, deps, by.userId, r.agent.id, true, null);
    return r;
  };
}

/**
 * Installs the agent `key` from `src`, with its skills. `autonomy` decides the setting of a new
 * row only: an agent already installed is returned as it is.
 */
export async function installAgent(tx: AgentOps, src: Source, key: string, autonomy: NewAgentAutonomy): Promise<{ agent: Agent; created: boolean; skills: { skill: Skill; created: boolean }[] }> {
  const e = src.agents.get(key);
  if (!e) throw notFound(`The agent "${key}"`);
  const skills: { skill: Skill; created: boolean }[] = [];
  for (const k of e.skills) if (src.skills.has(k)) skills.push(await installSkill(tx, src, k));
  const existing = await tx.findAgentBySource(src.plugin, key);
  if (existing) return { agent: existing, created: false, skills };
  const listing = src.listings.find((l) => l.key === key);
  const suggested = listing?.suggested;
  // Never a second live agent of the same name: the bundled one takes the next free name, and
  // the hashes take that name, so the copy reads as unedited (as an update keeps the owner's).
  const name = await freeAgentName(tx, e.name);
  const hash = sourceHash("agent", { ...e, name });
  const base = agentSlugOf(name);
  for (let n = 1; n < 20; n++) {
    const slug = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
    try {
      const agent = await tx.attempt(async () => {
        const created = await tx.createAgent({
          name,
          slug,
          description: e.description,
          instructions: e.instructions,
          allowedTools: e.tools,
          avatarSeed: e.avatarSeed,
          directChat: e.directChat,
          // Only on its first install: an update never writes the setting, so an agent the owner
          // turned off stays off.
          ...(autonomy(src, e) ? { autonomy: true } : {}),
          // The core main agent leads children from its first install (the Work loop needs it).
          // Only here: an update never writes it, so an agent the owner turned off stays off.
          ...(src.plugin === MARKET_PLUGIN && listing?.canLead ? { canLead: true } : {}),
          runCapMicrousd: suggested?.runCapMicrousd ?? null,
          weekCapMicrousd: suggested?.weeklyCapMicrousd ?? null,
          sourcePlugin: src.plugin,
          sourceKey: key,
          sourceVersion: String(e.version),
          sourceHash: hash,
          contentHash: hash,
        });
        await tx.setAgentSkills(created.id, skills.map((s) => s.skill.id));
        return created;
      });
      return { agent, created: true, skills };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const raced = await tx.findAgentBySource(src.plugin, key);
      if (raced) return { agent: raced, created: false, skills };
    }
  }
  throw conflict(`No free name for the agent "${name}".`);
}

export async function removeRecord(c: MarketCtx, space: SpaceRef, kind: "agent" | "skill" | "automation", id: string, by: { userId: string }): Promise<void> {
  if (kind === "automation") {
    await c.deps.automations.remove(space, id, by);
    return;
  }
  const deleted = await inAgentsTx(space, async (tx) => {
    if (kind === "skill") {
      await tx.deleteSkill(id);
      return false;
    }
    const gone = await tx.deleteAgent(id);
    // Archived with it, every chat: they stay readable (and take no new messages).
    await tx.archiveAgentThreads(id);
    return gone !== null;
  });
  // After the row: a plugin that keeps something per agent (the Voice calls plugin) drops it.
  if (deleted) c.deps.kernel.events.emit("agent.deleted", { spaceId: space.id, agentId: id });
}

/**
 * A line from the space's main agent (`getMainAgent`) to each of `agentIds`, under the same rule
 * and lock as `market.team()` and `POST /team/edges`: a line that would make a loop or too long a
 * chain is left out, never forced in. No main agent, no lines.
 */
export async function drawLeadLines(tx: AgentOps, agentIds: string[]): Promise<void> {
  const lead = await tx.getMainAgent();
  if (!lead) return;
  await tx.lockDelegationLines();
  const current = await liveEdges(tx);
  for (const id of agentIds) {
    if (id === lead.id) continue;
    const line = { fromAgentId: lead.id, toAgentId: id };
    if (current.some((x) => x.fromAgentId === lead.id && x.toAgentId === id)) continue;
    if (checkDelegationLine(current, line)) continue;
    await tx.addDelegationEdge(lead.id, id);
    current.push(line);
  }
}
