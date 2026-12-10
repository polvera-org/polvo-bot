// The marketplace's entries as the API shows them: what the space has, each entry's DTO, its content.
import { asksMainAgent } from "@polvo/automations";
import type { Listing } from "@polvo/bundles";
import { getMainAgent, listAgentIdsUsingSkill, listAgentSkills, listAgents, listSkills } from "@polvo/db";
import type { Agent, Skill } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import type { MarketContent, MarketEntryDto, MarketRemoval } from "@polvo/shared";

import type { ApiDeps } from "../deps.js";
import { graphToDto, readGraphLoose } from "../dto/automation.js";
import { agentSeedOf } from "../dto/map.js";
import { agentSlugOf, skillNameOf, versionNewer } from "./hashes.js";
import { MARKET_PLUGIN } from "./sources.js";
import type { Source } from "./sources.js";

/** What the split market modules share: the deps, and the sources of a space. */
export interface MarketCtx {
  deps: Pick<ApiDeps, "catalog" | "automations" | "kernel">;
  /** The core catalog, then each plugin switched on in the space that ships a bundle. */
  sourcesOf(space: SpaceRef): Source[];
  /** The entry by key, from the first source that lists it. 404 otherwise. */
  find(space: SpaceRef, key: string): { src: Source; listing: Listing };
}

export interface Installed {
  /** By source key; every record that came from the catalog or a plugin. */
  agents: Map<string, Agent>;
  skills: Map<string, Skill>;
  automations: Map<string, { id: string; name: string; sourceVersion: string | null; edited: boolean; graph: unknown }>;
  /** The space's main agent (`getMainAgent`), or null when it has none. */
  mainAgent: Agent | null;
}

/**
 * The seed the market draws a catalog agent from: the space's copy once it is added (its own seed,
 * or its slug when it has none), else the bundled one, which is what an add saves. So the market
 * shows the face every other screen shows, before and after the add.
 */
export function agentSeedIn(src: Source, have: Installed, key: string): string {
  const own = have.agents.get(key);
  if (own) return agentSeedOf(own);
  const e = src.agents.get(key);
  return e?.avatarSeed.trim() || agentSlugOf(e?.name ?? key);
}

export async function installed(c: MarketCtx, space: SpaceRef): Promise<Installed> {
  const agentRows = await listAgents(space);
  const skillRows = await listSkills(space);
  const views = await c.deps.automations.list(space);
  const mainAgent = await getMainAgent(space);
  return {
    mainAgent,
    agents: new Map(agentRows.filter((a) => a.sourcePlugin !== null && a.sourceKey).map((a) => [a.sourceKey!, a])),
    skills: new Map(skillRows.filter((s) => s.sourcePlugin !== null && s.sourceKey).map((s) => [s.sourceKey!, s])),
    automations: new Map(
      views
        .filter((v) => v.automation.sourcePlugin !== null && v.automation.sourceKey)
        .map((v) => [
          v.automation.sourceKey!,
          {
            id: v.automation.id,
            name: v.automation.name,
            sourceVersion: v.automation.sourceVersion,
            edited: v.source?.edited ?? v.automation.contentHash !== v.automation.sourceHash,
            graph: v.automation.graph,
          },
        ]),
    ),
  };
}

export const recordOf = (have: Installed, kind: Listing["kind"], key: string) => {
  if (kind === "agent") {
    const a = have.agents.get(key);
    return a ? { id: a.id, version: a.sourceVersion, edited: a.sourceHash !== a.contentHash } : null;
  }
  if (kind === "skill") {
    const s = have.skills.get(key);
    return s ? { id: s.id, version: s.sourceVersion, edited: s.sourceHash !== s.contentHash } : null;
  }
  const x = have.automations.get(key);
  return x ? { id: x.id, version: x.sourceVersion, edited: x.edited } : null;
};

export function pluginFacts(c: MarketCtx, space: SpaceRef): Map<string, { name: string; enabled: boolean }> {
  const names = new Map(c.deps.kernel.manifests().map((m) => [m.id, m.name]));
  const out = new Map<string, { name: string; enabled: boolean }>();
  let status: { pluginId: string; enabled: boolean }[] = [];
  try {
    status = c.deps.kernel.status(space.id);
  } catch {
    // ignore: the space is not open, so no plugin is on in it
    status = [];
  }
  for (const s of status) out.set(s.pluginId, { name: names.get(s.pluginId) ?? s.pluginId, enabled: s.enabled });
  for (const [id, name] of names) if (!out.has(id)) out.set(id, { name, enabled: false });
  return out;
}

export function triggerOf(src: Source, key: string): MarketEntryDto["trigger"] {
  const a = src.automations.get(key);
  if (!a) return null;
  const t = a.graph.nodes.find((n) => n.type === "core.schedule" || n.type === "core.manual" || n.type.endsWith(".trigger") || n.type.includes("trigger"));
  const type = t?.type ?? a.graph.nodes[0]?.type ?? "core.manual";
  const kind = type === "core.schedule" ? "schedule" : type === "core.manual" ? "manual" : "event";
  return { kind, label: t?.label ?? (kind === "manual" ? "Run by hand" : kind === "schedule" ? "On a schedule" : "When something happens") };
}

