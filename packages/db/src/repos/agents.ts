import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import {
  agentCredentials,
  agentSkills,
  agentWorkspaces,
  agents,
  delegationEdges,
  skills,
} from "../schema/tenant.js";
import type { Skill } from "./skills.js";
import { defined, one } from "./util.js";

/**
 * Agents, their skills (ordered), credential grants (AGT-5) and delegation edges (DEL-1..3).
 * Agents are soft-deleted (`deleted_at`): their sessions, runs and thread stay readable and
 * the slug is free again.
 */

export type Agent = typeof agents.$inferSelect;

export interface AgentCreate {
  name: string;
  slug: string;
  description?: string;
  instructions?: string;
  harness?: string | null;
  model?: string | null;
  allowedTools?: string[];
  avatarSeed?: string | null;
  directChat?: boolean;
  defaultWorkspaceId?: string | null;
  runCapMicrousd?: number | null;
  weekCapMicrousd?: number | null;
  /** May start child chats. Set by setup and the owner's routes only, never by a bundle. */
  canLead?: boolean;
  /** Work without asking. Written by the owner's agent routes only (audited), never by a bundle. */
  autonomy?: boolean;
  sourcePlugin?: string | null;
  sourceKey?: string | null;
  sourceVersion?: string | null;
  sourceHash?: string | null;
  contentHash?: string | null;
}
export type AgentPatch = Partial<AgentCreate>;

/** An agent with what it is granted. */
export interface AgentWithGrants {
  agent: Agent;
  skillIds: string[];
  credentialIds: string[];
  /** Extra folders, in order; the default is `agent.defaultWorkspaceId`. */
  extraWorkspaceIds: string[];
}

/** Unique violation (23505, `agents_slug_live_uq`) on a slug taken by a live agent. */
export async function createAgent(db: TenantDb, input: AgentCreate): Promise<Agent> {
  return one(await db.insert(agents).values(input).returning(), "insert agents");
}

/** By id, deleted or not (history needs deleted agents). */
export async function getAgent(db: TenantDb, id: string): Promise<Agent | null> {
  const [row] = await db.select().from(agents).where(eq(agents.id, id));
  return row ?? null;
}

/** Live agent by slug. */
export async function getAgentBySlug(db: TenantDb, slug: string): Promise<Agent | null> {
  const [row] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.slug, slug), isNull(agents.deletedAt)));
  return row ?? null;
}

export async function getAgentWithGrants(
  db: TenantDb,
  id: string,
): Promise<AgentWithGrants | null> {
  const agent = await getAgent(db, id);
  if (!agent) return null;
  // One client runs one query at a time: sequential, never Promise.all over `db`.
  const skillRows = await db
    .select({ id: agentSkills.skillId })
    .from(agentSkills)
    .where(eq(agentSkills.agentId, id))
    .orderBy(asc(agentSkills.position), asc(agentSkills.skillId));
  const credRows = await db
    .select({ id: agentCredentials.credentialId })
    .from(agentCredentials)
    .where(eq(agentCredentials.agentId, id))
    .orderBy(asc(agentCredentials.credentialId));
  const extraWorkspaceIds = await listAgentWorkspaceIds(db, id);
  return {
    agent,
    skillIds: skillRows.map((r) => r.id),
    credentialIds: credRows.map((r) => r.id),
    extraWorkspaceIds,
  };
}

/** Live agents by name. `directChatOnly` = the ones offered in chat. */
export function listAgents(
  db: TenantDb,
  opts: { includeDeleted?: boolean; directChatOnly?: boolean } = {},
): Promise<Agent[]> {
  return db
    .select()
    .from(agents)
    .where(
      and(
        opts.includeDeleted ? undefined : isNull(agents.deletedAt),
        opts.directChatOnly ? eq(agents.directChat, true) : undefined,
      ),
    )
    .orderBy(asc(agents.name), asc(agents.id));
}

/** Pauses (`paused`) or resumes an agent. A paused agent starts no new run. */
export async function setAgentPaused(db: TenantDb, id: string, paused: boolean): Promise<Agent | null> {
  const [row] = await db
    .update(agents)
    .set({ pausedAt: paused ? sql`coalesce(${agents.pausedAt}, now())` : null, updatedAt: new Date() })
    .where(eq(agents.id, id))
    .returning();
  return row ?? null;
}

