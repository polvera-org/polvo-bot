// The marketplace over `@polvo/bundles`' catalog (architecture 10). Adding copies an entry into
// the space as ordinary records carrying where they came from: `source_plugin = "bundles"`,
// `source_key`, `source_version`, `source_hash`, and a `content_hash` the API recomputes on every
// save, so "edited" is `content_hash <> source_hash`. Automations go through
// `@polvo/automations`, which calls back into `bundleDeps` here for the agents and skills.
import { randomUUID } from "node:crypto";

import { sourceHash } from "@polvo/bundles";
import type { BundledAgent, BundledSkill, Listing } from "@polvo/bundles";
import {
  agents as agentsTable,
  createAgent,
  createSkill,
  deleteAgent,
  deleteSkill,
  getAgent,
  getSkill,
  getThreadByAgent,
  isUniqueViolation,
  listAgentIdsUsingSkill,
  listAgentSkills,
  listAgents,
  listSkills,
  setAgentSkills,
  setThreadArchived,
  skills as skillsTable,
  updateAgent,
  updateSkill,
  withSpaceDb,
  withSpaceTx,
} from "@polvo/db";
import type { Agent, Skill, TenantDb } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import type {
  MarketChange,
  MarketContent,
  MarketEntryDetail,
  MarketEntryDto,
  MarketExtras,
  MarketRemoval,
} from "@polvo/shared";
import { and, eq, isNull, sql } from "drizzle-orm";

import type { ApiDeps } from "../deps.js";
import { graphToDto, readGraphLoose } from "../dto/automation.js";
import { ApiError, conflict, notFound } from "../http/errors.js";

/** `source_plugin` of everything the marketplace adds. */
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

const findAgent = async (db: TenantDb, key: string): Promise<Agent | null> => {
  const [row] = await db
    .select()
    .from(agentsTable)
    .where(and(eq(agentsTable.sourcePlugin, MARKET_PLUGIN), eq(agentsTable.sourceKey, key), isNull(agentsTable.deletedAt)));
  return row ?? null;
};

const findSkill = async (db: TenantDb, key: string): Promise<Skill | null> => {
  const [row] = await db
    .select()
    .from(skillsTable)
    .where(and(eq(skillsTable.sourcePlugin, MARKET_PLUGIN), eq(skillsTable.sourceKey, key)));
  return row ?? null;
};

const versionNewer = (catalog: number, stored: string | null): boolean =>
  stored !== null && Number.isFinite(Number(stored)) && catalog > Number(stored);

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
  /** For `createAutomations({ bundleDeps })`: installs an automation's agents and skills. */
  bundleDeps(space: SpaceRef, req: { pluginId: string; key: string; agents: string[]; skills: string[] }): Promise<{ agents: Record<string, string> }>;
  /** Whether a bundled record has a newer catalog version. */
  updateAvailable(kind: "agent" | "skill", row: { sourcePlugin: string | null; sourceKey: string | null; sourceVersion: string | null }): boolean;
}