/**
 * The catalog lead's key when `key` is a core routine that asks the main agent by reference: in a
 * space with no main agent its add installs the lead (`bundleDeps`), so the listing and the add
 * report it and its undo may take it back. Null otherwise.
 */
export function mainAgentKeyOf(c: Pick<MarketCtx, "deps">, src: Source, key: string): string | null {
  const lead = c.deps.catalog.lead;
  if (src.plugin !== MARKET_PLUGIN || !lead) return null;
  const automation = src.automations.get(key);
  return automation && asksMainAgent(automation.graph) ? lead.agent : null;
}

/**
 * What adding a routine that asks the main agent (`leadKey`, from `mainAgentKeyOf`) adds besides
 * itself: in a space with no main agent and no live bundled lead, the lead (made the main agent)
 * and its skills the space lacks. Nothing otherwise: a space with a main agent gets no agent, and
 * a lead the owner already has is never changed by an add.
 */
export function leadAdds(src: Source, have: Installed, leadKey: string | null): { agent: { key: string; name: string }; skills: { key: string; name: string }[] } | null {
  if (!leadKey || have.mainAgent || have.agents.has(leadKey)) return null;
  const e = src.agents.get(leadKey);
  if (!e) return null;
  return {
    agent: { key: leadKey, name: e.name },
    skills: e.skills
      .filter((k) => src.skills.has(k) && !have.skills.has(k))
      .map((k) => ({ key: k, name: src.skills.get(k)!.name })),
  };
}

export function entryDto(
  src: Source,
  l: Listing,
  have: Installed,
  plugins: Map<string, { name: string; enabled: boolean }>,
  leadKey: string | null = null,
): MarketEntryDto {
  const rec = recordOf(have, l.kind, l.key);
  const agent = l.kind === "agent" ? src.agents.get(l.key) : undefined;
  const skill = l.kind === "skill" ? src.skills.get(l.key) : undefined;
  const auto = l.kind === "automation" ? src.automations.get(l.key) : undefined;
  const summary = agent?.summary ?? skill?.summary ?? auto?.summary ?? l.pitch;
  const seedOf = (kind: string, key: string) => (kind === "agent" ? agentSeedIn(src, have, key) : null);
  const adds = l.adds.map((a) => ({ kind: a.kind, entryId: a.key, name: a.name, inSpace: recordOf(have, a.kind, a.key) !== null, avatarSeed: seedOf(a.kind, a.key) }));
  let addsText = l.addsText;
  // An entry already in the space adds nothing more when added again: only a first add brings the lead.
  const withLead = rec === null ? leadAdds(src, have, leadKey) : null;
  if (withLead) {
    adds.push({ kind: "agent", entryId: withLead.agent.key, name: withLead.agent.name, inSpace: false, avatarSeed: seedOf("agent", withLead.agent.key) });
    for (const s of withLead.skills)
      if (!adds.some((a) => a.kind === "skill" && a.entryId === s.key)) adds.push({ kind: "skill", entryId: s.key, name: s.name, inSpace: false, avatarSeed: null });
    addsText = `${addsText} Your space has no main agent, so it also adds ${withLead.agent.name} as your main agent.`;
  }
  return {
    id: l.key,
    kind: l.kind,
    name: l.title,
    summary,
    pitch: l.pitch,
    description: agent?.description ?? skill?.description ?? auto?.summary ?? summary,
    version: String(l.version),
    pluginId: src.pluginId,
    needsPlugins: l.needsPlugins,
    tags: l.tags,
    avatarSeed: agent ? agentSeedIn(src, have, l.key) : null,
    adds,
    addsText,
    needs: l.needsPlugins.map((id) => ({
      pluginId: id,
      name: plugins.get(id)?.name ?? id,
      enabled: plugins.get(id)?.enabled ?? false,
      // Switching the plugin on installs it (AUTO-19): its own routine, installed switched off.
      bringsIt: src.pluginId === id && (auto?.installOnEnable ?? false),
    })),
    traits: l.traits ? { ...l.traits, expertise: [...l.traits.expertise] } : null,
    suggested: l.suggested ? { runCapMicrousd: l.suggested.runCapMicrousd, weeklyCapMicrousd: l.suggested.weeklyCapMicrousd } : null,
    trigger: l.kind === "automation" ? triggerOf(src, l.key) : null,
    whenOn: l.whenOn ?? null,
    installed: rec !== null,
    installedId: rec?.id ?? null,
    installedVersion: rec?.version ?? null,
    edited: rec?.edited ?? false,
    updateAvailable: rec !== null && versionNewer(l.version, rec.version),
    whatChanged: null,
  };
}

