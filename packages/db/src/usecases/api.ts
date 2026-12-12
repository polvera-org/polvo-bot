/**
 * Multi-statement and transactional operations for `apps/api`, and the read views its screens
 * need that no single repository answers: one named function per former handle-holding block or
 * route-level query, each on one connection (`onSpace` / `onLandlord`) or one transaction
 * (`inSpaceTx` / `inLandlordTx`).
 *
 * The agent and team writes (agent editor, marketplace installs, the delegation lines) keep their
 * rules in the API, so they get a set of agent operations bound to one connection or one
 * transaction ({@link AgentOps}) rather than one function per block. No `Db` crosses the boundary.
 */
import { bool, ts } from "../codec.js";
import type { Db, SpaceRef } from "../db.js";
import {
  addDelegationEdge,
  createAgent,
  deleteAgent,
  getAgent,
  getAgentWithGrants,
  listAgentSkills,
  removeDelegationEdge,
  setAgentCredentials,
  setAgentSkills,
  setAgentWorkspaces,
  updateAgent,
} from "../repos/agents.js";
import type { Agent, AgentCreate, AgentPatch, AgentWithGrants } from "../repos/agents.js";
import { writeAudit } from "../repos/audit.js";
import { getPromptVersion, listPromptVersions, recordPromptVersion } from "../repos/prompt-versions.js";
import type { PromptVersion, PromptVersionInput } from "../repos/prompt-versions.js";
import { archiveAgentThreads } from "../repos/threads.js";
import { sessionRow } from "../repos/conversation-rows.js";
import type { Session } from "../repos/conversation-rows.js";
import { getMembership, getSpace } from "../repos/landlord.js";
import { getMainAgent, getSpaceSettings, updateSpaceSettings } from "../repos/settings.js";
import type { Space } from "../repos/landlord.js";
import { deletePushSubscriptionByEndpoint, upsertPushSubscription } from "../repos/push.js";
import type { PushSubscriptionRow } from "../repos/push.js";
import { createSkill, deleteSkill, getSkill, updateSkill } from "../repos/skills.js";
import type { Skill, SkillCreate, SkillPatch } from "../repos/skills.js";
import { getWorkspace, setWorkspaceArchived } from "../repos/workspaces.js";
import type { Workspace } from "../repos/workspaces.js";
import { inLandlordTx, inSpaceTx, onLandlord, onSpace } from "../scope.js";
import { sql } from "../sql.js";
import { stamp } from "../repos/rows.js";

type AuditInput = Parameters<typeof writeAudit> extends [unknown, ...infer A] ? A : never;

// ── Agents, skills and the delegation lines (one connection or one transaction) ──────────────

/** A line between two live agents, with when it was drawn. */
export interface LiveEdge {
  fromAgentId: string;
  toAgentId: string;
  createdAt: Date;
}

