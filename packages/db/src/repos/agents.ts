import { arr, bool, json, nullable } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import type { Dialect, Sql } from "../sql.js";
import { toSkill } from "./skills.js";
import type { Skill } from "./skills.js";
import {
  at,
  atN,
  flag,
  insertRows,
  insertValues,
  list,
  newId,
  numN,
  setList,
  stamp,
  strN,
} from "./rows.js";
import type { Raw } from "./rows.js";
import { one } from "./util.js";

/**
 * Agents, their skills (ordered), credential grants (AGT-5) and delegation edges (DEL-1..3).
 * Agents are soft-deleted (`deleted_at`): their sessions, runs and thread stay readable and
 * the slug is free again.
 */

export interface Agent {
  id: string;
  name: string;
  slug: string;
  description: string;
  instructions: string;
  harness: string | null;
  model: string | null;
  allowedTools: string[];
  avatarSeed: string | null;
  directChat: boolean;
  defaultWorkspaceId: string | null;
  runCapMicrousd: number | null;
  weekCapMicrousd: number | null;
  pausedAt: Date | null;
  canLead: boolean;
  autonomy: boolean;
  /** Character style id: `polvo` (rows may hold the removed `dither`). Null: the `polvo` style. */
  characterStyle: string | null;
  /** The style's look for this agent, as the style wrote it. Null: the look from the seed. */
  characterLook: CharacterLook | null;
  /** Voice id for calls. Null: the voice plugin's default. */
  voiceId: string | null;
  sourcePlugin: string | null;
  sourceKey: string | null;
  sourceVersion: string | null;
  sourceHash: string | null;
  contentHash: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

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
  characterStyle?: string | null;
  characterLook?: CharacterLook | null;
  voiceId?: string | null;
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

/** An agent's look: a JSON object only its character style reads. */
export type CharacterLook = Record<string, unknown>;

const look = nullable(json<CharacterLook>());

export const toAgent = (r: Raw, d: Dialect): Agent => ({
  id: r.id as string,
  name: r.name as string,
  slug: r.slug as string,
  description: r.description as string,
  instructions: r.instructions as string,
  harness: strN(r.harness),
  model: strN(r.model),
  allowedTools: list(r.allowed_tools),
  avatarSeed: strN(r.avatar_seed),
  directChat: flag(r.direct_chat),
  defaultWorkspaceId: strN(r.default_workspace_id),
  runCapMicrousd: numN(r.run_cap_microusd),
  weekCapMicrousd: numN(r.week_cap_microusd),
  pausedAt: atN(r.paused_at),
  canLead: flag(r.can_lead),
  autonomy: flag(r.autonomy),
  characterStyle: strN(r.character_style),
  characterLook: look.dec(r.character_look, d),
  voiceId: strN(r.voice_id),
  sourcePlugin: strN(r.source_plugin),
  sourceKey: strN(r.source_key),
  sourceVersion: strN(r.source_version),
  sourceHash: strN(r.source_hash),
  contentHash: strN(r.content_hash),
  deletedAt: atN(r.deleted_at),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

/** Columns of a create or patch; `undefined` keys are left out. */
function agentColumns(db: Db, a: AgentPatch): Raw {
  const b = (v: boolean | undefined) => (v === undefined ? undefined : bool.enc(v, db.kind));
  return {
    name: a.name,
    slug: a.slug,
    description: a.description,
    instructions: a.instructions,
    harness: a.harness,
    model: a.model,
    allowed_tools: a.allowedTools === undefined ? undefined : arr.enc(a.allowedTools, db.kind),
    avatar_seed: a.avatarSeed,
    direct_chat: b(a.directChat),
    default_workspace_id: a.defaultWorkspaceId,
    run_cap_microusd: a.runCapMicrousd,
    week_cap_microusd: a.weekCapMicrousd,
    can_lead: b(a.canLead),
    autonomy: b(a.autonomy),
    character_style: a.characterStyle,
    character_look: a.characterLook === undefined ? undefined : look.enc(a.characterLook, db.kind),
    voice_id: a.voiceId,
    source_plugin: a.sourcePlugin,
    source_key: a.sourceKey,
    source_version: a.sourceVersion,
    source_hash: a.sourceHash,
    content_hash: a.contentHash,
  };
}

/** Unique violation (23505, `agents_slug_live_uq`) on a slug taken by a live agent. */
export async function createAgent(db: Db, input: AgentCreate): Promise<Agent> {
  const t = stamp(db.kind);
  const values = insertValues({
    id: newId(),
    ...agentColumns(db, input),
    created_at: t,
    updated_at: t,
  });
  return toAgent(
    one(await db.all(sql`INSERT INTO agents ${values} RETURNING *`), "insert agents"),
    db.kind,
  );
}

/** By id, deleted or not (history needs deleted agents). */
export async function getAgent(db: Db, id: string): Promise<Agent | null> {
  const row = await db.one(sql`SELECT * FROM agents WHERE id = ${id}`);
  return row ? toAgent(row, db.kind) : null;
}

/** Live agent by slug. */
export async function getAgentBySlug(db: Db, slug: string): Promise<Agent | null> {
  const row = await db.one(sql`SELECT * FROM agents WHERE slug = ${slug} AND deleted_at IS NULL`);
  return row ? toAgent(row, db.kind) : null;
}

export async function getAgentWithGrants(db: Db, id: string): Promise<AgentWithGrants | null> {
  const agent = await getAgent(db, id);
  if (!agent) return null;
  // One client runs one query at a time: sequential, never Promise.all over `db`.
  const skillRows = await db.all<{ id: string }>(
    sql`SELECT skill_id AS id FROM agent_skills WHERE agent_id = ${id} ORDER BY position, skill_id`,
  );
  const credRows = await db.all<{ id: string }>(
    sql`SELECT credential_id AS id FROM agent_credentials WHERE agent_id = ${id} ORDER BY credential_id`,
  );
  const extraWorkspaceIds = await listAgentWorkspaceIds(db, id);
  return {
    agent,
    skillIds: skillRows.map((r) => r.id),
    credentialIds: credRows.map((r) => r.id),
    extraWorkspaceIds,
  };
}

/** Live agents by name. `directChatOnly` = the ones offered in chat. */
export async function listAgents(
  db: Db,
  opts: { includeDeleted?: boolean; directChatOnly?: boolean } = {},
): Promise<Agent[]> {
  const where: Sql[] = [sql`TRUE`];
  if (!opts.includeDeleted) where.push(sql`deleted_at IS NULL`);
  if (opts.directChatOnly) where.push(sql`direct_chat = ${bool.enc(true, db.kind)}`);
  const rows = await db.all(
    sql`SELECT * FROM agents WHERE ${sql.join(where, sql` AND `)} ORDER BY name, id`,
  );
  return rows.map((r) => toAgent(r, db.kind));
}

/** Pauses (`paused`) or resumes an agent. A paused agent starts no new run. */
export async function setAgentPaused(db: Db, id: string, paused: boolean): Promise<Agent | null> {
  const t = stamp(db.kind);
  const pausedAt = paused ? sql`coalesce(paused_at, ${t})` : sql`NULL`;
  const row = await db.one(
    sql`UPDATE agents SET paused_at = ${pausedAt}, updated_at = ${t} WHERE id = ${id} RETURNING *`,
  );
  return row ? toAgent(row, db.kind) : null;
}

export async function updateAgent(db: Db, id: string, patch: AgentPatch): Promise<Agent | null> {
  const set = setList({ ...agentColumns(db, patch), updated_at: stamp(db.kind) });
  const row = await db.one(sql`UPDATE agents SET ${set} WHERE id = ${id} RETURNING *`);
  return row ? toAgent(row, db.kind) : null;
}

/** Soft delete. Null when missing or already deleted. Its edges and grants are removed. */
export async function deleteAgent(db: Db, id: string): Promise<Agent | null> {
  const t = stamp(db.kind);
  const row = await db.one(
    sql`UPDATE agents SET deleted_at = ${t}, updated_at = ${t}
        WHERE id = ${id} AND deleted_at IS NULL RETURNING *`,
  );
  if (!row) return null;
  await db.run(sql`DELETE FROM delegation_edges WHERE from_agent_id = ${id}`);
  await db.run(sql`DELETE FROM delegation_edges WHERE to_agent_id = ${id}`);
  return toAgent(row, db.kind);
}

/**
 * A deleted agent live again (an agent merge's undo): clears `deleted_at`. Its lines are not
 * drawn back; its grants were never removed. A live agent is returned as it is; an unknown id is
 * null. Unique violation (23505, `agents_slug_live_uq`) while a live agent has its slug.
 */
export async function restoreAgent(db: Db, id: string): Promise<Agent | null> {
  const row = await db.one(
    sql`UPDATE agents SET deleted_at = NULL, updated_at = ${stamp(db.kind)}
        WHERE id = ${id} AND deleted_at IS NOT NULL RETURNING *`,
  );
  return row ? toAgent(row, db.kind) : getAgent(db, id);
}

// ── Skills attached to an agent ────────────────────────────────────────────

/**
 * Replaces the agent's skills, in the given order. Several statements: one transaction when
 * called with a `SpaceRef`. A foreign-key violation (23503) names an unknown skill id.
 */
export async function setAgentSkills(db: Db, agentId: string, skillIds: string[]): Promise<void> {
  const unique = [...new Set(skillIds)];
  await db.run(sql`DELETE FROM agent_skills WHERE agent_id = ${agentId}`);
  if (unique.length === 0) return;
  const t = stamp(db.kind);
  const rows = insertRows(
    unique.map((skillId, position) => ({
      agent_id: agentId,
      skill_id: skillId,
      position,
      created_at: t,
    })),
  );
  await db.run(sql`INSERT INTO agent_skills ${rows}`);
}

/** The agent's skills in their order, with bodies. */
export async function listAgentSkills(db: Db, agentId: string): Promise<Skill[]> {
  const rows = await db.all(
    sql`SELECT s.* FROM agent_skills a JOIN skills s ON s.id = a.skill_id
        WHERE a.agent_id = ${agentId} ORDER BY a.position, s.name`,
  );
  return rows.map((r) => toSkill(r, db.kind));
}

/** The skill's body when it is attached to this agent; null for an unattached or unknown name. */
export async function getAttachedSkillBody(
  db: Db,
  agentId: string,
  name: string,
): Promise<string | null> {
  const row = await db.one<{ body: string }>(
    sql`SELECT s.body FROM agent_skills a JOIN skills s ON s.id = a.skill_id
        WHERE a.agent_id = ${agentId} AND s.name = ${name}`,
  );
  return row?.body ?? null;
}

// ── Credential grants (AGT-5) ──────────────────────────────────────────────

/** Replaces the agent's credential grants. Several statements: one transaction given a `SpaceRef`. */
export async function setAgentCredentials(
  db: Db,
  agentId: string,
  credentialIds: string[],
): Promise<void> {
  const unique = [...new Set(credentialIds)];
  await db.run(sql`DELETE FROM agent_credentials WHERE agent_id = ${agentId}`);
  if (unique.length === 0) return;
  const t = stamp(db.kind);
  const rows = insertRows(
    unique.map((credentialId) => ({
      agent_id: agentId,
      credential_id: credentialId,
      created_at: t,
    })),
  );
  await db.run(sql`INSERT INTO agent_credentials ${rows}`);
}

export async function listAgentCredentialIds(db: Db, agentId: string): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    sql`SELECT credential_id AS id FROM agent_credentials WHERE agent_id = ${agentId}`,
  );
  return rows.map((r) => r.id);
}

/** Every credential granted to at least one agent: these are agent-scoped, not space-wide. */
export async function listGrantedCredentialIds(db: Db): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    sql`SELECT DISTINCT credential_id AS id FROM agent_credentials`,
  );
  return rows.map((r) => r.id);
}

