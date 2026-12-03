import { contentHash, type BundledAgent, type BundledAutomation, type BundledSkill } from "@polvo/kernel";

import { loadContent } from "./load.js";
import type { AddedItem, Catalog, EntryKind, InstallSet, Listing } from "./types.js";

type Entry = BundledAgent | BundledSkill | BundledAutomation;

/**
 * The part of an entry the owner can edit in the space. This is what `source_hash` and every
 * `content_hash` are computed over, so "edited" is `content_hash <> source_hash`. Identity and
 * listing data (key, version, summary, tags, pitch) are not part of it.
 */
export function contentOf(kind: EntryKind, entry: Entry): Record<string, unknown> {
  if (kind === "agent") {
    const a = entry as BundledAgent;
    return { name: a.name, description: a.description, instructions: a.instructions, avatarSeed: a.avatarSeed, tools: a.tools, skills: a.skills, directChat: a.directChat };
  }
  if (kind === "skill") {
    const s = entry as BundledSkill;
    return { name: s.name, description: s.description, body: s.body, files: s.files ?? [] };
  }
  const x = entry as BundledAutomation;
  return { name: x.name, graph: x.graph };
}

/** sha-256 of {@link contentOf}: the `source_hash` to store at install. */
export const sourceHash = (kind: EntryKind, entry: Entry): string => contentHash(contentOf(kind, entry));

export function createCatalog(): Catalog {
  const { bundle, raw, team, starters, lead } = loadContent();
  const agents = new Map(bundle.agents.map((a) => [a.key, a]));
  const skills = new Map(bundle.skills.map((s) => [s.key, s]));
  const automations = new Map(bundle.automations.map((a) => [a.key, a]));

  function installSet(key: string): InstallSet {
    const out = { agents: new Set<string>(), skills: new Set<string>(), automations: new Set<string>() };
    const addAgent = (k: string) => {
      const a = agents.get(k);
      if (!a || out.agents.has(k)) return;
      out.agents.add(k);
      a.skills.forEach(addSkill);
    };
    const addSkill = (k: string) => { if (skills.has(k)) out.skills.add(k); };
    const automation = automations.get(key);
    if (automation) {
      out.automations.add(key);
      (automation.agents ?? []).forEach(addAgent);
      (automation.skills ?? []).forEach(addSkill);
    } else if (agents.has(key)) addAgent(key);
    else addSkill(key);
    return { agents: [...out.agents], skills: [...out.skills], automations: [...out.automations] };
  }

  const nameOf = (kind: EntryKind, key: string): string =>
    (kind === "agent" ? agents : kind === "skill" ? skills : automations).get(key)!.name;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

  const listings: Listing[] = [];
  for (const [kind, entries] of [["agent", bundle.agents], ["skill", bundle.skills], ["automation", bundle.automations]] as const) {
    for (const e of entries) {
      const r = raw.get(e.key)!;
      const set = installSet(e.key);
      const others: AddedItem[] = [
        ...set.agents.map((key) => ({ kind: "agent" as const, key, name: nameOf("agent", key) })),
        ...set.skills.map((key) => ({ kind: "skill" as const, key, name: nameOf("skill", key) })),
        ...set.automations.map((key) => ({ kind: "automation" as const, key, name: nameOf("automation", key) })),
      ];
      const adds = [...others.filter((i) => i.key === e.key), ...others.filter((i) => i.key !== e.key)];
      const extraSkills = adds.filter((i) => i.kind === "skill" && i.key !== e.key);
      const extraAgents = adds.filter((i) => i.kind === "agent" && i.key !== e.key);
      const parts: string[] = [];
      if (kind === "agent") parts.push(`the agent ${e.name}`);
      if (kind === "skill") parts.push(`the skill ${e.name}`);
      if (kind === "automation") parts.push(`the automation ${e.name} (switched off)`);
      if (extraAgents.length) parts.push(`${plural(extraAgents.length, "agent")} (${extraAgents.map((i) => i.name).join(", ")})`);
      if (extraSkills.length) parts.push(`${plural(extraSkills.length, "skill")} (${extraSkills.map((i) => i.name).join(", ")})`);
      listings.push({
        key: e.key, kind, version: e.version, title: e.name, pitch: r.pitch, adds,
        addsText: `Adds ${parts.join(" and ")}.`,
        needsPlugins: r.needsPlugins, tags: r.tags,
        ...(r.traits ? { traits: r.traits } : {}),
        ...(r.suggested ? { suggested: r.suggested } : {}),
        ...(r.canLead ? { canLead: true } : {}),
        ...(r.whenOn ? { whenOn: r.whenOn } : {}),
      });
    }
  }

  return {
    bundle,
    listings,
    listing: (key) => listings.find((l) => l.key === key),
    installSet,
    team,
    teamFor(installed) {
      const have = new Set(installed);
      return team.filter((e) => have.has(e.from) && have.has(e.to));
    },
    starters,
    lead,
  };
}