/** Everything the agent editor, the marketplace and the team screen do to agent rows. */
export interface AgentOps {
  getAgent(id: string): Promise<Agent | null>;
  getAgentWithGrants(id: string): Promise<AgentWithGrants | null>;
  createAgent(input: AgentCreate): Promise<Agent>;
  updateAgent(id: string, patch: AgentPatch): Promise<Agent | null>;
  deleteAgent(id: string): Promise<Agent | null>;
  setAgentSkills(agentId: string, skillIds: string[]): Promise<void>;
  setAgentCredentials(agentId: string, credentialIds: string[]): Promise<void>;
  setAgentWorkspaces(
    agentId: string,
    workspaceIds: string[],
    defaultWorkspaceId: string | null,
  ): Promise<void>;
  archiveAgentThreads(agentId: string): Promise<void>;
  listAgentSkills(agentId: string): Promise<Skill[]>;
  /** A live agent added from `plugin`'s bundle under `key`. */
  findAgentBySource(plugin: string, key: string): Promise<Agent | null>;
  /** A live agent added under `key` from any bundle. */
  findAgentByKey(key: string): Promise<Agent | null>;
  /**
   * The agent from `plugin`'s bundle under `key` the owner deleted, when no live agent has that
   * source: the latest deleted. Null when one is live, or none was ever deleted. An install that
   * is not the owner's own add leaves such an agent deleted (#100).
   */
  findDeletedAgentBySource(plugin: string, key: string): Promise<Agent | null>;
  /** Runs of the agent that have not ended (queued or running). */
  countActiveRuns(agentId: string): Promise<number>;
  getSkill(id: string): Promise<Skill | null>;
  createSkill(input: SkillCreate): Promise<Skill>;
  updateSkill(id: string, patch: SkillPatch): Promise<Skill | null>;
  deleteSkill(id: string): Promise<boolean>;
  /** A skill added from `plugin`'s bundle under `key`. */
  findSkillBySource(plugin: string, key: string): Promise<Skill | null>;
  writeAudit(...entry: AuditInput): Promise<void>;
  /**
   * Locks the agent's row for the rest of the transaction, so a read after it sees the last
   * committed write and no other writer slips in before this one commits. Take it before reading
   * what a write depends on (the prompt). Postgres: `FOR UPDATE`. SQLite: the transaction holds
   * the writer, so nothing to do.
   */
  lockAgent(id: string): Promise<void>;
  /** The agent's saved prompts, newest first. */
  listPromptVersions(agentId: string, limit?: number): Promise<PromptVersion[]>;
  getPromptVersion(agentId: string, versionId: string): Promise<PromptVersion | null>;
  /** Adds a prompt version (`recordPromptVersion`); call it with the update of `agents.instructions`. */
  recordPromptVersion(input: PromptVersionInput): Promise<PromptVersion>;
  /**
   * Serialises changes to the delegation lines for the rest of the transaction. Postgres: a
   * `SHARE ROW EXCLUSIVE` lock on `delegation_edges`. SQLite: the transaction holds the writer.
   */
  lockDelegationLines(): Promise<void>;
  /** Lines between live agents (a deleted agent keeps its row, so its lines are left out). */
  liveEdges(): Promise<LiveEdge[]>;
  /**
   * Lines a helper is working on right now, keyed `from>to`: a run that has not ended, handed
   * over by a run of the asking agent, or running in a child chat a lead started.
   */
  linesInUse(): Promise<Set<string>>;
  /** Live agents' names by id. */
  agentNames(): Promise<Map<string, string>>;
  /** The space's main agent (`getMainAgent`). */
  getMainAgent(): Promise<Agent | null>;
  /** Stores `agentId` as the space's main agent (`default_agent_id`); no write when it is already. */
  setMainAgent(agentId: string): Promise<void>;
  addDelegationEdge(fromAgentId: string, toAgentId: string): Promise<void>;
  removeDelegationEdge(fromAgentId: string, toAgentId: string): Promise<void>;
  /**
   * Runs `fn` under a savepoint: a throw (a unique violation the caller retries) rolls back only
   * what `fn` did, and the transaction goes on. Inside {@link inAgentsTx} only.
   */
  attempt<T>(fn: () => Promise<T>): Promise<T>;
}

let savepoints = 0;

