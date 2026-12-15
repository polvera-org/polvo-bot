import {
  MAIN_AGENT_REF,
  marketTeamInput,
  marketUndoInput,
  marketUpdateInput,
  type AutomationNode,
  type MarketAddItem,
  type MarketChange,
  type MarketContent,
  type MarketEntryDetail,
  type MarketEntryDto,
  type MarketInstallResult,
  type MarketRemoval,
  checkDelegationLine,
} from "@polvo/shared";

import { OWNER } from "../fixtures";
import {
  addsText,
  catalogEntry,
  installSet,
  marketCatalog,
  marketLead,
  marketStarters,
  marketTeam,
  slugOf,
  type MarketCatalogEntry,
  type MarketInstalledRow,
} from "../fixtures/market";
import { pluginManifests } from "../fixtures/plugins";
import { conflict, HttpError, notFound, parse, route, type MockContext } from "../http";
import {
  T,
  type AgentRow,
  type AutomationRow,
  type EdgeRow,
  type PluginStateRow,
  type RunRow,
  type SessionRow,
  type SkillRow,
} from "../types";
import { mainAgentIdOf, storeMainAgent } from "./settings";
import { inSpace, slugify } from "./util";

/* ---- tables only this domain knows ---- */

/** A newer version of an entry, pretended by the demo states. `id` is `<spaceId>:<entryId>`. */
interface OverrideRow {
  id: string;
  spaceId: string;
  entryId: string;
  version: string;
  whatChanged: string;
  /** Appended to the entry's text when the newer version is taken. */
  addendum: string;
}
const OVERRIDES = "marketOverrides";

/** What was installed, to tell later whether an automation was changed. `id` is the install row id. */
interface SnapshotRow {
  id: string;
  spaceId: string;
  json: string;
}
const SNAPSHOTS = "marketSnapshots";

/** Demo only: the next add fails once. `id` is the space id. */
interface FailRow {
  id: string;
  spaceId: string;
}
const FAILS = "marketFails";

const installsOf = (ctx: MockContext) => ctx.db.table<MarketInstalledRow>(T.marketInstalls);
const overridesOf = (ctx: MockContext) => ctx.db.table<OverrideRow>(OVERRIDES);

/** Dotted versions compared number by number. */
function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

const override = (ctx: MockContext, entryId: string) =>
  overridesOf(ctx).get(`${ctx.space()}:${entryId}`);
const versionOf = (ctx: MockContext, e: MarketCatalogEntry) =>
  override(ctx, e.id)?.version ?? e.version;

/** Rows of the space's own records, by kind. */
function recordOf(ctx: MockContext, e: MarketCatalogEntry, id: string) {
  const table = e.kind === "agent" ? T.agents : e.kind === "skill" ? T.skills : T.automations;
  const row = ctx.db.table<{ id: string; spaceId: string }>(table).get(id);
  return row && row.spaceId === ctx.space() ? row : undefined;
}

/** The install row, unless its record was deleted from the Agents, Skills or Automations screens. */
function installOf(ctx: MockContext, e: MarketCatalogEntry): MarketInstalledRow | undefined {
  const row = installsOf(ctx).get(`${ctx.space()}:${e.id}`);
  if (!row) return undefined;
  if (recordOf(ctx, e, row.installedId)) return row;
  installsOf(ctx).remove(row.id);
  return undefined;
}

/**
 * As the API's `agentSeedIn`: the seed a catalog agent is drawn from. The space's copy's once added
 * (its own, else its slug), else the catalog's, which is what an add saves.
 */
function agentSeedIn(ctx: MockContext, key: string): string {
  const e = catalogEntry(key);
  const row = e ? installOf(ctx, e) : undefined;
  const own = e && row ? (recordOf(ctx, e, row.installedId) as AgentRow | undefined) : undefined;
  if (own) return own.avatarSeed?.trim() || own.slug;
  return e?.avatarSeed?.trim() || slugOf(key);
}

const graphJson = (nodes: AutomationNode[], edges: unknown[]) => JSON.stringify({ nodes, edges });

function isEdited(ctx: MockContext, e: MarketCatalogEntry, row: MarketInstalledRow): boolean {
  const rec = recordOf(ctx, e, row.installedId);
  if (!rec) return false;
  if (e.kind === "automation") {
    const a = rec as AutomationRow;
    const snap = ctx.db.table<SnapshotRow>(SNAPSHOTS).get(row.id);
    return snap ? snap.json !== graphJson(a.nodes, a.edges) : false;
  }
  return (rec as AgentRow | SkillRow).editedSinceInstall === true;
}

