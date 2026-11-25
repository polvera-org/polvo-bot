// Where marketplace entries come from: the core catalog, and each switched-on plugin's bundle.
import type { BundledAgent, BundledSkill, Catalog, InstallSet, Listing, StarterPick } from "@polvo/bundles";
import type { Bundle, BundledAutomation, Kernel } from "@polvo/kernel";

/** `source_plugin` of everything the core catalog adds. */
export const MARKET_PLUGIN = "bundles";

/** Where entries come from. The core catalog is one; each plugin with a bundle is another. */
export interface Source {
  /** `source_plugin` of what it adds: "bundles" for the core catalog, else the plugin id. */
  plugin: string;
  /** The plugin's id, null for the core catalog (the DTO's `pluginId`). */
  pluginId: string | null;
  agents: Map<string, BundledAgent>;
  skills: Map<string, BundledSkill>;
  automations: Map<string, BundledAutomation>;
  listings: Listing[];
  installSet(key: string): InstallSet;
  starters: StarterPick[];
}

export function coreSource(catalog: Catalog): Source {
  return {
    plugin: MARKET_PLUGIN,
    pluginId: null,
    agents: new Map(catalog.bundle.agents.map((a) => [a.key, a])),
    skills: new Map(catalog.bundle.skills.map((s) => [s.key, s])),
    automations: new Map(catalog.bundle.automations.map((a) => [a.key, a])),
    listings: catalog.listings,
    installSet: (key) => catalog.installSet(key),
    starters: catalog.starters,
  };
}

/** A plugin's own listings (`facts.listings`), in `@polvo/bundles`' shape. */
export type PluginListing = Omit<Listing, "traits" | "suggested">;

/** Listings a plugin ships for its own bundle (`plugin.facts.listings`); none: built from the bundle. */
export function pluginListings(kernel: Pick<Kernel, "facts">, pluginId: string): readonly PluginListing[] {
  const raw = kernel.facts(pluginId)?.listings ?? [];
  return raw.filter(
    (l): l is PluginListing =>
      !!l && typeof l === "object" && typeof (l as { key?: unknown }).key === "string" && Array.isArray((l as { adds?: unknown }).adds),
  );
}

/** A plugin's bundle as a source, with the same install-set rule as `@polvo/bundles`. */
export function pluginSource(pluginId: string, bundle: Bundle, own: readonly PluginListing[] = []): Source {
  const agents = new Map((bundle.agents ?? []).map((a) => [a.key, a]));
  const skills = new Map((bundle.skills ?? []).map((s) => [s.key, s]));
  const automations = new Map((bundle.automations ?? []).map((a) => [a.key, a]));
  function installSet(key: string): InstallSet {
    const out = { agents: new Set<string>(), skills: new Set<string>(), automations: new Set<string>() };
    const addSkill = (k: string) => {
      if (skills.has(k)) out.skills.add(k);
    };
    const addAgent = (k: string) => {
      const a = agents.get(k);
      if (!a || out.agents.has(k)) return;
      out.agents.add(k);
      a.skills.forEach(addSkill);
    };
    const x = automations.get(key);
    if (x) {
      out.automations.add(key);
      (x.agents ?? []).forEach(addAgent);
      (x.skills ?? []).forEach(addSkill);
    } else if (agents.has(key)) addAgent(key);
    else addSkill(key);
    return { agents: [...out.agents], skills: [...out.skills], automations: [...out.automations] };
  }
  const known = new Map(own.map((l) => [l.key, l]));
  const listings: Listing[] = [];
  for (const [kind, entries] of [
    ["agent", [...agents.values()]],
    ["skill", [...skills.values()]],
    ["automation", [...automations.values()]],
  ] as const) {
    for (const e of entries) {
      const own = known.get(e.key);
      if (own) {
        listings.push({ ...own, version: e.version, adds: own.adds.map((a) => ({ ...a })), needsPlugins: [...own.needsPlugins], tags: [...own.tags] });
        continue;
      }
      const set = installSet(e.key);
      const nameOf = (k: string, m: Map<string, { name: string }>) => m.get(k)?.name ?? k;
      const adds = [
        { kind, key: e.key, name: e.name },
        ...set.agents.filter((k) => k !== e.key).map((k) => ({ kind: "agent" as const, key: k, name: nameOf(k, agents) })),
        ...set.skills.filter((k) => k !== e.key).map((k) => ({ kind: "skill" as const, key: k, name: nameOf(k, skills) })),
      ];
      listings.push({
        key: e.key,
        kind,
        version: e.version,
        title: e.name,
        pitch: e.summary,
        adds,
        addsText: `Adds ${adds.map((a) => `the ${a.kind} ${a.name}`).join(", ")}.`,
        needsPlugins: [pluginId],
        tags: [...(e.tags ?? [])],
      });
    }
  }
  return { plugin: pluginId, pluginId, agents, skills, automations, listings, installSet, starters: [] };
}