function agentOps(db: Db): AgentOps {
  const ops: AgentOps = {
    getAgent: (id) => getAgent(db, id),
    getAgentWithGrants: (id) => getAgentWithGrants(db, id),
    createAgent: (input) => createAgent(db, input),
    updateAgent: (id, patch) => updateAgent(db, id, patch),
    deleteAgent: (id) => deleteAgent(db, id),
    setAgentSkills: (agentId, skillIds) => setAgentSkills(db, agentId, skillIds),
    setAgentCredentials: (agentId, ids) => setAgentCredentials(db, agentId, ids),
    setAgentWorkspaces: (agentId, ids, d) => setAgentWorkspaces(db, agentId, ids, d),
    async archiveAgentThreads(agentId) {
      await archiveAgentThreads(db, agentId);
    },
    listAgentSkills: (agentId) => listAgentSkills(db, agentId),
    async findAgentBySource(plugin, key) {
      const row = await db.one<{ id: string }>(sql`
        SELECT id FROM agents
        WHERE source_plugin = ${plugin} AND source_key = ${key} AND deleted_at IS NULL
        ORDER BY created_at, id LIMIT 1`);
      return row ? getAgent(db, row.id) : null;
    },
    async findDeletedAgentBySource(plugin, key) {
      const row = await db.one<{ id: string }>(sql`
        SELECT id FROM agents d
        WHERE d.source_plugin = ${plugin} AND d.source_key = ${key} AND d.deleted_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.source_plugin = ${plugin} AND a.source_key = ${key} AND a.deleted_at IS NULL)
        ORDER BY d.deleted_at DESC, d.id LIMIT 1`);
      return row ? getAgent(db, row.id) : null;
    },
    async findAgentByKey(key) {
      const row = await db.one<{ id: string }>(sql`
        SELECT id FROM agents WHERE source_key = ${key} AND deleted_at IS NULL
        ORDER BY created_at, id LIMIT 1`);
      return row ? getAgent(db, row.id) : null;
    },
    async countActiveRuns(agentId) {
      const row = await db.one<{ n: unknown }>(sql`
        SELECT count(*) AS n FROM runs WHERE agent_id = ${agentId} AND status IN ('queued', 'running')`);
      return Number(row?.n ?? 0);
    },
    getSkill: (id) => getSkill(db, id),
    createSkill: (input) => createSkill(db, input),
    updateSkill: (id, patch) => updateSkill(db, id, patch),
    deleteSkill: (id) => deleteSkill(db, id),
    async findSkillBySource(plugin, key) {
      const row = await db.one<{ id: string }>(sql`
        SELECT id FROM skills WHERE source_plugin = ${plugin} AND source_key = ${key}
        ORDER BY created_at, id LIMIT 1`);
      return row ? getSkill(db, row.id) : null;
    },
    async lockAgent(id) {
      if (db.kind === "pg") await db.all(sql`SELECT id FROM agents WHERE id = ${id} FOR UPDATE`);
    },
    listPromptVersions: (agentId, limit) => listPromptVersions(db, agentId, limit),
    getPromptVersion: (agentId, versionId) => getPromptVersion(db, agentId, versionId),
    recordPromptVersion: (input) => recordPromptVersion(db, input),
    async writeAudit(...entry) {
      await writeAudit(db, ...entry);
    },
    async lockDelegationLines() {
      if (db.kind === "pg")
        await db.run(sql`LOCK TABLE delegation_edges IN SHARE ROW EXCLUSIVE MODE`);
    },
    async liveEdges() {
      const rows = await db.all<{
        from_agent_id: string;
        to_agent_id: string;
        created_at: unknown;
      }>(sql`
        SELECT e.from_agent_id, e.to_agent_id, e.created_at
        FROM delegation_edges e
        JOIN agents f ON f.id = e.from_agent_id AND f.deleted_at IS NULL
        JOIN agents t ON t.id = e.to_agent_id AND t.deleted_at IS NULL`);
      return rows.map((r) => ({
        fromAgentId: r.from_agent_id,
        toAgentId: r.to_agent_id,
        createdAt: ts.dec(r.created_at, db.kind),
      }));
    },
    async linesInUse() {
      const rows = await db.all<{ from_id: string; to_id: string }>(sql`
        SELECT p.agent_id AS from_id, c.agent_id AS to_id
        FROM runs c JOIN runs p ON p.id = c.parent_run_id
        WHERE c.status IN ('queued', 'running') AND c.agent_id IS NOT NULL AND p.agent_id IS NOT NULL
        UNION
        SELECT lt.agent_id AS from_id, c.agent_id AS to_id
        FROM runs c
        JOIN threads ct ON ct.id = c.thread_id
        JOIN threads lt ON lt.id = ct.parent_thread_id
        WHERE c.status IN ('queued', 'running') AND c.agent_id IS NOT NULL AND lt.agent_id IS NOT NULL`);
      return new Set(rows.map((x) => `${x.from_id}>${x.to_id}`));
    },
    async agentNames() {
      const rows = await db.all<{ id: string; name: string }>(
        sql`SELECT id, name FROM agents WHERE deleted_at IS NULL`,
      );
      return new Map(rows.map((x) => [x.id, x.name]));
    },
    getMainAgent: () => getMainAgent(db),
    async setMainAgent(agentId) {
      if ((await getSpaceSettings(db)).defaultAgentId === agentId) return;
      await updateSpaceSettings(db, { defaultAgentId: agentId });
    },
    async addDelegationEdge(fromAgentId, toAgentId) {
      await addDelegationEdge(db, fromAgentId, toAgentId);
    },
    async removeDelegationEdge(fromAgentId, toAgentId) {
      await removeDelegationEdge(db, fromAgentId, toAgentId);
    },
    async attempt(fn) {
      const name = sql.id(`api_sp_${++savepoints}`);
      await db.run(sql`SAVEPOINT ${name}`);
      try {
        const out = await fn();
        await db.run(sql`RELEASE SAVEPOINT ${name}`);
        return out;
      } catch (err) {
        await db.run(sql`ROLLBACK TO SAVEPOINT ${name}`);
        await db.run(sql`RELEASE SAVEPOINT ${name}`);
        throw err;
      }
    },
  };
  return ops;
}

