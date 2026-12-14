// The marketplace over `@polvo/bundles`' catalog (architecture 10) and the bundles of the plugins
// switched on in the space (research's editor, skills and digest routine). Adding copies an entry
// into the space as ordinary records carrying where they came from: `source_plugin` ("bundles" for
// the core catalog, the plugin id otherwise), `source_key`, `source_version`, `source_hash`, and a
// `content_hash` the API recomputes on every save, so "edited" is `content_hash <> source_hash`.
// Automations go through `@polvo/automations`, which calls back into `bundleDeps` here (core) or
// the composition's plugin installer for the agents and skills.
import { randomUUID } from "node:crypto";

import { sourceHash } from "@polvo/bundles";
import type { Listing } from "@polvo/bundles";
import { inAgentsTx, withAgents } from "@polvo/db";
import type { Agent, AgentOps } from "@polvo/db";
import type { Bundle, SpaceRef } from "@polvo/kernel";
import type { MarketChange, MarketEntryDetail, MarketEntryDto, MarketExtras, MarketRemoval } from "@polvo/shared";
import { checkDelegationLine } from "@polvo/shared";

import { auditAutonomy, autonomyByDefault } from "../agent-autonomy.js";
import type { AgentCreator } from "../agent-autonomy.js";
import type { ApiDeps } from "../deps.js";
import { ApiError, conflict, notFound } from "../http/errors.js";
import {
  catalogContent,
  entryDto,
  entryNow,
  installSetIds,
  installed,
  mainAgentKeyOf,
  pluginFacts,
  recordOf,
  removalOf,
  yoursOf,
} from "./entries.js";
import type { MarketCtx } from "./entries.js";
import { agentSlugOf, liveEdges, rehashAgent, versionNewer } from "./hashes.js";
import { bundledAgentInstaller, drawLeadLines, installAgent, installSkill, removeRecord, updateSkillFromSource } from "./install.js";
import { MARKET_PLUGIN, coreSource, pluginListings, pluginSource } from "./sources.js";
import type { Source } from "./sources.js";

// What other files import from here.
export {
  agentContentHash,
  agentSlugOf,
  liveEdges,
  rehashAgent,
  rehashSkill,
  skillContentHash,
  skillKeysOf,
  skillNameOf,
} from "./hashes.js";
export { createBundledAgents, installPluginBundleDeps } from "./plugin-deps.js";
export { MARKET_PLUGIN, pluginSource } from "./sources.js";
export type { Source } from "./sources.js";

