// Hashes and names of the records the marketplace adds, and the live delegation lines.
import { sourceHash } from "@polvo/bundles";
import type { BundledAgent, BundledSkill } from "@polvo/bundles";
import type { Agent, AgentOps, LiveEdge, Skill } from "@polvo/db";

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

/**
 * A name no live agent has (letter case and outer spaces aside): `name` itself, else "Ori 2",
 * "Ori 3"… An install never adds a second agent the owner cannot tell apart from one they have
 * (0.2.1: a routine's bundled "Ori" landed beside the owner's own "Ori").
 */
export async function freeAgentName(tx: AgentOps, name: string): Promise<string> {
  const key = (n: string) => n.trim().toLowerCase();
  const taken = new Set([...(await tx.agentNames()).values()].map(key));
  if (!taken.has(key(name))) return name;
  for (let n = 2; ; n++) if (!taken.has(key(`${name} ${n}`))) return `${name} ${n}`;
}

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
export async function skillKeysOf(tx: AgentOps, agentId: string): Promise<string[]> {
  return (await tx.listAgentSkills(agentId)).map((s) => s.sourceKey ?? s.name);
}

/** Recomputes `content_hash` of a bundled agent after an edit. No-op for a hand-made one. */
export async function rehashAgent(tx: AgentOps, agentId: string): Promise<void> {
  const a = await tx.getAgent(agentId);
  if (!a || a.sourcePlugin === null) return;
  await tx.updateAgent(agentId, { contentHash: agentContentHash(a, await skillKeysOf(tx, agentId)) });
}

export async function rehashSkill(tx: AgentOps, skillId: string): Promise<void> {
  const s = await tx.getSkill(skillId);
  if (!s || s.sourcePlugin === null) return;
  await tx.updateSkill(skillId, { contentHash: skillContentHash(s) });
}

/** The lines between live agents. Lock them first (`lockDelegationLines`) when checking a new one against them. */
export async function liveEdges(tx: AgentOps): Promise<{ fromAgentId: string; toAgentId: string }[]> {
  return (await tx.liveEdges()).map((e: LiveEdge) => ({ fromAgentId: e.fromAgentId, toAgentId: e.toAgentId }));
}

export const versionNewer = (catalog: number, stored: string | null): boolean =>
  stored !== null && Number.isFinite(Number(stored)) && catalog > Number(stored);
