// The marketplace over `@polvo/bundles`' catalog (architecture 10) and the bundles of the plugins
// switched on in the space (research's editor, skills and digest routine). Adding copies an entry
// into the space as ordinary records carrying where they came from: `source_plugin` ("bundles" for
// the core catalog, the plugin id otherwise), `source_key`, `source_version`, `source_hash`, and a
// `content_hash` the API recomputes on every save, so "edited" is `content_hash <> source_hash`.
// Automations go through `@polvo/automations`, which calls back into `bundleDeps` here (core) or
// the composition's plugin installer for the agents and skills.
import { randomUUID } from "node:crypto";

import { sourceHash } from "@polvo/bundles";
import type { BundledAgent, BundledSkill, Catalog, InstallSet, Listing, StarterPick } from "@polvo/bundles";
import {
  agents as agentsTable,
  createAgent,
  createSkill,
  deleteAgent,
  deleteSkill,
  getAgent,
  getSkill,
  archiveAgentThreads,
  isUniqueViolation,
  listAgentIdsUsingSkill,
  listAgentSkills,
  listAgents,
  listSkills,
  setAgentSkills,
  skills as skillsTable,
  updateAgent,
  updateSkill,
  withSpaceDb,
  withSpaceTx,
} from "@polvo/db";
import type { Agent, Skill, TenantDb } from "@polvo/db";
import type { Bundle, BundledAgentService, BundledAutomation, Kernel, SpaceRef } from "@polvo/kernel";
import type {
  MarketChange,
  MarketContent,
  MarketEntryDetail,
  MarketEntryDto,
  MarketExtras,
  MarketRemoval,
} from "@polvo/shared";
import { checkDelegationLine } from "@polvo/shared";
import { and, eq, isNull, sql } from "drizzle-orm";

import type { ApiDeps } from "../deps.js";
import { graphToDto, readGraphLoose } from "../dto/automation.js";
import { ApiError, conflict, notFound } from "../http/errors.js";

/** `source_plugin` of everything the core catalog adds. */
export const MARKET_PLUGIN = "bundles";

const tenant = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });

/** A skill's name in the space: the slug of the key's last segment. */
export const skillNameOf = (key: string): string =>
  (key.split("/").pop() ?? key)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "skill";

export const agentSlugOf = (name: string): string => {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38);
  return /^[a-z]/.test(s) && s.length >= 2 ? s.replace(/-$/, "") : `agent-${s || "x"}`.slice(0, 40).replace(/-$/, "");
};

/** The editable content of a space agent, hashed the way `sourceHash` hashes an entry. */
export function agentContentHash(a: Agent, skillKeys: string[]): string {
  const entry: BundledAgent = {
    key: a.sourceKey ?? "local/agent",
    version: 1,
    name: a.name,
    summary: "-",
    description: a.description,
    instructions: a.instructions,
    avatarSeed: a.avatarSeed ?? "",
    tools: a.allowedTools,
    skills: skillKeys,
    directChat: a.directChat,
  };
  return sourceHash("agent", entry);
}

export function skillContentHash(s: Pick<Skill, "name" | "description" | "body" | "files">): string {
  const entry: BundledSkill = {
    key: "local/skill",
    version: 1,
    name: s.name,
    summary: "-",
    description: s.description,
    body: s.body,
    files: (s.files as { path: string; content: string }[] | null) ?? [],
  };
  return sourceHash("skill", entry);
}

/** The skill keys (or, for hand-made skills, names) of an agent's skills, for its content hash. */
export async function skillKeysOf(db: TenantDb, agentId: string): Promise<string[]> {
  return (await listAgentSkills(db, agentId)).map((s) => s.sourceKey ?? s.name);
}

/** Recomputes `content_hash` of a bundled agent after an edit. No-op for a hand-made one. */
export async function rehashAgent(db: TenantDb, agentId: string): Promise<void> {
  const a = await getAgent(db, agentId);
  if (!a || a.sourcePlugin === null) return;
  await updateAgent(db, agentId, { contentHash: agentContentHash(a, await skillKeysOf(db, agentId)) });
}