/** Agent reads (and single-statement writes) on one connection. */
export function withAgents<T>(space: SpaceRef, fn: (ops: AgentOps) => Promise<T>): Promise<T> {
  return onSpace(space, (db) => fn(agentOps(db)));
}

/** Agent writes in one transaction on the space; a throw from `fn` rolls everything back. */
export function inAgentsTx<T>(space: SpaceRef, fn: (ops: AgentOps) => Promise<T>): Promise<T> {
  return inSpaceTx(space, (db) => fn(agentOps(db)));
}

// ── Workspaces ──────────────────────────────────────────────────────────────

/** Open (not archived) workspaces that are neither ready nor cloning: id and name. */
export function listBrokenWorkspaces(space: SpaceRef): Promise<{ id: string; name: string }[]> {
  return onSpace(space, (db) =>
    db.all<{ id: string; name: string }>(sql`
      SELECT id, name FROM workspaces
      WHERE archived_at IS NULL AND status NOT IN ('ready', 'cloning')`),
  );
}

/** A workspace's id and name, unless it is archived or missing. */
export async function getOpenWorkspaceName(
  space: SpaceRef,
  id: string,
): Promise<{ id: string; name: string } | null> {
  const row = await onSpace(space, (db) =>
    db.one<{ id: string; name: string }>(
      sql`SELECT id, name FROM workspaces WHERE id = ${id} AND archived_at IS NULL`,
    ),
  );
  return row ?? null;
}

/**
 * Archives a workspace and clears it as the default of every agent that started there, in one
 * transaction. Null: no such workspace, or archived already.
 */
export function archiveWorkspace(space: SpaceRef, id: string): Promise<Workspace | null> {
  return inSpaceTx(space, async (db) => {
    const w = await getWorkspace(db, id);
    if (!w || w.archivedAt) return null;
    await db.run(sql`
      UPDATE agents SET default_workspace_id = NULL, updated_at = ${stamp(db.kind)}
      WHERE default_workspace_id = ${w.id}`);
    return setWorkspaceArchived(db, w.id, true);
  });
}

// ── Agent profile, office and budget views ──────────────────────────────────

