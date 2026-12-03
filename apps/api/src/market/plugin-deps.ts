// A plugin's own bundle: agents and skills (H-20, moved from compose).
import type { BundledAgent, BundledSkill } from "@polvo/bundles";
import { inAgentsTx, isUniqueViolation } from "@polvo/db";
import type { AgentOps } from "@polvo/db";
import type { Bundle, BundledAgentService, Kernel, SpaceRef } from "@polvo/kernel";

import { freeAgentName } from "./hashes.js";
import { MARKET_PLUGIN } from "./sources.js";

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

  async function skill(tx: AgentOps, e: BundledSkill): Promise<string> {
    const existing = await tx.findSkillBySource(req.pluginId, e.key);
    if (existing) return existing.id;
    const base = (e.key.split("/").pop() ?? e.key).toLowerCase().replace(/[^a-z0-9]+/g, "-");
    for (let n = 1; n < 20; n++) {
      try {
        const row = await tx.attempt(() =>
          tx.createSkill({
            name: n === 1 ? base : `${base}-${n}`,
            description: e.description,
            body: e.body,
            files: e.files ?? [],
            sourcePlugin: req.pluginId,
            sourceKey: e.key,
            sourceVersion: String(e.version),
          }),
        );
        return row.id;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error(`No free name for the skill "${base}".`);
  }

  async function agent(tx: AgentOps, e: BundledAgent): Promise<string> {
    const existing = await tx.findAgentBySource(req.pluginId, e.key);
    if (existing) return existing.id;
    const skillIds: string[] = [];
    for (const k of e.skills) {
      const s = skillEntries.get(k);
      if (s) skillIds.push(await skill(tx, s));
    }
    // As a core install: never a second live agent of the same name.
    const name = await freeAgentName(tx, e.name);
    const base = pluginAgentSlug(name);
    for (let n = 1; n < 20; n++) {
      try {
        return await tx.attempt(async () => {
          const row = await tx.createAgent({
            name,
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
          await tx.setAgentSkills(row.id, skillIds);
          return row.id;
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error(`No free name for the agent "${name}".`);
  }

  await inAgentsTx(space, async (tx) => {
    for (const k of req.skills) {
      const e = skillEntries.get(k);
      if (e) await skill(tx, e);
    }
    for (const k of req.agents) {
      if (out[k]) continue;
      const e = agentEntries.get(k);
      if (e) out[k] = await agent(tx, e);
    }
  });
  return out;
}

/**
 * `BundledAgents` (contract G2): a plugin's tool needs its bundled agent (or a core one: GitHub's Vero) but has
 * no install step, so it asks for it by key. Installs the agent and its skills if missing, returns
 * its id. Idempotent: an agent already installed from that (plugin, key) is reused, even if the
 * owner edited it; a deleted one is installed again.
 */
export function createBundledAgents(
  kernel: Pick<Kernel, "registry">,
  /** A core catalog agent (`pluginId` "bundles"), installed when missing: GitHub's Vero and Ayan. */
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
          // ignore: the space is not open, so no plugin is on in it (answered below)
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