export async function rehashSkill(db: TenantDb, skillId: string): Promise<void> {
  const s = await getSkill(db, skillId);
  if (!s || s.sourcePlugin === null) return;
  await updateSkill(db, skillId, { contentHash: skillContentHash(s) });
}

const findAgent = async (db: TenantDb, plugin: string, key: string): Promise<Agent | null> => {
  const [row] = await db
    .select()
    .from(agentsTable)
    .where(and(eq(agentsTable.sourcePlugin, plugin), eq(agentsTable.sourceKey, key), isNull(agentsTable.deletedAt)));
  return row ?? null;
};

const findSkill = async (db: TenantDb, plugin: string, key: string): Promise<Skill | null> => {
  const [row] = await db
    .select()
    .from(skillsTable)
    .where(and(eq(skillsTable.sourcePlugin, plugin), eq(skillsTable.sourceKey, key)));
  return row ?? null;
};

/** The lines between live agents. Lock `delegation_edges` first when checking a new one against them. */
export async function liveEdges(db: TenantDb): Promise<{ fromAgentId: string; toAgentId: string }[]> {
  const r = await db.execute<{ f: string; t: string }>(sql`
    select e.from_agent_id as f, e.to_agent_id as t from delegation_edges e
    join agents a on a.id = e.from_agent_id and a.deleted_at is null
    join agents b on b.id = e.to_agent_id and b.deleted_at is null`);
  return r.rows.map((x) => ({ fromAgentId: x.f, toAgentId: x.t }));
}

const versionNewer = (catalog: number, stored: string | null): boolean =>
  stored !== null && Number.isFinite(Number(stored)) && catalog > Number(stored);

// ── Sources: the core catalog, and each switched-on plugin's bundle ───────────────────────────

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