export async function updateAgent(
  db: TenantDb,
  id: string,
  patch: AgentPatch,
): Promise<Agent | null> {
  const [row] = await db
    .update(agents)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(eq(agents.id, id))
    .returning();
  return row ?? null;
}

/** Soft delete. Null when missing or already deleted. Its edges and grants are removed. */
export async function deleteAgent(db: TenantDb, id: string): Promise<Agent | null> {
  const [row] = await db
    .update(agents)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(agents.id, id), isNull(agents.deletedAt)))
    .returning();
  if (!row) return null;
  await db.delete(delegationEdges).where(eq(delegationEdges.fromAgentId, id));
  await db.delete(delegationEdges).where(eq(delegationEdges.toAgentId, id));
  return row;
}

// ── Skills attached to an agent ────────────────────────────────────────────

/**
 * Replaces the agent's skills, in the given order. Several statements: call inside
 * `withTenantDbTx`. A foreign-key violation (23503) names an unknown skill id.
 */
export async function setAgentSkills(
  db: TenantDb,
  agentId: string,
  skillIds: string[],
): Promise<void> {
  const unique = [...new Set(skillIds)];
  await db.delete(agentSkills).where(eq(agentSkills.agentId, agentId));
  if (unique.length > 0) {
    await db
      .insert(agentSkills)
      .values(unique.map((skillId, position) => ({ agentId, skillId, position })));
  }
}

/** The agent's skills in their order, with bodies. */
export async function listAgentSkills(db: TenantDb, agentId: string): Promise<Skill[]> {
  const rows = await db
    .select({ skill: skills })
    .from(agentSkills)
    .innerJoin(skills, eq(skills.id, agentSkills.skillId))
    .where(eq(agentSkills.agentId, agentId))
    .orderBy(asc(agentSkills.position), asc(skills.name));
  return rows.map((r) => r.skill);
}

/** The skill's body when it is attached to this agent; null for an unattached or unknown name. */
export async function getAttachedSkillBody(
  db: TenantDb,
  agentId: string,
  name: string,
): Promise<string | null> {
  const [row] = await db
    .select({ body: skills.body })
    .from(agentSkills)
    .innerJoin(skills, eq(skills.id, agentSkills.skillId))
    .where(and(eq(agentSkills.agentId, agentId), eq(skills.name, name)));
  return row?.body ?? null;
}

// ── Credential grants (AGT-5) ──────────────────────────────────────────────

/** Replaces the agent's credential grants. Several statements: call inside `withTenantDbTx`. */
export async function setAgentCredentials(
  db: TenantDb,
  agentId: string,
  credentialIds: string[],
): Promise<void> {
  const unique = [...new Set(credentialIds)];
  await db.delete(agentCredentials).where(eq(agentCredentials.agentId, agentId));
  if (unique.length > 0) {
    await db
      .insert(agentCredentials)
      .values(unique.map((credentialId) => ({ agentId, credentialId })));
  }
}

export async function listAgentCredentialIds(db: TenantDb, agentId: string): Promise<string[]> {
  const rows = await db
    .select({ id: agentCredentials.credentialId })
    .from(agentCredentials)
    .where(eq(agentCredentials.agentId, agentId));
  return rows.map((r) => r.id);
}

/** Every credential granted to at least one agent: these are agent-scoped, not space-wide. */
export async function listGrantedCredentialIds(db: TenantDb): Promise<string[]> {
  const rows = await db.selectDistinct({ id: agentCredentials.credentialId }).from(agentCredentials);
  return rows.map((r) => r.id);
}

// ── Extra folders (agent_workspaces) ───────────────────────────────────────

/** The agent's extra folders, in order. Never the default (`agents.default_workspace_id`). */
export async function listAgentWorkspaceIds(db: TenantDb, agentId: string): Promise<string[]> {
  const rows = await db
    .select({ id: agentWorkspaces.workspaceId })
    .from(agentWorkspaces)
    .where(eq(agentWorkspaces.agentId, agentId))
    .orderBy(asc(agentWorkspaces.position), asc(agentWorkspaces.workspaceId));
  return rows.map((r) => r.id);
}