/** Agents `agentId` may hand work to (`to`) and those that may hand it work (`from`), by name. */
export interface AgentPerson {
  dir: "to" | "from";
  id: string;
  name: string;
  description: string;
  /** Its avatar seed, else (none or blank) its slug: the seed it is drawn from. */
  avatarSeed: string | null;
}

export async function listAgentPeople(space: SpaceRef, agentId: string): Promise<AgentPerson[]> {
  const rows = await onSpace(space, (db) =>
    db.all<{
      dir: "to" | "from";
      id: string;
      name: string;
      description: string;
      avatar_seed: string | null;
    }>(sql`
      SELECT 'to' AS dir, a.id, a.name, a.description, COALESCE(NULLIF(TRIM(a.avatar_seed), ''), a.slug) AS avatar_seed
        FROM delegation_edges e JOIN agents a ON a.id = e.to_agent_id AND a.deleted_at IS NULL
        WHERE e.from_agent_id = ${agentId}
      UNION ALL
      SELECT 'from' AS dir, a.id, a.name, a.description, COALESCE(NULLIF(TRIM(a.avatar_seed), ''), a.slug) AS avatar_seed
        FROM delegation_edges e JOIN agents a ON a.id = e.from_agent_id AND a.deleted_at IS NULL
        WHERE e.to_agent_id = ${agentId}
      ORDER BY name`),
  );
  return rows.map((r) => ({
    dir: r.dir,
    id: r.id,
    name: r.name,
    description: r.description,
    avatarSeed: r.avatar_seed,
  }));
}