function coreSource(catalog: Catalog): Source {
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
type PluginListing = Omit<Listing, "traits" | "suggested">;

/** Listings a plugin ships for its own bundle (`plugin.facts.listings`); none: built from the bundle. */
function pluginListings(kernel: Pick<Kernel, "facts">, pluginId: string): readonly PluginListing[] {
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

export interface Market {
  list(space: SpaceRef): Promise<MarketEntryDto[]>;
  detail(space: SpaceRef, key: string): Promise<MarketEntryDetail>;
  extras(): MarketExtras;
  /** Adds the entry and what it needs. 409 when the entry itself is in the space already. */
  install(space: SpaceRef, key: string, o?: { allowExisting?: boolean }): Promise<{ entry: MarketEntryDto; id: string; added: MarketChange[] }>;
  /** Takes back records an add just created. Only ids that belong to the entry's install set. */
  undo(space: SpaceRef, key: string, ids: string[], by: { userId: string }): Promise<void>;
  update(space: SpaceRef, key: string, o: { keepCopy: boolean }): Promise<{ entry: MarketEntryDto; copyId: string | null }>;
  remove(space: SpaceRef, key: string, by: { userId: string }): Promise<{ entry: MarketEntryDto; removal: MarketRemoval }>;
  team(space: SpaceRef, entryIds: string[]): Promise<number>;
  /** The catalog's team lines between the ready-made agents this space has, as agent ids. */
  suggestedTeam(space: SpaceRef): Promise<{ fromAgentId: string; toAgentId: string; why: string }[]>;
  /** For `createAutomations({ bundleDeps })`: installs an automation's agents and skills. */
  bundleDeps(space: SpaceRef, req: { pluginId: string; key: string; agents: string[]; skills: string[] }): Promise<{ agents: Record<string, string> }>;
  /** Whether a bundled record has a newer version in the catalog (or its plugin's bundle). */
  updateAvailable(kind: "agent" | "skill", row: { sourcePlugin: string | null; sourceKey: string | null; sourceVersion: string | null }): boolean;
}

export function createMarket(deps: Pick<ApiDeps, "catalog" | "automations" | "kernel">): Market {
  const { catalog } = deps;
  const core = coreSource(catalog);
  /** Plugin sources seen so far, by plugin id: a plugin's bundle is the same in every space. */
  const seen = new Map<string, Source>();

  /** The core catalog, then each plugin switched on in the space that ships a bundle. */
  function sourcesOf(space: SpaceRef): Source[] {
    let bundles: { pluginId: string; value: Bundle }[] = [];
    try {
      bundles = deps.kernel.registry(space.id).bundles();
    } catch {
      bundles = [];
    }
    const out = [core];
    for (const b of bundles) {
      // `core` is the host; `bundles` is the core catalog itself, already the first source.
      if (b.pluginId === "core" || b.pluginId === MARKET_PLUGIN) continue;
      let s = seen.get(b.pluginId);
      if (!s) {
        s = pluginSource(b.pluginId, b.value, pluginListings(deps.kernel, b.pluginId));
        seen.set(b.pluginId, s);
      }
      out.push(s);
    }
    return out;
  }

  function find(space: SpaceRef, key: string): { src: Source; listing: Listing } {
    for (const src of sourcesOf(space)) {
      const listing = src.listings.find((l) => l.key === key);
      if (listing) return { src, listing };
    }
    throw notFound("That catalog entry");
  }

  // ── Installing one record ───────────────────────────────────────────────

  async function installSkill(db: TenantDb, src: Source, key: string): Promise<{ skill: Skill; created: boolean }> {
    const existing = await findSkill(db, src.plugin, key);
    if (existing) return { skill: existing, created: false };
    const e = src.skills.get(key);
    if (!e) throw notFound(`The skill "${key}"`);
    const hash = sourceHash("skill", e);
    const base = skillNameOf(key);
    for (let n = 1; n < 20; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      try {
        await db.execute("savepoint market_skill");
        const skill = await createSkill(db, {
          name,
          description: e.description,
          body: e.body,
          files: e.files ?? [],
          sourcePlugin: src.plugin,
          sourceKey: key,
          sourceVersion: String(e.version),
          sourceHash: hash,
          contentHash: hash,
        });
        return { skill, created: true };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        await db.execute("rollback to savepoint market_skill");
        const raced = await findSkill(db, src.plugin, key);
        if (raced) return { skill: raced, created: false };
      }
    }
    throw conflict(`No free name for the skill "${base}".`);
  }

  async function installAgent(db: TenantDb, src: Source, key: string): Promise<{ agent: Agent; created: boolean; skills: { skill: Skill; created: boolean }[] }> {
    const e = src.agents.get(key);
    if (!e) throw notFound(`The agent "${key}"`);
    const skills = [];
    for (const k of e.skills) if (src.skills.has(k)) skills.push(await installSkill(db, src, k));
    const existing = await findAgent(db, src.plugin, key);
    if (existing) return { agent: existing, created: false, skills };
    const suggested = src.listings.find((l) => l.key === key)?.suggested;
    const hash = sourceHash("agent", e);
    const base = agentSlugOf(e.name);
    for (let n = 1; n < 20; n++) {
      const slug = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
      try {
        await db.execute("savepoint market_agent");
        const agent = await createAgent(db, {
          name: e.name,
          slug,
          description: e.description,
          instructions: e.instructions,
          allowedTools: e.tools,
          avatarSeed: e.avatarSeed,
          directChat: e.directChat,
          // A core agent you chat with works without asking by default (owner's decision,
          // 2026-11-23). Only on its first install: an update never writes the setting, so an
          // agent the owner turned off stays off. A plugin's agents (GitHub's) stay off.
          ...(src.plugin === MARKET_PLUGIN && e.directChat ? { autonomy: true } : {}),
          runCapMicrousd: suggested?.runCapMicrousd ?? null,
          weekCapMicrousd: suggested?.weeklyCapMicrousd ?? null,
          sourcePlugin: src.plugin,
          sourceKey: key,
          sourceVersion: String(e.version),
          sourceHash: hash,
          contentHash: hash,
        });
        await setAgentSkills(db, agent.id, skills.map((s) => s.skill.id));
        return { agent, created: true, skills };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        await db.execute("rollback to savepoint market_agent");
        const raced = await findAgent(db, src.plugin, key);
        if (raced) return { agent: raced, created: false, skills };
      }
    }
    throw conflict(`No free name for the agent "${e.name}".`);
  }

  // ── What the space has ──────────────────────────────────────────────────

  interface Installed {
    /** By source key; every record that came from the catalog or a plugin. */
    agents: Map<string, Agent>;
    skills: Map<string, Skill>;
    automations: Map<string, { id: string; name: string; sourceVersion: string | null; edited: boolean; graph: unknown }>;
  }

  async function installed(space: SpaceRef): Promise<Installed> {
    const [agentRows, skillRows] = await withSpaceDb(tenant(space), async (db) => [await listAgents(db), await listSkills(db)] as const);
    const views = await deps.automations.list(space);
    return {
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

  const recordOf = (have: Installed, kind: Listing["kind"], key: string) => {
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

  function pluginFacts(space: SpaceRef): Map<string, { name: string; enabled: boolean }> {
    const names = new Map(deps.kernel.manifests().map((m) => [m.id, m.name]));
    const out = new Map<string, { name: string; enabled: boolean }>();
    let status: { pluginId: string; enabled: boolean }[] = [];
    try {
      status = deps.kernel.status(space.id);
    } catch {
      status = [];
    }
    for (const s of status) out.set(s.pluginId, { name: names.get(s.pluginId) ?? s.pluginId, enabled: s.enabled });
    for (const [id, name] of names) if (!out.has(id)) out.set(id, { name, enabled: false });
    return out;
  }

  function triggerOf(src: Source, key: string): MarketEntryDto["trigger"] {
    const a = src.automations.get(key);
    if (!a) return null;
    const t = a.graph.nodes.find((n) => n.type === "core.schedule" || n.type === "core.manual" || n.type.endsWith(".trigger") || n.type.includes("trigger"));
    const type = t?.type ?? a.graph.nodes[0]?.type ?? "core.manual";
    const kind = type === "core.schedule" ? "schedule" : type === "core.manual" ? "manual" : "event";
    return { kind, label: t?.label ?? (kind === "manual" ? "Run by hand" : kind === "schedule" ? "On a schedule" : "When something happens") };
  }

  function entryDto(src: Source, l: Listing, have: Installed, plugins: Map<string, { name: string; enabled: boolean }>): MarketEntryDto {
    const rec = recordOf(have, l.kind, l.key);
    const agent = l.kind === "agent" ? src.agents.get(l.key) : undefined;
    const skill = l.kind === "skill" ? src.skills.get(l.key) : undefined;
    const auto = l.kind === "automation" ? src.automations.get(l.key) : undefined;
    const summary = agent?.summary ?? skill?.summary ?? auto?.summary ?? l.pitch;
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
      avatarSeed: agent?.avatarSeed ?? null,
      adds: l.adds.map((a) => ({ kind: a.kind, entryId: a.key, name: a.name, inSpace: recordOf(have, a.kind, a.key) !== null })),
      addsText: l.addsText,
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

  async function entryNow(space: SpaceRef, key: string): Promise<MarketEntryDto> {
    const { src, listing } = find(space, key);
    return entryDto(src, listing, await installed(space), pluginFacts(space));
  }

  const kindOf = (space: SpaceRef) => {
    let types: Map<string, "trigger" | "action">;
    try {
      types = new Map(deps.automations.catalog(space).nodeTypes.map((t) => [t.type, t.kind]));
    } catch {
      types = new Map();
    }
    return (type: string) => types.get(type) ?? (type === "core.schedule" || type === "core.manual" ? "trigger" : "action");
  };

  function catalogContent(space: SpaceRef, src: Source, l: Listing): MarketContent {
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
    const g = graphToDto(x.graph, kindOf(space));
    return {
      kind: "automation",
      nodes: g.nodes,
      edges: g.edges,
      agents: (x.agents ?? []).map((k) => ({ entryId: k, name: src.agents.get(k)?.name ?? k, avatarSeed: src.agents.get(k)?.avatarSeed ?? k })),
    };
  }

  async function yoursOf(space: SpaceRef, src: Source, l: Listing, have: Installed): Promise<MarketContent | null> {
    if (l.kind === "agent") {
      const a = have.agents.get(l.key);
      if (!a) return null;
      const attached = await withSpaceDb(tenant(space), (db) => listAgentSkills(db, a.id));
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
    const g = graphToDto(x.graph, kindOf(space));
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
      agents: agentsUsed.map((a) => ({ entryId: a.sourceKey ?? a.id, name: a.name, avatarSeed: a.avatarSeed ?? a.name })),
    };
  }

  async function removalOf(space: SpaceRef, l: Listing, have: Installed): Promise<MarketRemoval | null> {
    const rec = recordOf(have, l.kind, l.key);
    if (!rec) return null;
    if (l.kind === "agent") {
      const a = have.agents.get(l.key)!;
      const attached = await withSpaceDb(tenant(space), (db) => listAgentSkills(db, a.id));
      return {
        goes: [`${a.name}. Your conversation with it stays, to read`],
        stays: attached.map((s) => `The skill ${s.name}`),
      };
    }
    if (l.kind === "skill") {
      const s = have.skills.get(l.key)!;
      const users = await withSpaceDb(tenant(space), (db) => listAgentIdsUsingSkill(db, s.id));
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
  function installSetIds(src: Source, have: Installed, key: string): Map<string, "agent" | "skill" | "automation"> {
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

  async function removeRecord(space: SpaceRef, kind: "agent" | "skill" | "automation", id: string, by: { userId: string }): Promise<void> {
    if (kind === "automation") {
      await deps.automations.remove(space, id, by);
      return;
    }
    await withSpaceTx(tenant(space), async (db) => {
      if (kind === "skill") {
        await deleteSkill(db, id);
        return;
      }
      await deleteAgent(db, id);
      // Archived with it, every chat: they stay readable (and take no new messages).
      await archiveAgentThreads(db, id);
    });
  }

  const market: Market = {
    async list(space) {
      const have = await installed(space);
      const plugins = pluginFacts(space);
      return sourcesOf(space).flatMap((src) => src.listings.map((l) => entryDto(src, l, have, plugins)));
    },

    async detail(space, key) {
      const { src, listing } = find(space, key);
      const have = await installed(space);
      return {
        ...entryDto(src, listing, have, pluginFacts(space)),
        content: catalogContent(space, src, listing),
        yours: await yoursOf(space, src, listing, have),
        removal: await removalOf(space, listing, have),
      };
    },

    extras() {
      return {
        starters: catalog.starters.map((s) => ({ entryId: s.agent, blurb: s.blurb, firstMessage: s.firstMessage })),
        team: catalog.team.map((t) => ({ from: t.from, to: t.to, why: t.why })),
      };
    },

    async install(space, key, o = {}) {
      const { src, listing: l } = find(space, key);
      const before = await installed(space);
      const already = recordOf(before, l.kind, key);
      if (already && !o.allowExisting) throw conflict("That is in this space already.", { id: already.id });
      const set = src.installSet(key);
      // Agents and skills first, in one transaction; then the automations, which find them.
      await withSpaceTx(tenant(space), async (db) => {
        for (const k of set.skills) await installSkill(db, src, k);
        for (const k of set.agents) await installAgent(db, src, k);
      });
      for (const k of set.automations) await deps.automations.install(space, src.plugin, k);
      const after = await installed(space);
      const added: MarketChange[] = [];
      const push = (kind: "agent" | "skill" | "automation", k: string) => {
        const rec = recordOf(after, kind, k);
        if (!rec) return;
        const name =
          kind === "agent" ? after.agents.get(k)!.name : kind === "skill" ? after.skills.get(k)!.name : after.automations.get(k)!.name;
        added.push({ kind, entryId: k, id: rec.id, name, alreadyHad: recordOf(before, kind, k) !== null });
      };
      push(l.kind, key);
      for (const k of set.agents) if (k !== key) push("agent", k);
      for (const k of set.skills) if (k !== key) push("skill", k);
      for (const k of set.automations) if (k !== key) push("automation", k);
      const self = recordOf(after, l.kind, key);
      if (!self) throw new ApiError("internal", "The entry was not added.");
      return { entry: entryDto(src, l, after, pluginFacts(space)), id: self.id, added };
    },

    async undo(space, key, ids, by) {
      const { src } = find(space, key);
      const have = await installed(space);
      const allowed = installSetIds(src, have, key);
      // Automations first (they point at agents), then agents, then skills.
      const order = { automation: 0, agent: 1, skill: 2 } as const;
      const picked = ids
        .map((id) => ({ id, kind: allowed.get(id) }))
        .filter((x): x is { id: string; kind: "agent" | "skill" | "automation" } => x.kind !== undefined)
        .sort((a, b) => order[a.kind] - order[b.kind]);
      for (const p of picked) await removeRecord(space, p.kind, p.id, by);
    },

    async update(space, key, { keepCopy }) {
      const { src, listing: l } = find(space, key);
      const have = await installed(space);
      const rec = recordOf(have, l.kind, key);
      if (!rec) throw notFound("That entry in this space");
      if (!versionNewer(l.version, rec.version)) throw conflict("There is nothing newer to update to.");
      let copyId: string | null = null;

      if (l.kind === "automation") {
        if (keepCopy) {
          const x = have.automations.get(key)!;
          const copy = await deps.automations.create(space, {
            name: `${x.name} (your copy)`,
            graph: x.graph,
            enabled: false,
          });
          copyId = copy.automation.id;
        }
        await deps.automations.updateFromSource(space, rec.id, { force: true });
        return { entry: await entryNow(space, key), copyId };
      }

      await withSpaceTx(tenant(space), async (db) => {
        if (l.kind === "skill") {
          const s = have.skills.get(key)!;
          const e = src.skills.get(key)!;
          if (keepCopy) {
            const copy = await createSkill(db, {
              name: `${s.name}-copy-${randomUUID().slice(0, 4)}`,
              description: s.description,
              body: s.body,
              files: (s.files as { path: string; content: string }[] | null) ?? [],
            });
            copyId = copy.id;
          }
          const hash = sourceHash("skill", e);
          await updateSkill(db, s.id, {
            description: e.description,
            body: e.body,
            files: e.files ?? [],
            sourceVersion: String(e.version),
            sourceHash: hash,
            contentHash: hash,
          });
          return;
        }
        const a = have.agents.get(key)!;
        const e = src.agents.get(key)!;
        if (keepCopy) {
          const skillIds = (await listAgentSkills(db, a.id)).map((s) => s.id);
          const copy = await createAgent(db, {
            name: `${a.name} (your copy)`,
            slug: `${agentSlugOf(a.name).slice(0, 30)}-copy-${randomUUID().slice(0, 4)}`,
            description: a.description,
            instructions: a.instructions,
            harness: a.harness,
            model: a.model,
            allowedTools: a.allowedTools,
            avatarSeed: a.avatarSeed,
            directChat: a.directChat,
            defaultWorkspaceId: a.defaultWorkspaceId,
            runCapMicrousd: a.runCapMicrousd,
            weekCapMicrousd: a.weekCapMicrousd,
          });
          await setAgentSkills(db, copy.id, skillIds);
          copyId = copy.id;
        }
        const skills = [];
        for (const k of e.skills) if (src.skills.has(k)) skills.push((await installSkill(db, src, k)).skill.id);
        // The name and the look are the owner's: an update brings new behaviour, never renames
        // the agent or redraws it (the main agent was named and dressed at setup). The hashes
        // take the kept name and look, so the copy reads as unedited after the update.
        // (A null seed hashes as "", the way `agentContentHash` does.)
        const hash = sourceHash("agent", { ...e, name: a.name, avatarSeed: a.avatarSeed ?? "" });
        await updateAgent(db, a.id, {
          name: a.name,
          description: e.description,
          instructions: e.instructions,
          allowedTools: e.tools,
          avatarSeed: a.avatarSeed,
          directChat: e.directChat,
          sourceVersion: String(e.version),
          sourceHash: hash,
          contentHash: hash,
        });
        await setAgentSkills(db, a.id, skills);
      });
      return { entry: await entryNow(space, key), copyId };
    },

    async remove(space, key, by) {
      const { listing: l } = find(space, key);
      const have = await installed(space);
      const rec = recordOf(have, l.kind, key);
      if (!rec) throw notFound("That entry in this space");
      const removal = (await removalOf(space, l, have))!;
      await removeRecord(space, l.kind, rec.id, by);
      return { entry: await entryNow(space, key), removal };
    },

    async team(space, entryIds) {
      const have = await installed(space);
      const keys = entryIds.filter((k) => have.agents.has(k));
      const lines = catalog.teamFor(keys);
      let added = 0;
      await withSpaceTx(tenant(space), async (db) => {
        await db.execute(sql`lock table delegation_edges in share row exclusive mode`);
        const current = await liveEdges(db);
        for (const t of lines) {
          const from = have.agents.get(t.from);
          const to = have.agents.get(t.to);
          if (!from || !to) continue;
          const line = { fromAgentId: from.id, toAgentId: to.id };
          // The same rule as `PUT /team/edges`: a line that would make a loop or too long a chain
          // with what the owner drew is left out, never forced in.
          if (current.some((x) => x.fromAgentId === from.id && x.toAgentId === to.id)) continue;
          if (checkDelegationLine(current, line)) continue;
          await db.execute(
            sql`insert into delegation_edges (from_agent_id, to_agent_id) values (${from.id}, ${to.id}) on conflict do nothing`,
          );
          current.push(line);
          added += 1;
        }
      });
      return added;
    },

    async suggestedTeam(space) {
      const have = await installed(space);
      return catalog.teamFor([...have.agents.keys()]).flatMap((t) => {
        const from = have.agents.get(t.from);
        const to = have.agents.get(t.to);
        return from && to ? [{ fromAgentId: from.id, toAgentId: to.id, why: t.why }] : [];
      });
    },

    async bundleDeps(space, req) {
      const result: Record<string, string> = {};
      await withSpaceTx(tenant(space), async (db) => {
        for (const k of req.skills) if (core.skills.has(k)) await installSkill(db, core, k);
        for (const k of req.agents) {
          if (core.agents.has(k)) result[k] = (await installAgent(db, core, k)).agent.id;
          else {
            const [row] = await db
              .select()
              .from(agentsTable)
              .where(and(eq(agentsTable.sourceKey, k), isNull(agentsTable.deletedAt)));
            if (row) result[k] = row.id;
          }
        }
      });
      return { agents: result };
    },

    updateAvailable(kind, row) {
      if (row.sourcePlugin === null || !row.sourceKey) return false;
      const src = row.sourcePlugin === MARKET_PLUGIN ? core : seen.get(row.sourcePlugin);
      if (!src) return false;
      const e = kind === "agent" ? src.agents.get(row.sourceKey) : src.skills.get(row.sourceKey);
      return e ? versionNewer(e.version, row.sourceVersion) : false;
    },
  };
  return market;
}

// ── A plugin's own bundle: agents and skills (H-20, moved from compose) ──────────────────────

/** compose's original slug rule for plugin agents (a leading digit is allowed), kept as it was. */
const pluginAgentSlug = (name: string): string => {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38);
  return /^[a-z0-9]/.test(s) && s.length >= 2 ? s : `agent-${s || "x"}`;
};

/**
 * The marketplace installs from `@polvo/bundles` only. A plugin's own bundle (research's editor
 * and skills, GitHub's reviewer) is installed here, from the plugin's registered bundle, with
 * `source_plugin` set to that plugin. Already installed: reused. The plugin must be switched on in
 * the space (its bundle is registered only then).
 */
export async function installPluginBundleDeps(
  kernel: Pick<Kernel, "registry">,
  space: SpaceRef,
  req: { pluginId: string; agents: string[]; skills: string[] },
  known: Record<string, string>,
): Promise<Record<string, string>> {
  const bundle = kernel
    .registry(space.id)
    .bundles()
    .find((b) => b.pluginId === req.pluginId)?.value;
  if (!bundle) return known;
  const agentEntries = new Map((bundle.agents ?? []).map((a) => [a.key, a]));
  const skillEntries = new Map((bundle.skills ?? []).map((s) => [s.key, s]));
  const out = { ...known };

  const findSkill = async (db: TenantDb, key: string) =>
    (
      await db
        .select()
        .from(skillsTable)
        .where(and(eq(skillsTable.sourcePlugin, req.pluginId), eq(skillsTable.sourceKey, key)))
    )[0] ?? null;
  const findAgent = async (db: TenantDb, key: string) =>
    (
      await db
        .select()
        .from(agentsTable)
        .where(and(eq(agentsTable.sourcePlugin, req.pluginId), eq(agentsTable.sourceKey, key), isNull(agentsTable.deletedAt)))
    )[0] ?? null;

  async function skill(db: TenantDb, e: BundledSkill): Promise<string> {
    const existing = await findSkill(db, e.key);
    if (existing) return existing.id;
    const base = (e.key.split("/").pop() ?? e.key).toLowerCase().replace(/[^a-z0-9]+/g, "-");
    for (let n = 1; n < 20; n++) {
      try {
        const row = await createSkill(db, {
          name: n === 1 ? base : `${base}-${n}`,
          description: e.description,
          body: e.body,
          files: e.files ?? [],
          sourcePlugin: req.pluginId,
          sourceKey: e.key,
          sourceVersion: String(e.version),
        });
        return row.id;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error(`No free name for the skill "${base}".`);
  }

  async function agent(db: TenantDb, e: BundledAgent): Promise<string> {
    const existing = await findAgent(db, e.key);
    if (existing) return existing.id;
    const skillIds: string[] = [];
    for (const k of e.skills) {
      const s = skillEntries.get(k);
      if (s) skillIds.push(await skill(db, s));
    }
    const base = pluginAgentSlug(e.name);
    for (let n = 1; n < 20; n++) {
      try {
        const row = await createAgent(db, {
          name: e.name,
          slug: n === 1 ? base : `${base}-${n}`,
          description: e.description,
          instructions: e.instructions,
          allowedTools: e.tools,
          avatarSeed: e.avatarSeed,
          directChat: e.directChat,
          sourcePlugin: req.pluginId,
          sourceKey: e.key,
          sourceVersion: String(e.version),
        });
        await setAgentSkills(db, row.id, skillIds);
        return row.id;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error(`No free name for the agent "${e.name}".`);
  }

  await withSpaceTx(tenant(space), async (db) => {
    for (const k of req.skills) {
      const e = skillEntries.get(k);
      if (e) await skill(db, e);
    }
    for (const k of req.agents) {
      if (out[k]) continue;
      const e = agentEntries.get(k);
      if (e) out[k] = await agent(db, e);
    }
  });
  return out;
}

/**
 * `BundledAgents` (contract G2): a plugin's tool needs its bundled agent (or a core one: GitHub's Wren) but has
 * no install step, so it asks for it by key. Installs the agent and its skills if missing, returns
 * its id. Idempotent: an agent already installed from that (plugin, key) is reused, even if the
 * owner edited it; a deleted one is installed again.
 */
export function createBundledAgents(
  kernel: Pick<Kernel, "registry">,
  /** A core catalog agent (`pluginId` "bundles"), installed when missing: GitHub's Wren and Bram. */
  core?: (space: SpaceRef, key: string) => Promise<string | undefined>,
): BundledAgentService {
  /** One install at a time per (space, plugin, key): two first calls must not race to two rows. */
  const inflight = new Map<string, Promise<{ agentId: string }>>();
  return {
    ensure(space, q) {
      const k = `${space.id}:${q.pluginId}:${q.key}`;
      const running = inflight.get(k);
      if (running) return running;
      const p = (async () => {
        if (q.pluginId === MARKET_PLUGIN && core) {
          const agentId = await core(space, q.key);
          if (!agentId) throw new Error(`The catalog has no agent "${q.key}".`);
          return { agentId };
        }
        let bundle: Bundle | undefined;
        try {
          bundle = kernel
            .registry(space.id)
            .bundles()
            .find((b) => b.pluginId === q.pluginId)?.value;
        } catch {
          bundle = undefined;
        }
        if (!bundle) throw new Error(`The plugin "${q.pluginId}" is not switched on in this space, so its agents are not available.`);
        if (!(bundle.agents ?? []).some((a) => a.key === q.key))
          throw new Error(`The plugin "${q.pluginId}" ships no agent "${q.key}".`);
        const ids = await installPluginBundleDeps(kernel, space, { pluginId: q.pluginId, agents: [q.key], skills: [] }, {});
        const agentId = ids[q.key];
        if (!agentId) throw new Error(`The agent "${q.key}" could not be installed.`);
        return { agentId };
      })().finally(() => inflight.delete(k));
      inflight.set(k, p);
      return p;
    },
  };
}