// ── Extra folders (agent_workspaces) ───────────────────────────────────────

/** The agent's extra folders, in order. Never the default (`agents.default_workspace_id`). */
export async function listAgentWorkspaceIds(db: Db, agentId: string): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    sql`SELECT workspace_id AS id FROM agent_workspaces WHERE agent_id = ${agentId}
        ORDER BY position, workspace_id`,
  );
  return rows.map((r) => r.id);
}

/** Every agent's extra folders, by agent id, in order: for lists that show many agents at once. */
export async function listAllAgentWorkspaceIds(db: Db): Promise<Map<string, string[]>> {
  const rows = await db.all<{ agent_id: string; workspace_id: string }>(
    sql`SELECT agent_id, workspace_id FROM agent_workspaces ORDER BY agent_id, position, workspace_id`,
  );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.agent_id, [...(out.get(r.agent_id) ?? []), r.workspace_id]);
  return out;
}

/**
 * Replaces the agent's extra folders, in the given order, leaving out its default. Several
 * statements: one transaction given a `SpaceRef`. A foreign-key violation (23503) names an
 * unknown id.
 */
export async function setAgentWorkspaces(
  db: Db,
  agentId: string,
  workspaceIds: string[],
  defaultWorkspaceId: string | null,
): Promise<void> {
  const unique = [...new Set(workspaceIds)].filter((id) => id !== defaultWorkspaceId);
  await db.run(sql`DELETE FROM agent_workspaces WHERE agent_id = ${agentId}`);
  if (unique.length === 0) return;
  const t = stamp(db.kind);
  const rows = insertRows(
    unique.map((workspaceId, position) => ({
      agent_id: agentId,
      workspace_id: workspaceId,
      position,
      created_at: t,
    })),
  );
  await db.run(sql`INSERT INTO agent_workspaces ${rows}`);
}