/** Whether any run since `since` (of `agentId`, when given) has an estimated cost. */
export function hasEstimatedCostSince(
  space: SpaceRef,
  since: Date,
  agentId?: string,
): Promise<boolean> {
  return onSpace(space, async (db) => {
    const agent = agentId === undefined ? sql`` : sql`AND agent_id = ${agentId}`;
    const row = await db.one<{ e: unknown }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM runs WHERE cost_estimated AND created_at >= ${ts.enc(since, db.kind)} ${agent}
      ) AS e`);
    return bool.dec(row?.e ?? false, db.kind);
  });
}

/** One of an agent's latest runs, for its profile's recent work. */
export interface RecentRunRow {
  id: string;
  status: string;
  at: Date;
  title: string;
  /** The first message not written by the agent. */
  prompt: string | null;
  /** An approval of the run is pending. */
  waiting: boolean;
}

export function listRecentAgentRuns(
  space: SpaceRef,
  agentId: string,
  limit: number,
): Promise<RecentRunRow[]> {
  return onSpace(space, async (db) => {
    const rows = await db.all<{
      id: string;
      status: string;
      at: unknown;
      title: string;
      prompt: string | null;
      waiting: unknown;
    }>(sql`
      SELECT r.id, r.status, coalesce(r.finished_at, r.created_at) AS at, s.title,
        (SELECT m.text FROM messages m
          WHERE m.run_id = r.id AND m.author_kind <> 'agent' ORDER BY m.seq LIMIT 1) AS prompt,
        EXISTS (SELECT 1 FROM approvals ap WHERE ap.run_id = r.id AND ap.status = 'pending') AS waiting
      FROM runs r JOIN sessions s ON s.id = r.session_id
      WHERE r.agent_id = ${agentId}
      ORDER BY r.created_at DESC, r.id
      LIMIT ${limit}`);
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      at: ts.dec(r.at, db.kind),
      title: r.title,
      prompt: r.prompt,
      waiting: bool.dec(r.waiting, db.kind),
    }));
  });
}

/** Each agent's spend since `since` (its runs plus its `spend` rows), largest first. */
export function spendByAgentSince(
  space: SpaceRef,
  since: Date,
): Promise<{ agentId: string; microusd: number }[]> {
  return onSpace(space, async (db) => {
    const at = ts.enc(since, db.kind);
    const rows = await db.all<{ agent_id: string; total: unknown }>(sql`
      SELECT x.agent_id, sum(x.m) AS total FROM (
        SELECT agent_id, cost_microusd + tool_cost_microusd AS m FROM runs
          WHERE agent_id IS NOT NULL AND created_at >= ${at}
        UNION ALL
        SELECT agent_id, microusd AS m FROM spend
          WHERE agent_id IS NOT NULL AND created_at >= ${at}
      ) x
      GROUP BY x.agent_id
      HAVING sum(x.m) > 0
      ORDER BY total DESC, x.agent_id`);
    return rows.map((r) => ({ agentId: r.agent_id, microusd: Number(r.total) }));
  });
}

/** A run that has not ended, of a live agent, with who asked for it (the office). */
export interface OfficeRunRow {
  agent_id: string;
  status: string;
  origin: string;
  asker_id: string | null;
  asker_name: string | null;
}

/**
 * Every run that has not ended, of an agent that is not deleted, with the agent that handed it
 * over (a parent run's agent, or the lead of a child chat).
 */
export function listOfficeRuns(space: SpaceRef): Promise<OfficeRunRow[]> {
  return onSpace(space, (db) =>
    db.all<OfficeRunRow>(sql`
      SELECT r.agent_id, r.status, r.origin,
        coalesce(p.agent_id, lt.agent_id) AS asker_id,
        ask.name AS asker_name
      FROM runs r
      JOIN agents a ON a.id = r.agent_id AND a.deleted_at IS NULL
      LEFT JOIN runs p ON p.id = r.parent_run_id
      LEFT JOIN threads ct ON ct.id = r.thread_id
      LEFT JOIN threads lt ON lt.id = ct.parent_thread_id
      LEFT JOIN agents ask ON ask.id = coalesce(p.agent_id, lt.agent_id) AND ask.deleted_at IS NULL
      WHERE r.status IN ('queued', 'running')`),
  );
}

/**
 * Whether the database knows the time zone. Postgres: `now() AT TIME ZONE` must accept it.
 * SQLite has no zones of its own: the caller's `Intl` check is the test.
 */
export function isTimezoneKnown(space: SpaceRef, tz: string): Promise<boolean> {
  return onSpace(space, async (db) => {
    if (db.kind !== "pg") return true;
    try {
      await db.one(sql`SELECT now() AT TIME ZONE ${tz}`);
      return true;
    } catch {
      // ignore: Postgres refusing the zone is the answer
      return false;
    }
  });
}

// ── Threads, sessions and pages ─────────────────────────────────────────────

/** When the owner last wrote in each of the threads. Threads they never wrote in are absent. */
export function lastOwnerMessageTimes(
  space: SpaceRef,
  threadIds: string[],
): Promise<Map<string, Date>> {
  if (threadIds.length === 0) return Promise.resolve(new Map());
  return onSpace(space, async (db) => {
    const rows = await db.all<{ thread_id: string | null; at: unknown }>(sql`
      SELECT thread_id, max(created_at) AS at FROM messages
      WHERE thread_id IN ${sql.in(threadIds)} AND author_kind = 'owner'
      GROUP BY thread_id`);
    return new Map(
      rows.filter((r) => r.thread_id).map((r) => [r.thread_id!, ts.dec(r.at, db.kind)]),
    );
  });
}

/**
 * When each of the threads was last cleared: the start of its newest `clear` segment. Unlike the
 * thread's `updated_at` it moves only on the next `/clear`. Threads never cleared are absent.
 */
export function lastClearTimes(space: SpaceRef, threadIds: string[]): Promise<Map<string, Date>> {
  if (threadIds.length === 0) return Promise.resolve(new Map());
  return onSpace(space, async (db) => {
    const rows = await db.all<{ thread_id: string | null; at: unknown }>(sql`
      SELECT thread_id, max(created_at) AS at FROM sessions
      WHERE thread_id IN ${sql.in(threadIds)} AND started_reason = 'clear'
      GROUP BY thread_id`);
    return new Map(
      rows.filter((r) => r.thread_id).map((r) => [r.thread_id!, ts.dec(r.at, db.kind)]),
    );
  });
}

/** The sessions with these ids (any order); missing ids are left out. */
export function getSessionsByIds(space: SpaceRef, ids: string[]): Promise<Session[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return onSpace(space, async (db) =>
    (await db.all(sql`SELECT * FROM sessions WHERE id IN ${sql.in(ids)}`)).map((r) =>
      sessionRow(r, db.kind),
    ),
  );
}

/**
 * Which agent made each page version: the run that deployed it knows its agent, and the agent's
 * thread (any one) is where to link. By run id; unknown runs are left out.
 */
export function findPageMakers(
  space: SpaceRef,
  runIds: string[],
): Promise<Map<string, { agentId: string; threadId: string | null }>> {
  if (runIds.length === 0) return Promise.resolve(new Map());
  return onSpace(space, async (db) => {
    const found = await db.all<{ id: string; agent_id: string }>(
      sql`SELECT id, agent_id FROM runs WHERE id IN ${sql.in(runIds)}`,
    );
    const agentIds = [...new Set(found.map((r) => r.agent_id))];
    const chats =
      agentIds.length === 0
        ? []
        : await db.all<{ id: string; agent_id: string }>(
            sql`SELECT id, agent_id FROM threads WHERE agent_id IN ${sql.in(agentIds)}`,
          );
    const threadOf = new Map(chats.map((t) => [t.agent_id, t.id]));
    return new Map(
      found.map((r) => [r.id, { agentId: r.agent_id, threadId: threadOf.get(r.agent_id) ?? null }]),
    );
  });
}

/** Every run id the space has had (purge removes their folders). */
export async function listRunIds(space: SpaceRef): Promise<string[]> {
  const rows = await onSpace(space, (db) => db.all<{ id: string }>(sql`SELECT id FROM runs`));
  return rows.map((r) => r.id);
}

// ── Landlord: health, sign-in and push ──────────────────────────────────────

/** The space, when `userId` is a member of it and it is not archived (the request guard). */
export function getMemberSpace(spaceId: string, userId: string): Promise<Space | null> {
  return onLandlord(async (db) => {
    if (!(await getMembership(db, spaceId, userId))) return null;
    const space = await getSpace(db, spaceId);
    return space && !space.archivedAt ? space : null;
  });
}

/** One round trip to the landlord database (`GET /health`); throws when it does not answer. */
export async function pingDatabase(): Promise<void> {
  await onLandlord((db) => db.one(sql`SELECT 1 AS ok`));
}

/**
 * Sets a user's password sign-in hash and ends every session of theirs, in one transaction.
 * False: the user has no password sign-in (nothing changed).
 */
export function resetPasswordHash(userId: string, hash: string): Promise<boolean> {
  return inLandlordTx(async (db) => {
    const updated = await db.all<{ id: string }>(sql`
      UPDATE account SET password = ${hash}, updated_at = ${stamp(db.kind)}
      WHERE user_id = ${userId} AND provider_id = 'credential'
      RETURNING id`);
    if (updated.length === 0) return false;
    await db.run(sql`DELETE FROM session WHERE user_id = ${userId}`);
    return true;
  });
}

/**
 * Saves a device's push subscription, dropping the one it replaces (a renewed endpoint) in the
 * same transaction.
 */
export function replacePushSubscription(
  userId: string,
  replaces: string | null | undefined,
  input: Parameters<typeof upsertPushSubscription>[1],
): Promise<PushSubscriptionRow> {
  return inLandlordTx(async (db) => {
    if (replaces && replaces !== input.endpoint)
      await deletePushSubscriptionByEndpoint(db, userId, replaces);
    return upsertPushSubscription(db, input);
  });
}