function enabledPluginIds(ctx: MockContext): Set<string> {
  return new Set(
    inSpace<PluginStateRow>(ctx, T.pluginStates)
      .filter((s) => s.enabled)
      .map((s) => s.pluginId),
  );
}

function triggerOf(e: MarketCatalogEntry): MarketEntryDto["trigger"] {
  if (e.template.kind !== "automation") return null;
  const node = e.template.automation.nodes.find((n) => n.kind === "trigger");
  if (!node) return null;
  const kind =
    node.type === "core.schedule" ? "schedule" : node.type === "core.manual" ? "manual" : "event";
  return { kind, label: node.label };
}

/**
 * As the API's listing: what adding a routine that asks the main agent adds besides itself in a
 * space with no main agent and no lead (the lead, made the main agent, and its skills the space
 * lacks). Null when it adds no agent.
 */
function leadAddsOf(ctx: MockContext, e: MarketCatalogEntry): MarketAddItem[] | null {
  if (e.template.kind !== "automation" || !asksMain(e.template.automation.nodes)) return null;
  if (installOf(ctx, e) || mainAgentIdOf(ctx)) return null;
  const lead = catalogEntry(marketLead.entryId);
  if (!lead || installOf(ctx, lead)) return null;
  const skills = lead.skillIds.flatMap((k): MarketAddItem[] => {
    const s = catalogEntry(k);
    return s && s.kind === "skill" && !installOf(ctx, s)
      ? [{ kind: "skill", entryId: s.id, name: s.name, inSpace: false, avatarSeed: null }]
      : [];
  });
  return [
    {
      kind: "agent",
      entryId: lead.id,
      name: lead.name,
      inSpace: false,
      avatarSeed: agentSeedIn(ctx, lead.id),
    },
    ...skills,
  ];
}

function toDto(ctx: MockContext, e: MarketCatalogEntry): MarketEntryDto {
  const row = installOf(ctx, e);
  const version = versionOf(ctx, e);
  const installedVersion = row ? (row.version ?? e.version) : null;
  const updateAvailable = !!installedVersion && compareVersions(installedVersion, version) < 0;
  const on = enabledPluginIds(ctx);
  const adds = installSet(e.id).map((id): MarketAddItem => {
    const x = catalogEntry(id) as MarketCatalogEntry;
    return {
      kind: x.kind,
      entryId: x.id,
      name: x.name,
      inSpace: !!installOf(ctx, x),
      avatarSeed: x.kind === "agent" ? agentSeedIn(ctx, x.id) : null,
    };
  });
  const withLead = leadAddsOf(ctx, e);
  if (withLead)
    for (const a of withLead)
      if (!adds.some((x) => x.kind === a.kind && x.entryId === a.entryId)) adds.push(a);
  const leadName = withLead?.[0]?.name;
  return {
    id: e.id,
    kind: e.kind,
    name: e.name,
    summary: e.summary,
    pitch: e.pitch,
    description: e.description,
    version,
    pluginId: e.pluginId,
    needsPlugins: e.needsPlugins,
    tags: e.tags,
    avatarSeed: e.kind === "agent" ? agentSeedIn(ctx, e.id) : null,
    adds,
    addsText: leadName
      ? `${addsText(e.id)} Your space has no main agent, so it also adds ${leadName} as your main agent.`
      : addsText(e.id),
    needs: e.needsPlugins.map((pid) => {
      const m = pluginManifests.find((p) => p.id === pid);
      return {
        pluginId: pid,
        name: m?.name ?? pid,
        enabled: on.has(pid),
        bringsIt: !!m?.contributes.bundles.includes(e.id),
      };
    }),
    traits: e.traits,
    suggested: e.suggested,
    trigger: triggerOf(e),
    whenOn: e.whenOn,
    installed: !!row,
    installedId: row?.installedId ?? null,
    installedVersion,
    edited: row ? isEdited(ctx, e, row) : false,
    updateAvailable,
    whatChanged: updateAvailable ? (override(ctx, e.id)?.whatChanged ?? null) : null,
  };
}

/* ---- adding ---- */

/** Skills before agents before automations. */
const ORDER = { skill: 2, agent: 1, automation: 0 } as const;

function uniqueSlug(taken: Set<string>, base: string): string {
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = slugify(`${base}-${n}`);
  return slug;
}

/** The node list of an automation with bundled agent keys replaced by the ids of the installed agents. */
function resolveNodes(ctx: MockContext, nodes: AutomationNode[]): AutomationNode[] {
  return nodes.map((n) => {
    const key = n.config.agentId;
    if (typeof key !== "string") return n;
    const entry = catalogEntry(key);
    const row = entry ? installOf(ctx, entry) : undefined;
    return row ? { ...n, config: { ...n.config, agentId: row.installedId } } : n;
  });
}