export interface Market {
  list(space: SpaceRef): Promise<MarketEntryDto[]>;
  detail(space: SpaceRef, key: string): Promise<MarketEntryDetail>;
  extras(): MarketExtras;
  /**
   * Adds the entry and what it needs. 409 when the entry itself is in the space already. `by`, the
   * person adding it, decides "Work without asking" on each agent it creates (`autonomyByDefault`).
   */
  install(space: SpaceRef, key: string, o: { allowExisting?: boolean; by: AgentCreator }): Promise<{ entry: MarketEntryDto; id: string; added: MarketChange[] }>;
  /** Takes back records an add just created. Only ids that belong to the entry's install set. */
  undo(space: SpaceRef, key: string, ids: string[], by: { userId: string }): Promise<void>;
  /** `keepCopy`: the copy is a new agent of `by`'s, its "Work without asking" from `autonomyByDefault`. */
  update(space: SpaceRef, key: string, o: { keepCopy: boolean; by: AgentCreator }): Promise<{ entry: MarketEntryDto; copyId: string | null }>;
  remove(space: SpaceRef, key: string, by: { userId: string }): Promise<{ entry: MarketEntryDto; removal: MarketRemoval }>;
  team(space: SpaceRef, entryIds: string[]): Promise<number>;
  /** The catalog's team lines between the ready-made agents this space has, as agent ids. */
  suggestedTeam(space: SpaceRef): Promise<{ fromAgentId: string; toAgentId: string; why: string }[]>;
  /**
   * For `createAutomations({ bundleDeps })`: installs an automation's agents and skills. Core
   * agents it adds for a plugin (`req.pluginId` a plugin's, or `forPlugin`: GitHub's Ayan and
   * Vero) get a line from the main agent, when the delegation rule allows one. `core/lead` is
   * the space's main agent (`getMainAgent`); it is installed only when the space has none.
   * `mainAgent` (a routine that asks the main agent by reference): a space with no main agent and
   * no bundled lead gets the catalog lead, made the main agent as setup does; a lead the owner
   * already has is left as it is (its Can lead and direct chat are the owner's). The main agent,
   * when there is one, gets `skills`. A core agent the owner deleted is never created again here
   * (only their own add from the Market does that, #100): it comes back in `deleted`, by name.
   * `install: false` finds what is there the same way and writes nothing (the update preview).
   */
  bundleDeps(
    space: SpaceRef,
    req: { pluginId: string; key: string; agents: string[]; skills: string[]; mainAgent?: boolean; install?: boolean; by?: AgentCreator },
    o?: { forPlugin?: boolean },
  ): Promise<{ agents: Record<string, string>; deleted: Record<string, string> }>;
  /**
   * Makes the agent the space's main agent (`POST /api/agents/:id/main`): stores it, turns Can
   * lead on and attaches the catalog lead's skills it lacks (installing them when missing). The
   * agent that was main before keeps its skills and Can lead. 409 for a deleted agent or one with
   * direct chat off. A second call for the same agent changes nothing.
   */
  makeMain(space: SpaceRef, agentId: string): Promise<void>;
  /**
   * For `createAutomations({ refreshSkills })` (#643): brings the installed copies of a bundled
   * automation's skills up to their source, as Update does. An untouched copy with a newer version
   * takes it (`updated`, by key); a copy the owner edited is left as it is (`edited`, by name). A
   * skill not in the space, or already current, is skipped. A source not on in the space: nothing.
   */
  refreshSkills(space: SpaceRef, req: { pluginId: string; skills: string[] }): Promise<{ updated: string[]; edited: string[] }>;
  /** Whether a bundled record has a newer version in the catalog (or its plugin's bundle). */
  updateAvailable(kind: "agent" | "skill", row: { sourcePlugin: string | null; sourceKey: string | null; sourceVersion: string | null }): boolean;
}