export function createMarket(deps: Pick<ApiDeps, "catalog" | "automations" | "kernel">): Market {
  const { catalog } = deps;
  const agentEntries = new Map(catalog.bundle.agents.map((a) => [a.key, a]));
  const skillEntries = new Map(catalog.bundle.skills.map((s) => [s.key, s]));
  const automationEntries = new Map(catalog.bundle.automations.map((a) => [a.key, a]));

  const listingOf = (key: string): Listing => {
    const l = catalog.listing(key);
    if (!l) throw notFound("That catalog entry");
    return l;
  };

  // ── Installing one record ───────────────────────────────────────────────

  async function installSkill(db: TenantDb, key: string): Promise<{ skill: Skill; created: boolean }> {
    const existing = await findSkill(db, key);
    if (existing) return { skill: existing, created: false };
    const e = skillEntries.get(key);
    if (!e) throw notFound(`The skill "${key}"`);
    const hash = sourceHash("skill", e);
    const base = skillNameOf(key);
    for (let n = 1; n < 20; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      try {
        const skill = await createSkill(db, {
          name,
          description: e.description,
          body: e.body,
          files: e.files ?? [],
          sourcePlugin: MARKET_PLUGIN,
          sourceKey: key,
          sourceVersion: String(e.version),
          sourceHash: hash,
          contentHash: hash,
        });
        return { skill, created: true };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const raced = await findSkill(db, key);
        if (raced) return { skill: raced, created: false };
      }
    }
    throw conflict(`No free name for the skill "${base}".`);
  }

  async function installAgent(db: TenantDb, key: string): Promise<{ agent: Agent; created: boolean; skills: { skill: Skill; created: boolean }[] }> {
    const e = agentEntries.get(key);
    if (!e) throw notFound(`The agent "${key}"`);
    const skills = [];
    for (const k of e.skills) skills.push(await installSkill(db, k));
    const existing = await findAgent(db, key);
    if (existing) return { agent: existing, created: false, skills };
    const suggested = catalog.listing(key)?.suggested;
    const hash = sourceHash("agent", e);
    const base = agentSlugOf(e.name);
    for (let n = 1; n < 20; n++) {
      const slug = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
      try {
        const agent = await createAgent(db, {
          name: e.name,
          slug,
          description: e.description,
          instructions: e.instructions,
          allowedTools: e.tools,
          avatarSeed: e.avatarSeed,
          directChat: e.directChat,
          runCapMicrousd: suggested?.runCapMicrousd ?? null,
          weekCapMicrousd: suggested?.weeklyCapMicrousd ?? null,
          sourcePlugin: MARKET_PLUGIN,
          sourceKey: key,
          sourceVersion: String(e.version),
          sourceHash: hash,
          contentHash: hash,
        });
        await setAgentSkills(db, agent.id, skills.map((s) => s.skill.id));
        return { agent, created: true, skills };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const raced = await findAgent(db, key);
        if (raced) return { agent: raced, created: false, skills };
      }
    }
    throw conflict(`No free name for the agent "${e.name}".`);
  }

  // ── What the space has ──────────────────────────────────────────────────

  interface Installed {
    agents: Map<string, Agent>;
    skills: Map<string, Skill>;
    automations: Map<string, { id: string; name: string; sourceVersion: string | null; edited: boolean; graph: unknown }>;
  }

  async function installed(space: SpaceRef): Promise<Installed> {
    const [agentRows, skillRows] = await withSpaceDb(tenant(space), async (db) => [await listAgents(db), await listSkills(db)] as const);
    const views = await deps.automations.list(space);
    return {
      agents: new Map(agentRows.filter((a) => a.sourcePlugin === MARKET_PLUGIN && a.sourceKey).map((a) => [a.sourceKey!, a])),
      skills: new Map(skillRows.filter((s) => s.sourcePlugin === MARKET_PLUGIN && s.sourceKey).map((s) => [s.sourceKey!, s])),
      automations: new Map(
        views
          .filter((v) => v.automation.sourcePlugin === MARKET_PLUGIN && v.automation.sourceKey)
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

  function triggerOf(key: string): MarketEntryDto["trigger"] {
    const a = automationEntries.get(key);
    if (!a) return null;
    const t = a.graph.nodes.find((n) => n.type === "core.schedule" || n.type === "core.manual" || n.type.endsWith(".trigger") || n.type.includes("trigger"));
    const type = t?.type ?? a.graph.nodes[0]?.type ?? "core.manual";
    const kind = type === "core.schedule" ? "schedule" : type === "core.manual" ? "manual" : "event";
    return { kind, label: t?.label ?? (kind === "manual" ? "Run by hand" : kind === "schedule" ? "On a schedule" : "When something happens") };
  }

  function entryDto(l: Listing, have: Installed, plugins: Map<string, { name: string; enabled: boolean }>): MarketEntryDto {
    const rec = recordOf(have, l.kind, l.key);
    const agent = l.kind === "agent" ? agentEntries.get(l.key) : undefined;
    const skill = l.kind === "skill" ? skillEntries.get(l.key) : undefined;
    const auto = l.kind === "automation" ? automationEntries.get(l.key) : undefined;
    const summary = agent?.summary ?? skill?.summary ?? auto?.summary ?? l.pitch;
    return {
      id: l.key,
      kind: l.kind,
      name: l.title,
      summary,
      pitch: l.pitch,
      description: agent?.description ?? skill?.description ?? auto?.summary ?? summary,
      version: String(l.version),
      pluginId: null,
      needsPlugins: l.needsPlugins,
      tags: l.tags,
      avatarSeed: agent?.avatarSeed ?? null,
      adds: l.adds.map((a) => ({ kind: a.kind, entryId: a.key, name: a.name, inSpace: recordOf(have, a.kind, a.key) !== null })),
      addsText: l.addsText,
      needs: l.needsPlugins.map((id) => ({
        pluginId: id,
        name: plugins.get(id)?.name ?? id,
        enabled: plugins.get(id)?.enabled ?? false,
        bringsIt: false,
      })),
      traits: l.traits ? { ...l.traits, expertise: [...l.traits.expertise] } : null,
      suggested: l.suggested ? { runCapMicrousd: l.suggested.runCapMicrousd, weeklyCapMicrousd: l.suggested.weeklyCapMicrousd } : null,
      trigger: l.kind === "automation" ? triggerOf(l.key) : null,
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
    return entryDto(listingOf(key), await installed(space), pluginFacts(space));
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

  function catalogContent(space: SpaceRef, l: Listing): MarketContent {
    if (l.kind === "agent") {
      const a = agentEntries.get(l.key)!;
      return {
        kind: "agent",
        instructions: a.instructions,
        skills: a.skills.map((k) => ({ entryId: k, name: skillEntries.get(k)?.name ?? skillNameOf(k) })),
        firstMessage: catalog.starters.find((s) => s.agent === l.key)?.firstMessage ?? null,
      };
    }
    if (l.kind === "skill") {
      const s = skillEntries.get(l.key)!;
      return { kind: "skill", description: s.description, body: s.body };
    }
    const x = automationEntries.get(l.key)!;
    const g = graphToDto(x.graph, kindOf(space));
    return {
      kind: "automation",
      nodes: g.nodes,
      edges: g.edges,
      agents: (x.agents ?? []).map((k) => ({ entryId: k, name: agentEntries.get(k)?.name ?? k, avatarSeed: agentEntries.get(k)?.avatarSeed ?? k })),
    };
  }

  async function yoursOf(space: SpaceRef, l: Listing, have: Installed): Promise<MarketContent | null> {
    if (l.kind === "agent") {
      const a = have.agents.get(l.key);
      if (!a) return null;
      const attached = await withSpaceDb(tenant(space), (db) => listAgentSkills(db, a.id));
      return {
        kind: "agent",
        instructions: a.instructions,
        skills: attached.map((s) => ({ entryId: s.sourceKey ?? s.id, name: s.name })),
        firstMessage: catalog.starters.find((s) => s.agent === l.key)?.firstMessage ?? null,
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
        goes: [`${a.name} and your conversation with it`],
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
  function installSetIds(have: Installed, key: string): Map<string, "agent" | "skill" | "automation"> {
    const set = catalog.installSet(key);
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
      const thread = await getThreadByAgent(db, id);
      if (thread) await setThreadArchived(db, thread.id, true);
    });
  }

  const market: Market = {
    async list(space) {
      const have = await installed(space);
      const plugins = pluginFacts(space);
      return catalog.listings.map((l) => entryDto(l, have, plugins));
    },

    async detail(space, key) {
      const l = listingOf(key);
      const have = await installed(space);
      return {
        ...entryDto(l, have, pluginFacts(space)),
        content: catalogContent(space, l),
        yours: await yoursOf(space, l, have),
        removal: await removalOf(space, l, have),
      };
    },

    extras() {
      return {
        starters: catalog.starters.map((s) => ({ entryId: s.agent, blurb: s.blurb, firstMessage: s.firstMessage })),
        team: catalog.team.map((t) => ({ from: t.from, to: t.to, why: t.why })),
      };
    },

    async install(space, key, o = {}) {
      const l = listingOf(key);
      const before = await installed(space);
      const already = recordOf(before, l.kind, key);
      if (already && !o.allowExisting) throw conflict("That is in this space already.", { id: already.id });
      const set = catalog.installSet(key);
      // Agents and skills first, in one transaction; then the automations, which find them.
      await withSpaceTx(tenant(space), async (db) => {
        for (const k of set.skills) await installSkill(db, k);
        for (const k of set.agents) await installAgent(db, k);
      });
      for (const k of set.automations) await deps.automations.install(space, MARKET_PLUGIN, k);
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
      return { entry: entryDto(l, after, pluginFacts(space)), id: self.id, added };
    },

    async undo(space, key, ids, by) {
      listingOf(key);
      const have = await installed(space);
      const allowed = installSetIds(have, key);
      // Automations first (they point at agents), then agents, then skills.
      const order = { automation: 0, agent: 1, skill: 2 } as const;
      const picked = ids
        .map((id) => ({ id, kind: allowed.get(id) }))
        .filter((x): x is { id: string; kind: "agent" | "skill" | "automation" } => x.kind !== undefined)
        .sort((a, b) => order[a.kind] - order[b.kind]);
      for (const p of picked) await removeRecord(space, p.kind, p.id, by);
    },

    async update(space, key, { keepCopy }) {
      const l = listingOf(key);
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
          const e = skillEntries.get(key)!;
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
        const e = agentEntries.get(key)!;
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
        for (const k of e.skills) skills.push((await installSkill(db, k)).skill.id);
        const hash = sourceHash("agent", e);
        await updateAgent(db, a.id, {
          name: e.name,
          description: e.description,
          instructions: e.instructions,
          allowedTools: e.tools,
          avatarSeed: e.avatarSeed,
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
      const l = listingOf(key);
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
        for (const t of lines) {
          const from = have.agents.get(t.from);
          const to = have.agents.get(t.to);
          if (!from || !to) continue;
          // Counted by insert, so a line the space already has is not counted again.
          const res = await db.execute(
            sql`insert into delegation_edges (from_agent_id, to_agent_id) values (${from.id}, ${to.id}) on conflict do nothing returning 1`,
          );
          added += res.rows.length;
        }
      });
      return added;
    },

    async bundleDeps(space, req) {
      const result: Record<string, string> = {};
      await withSpaceTx(tenant(space), async (db) => {
        for (const k of req.skills) if (skillEntries.has(k)) await installSkill(db, k);
        for (const k of req.agents) {
          if (agentEntries.has(k)) result[k] = (await installAgent(db, k)).agent.id;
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
      if (row.sourcePlugin !== MARKET_PLUGIN || !row.sourceKey) return false;
      const e = kind === "agent" ? agentEntries.get(row.sourceKey) : skillEntries.get(row.sourceKey);
      return e ? versionNewer(e.version, row.sourceVersion) : false;
    },
  };
  return market;
}