// ── Delegation edges (DEL-1..3) ────────────────────────────────────────────

export interface DelegationEdge {
  fromAgentId: string;
  toAgentId: string;
}

export async function addDelegationEdge(
  db: Db,
  fromAgentId: string,
  toAgentId: string,
): Promise<void> {
  const values = insertValues({
    from_agent_id: fromAgentId,
    to_agent_id: toAgentId,
    created_at: stamp(db.kind),
  });
  await db.run(sql`INSERT INTO delegation_edges ${values} ON CONFLICT DO NOTHING`);
}

export async function removeDelegationEdge(
  db: Db,
  fromAgentId: string,
  toAgentId: string,
): Promise<boolean> {
  const { changes } = await db.run(
    sql`DELETE FROM delegation_edges WHERE from_agent_id = ${fromAgentId} AND to_agent_id = ${toAgentId}`,
  );
  return changes > 0;
}

/** Replaces who `fromAgentId` may delegate to. Several statements: one transaction given a `SpaceRef`. */
export async function setDelegates(
  db: Db,
  fromAgentId: string,
  toAgentIds: string[],
): Promise<void> {
  const unique = [...new Set(toAgentIds)];
  await db.run(sql`DELETE FROM delegation_edges WHERE from_agent_id = ${fromAgentId}`);
  if (unique.length === 0) return;
  const t = stamp(db.kind);
  const rows = insertRows(
    unique.map((toAgentId) => ({
      from_agent_id: fromAgentId,
      to_agent_id: toAgentId,
      created_at: t,
    })),
  );
  await db.run(sql`INSERT INTO delegation_edges ${rows}`);
}