export function createMarket(deps: Pick<ApiDeps, "catalog" | "automations" | "kernel" | "redactor">): Market {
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
      // ignore: the space is not open, so no plugin is on in it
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

  const c: MarketCtx = { deps, sourcesOf, find };

  /** The catalog lead's key for a core routine that asks the main agent, else null (`mainAgentKeyOf`). */
  const leadKeyOf = (src: Source, key: string): string | null => mainAgentKeyOf(c, src, key);

  /** The catalog lead's skill keys: what making an agent the main agent attaches. */
  const leadSkillKeys = (leadKey: string): string[] => core.agents.get(leadKey)?.skills ?? [];

  /**
   * Makes the agent the space's main agent: stores it, turns Can lead on and attaches the catalog
   * lead's skills it lacks (installing them when missing). The one rule for `makeMain` and for the
   * lead a routine installs.
   */
  async function makeMainIn(tx: AgentOps, a: Agent): Promise<void> {
    if (a.deletedAt) throw conflict("That agent was deleted, so it cannot be the main agent.");
    if (!a.directChat)
      throw conflict("Turn on direct chat for this agent first: the main agent is one you chat with.");
    await tx.setMainAgent(a.id);
    if (!a.canLead) await tx.updateAgent(a.id, { canLead: true });
    const lead = catalog.lead ? core.agents.get(catalog.lead.agent) : undefined;
    await addSkills(tx, a.id, lead?.skills ?? []);
  }

  /** Attaches the core skills `keys` the agent lacks (installing them when missing), then rehashes it. */
  async function addSkills(tx: AgentOps, agentId: string, keys: string[]): Promise<void> {
    const have = (await tx.listAgentSkills(agentId)).map((s) => s.id);
    const skills = [...have];
    for (const k of keys) {
      if (!core.skills.has(k)) continue;
      const { skill } = await installSkill(tx, core, k);
      if (!skills.includes(skill.id)) skills.push(skill.id);
    }
    if (skills.length !== have.length) await tx.setAgentSkills(agentId, skills);
    await rehashAgent(tx, agentId);
  }

  /**
   * The space's main agent when `key` is the catalog lead (`core/lead`) needed by something else
   * (a routine, a plugin): that key stands for the main agent, whatever it is (packages/bundles
   * README). Null otherwise, and when the space has no main agent: then the lead is installed.
   */
  async function leadStandIn(tx: AgentOps, src: Source, key: string): Promise<Agent | null> {
    if (src.plugin !== MARKET_PLUGIN || !catalog.lead || key !== catalog.lead.agent) return null;
    return tx.getMainAgent();
  }

  const market: Market = {
    async list(space) {
      const have = await installed(c, space);
      const plugins = pluginFacts(c, space);
      return sourcesOf(space).flatMap((src) => src.listings.map((l) => entryDto(src, l, have, plugins, leadKeyOf(src, l.key))));
    },

    async detail(space, key) {
      const { src, listing } = find(space, key);
      const have = await installed(c, space);
      return {
        ...entryDto(src, listing, have, pluginFacts(c, space), leadKeyOf(src, key)),
        content: catalogContent(c, space, src, listing, have),
        yours: await yoursOf(c, space, src, listing, have),
        removal: await removalOf(space, listing, have),
      };
    },

    extras() {
      return {
        starters: catalog.starters.map((s) => ({ entryId: s.agent, blurb: s.blurb, firstMessage: s.firstMessage })),
        team: catalog.team.map((t) => ({ from: t.from, to: t.to, why: t.why })),
      };
    },

    async install(space, key, o) {
      const { src, listing: l } = find(space, key);
      const before = await installed(c, space);
      const already = recordOf(before, l.kind, key);
      if (already && !o.allowExisting) throw conflict("That is in this space already.", { id: already.id });
      const set = src.installSet(key);
      // A catalog agent names no harness ("polvo picks"): the person adding it decides.
      const on = autonomyByDefault(deps, space, null, o.by);
      // Agents and skills first, in one transaction; then the automations, which find them.
      await inAgentsTx(space, async (tx) => {
        for (const k of set.skills) await installSkill(tx, src, k);
        for (const k of set.agents) {
          // A routine's main agent is the space's own: no second one is added beside it.
          if (k !== key && (await leadStandIn(tx, src, k))) continue;
          const r = await installAgent(tx, src, k, () => on);
          if (r.created && on) await auditAutonomy(tx, deps, o.by.userId, r.agent.id, true, null);
        }
      });
      // The person adding it: a lead a routine needs comes in as their act too (`bundleDeps`).
      for (const k of set.automations) await deps.automations.install(space, src.plugin, k, { by: o.by });
      const after = await installed(c, space);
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
      // The lead a routine that asks the main agent created, in a space that had none, and the
      // lead's skills that came with it: undo takes back exactly what the add created.
      const lead = leadKeyOf(src, key);
      if (lead && !set.agents.includes(lead) && !recordOf(before, "agent", lead) && recordOf(after, "agent", lead)) {
        push("agent", lead);
        for (const k of leadSkillKeys(lead))
          if (!set.skills.includes(k) && !recordOf(before, "skill", k)) push("skill", k);
      }
      for (const k of set.automations) if (k !== key) push("automation", k);
      const self = recordOf(after, l.kind, key);
      if (!self) throw new ApiError("internal", "The entry was not added.");
      return { entry: entryDto(src, l, after, pluginFacts(c, space), lead), id: self.id, added };
    },

    async undo(space, key, ids, by) {
      const { src } = find(space, key);
      const have = await installed(c, space);
      const allowed = installSetIds(src, have, key);
      // A routine that asks the main agent may have created the lead, with its skills.
      const lead = leadKeyOf(src, key);
      const leadRow = lead ? have.agents.get(lead) : undefined;
      if (lead && leadRow) {
        allowed.set(leadRow.id, "agent");
        for (const k of leadSkillKeys(lead)) {
          const s = have.skills.get(k);
          if (s) allowed.set(s.id, "skill");
        }
      }
      // Automations first (they point at agents), then agents, then skills.
      const order = { automation: 0, agent: 1, skill: 2 } as const;
      const picked = ids
        .map((id) => ({ id, kind: allowed.get(id) }))
        .filter((x): x is { id: string; kind: "agent" | "skill" | "automation" } => x.kind !== undefined)
        .sort((a, b) => order[a.kind] - order[b.kind]);
      for (const p of picked) await removeRecord(c, space, p.kind, p.id, by);
    },

    async update(space, key, { keepCopy, by }) {
      const { src, listing: l } = find(space, key);
      const have = await installed(c, space);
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
        await deps.automations.updateFromSource(space, rec.id, { force: true, by });
        return { entry: await entryNow(c, space, key), copyId };
      }

      await inAgentsTx(space, async (tx) => {
        if (l.kind === "skill") {
          const s = have.skills.get(key)!;
          const e = src.skills.get(key)!;
          if (keepCopy) {
            const copy = await tx.createSkill({
              name: `${s.name}-copy-${randomUUID().slice(0, 4)}`,
              description: s.description,
              body: s.body,
              files: (s.files as { path: string; content: string }[] | null) ?? [],
            });
            copyId = copy.id;
          }
          await updateSkillFromSource(tx, s.id, e);
          return;
        }
        const a = have.agents.get(key)!;
        const e = src.agents.get(key)!;
        if (keepCopy) {
          const skillIds = (await tx.listAgentSkills(a.id)).map((s) => s.id);
          // A new agent of the person keeping it: the default rule on the old one's harness, and
          // never more than the agent it copies (one the owner turned off is copied off; a
          // member's copy asks until the owner turns it on).
          const autonomy = a.autonomy && autonomyByDefault(deps, space, a.harness, by);
          const copy = await tx.createAgent({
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
            ...(autonomy ? { autonomy: true } : {}),
          });
          await tx.setAgentSkills(copy.id, skillIds);
          if (autonomy) await auditAutonomy(tx, deps, by.userId, copy.id, true, a.harness);
          copyId = copy.id;
        }
        const skills = [];
        for (const k of e.skills) if (src.skills.has(k)) skills.push((await installSkill(tx, src, k)).skill.id);
        // The name and the look are the owner's: an update brings new behaviour, never renames
        // the agent or redraws it (the main agent was named and dressed at setup). The hashes
        // take the kept name and look, so the copy reads as unedited after the update.
        // (A null seed hashes as "", the way `agentContentHash` does.)
        const hash = sourceHash("agent", { ...e, name: a.name, avatarSeed: a.avatarSeed ?? "" });
        await tx.updateAgent(a.id, {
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
        await tx.setAgentSkills(a.id, skills);
      });
      return { entry: await entryNow(c, space, key), copyId };
    },

    async remove(space, key, by) {
      const { listing: l } = find(space, key);
      const have = await installed(c, space);
      const rec = recordOf(have, l.kind, key);
      if (!rec) throw notFound("That entry in this space");
      const removal = (await removalOf(space, l, have))!;
      await removeRecord(c, space, l.kind, rec.id, by);
      return { entry: await entryNow(c, space, key), removal };
    },

    async team(space, entryIds) {
      const have = await installed(c, space);
      const keys = entryIds.filter((k) => have.agents.has(k));
      const lines = catalog.teamFor(keys);
      let added = 0;
      await inAgentsTx(space, async (tx) => {
        await tx.lockDelegationLines();
        const current = await liveEdges(tx);
        for (const t of lines) {
          const from = have.agents.get(t.from);
          const to = have.agents.get(t.to);
          if (!from || !to) continue;
          const line = { fromAgentId: from.id, toAgentId: to.id };
          // The same rule as `PUT /team/edges`: a line that would make a loop or too long a chain
          // with what the owner drew is left out, never forced in.
          if (current.some((x) => x.fromAgentId === from.id && x.toAgentId === to.id)) continue;
          if (checkDelegationLine(current, line)) continue;
          await tx.addDelegationEdge(from.id, to.id);
          current.push(line);
          added += 1;
        }
      });
      return added;
    },

    async suggestedTeam(space) {
      const have = await installed(c, space);
      return catalog.teamFor([...have.agents.keys()]).flatMap((t) => {
        const from = have.agents.get(t.from);
        const to = have.agents.get(t.to);
        return from && to ? [{ fromAgentId: from.id, toAgentId: to.id, why: t.why }] : [];
      });
    },

    async bundleDeps(space, req, o = {}) {
      // "Work without asking" on each agent it creates: `req.by`'s act, or GitHub's tools (#390).
      const add = bundledAgentInstaller(deps, space, core, o.forPlugin ? "plugin tool" : req.by);
      const result: Record<string, string> = {};
      const deleted: Record<string, string> = {};
      const write = req.install !== false;
      await (write ? inAgentsTx : withAgents)(space, async (tx) => {
        if (write) for (const k of req.skills) if (core.skills.has(k)) await installSkill(tx, core, k);
        /** Core agents this call created: a plugin's join the team under the main agent. */
        const created: string[] = [];
        for (const k of req.agents) {
          const main = await leadStandIn(tx, core, k);
          if (main) {
            // `core/lead` is the space's main agent: the routine asks it, and none is installed.
            result[k] = main.id;
          } else if (core.agents.has(k)) {
            const live = await tx.findAgentBySource(core.plugin, k);
            const gone = live ? null : await tx.findDeletedAgentBySource(core.plugin, k);
            if (live) result[k] = live.id;
            else if (gone) deleted[k] = gone.name;
            else if (write) {
              const r = await add(tx, k);
              result[k] = r.agent.id;
              if (r.created) created.push(r.agent.id);
            }
          } else {
            const row = await tx.findAgentByKey(k);
            if (row) result[k] = row.id;
          }
        }
        if (created.length && (req.pluginId !== MARKET_PLUGIN || o.forPlugin))
          await drawLeadLines(tx, created);
        if (req.mainAgent && write) {
          // The routine asks the main agent when it runs: nothing to swap, but the space needs
          // one, and it needs the routine's skills.
          let main = await tx.getMainAgent();
          const leadKey = catalog.lead?.agent;
          // Only a lead this call creates is made the main agent. One the owner already has (Can
          // lead or direct chat turned off: why the space has no main agent) is never changed by
          // adding a routine: the step then fails with NO_MAIN_AGENT, and the routine says so.
          // A lead the owner deleted stays deleted, as any agent (#100).
          if (
            !main &&
            leadKey &&
            core.agents.has(leadKey) &&
            !(await tx.findAgentBySource(core.plugin, leadKey)) &&
            !(await tx.findDeletedAgentBySource(core.plugin, leadKey))
          ) {
            const made = await add(tx, leadKey);
            if (made.created) {
              await makeMainIn(tx, made.agent);
              main = made.agent;
            }
          }
          if (main) await addSkills(tx, main.id, req.skills);
        }
      });
      return { agents: result, deleted };
    },

    async makeMain(space, agentId) {
      await inAgentsTx(space, async (tx) => {
        const a = await tx.getAgent(agentId);
        if (!a) throw notFound("That agent");
        await makeMainIn(tx, a);
      });
    },

    async refreshSkills(space, req) {
      const src = sourcesOf(space).find((s) => s.plugin === req.pluginId);
      const updated: string[] = [];
      const edited: string[] = [];
      if (!src) return { updated, edited };
      await inAgentsTx(space, async (tx) => {
        for (const key of req.skills) {
          const e = src.skills.get(key);
          const s = e ? await tx.findSkillBySource(src.plugin, key) : null;
          if (!e || !s || !versionNewer(e.version, s.sourceVersion)) continue;
          if (s.sourceHash !== s.contentHash) {
            edited.push(s.name);
            continue;
          }
          await updateSkillFromSource(tx, s.id, e);
          updated.push(key);
        }
      });
      return { updated, edited };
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