export async function entryNow(c: MarketCtx, space: SpaceRef, key: string): Promise<MarketEntryDto> {
  const { src, listing } = c.find(space, key);
  return entryDto(src, listing, await installed(c, space), pluginFacts(c, space), mainAgentKeyOf(c, src, key));
}

export const kindOf = (c: MarketCtx, space: SpaceRef) => {
  let types: Map<string, "trigger" | "action">;
  try {
    types = new Map(c.deps.automations.catalog(space).nodeTypes.map((t) => [t.type, t.kind]));
  } catch {
    // ignore: the space is not open, so it has no node types beyond the core ones
    types = new Map();
  }
  return (type: string) => types.get(type) ?? (type === "core.schedule" || type === "core.manual" ? "trigger" : "action");
};

export function catalogContent(c: MarketCtx, space: SpaceRef, src: Source, l: Listing, have: Installed): MarketContent {
  if (l.kind === "agent") {
    const a = src.agents.get(l.key)!;
    return {
      kind: "agent",
      instructions: a.instructions,
      skills: a.skills.map((k) => ({ entryId: k, name: src.skills.get(k)?.name ?? skillNameOf(k) })),
      firstMessage: src.starters.find((s) => s.agent === l.key)?.firstMessage ?? null,
    };
  }
  if (l.kind === "skill") {
    const s = src.skills.get(l.key)!;
    return { kind: "skill", description: s.description, body: s.body };
  }
  const x = src.automations.get(l.key)!;
  const g = graphToDto(x.graph, kindOf(c, space));
  return {
    kind: "automation",
    nodes: g.nodes,
    edges: g.edges,
    agents: (x.agents ?? []).map((k) => ({ entryId: k, name: src.agents.get(k)?.name ?? k, avatarSeed: agentSeedIn(src, have, k) })),
  };
}

export async function yoursOf(c: MarketCtx, space: SpaceRef, src: Source, l: Listing, have: Installed): Promise<MarketContent | null> {
  if (l.kind === "agent") {
    const a = have.agents.get(l.key);
    if (!a) return null;
    const attached = await listAgentSkills(space, a.id);
    return {
      kind: "agent",
      instructions: a.instructions,
      skills: attached.map((s) => ({ entryId: s.sourceKey ?? s.id, name: s.name })),
      firstMessage: src.starters.find((s) => s.agent === l.key)?.firstMessage ?? null,
    };
  }
  if (l.kind === "skill") {
    const s = have.skills.get(l.key);
    return s ? { kind: "skill", description: s.description, body: s.body } : null;
  }
  const x = have.automations.get(l.key);
  if (!x) return null;
  const g = graphToDto(x.graph, kindOf(c, space));
  const ids = new Set(
    readGraphLoose(x.graph)
      .nodes.map((n) => (n.config as { agentId?: unknown }).agentId)
      .filter((v): v is string => typeof v === "string"),
  );
  const agentsUsed = [...have.agents.values()].filter((a) => ids.has(a.id));
  return {
    kind: "automation",
    nodes: g.nodes,
    edges: g.edges,
    agents: agentsUsed.map((a) => ({ entryId: a.sourceKey ?? a.id, name: a.name, avatarSeed: agentSeedOf(a) })),
  };
}

export async function removalOf(space: SpaceRef, l: Listing, have: Installed): Promise<MarketRemoval | null> {
  const rec = recordOf(have, l.kind, l.key);
  if (!rec) return null;
  if (l.kind === "agent") {
    const a = have.agents.get(l.key)!;
    const attached = await listAgentSkills(space, a.id);
    return {
      goes: [`${a.name}. Your conversation with it stays, to read`],
      stays: attached.map((s) => `The skill ${s.name}`),
    };
  }
  if (l.kind === "skill") {
    const s = have.skills.get(l.key)!;
    const users = await listAgentIdsUsingSkill(space, s.id);
    const names = [...have.agents.values()].filter((a) => users.includes(a.id)).map((a) => a.name);
    return {
      goes: [`The skill ${s.name}${names.length ? `, which ${names.join(", ")} ${names.length > 1 ? "use" : "uses"}` : ""}`],
      stays: [],
    };
  }
  const x = have.automations.get(l.key)!;
  return { goes: [`The routine ${x.name} and its run history`], stays: ["The agents it uses"] };
}

/** Every record id an entry's add could have created, by kind. */
export function installSetIds(src: Source, have: Installed, key: string): Map<string, "agent" | "skill" | "automation"> {
  const set = src.installSet(key);
  const out = new Map<string, "agent" | "skill" | "automation">();
  for (const k of set.agents) {
    const a = have.agents.get(k);
    if (a) out.set(a.id, "agent");
  }
  for (const k of set.skills) {
    const s = have.skills.get(k);
    if (s) out.set(s.id, "skill");
  }
  for (const k of set.automations) {
    const x = have.automations.get(k);
    if (x) out.set(x.id, "automation");
  }
  return out;
}