/** Every agent's extra folders, by agent id, in order: for lists that show many agents at once. */
export async function listAllAgentWorkspaceIds(db: TenantDb): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ agentId: agentWorkspaces.agentId, workspaceId: agentWorkspaces.workspaceId })
    .from(agentWorkspaces)
    .orderBy(asc(agentWorkspaces.agentId), asc(agentWorkspaces.position), asc(agentWorkspaces.workspaceId));
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.agentId, [...(out.get(r.agentId) ?? []), r.workspaceId]);
  return out;
}

/**
 * Replaces the agent's extra folders, in the given order, leaving out its default. Several
 * statements: call inside `withTenantDbTx`. A foreign-key violation (23503) names an unknown id.
 */
export async function setAgentWorkspaces(
  db: TenantDb,
  agentId: string,
  workspaceIds: string[],
  defaultWorkspaceId: string | null,
): Promise<void> {
  const unique = [...new Set(workspaceIds)].filter((id) => id !== defaultWorkspaceId);
  await db.delete(agentWorkspaces).where(eq(agentWorkspaces.agentId, agentId));
  if (unique.length > 0) {
    await db
      .insert(agentWorkspaces)
      .values(unique.map((workspaceId, position) => ({ agentId, workspaceId, position })));
  }
}

// ── Delegation edges (DEL-1..3) ────────────────────────────────────────────

export interface DelegationEdge {
  fromAgentId: string;
  toAgentId: string;
}

export async function addDelegationEdge(
  db: TenantDb,
  fromAgentId: string,
  toAgentId: string,
): Promise<void> {
  await db.insert(delegationEdges).values({ fromAgentId, toAgentId }).onConflictDoNothing();
}

export async function removeDelegationEdge(
  db: TenantDb,
  fromAgentId: string,
  toAgentId: string,
): Promise<boolean> {
  const rows = await db
    .delete(delegationEdges)
    .where(
      and(eq(delegationEdges.fromAgentId, fromAgentId), eq(delegationEdges.toAgentId, toAgentId)),
    )
    .returning({ to: delegationEdges.toAgentId });
  return rows.length > 0;
}

/** Replaces who `fromAgentId` may delegate to. Several statements: call inside `withTenantDbTx`. */
export async function setDelegates(
  db: TenantDb,
  fromAgentId: string,
  toAgentIds: string[],
): Promise<void> {
  const unique = [...new Set(toAgentIds)];
  await db.delete(delegationEdges).where(eq(delegationEdges.fromAgentId, fromAgentId));
  if (unique.length > 0) {
    await db
      .insert(delegationEdges)
      .values(unique.map((toAgentId) => ({ fromAgentId, toAgentId })));
  }
}

export function listDelegationEdges(db: TenantDb): Promise<DelegationEdge[]> {
  return db
    .select({ fromAgentId: delegationEdges.fromAgentId, toAgentId: delegationEdges.toAgentId })
    .from(delegationEdges)
    .orderBy(asc(delegationEdges.fromAgentId), asc(delegationEdges.toAgentId));
}

/** Live agents `fromAgentId` may delegate to. */
export async function listDelegates(db: TenantDb, fromAgentId: string): Promise<Agent[]> {
  const rows = await db
    .select({ agent: agents })
    .from(delegationEdges)
    .innerJoin(agents, eq(agents.id, delegationEdges.toAgentId))
    .where(and(eq(delegationEdges.fromAgentId, fromAgentId), isNull(agents.deletedAt)))
    .orderBy(asc(agents.slug));
  return rows.map((r) => r.agent);
}

export async function hasDelegationEdge(
  db: TenantDb,
  fromAgentId: string,
  toAgentId: string,
): Promise<boolean> {
  const rows = await db
    .select({ to: delegationEdges.toAgentId })
    .from(delegationEdges)
    .where(
      and(eq(delegationEdges.fromAgentId, fromAgentId), eq(delegationEdges.toAgentId, toAgentId)),
    );
  return rows.length > 0;
}

/** Agents by id (any state), for hydrating lists. */
export function getAgentsByIds(db: TenantDb, ids: string[]): Promise<Agent[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return db.select().from(agents).where(inArray(agents.id, ids));
}