export async function listDelegationEdges(db: Db): Promise<DelegationEdge[]> {
  return db.all<DelegationEdge>(
    sql`SELECT from_agent_id AS "fromAgentId", to_agent_id AS "toAgentId" FROM delegation_edges
        ORDER BY from_agent_id, to_agent_id`,
  );
}

/** Live agents `fromAgentId` may delegate to. */
export async function listDelegates(db: Db, fromAgentId: string): Promise<Agent[]> {
  const rows = await db.all(
    sql`SELECT a.* FROM delegation_edges e JOIN agents a ON a.id = e.to_agent_id
        WHERE e.from_agent_id = ${fromAgentId} AND a.deleted_at IS NULL ORDER BY a.slug`,
  );
  return rows.map((r) => toAgent(r, db.kind));
}

export async function hasDelegationEdge(
  db: Db,
  fromAgentId: string,
  toAgentId: string,
): Promise<boolean> {
  const row = await db.one(
    sql`SELECT 1 AS hit FROM delegation_edges
        WHERE from_agent_id = ${fromAgentId} AND to_agent_id = ${toAgentId}`,
  );
  return row !== undefined;
}

/** Agents by id (any state), for hydrating lists. */
export async function getAgentsByIds(db: Db, ids: string[]): Promise<Agent[]> {
  if (ids.length === 0) return [];
  const rows = await db.all(sql`SELECT * FROM agents WHERE id IN ${sql.in(ids)}`);
  return rows.map((r) => toAgent(r, db.kind));
}