/** Create the record for one entry (its dependencies are already in the space). Returns its id. */
function createRecord(ctx: MockContext, e: MarketCatalogEntry, byOwner: boolean): string {
  const spaceId = ctx.space();
  const now = ctx.now();
  const id = ctx.uuid();
  const version = versionOf(ctx, e);
  const by = {
    createdByKind: "user" as const,
    createdById: OWNER.id,
    createdAt: now,
    updatedAt: now,
  };
  const t = e.template;
  if (t.kind === "agent") {
    const skills = e.skillIds.flatMap((k) => {
      const s = catalogEntry(k);
      const row = s ? installOf(ctx, s) : undefined;
      return row ? [row.installedId] : [];
    });
    const slug = uniqueSlug(
      new Set(inSpace<AgentRow>(ctx, T.agents).map((a) => a.slug)),
      t.agent.slug,
    );
    // As the API: never a second agent of a name the space has ("Ori 2" beside the owner's "Ori").
    const names = new Set(inSpace<AgentRow>(ctx, T.agents).map((a) => a.name.trim().toLowerCase()));
    let name = t.agent.name;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${t.agent.name} ${n}`;
    ctx.db.table<AgentRow>(T.agents).insert({
      id,
      spaceId,
      name,
      slug,
      job: t.agent.job ?? "",
      instructions: t.agent.instructions ?? "",
      harness: null,
      model: null,
      defaultWorkspaceId: null,
      allowedTools: t.agent.allowedTools ?? [],
      skills,
      avatarSeed: t.agent.avatarSeed ?? slug,
      directChat: t.agent.directChat ?? true,
      traits: t.agent.traits ?? [],
      credentialIds: [],
      perRunLimitUsd: t.agent.perRunLimitUsd ?? null,
      weeklyLimitUsd: t.agent.weeklyLimitUsd ?? null,
      canLead: t.agent.canLead ?? false,
      // As the API (#372): the owner's own add works without asking (the mock's user is the
      // owner); a routine's or plugin's need keeps the old rule, on for a core chat agent (#390).
      autonomy: byOwner || (!e.pluginId && (t.agent.directChat ?? true)),
      isBundled: true,
      bundledVersion: version,
      ...by,
    });
  } else if (t.kind === "skill") {
    const name = uniqueSlug(
      new Set(inSpace<SkillRow>(ctx, T.skills).map((s) => s.name)),
      t.skill.name,
    );
    ctx.db.table<SkillRow>(T.skills).insert({
      id,
      spaceId,
      ...t.skill,
      // The mock catalog (CORE_SOURCE) carries no support files, so there are none to copy.
      files: [],
      name,
      isBundled: true,
      bundledVersion: version,
      ...by,
    });
  } else {
    const nodes = resolveNodes(ctx, t.automation.nodes);
    ctx.db.table<AutomationRow>(T.automations).insert({
      id,
      spaceId,
      name: t.automation.name,
      description: t.automation.description,
      enabled: false,
      nodes,
      edges: t.automation.edges,
      installedBy: e.pluginId ?? "market",
      marketEntryId: e.id,
      lastRunAt: null,
      lastRunStatus: null,
      createdAt: now,
      updatedAt: now,
    });
    const rowId = `${spaceId}:${e.id}`;
    ctx.db
      .table<SnapshotRow>(SNAPSHOTS)
      .insert({ id: rowId, spaceId, json: graphJson(nodes, t.automation.edges) });
  }
  installsOf(ctx).insert({
    id: `${spaceId}:${e.id}`,
    spaceId,
    entryId: e.id,
    installedId: id,
    version,
  });
  return id;
}

/**
 * Put an entry, and what comes with it, into the active space as ordinary records. Skills first,
 * then agents, then the entry, so every reference exists when it is made. Used by `POST
 * /market/:id/install` and by switching on a plugin (its bundles). Returns null when the entry
 * itself is already there.
 */
export function installEntry(
  ctx: MockContext,
  entryId: string,
  o: { byOwner?: boolean } = {},
): MarketInstallResult | null {
  const entry = catalogEntry(entryId);
  if (!entry) throw notFound("Market entry");
  if (installOf(ctx, entry)) return null;
  const set = installSet(entryId)
    .map((id) => catalogEntry(id) as MarketCatalogEntry)
    .sort((a, b) => ORDER[b.kind] - ORDER[a.kind]);
  const added: MarketChange[] = [];
  for (const e of set) {
    const had = installOf(ctx, e);
    const id = had ? had.installedId : createRecord(ctx, e, o.byOwner === true);
    const rec = recordOf(ctx, e, id);
    const name = rec && "name" in rec ? String(rec.name) : e.name;
    added.push({
      kind: e.kind,
      entryId: e.id,
      id,
      name: e.kind === "skill" ? e.name : name,
      alreadyHad: !!had,
    });
  }
  if (entry.template.kind === "automation" && asksMain(entry.template.automation.nodes))
    added.push(...mainAgentFor(ctx, entry));
  // The entry first, like the listing says.
  added.sort((a, b) => (a.entryId === entryId ? -1 : b.entryId === entryId ? 1 : 0));
  const first = added.find((c) => c.entryId === entryId) as MarketChange;
  return { entry: toDto(ctx, entry), kind: entry.kind, id: first.id, added };
}

/** A prompt step of the routine asks the space's main agent (`MAIN_AGENT_REF`). */
const asksMain = (nodes: AutomationNode[]): boolean =>
  nodes.some((n) => n.type === "core.prompt_agent" && n.config.agentId === MAIN_AGENT_REF);

/**
 * As the API's `bundleDeps` for a routine that asks the main agent: a space with none, and no
 * bundled lead, gets the catalog lead, made the main agent (Can lead on, the lead's skills); the
 * main agent gets the routine's skills (`giveMainAgentSkills`). A lead the owner already has is
 * left as it is. What it created (the lead and the lead's skills), as changes of the add, so undo
 * takes them back; none when the space had a main agent or a lead.
 */
function mainAgentFor(ctx: MockContext, routine: MarketCatalogEntry): MarketChange[] {
  const out: MarketChange[] = [];
  if (!mainAgentIdOf(ctx)) {
    const lead = catalogEntry(marketLead.entryId);
    if (!lead || installOf(ctx, lead)) return out;
    const made = installEntry(ctx, lead.id);
    if (!made) return out;
    storeMainAgent(ctx, made.id);
    const row = ctx.db.table<AgentRow>(T.agents).get(made.id);
    if (row && !row.canLead) ctx.db.table<AgentRow>(T.agents).update(made.id, { canLead: true });
    out.push(...made.added.filter((c) => !c.alreadyHad));
  }
  giveMainAgentSkills(ctx, routine);
  return out;
}

/**
 * For a ready-made routine added outside the Market (`POST /automations/bundled/.../install`) that
 * asks the main agent: the same steps as an add from the Market (the API's `bundleDeps` serves
 * both). Its skills are added to the space when missing, a space with no main agent and no lead
 * gets the lead made the main agent, and the main agent gets the routine's skills.
 */
export function mainAgentForRoutine(ctx: MockContext, routineKey: string): void {
  const routine = catalogEntry(routineKey);
  if (!routine || routine.kind !== "automation") return;
  for (const k of routine.skillIds) {
    const s = catalogEntry(k);
    if (s?.kind === "skill" && !installOf(ctx, s)) installEntry(ctx, k);
  }
  mainAgentFor(ctx, routine);
}

/** The routine's skills, attached to the space's main agent when it lacks them (none: nothing). */
export function giveMainAgentSkills(ctx: MockContext, routine: { skillIds: string[] }): void {
  const mainId = mainAgentIdOf(ctx);
  const main = mainId ? ctx.db.table<AgentRow>(T.agents).get(mainId) : undefined;
  if (!main) return;
  const skills = routine.skillIds.flatMap((k) => {
    const s = catalogEntry(k);
    const id = s?.kind === "skill" ? installOf(ctx, s)?.installedId : undefined;
    return id && !main.skills.includes(id) ? [id] : [];
  });
  if (skills.length)
    ctx.db.table<AgentRow>(T.agents).update(main.id, { skills: [...main.skills, ...skills] });
}

/**
 * The ids of the main agent's catalog skills (the lead entry's), each added to the space first
 * when it is missing, as `POST /agents/:id/main` attaches them.
 */
export function leadSkillIds(ctx: MockContext): string[] {
  const lead = catalogEntry(marketLead.entryId);
  return (lead?.skillIds ?? []).flatMap((k) => {
    const e = catalogEntry(k);
    if (!e || e.kind !== "skill") return [];
    const id = installOf(ctx, e)?.installedId ?? installEntry(ctx, k)?.id;
    return id ? [id] : [];
  });
}

/**
 * The core agents a plugin needs (GitHub's Vero and Ayan), by entry id, as the API's `bundleDeps`:
 * one in the space is reused; a missing one is added, and each one added gets a line from the
 * main agent (`mainAgentIdOf`, if the space has one). A line that would make a loop or
 * too long a chain is left out. An agent that was there already gets no line: the owner's team
 * is left as they drew it.
 */
export function ensurePluginAgents(ctx: MockContext, entryIds: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const created: string[] = [];
  for (const entryId of entryIds) {
    const entry = catalogEntry(entryId);
    if (!entry || entry.kind !== "agent") continue;
    const had = installOf(ctx, entry);
    const id = had ? had.installedId : installEntry(ctx, entryId)?.id;
    if (!id) continue;
    out[entryId] = id;
    if (!had) created.push(id);
  }
  const lead = mainAgentIdOf(ctx);
  if (!lead) return out;
  const table = ctx.db.table<EdgeRow>(T.edges);
  const current = inSpace<EdgeRow>(ctx, T.edges).map((x) => ({
    fromAgentId: x.fromAgentId,
    toAgentId: x.toAgentId,
  }));
  for (const id of created) {
    const line = { fromAgentId: lead, toAgentId: id };
    if (id === lead) continue;
    if (current.some((x) => x.fromAgentId === lead && x.toAgentId === id)) continue;
    if (checkDelegationLine(current, line)) continue;
    table.insert({ id: ctx.uuid(), spaceId: ctx.space(), ...line, createdAt: ctx.now() });
    current.push(line);
  }
  return out;
}

/* ---- taking out ---- */

function removeRecord(ctx: MockContext, e: MarketCatalogEntry, row: MarketInstalledRow): void {
  const id = row.installedId;
  if (e.kind === "agent") {
    ctx.db.table<AgentRow>(T.agents).remove(id);
    ctx.db.table<EdgeRow>(T.edges).removeWhere((x) => x.fromAgentId === id || x.toAgentId === id);
    // A routine that asks this agent cannot run any more.
    for (const a of inSpace<AutomationRow>(ctx, T.automations))
      if (a.enabled && a.nodes.some((n) => n.config.agentId === id))
        ctx.db.table<AutomationRow>(T.automations).update(a.id, { enabled: false });
  } else if (e.kind === "skill") {
    ctx.db.table<SkillRow>(T.skills).remove(id);
    for (const a of inSpace<AgentRow>(ctx, T.agents))
      if (a.skills.includes(id))
        ctx.db.table<AgentRow>(T.agents).update(a.id, { skills: a.skills.filter((s) => s !== id) });
  } else {
    ctx.db.table<AutomationRow>(T.automations).remove(id);
    ctx.db
      .table<{ id: string; automationId?: string }>(T.automationRuns)
      .removeWhere((r) => r.automationId === id);
  }
  installsOf(ctx).remove(row.id);
  ctx.db.table<SnapshotRow>(SNAPSHOTS).remove(row.id);
}

const sentence = (words: string[]) =>
  words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1] ?? ""}`;

/** What removing an added entry does, in the owner's words. */
function removalOf(
  ctx: MockContext,
  e: MarketCatalogEntry,
  row: MarketInstalledRow,
): MarketRemoval {
  const id = row.installedId;
  const agents = inSpace<AgentRow>(ctx, T.agents);
  const skills = inSpace<SkillRow>(ctx, T.skills);
  if (e.kind === "agent") {
    const mine = agents.find((a) => a.id === id);
    const routines = inSpace<AutomationRow>(ctx, T.automations).filter(
      (a) => a.enabled && a.nodes.some((n) => n.config.agentId === id),
    );
    const kept = (mine?.skills ?? []).flatMap((sid) => {
      const s = skills.find((x) => x.id === sid);
      if (!s) return [];
      const others = agents.filter((a) => a.id !== id && a.skills.includes(sid)).map((a) => a.name);
      return [others.length ? `${s.name} (also used by ${sentence(others)})` : s.name];
    });
    return {
      goes: [
        `${e.name}, and your conversation with it`,
        ...(routines.length
          ? [
              `${sentence(routines.map((r) => r.name))} would be switched off, because it asks ${e.name}`,
            ]
          : []),
      ],
      stays: [
        ...(kept.length ? [`Its skills stay in Skills: ${sentence(kept)}`] : []),
        "Anything it wrote or built is still yours",
      ],
    };
  }
  if (e.kind === "skill") {
    const holders = agents.filter((a) => a.skills.includes(id)).map((a) => a.name);
    return {
      goes: [
        `The skill ${slugOf(e.id)}`,
        ...(holders.length ? [`It is taken off ${sentence(holders)}`] : []),
      ],
      stays: ["The agents themselves"],
    };
  }
  const brought = e.agentIds
    .map((k) => catalogEntry(k))
    .filter((x): x is MarketCatalogEntry => !!x && !!installOf(ctx, x))
    .map((x) => x.name);
  return {
    goes: [`The routine ${e.name}, and the list of its past runs`],
    stays: brought.length
      ? [`${sentence(brought)} and the skills it came with stay`]
      : ["Everything else in this space"],
  };
}

/* ---- reading one listing ---- */

function contentOf(ctx: MockContext, e: MarketCatalogEntry): MarketContent {
  const add = override(ctx, e.id)?.addendum ?? "";
  const t = e.template;
  if (t.kind === "agent") {
    return {
      kind: "agent",
      instructions: `${t.agent.instructions ?? ""}${add}`,
      skills: e.skillIds.map((k) => ({ entryId: k, name: catalogEntry(k)?.name ?? k })),
      firstMessage: marketStarters.find((s) => s.entryId === e.id)?.firstMessage ?? null,
    };
  }
  if (t.kind === "skill") {
    return { kind: "skill", description: t.skill.description, body: `${t.skill.body}${add}` };
  }
  return {
    kind: "automation",
    nodes: t.automation.nodes,
    edges: t.automation.edges,
    agents: e.agentIds.map((k) => {
      const a = catalogEntry(k);
      return { entryId: k, name: a?.name ?? k, avatarSeed: agentSeedIn(ctx, k) };
    }),
  };
}

function yoursOf(
  ctx: MockContext,
  e: MarketCatalogEntry,
  row: MarketInstalledRow,
): MarketContent | null {
  const rec = recordOf(ctx, e, row.installedId);
  if (!rec) return null;
  if (e.kind === "agent") {
    const a = rec as AgentRow;
    const skills = inSpace<SkillRow>(ctx, T.skills);
    return {
      kind: "agent",
      instructions: a.instructions,
      skills: a.skills.map((sid) => ({
        entryId: sid,
        name: skills.find((s) => s.id === sid)?.name ?? "A skill",
      })),
      firstMessage: null,
    };
  }
  if (e.kind === "skill") {
    const s = rec as SkillRow;
    return { kind: "skill", description: s.description, body: s.body };
  }
  const a = rec as AutomationRow;
  return { kind: "automation", nodes: a.nodes, edges: a.edges, agents: [] };
}

function detailOf(ctx: MockContext, e: MarketCatalogEntry): MarketEntryDetail {
  const row = installOf(ctx, e);
  return {
    ...toDto(ctx, e),
    content: contentOf(ctx, e),
    yours: row ? yoursOf(ctx, e, row) : null,
    removal: row ? removalOf(ctx, e, row) : null,
  };
}

/* ---- updating ---- */

/** Keep the owner's version as a separate copy of its own, before the catalog's replaces it. */
function keepCopy(ctx: MockContext, e: MarketCatalogEntry, row: MarketInstalledRow): string | null {
  const rec = recordOf(ctx, e, row.installedId);
  if (!rec) return null;
  const now = ctx.now();
  const id = ctx.uuid();
  if (e.kind === "agent") {
    const a = rec as AgentRow;
    const slug = uniqueSlug(
      new Set(inSpace<AgentRow>(ctx, T.agents).map((x) => x.slug)),
      `${a.slug}-my-version`,
    );
    ctx.db.table<AgentRow>(T.agents).insert({
      ...a,
      id,
      slug,
      name: `${a.name} (my version)`,
      isBundled: false,
      bundledVersion: null,
      editedSinceInstall: false,
      createdAt: now,
      updatedAt: now,
    });
  } else if (e.kind === "skill") {
    const s = rec as SkillRow;
    const name = uniqueSlug(
      new Set(inSpace<SkillRow>(ctx, T.skills).map((x) => x.name)),
      `${s.name}-my-version`,
    );
    ctx.db.table<SkillRow>(T.skills).insert({
      ...s,
      id,
      name,
      isBundled: false,
      bundledVersion: null,
      editedSinceInstall: false,
      createdAt: now,
      updatedAt: now,
    });
  } else {
    const a = rec as AutomationRow;
    ctx.db.table<AutomationRow>(T.automations).insert({
      ...a,
      id,
      name: `${a.name} (my version)`,
      enabled: false,
      installedBy: null,
      marketEntryId: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  return id;
}

function applyUpdate(ctx: MockContext, e: MarketCatalogEntry, row: MarketInstalledRow): void {
  const now = ctx.now();
  const version = versionOf(ctx, e);
  const add = override(ctx, e.id)?.addendum ?? "";
  const t = e.template;
  if (t.kind === "agent") {
    ctx.db.table<AgentRow>(T.agents).update(row.installedId, {
      name: t.agent.name,
      job: t.agent.job ?? "",
      instructions: `${t.agent.instructions ?? ""}${add}`,
      traits: t.agent.traits ?? [],
      bundledVersion: version,
      editedSinceInstall: false,
      updatedAt: now,
    });
  } else if (t.kind === "skill") {
    ctx.db.table<SkillRow>(T.skills).update(row.installedId, {
      description: t.skill.description,
      body: `${t.skill.body}${add}`,
      bundledVersion: version,
      editedSinceInstall: false,
      updatedAt: now,
    });
  } else {
    const nodes = resolveNodes(ctx, t.automation.nodes);
    ctx.db
      .table<AutomationRow>(T.automations)
      .update(row.installedId, { nodes, edges: t.automation.edges, updatedAt: now });
    ctx.db
      .table<SnapshotRow>(SNAPSHOTS)
      .update(row.id, { json: graphJson(nodes, t.automation.edges) });
  }
  installsOf(ctx).update(row.id, { version });
}

/* ---- demo states ---- */

const DEMO_SCENARIOS = [
  "empty",
  "some",
  "update",
  "edited-update",
  "needs-plugin",
  "add-fails",
  "all",
] as const;

function purge(ctx: MockContext): void {
  for (const row of inSpace<MarketInstalledRow>(ctx, T.marketInstalls)) {
    const e = catalogEntry(row.entryId);
    if (e) removeRecord(ctx, e, row);
    else installsOf(ctx).remove(row.id);
  }
  overridesOf(ctx).removeWhere((o) => o.spaceId === ctx.space());
  ctx.db.table<FailRow>(FAILS).remove(ctx.space());
}

function setPlugin(ctx: MockContext, pluginId: string, enabled: boolean): void {
  const id = `${ctx.space()}:${pluginId}`;
  const table = ctx.db.table<PluginStateRow>(T.pluginStates);
  const had = table.get(id);
  if (had) table.update(id, { enabled, enabledAt: enabled ? (had.enabledAt ?? ctx.now()) : null });
  else
    table.insert({
      id,
      spaceId: ctx.space(),
      pluginId,
      enabled,
      enabledAt: enabled ? ctx.now() : null,
      config: {},
    });
}

function runScenario(ctx: MockContext, scenario: (typeof DEMO_SCENARIOS)[number]): void {
  const spaceId = ctx.space();
  const newer = (entryId: string, whatChanged: string, addendum: string) =>
    overridesOf(ctx).insert({
      id: `${spaceId}:${entryId}`,
      spaceId,
      entryId,
      // One above the catalog's own version.
      version: String(Number(catalogEntry(entryId)?.version ?? "1") + 1),
      whatChanged,
      addendum,
    });
  if (scenario === "empty") return purge(ctx);
  if (scenario === "all") {
    for (const e of marketCatalog) {
      if (e.needsPlugins.every((p) => enabledPluginIds(ctx).has(p))) installEntry(ctx, e.id);
    }
    return;
  }
  if (scenario === "add-fails") {
    if (!ctx.db.table<FailRow>(FAILS).get(spaceId))
      ctx.db.table<FailRow>(FAILS).insert({ id: spaceId, spaceId });
    return;
  }
  if (scenario === "needs-plugin") {
    const triage = catalogEntry("agent.support-triage");
    const row = triage ? installOf(ctx, triage) : undefined;
    if (triage && row) removeRecord(ctx, triage, row);
    setPlugin(ctx, "slack", false);
    return;
  }
  if (scenario === "some") {
    purge(ctx);
    for (const id of ["core/juno", "core/scout", "core/plan-my-day"]) installEntry(ctx, id);
    return;
  }
  if (scenario === "update") {
    installEntry(ctx, "core/scout");
    overridesOf(ctx).remove(`${spaceId}:core/scout`);
    newer(
      "core/scout",
      "Mila now says how sure it is about each source.",
      "\n\nAfter each source, say how sure you are about it: sure, probably, or unsure.",
    );
    return;
  }
  // edited-update: a skill the owner changed, and a newer version in the catalog.
  installEntry(ctx, "core/house-voice");
  const skill = catalogEntry("core/house-voice");
  const row = skill ? installOf(ctx, skill) : undefined;
  if (row) {
    const rec = ctx.db.table<SkillRow>(T.skills).get(row.installedId);
    if (rec && !rec.editedSinceInstall)
      ctx.db.table<SkillRow>(T.skills).update(rec.id, {
        body: `${rec.body}\n\n- Always end with a thank-you line.`,
        editedSinceInstall: true,
        updatedAt: ctx.now(),
      });
  }
  overridesOf(ctx).remove(`${spaceId}:core/house-voice`);
  newer(
    "core/house-voice",
    "Shorter rules, and an example of a good opening line.",
    '\n\n## Example\nA good opening line: "Here is the short version."',
  );
}

/* ---- routes ---- */

const entryOf = (ctx: MockContext): MarketCatalogEntry => {
  const e = catalogEntry(ctx.params.id ?? "");
  if (!e) throw notFound("Market entry");
  return e;
};

export const routes = [
  route("GET", "/market", (ctx) => ({ items: marketCatalog.map((e) => toDto(ctx, e)) })),

  route("GET", "/market/extras", () => ({ starters: marketStarters, team: marketTeam })),

  route("GET", "/market/:id", (ctx) => detailOf(ctx, entryOf(ctx))),

  route(
    "POST",
    "/market/:id/install",
    (ctx) => {
      const e = entryOf(ctx);
      const fails = ctx.db.table<FailRow>(FAILS);
      if (fails.get(ctx.space())) {
        fails.remove(ctx.space());
        throw new HttpError(
          "upstream_error",
          `Couldn't add ${e.name} just now. Nothing was added.`,
        );
      }
      const res = installEntry(ctx, e.id, { byOwner: true });
      if (!res) throw conflict(`${e.name} is already in this space`);
      return res;
    },
    201,
  ),

  route("POST", "/market/:id/undo", (ctx) => {
    entryOf(ctx);
    const v = parse(marketUndoInput, ctx.body);
    for (const row of inSpace<MarketInstalledRow>(ctx, T.marketInstalls)) {
      const e = catalogEntry(row.entryId);
      if (e && v.ids.includes(row.installedId)) removeRecord(ctx, e, row);
    }
    return undefined;
  }),

  route("POST", "/market/:id/update", (ctx) => {
    const e = entryOf(ctx);
    const v = parse(marketUpdateInput, ctx.body);
    const dto = toDto(ctx, e);
    const row = installOf(ctx, e);
    if (!row) throw conflict(`${e.name} is not in this space`);
    if (!dto.updateAvailable) throw conflict(`There is nothing newer than your ${e.name}`);
    const copyId = v.keepCopy && dto.edited ? keepCopy(ctx, e, row) : null;
    applyUpdate(ctx, e, row);
    return { entry: toDto(ctx, e), copyId };
  }),

  route("DELETE", "/market/:id", (ctx) => {
    const e = entryOf(ctx);
    const row = installOf(ctx, e);
    if (!row) throw conflict(`${e.name} is not in this space`);
    if (e.kind === "agent") {
      const mine = new Set(
        ctx.db
          .table<SessionRow>(T.sessions)
          .where((s) => s.agentId === row.installedId)
          .map((s) => s.id),
      );
      const busy = ctx.db
        .table<RunRow>(T.runs)
        .where(
          (r) => mine.has(r.sessionId) && !["succeeded", "failed", "canceled"].includes(r.status),
        );
      if (busy.length > 0)
        throw conflict(`${e.name} is working right now. Stop its run first, then take it out.`);
    }
    const removal = removalOf(ctx, e, row);
    removeRecord(ctx, e, row);
    return { entry: toDto(ctx, e), removal };
  }),

  /** Let the added bundled agents hand work to each other, as the catalog suggests. */
  route("POST", "/market/team", (ctx) => {
    const v = parse(marketTeamInput, ctx.body);
    const idOf = (key: string) => {
      const e = catalogEntry(key);
      return e ? installOf(ctx, e)?.installedId : undefined;
    };
    const table = ctx.db.table<EdgeRow>(T.edges);
    const have = inSpace<EdgeRow>(ctx, T.edges);
    let added = 0;
    for (const line of marketTeam) {
      if (
        v.entryIds.length > 0 &&
        !(v.entryIds.includes(line.from) && v.entryIds.includes(line.to))
      )
        continue;
      const from = idOf(line.from);
      const to = idOf(line.to);
      if (!from || !to) continue;
      if (have.some((x) => x.fromAgentId === from && x.toAgentId === to)) continue;
      table.insert({
        id: ctx.uuid(),
        spaceId: ctx.space(),
        fromAgentId: from,
        toAgentId: to,
        createdAt: ctx.now(),
      });
      added++;
    }
    return { added };
  }),

  /** Mock only: put the space in one of the states the marketplace can show. */
  route("POST", "/market/demo", (ctx) => {
    const body = (typeof ctx.body === "object" && ctx.body !== null ? ctx.body : {}) as {
      scenario?: unknown;
    };
    const scenario = DEMO_SCENARIOS.find((s) => s === body.scenario);
    if (!scenario) throw conflict("Unknown demo state");
    runScenario(ctx, scenario);
    return undefined;
  }),
];
