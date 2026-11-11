// The agent profile screen's reads (`GET /agents/:id/profile`, `GET /agent-status`) and pause
// (`POST /agents/:id/pause`). The facts come joined, so the screen needs no other request. A
// paused agent is refused new work by the engine itself (`pausedError`): chat, automation steps
// and work handed to it all start through `startInSession`.
import { agentSpendSince, getAgent, getSpaceSettings, listAgents, listAgentSkills, setAgentPaused, weekStart } from "@polvo/db";
import type { Agent, TenantDb } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { agentPauseInput, agentProfileSchema, agentStatusSchema } from "@polvo/shared";
import type {
  AgentProfileDto,
  AgentProfilePerson,
  AgentProgramOption,
  AgentReadiness,
  AgentStatusDto,
} from "@polvo/shared";
import { sql } from "drizzle-orm";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { inSpace, spaceOf } from "../http/context.js";
import { notFound } from "../http/errors.js";
import { loadAgentDto, programOptions } from "./agents.js";

const idParam = z.object({ id: z.uuid() });

/** "No limit" is stored as this cap (see `settings.ts`). */
const NO_LIMIT_MICROUSD = 100_000_000_000;
const RECENT = 8;

const READY: AgentReadiness = { status: "ready", reason: null, fixLabel: null, fixTo: null };
const PAUSED: AgentReadiness = {
  status: "paused",
  reason: "Paused. It won't take work until you resume it.",
  fixLabel: null,
  fixTo: null,
};

/** What the readiness check needs to know about the space, worked out once per request. */
interface Facts {
  programs: AgentProgramOption[];
  /** Workspaces that cannot be opened now: id → name. */
  brokenWorkspaces: Map<string, string>;
}

async function factsOf(ctx: RouteContext, space: SpaceRef, db: TenantDb): Promise<Facts> {
  const ws = await db.execute<{ id: string; name: string }>(
    sql`select id, name from workspaces where archived_at is null and status not in ('ready', 'cloning')`,
  );
  return {
    programs: await programOptions(ctx.deps, space),
    brokenWorkspaces: new Map(ws.rows.map((w) => [w.id, w.name])),
  };
}

const pluginPath = (id: string) => `/plugins/${encodeURIComponent(id)}`;

/** Can it work right now? Paused, its program off or not ready, no program at all, or its folder broken. */
export function readinessOf(agent: Pick<Agent, "pausedAt" | "harness" | "defaultWorkspaceId">, f: Facts): AgentReadiness {
  if (agent.pausedAt) return PAUSED;
  if (agent.harness) {
    const p = f.programs.find((x) => x.id === agent.harness);
    const name = p?.name ?? agent.harness;
    if (!p || !p.enabled)
      return { status: "blocked", reason: `Its program, ${name}, is switched off.`, fixLabel: `Open ${name}`, fixTo: pluginPath(agent.harness) };
    if (!p.ready)
      return {
        status: "blocked",
        reason: /not signed in/i.test(p.reason ?? "")
          ? `Its program, ${name}, isn't signed in.`
          : `Its program, ${name}, isn't working right now.`,
        fixLabel: `Open ${name}`,
        fixTo: pluginPath(agent.harness),
      };
  } else if (!f.programs.some((p) => p.enabled && p.ready)) {
    return { status: "blocked", reason: "No program is ready to think with.", fixLabel: "Open plugins", fixTo: "/plugins" };
  }
  const broken = agent.defaultWorkspaceId ? f.brokenWorkspaces.get(agent.defaultWorkspaceId) : undefined;
  if (broken)
    return { status: "blocked", reason: `Its folder, ${broken}, can't be opened.`, fixLabel: "Open workspaces", fixTo: "/settings/workspaces" };
  return READY;
}

const statusOf = (agent: Agent, f: Facts): AgentStatusDto => ({
  agentId: agent.id,
  paused: agent.pausedAt !== null,
  readiness: readinessOf(agent, f),
});

/** `does` finishes "Can …": the title with its first letter small ("post to Slack"). */
const doesOf = (title: string) => title.charAt(0).toLowerCase() + title.slice(1);

function toolsOf(ctx: RouteContext, space: SpaceRef, ids: string[]): AgentProfileDto["access"]["tools"] {
  const known = new Map(ctx.deps.kernel.registry(space.id).tools().map(({ value: t }) => [t.name, t]));
  // Every agent has the `everyAgent` tools (web search) without listing them.
  const all = [...ids, ...[...known.values()].filter((t) => t.everyAgent && !ids.includes(t.name)).map((t) => t.name)];
  return all.map((id) => {
    const t = known.get(id);
    if (!t) {
      // Its plugin is off: still shown, in plain words, and treated as asking first.
      const words = id.replace(/[_-]+/g, " ");
      return { id, label: words, does: `use ${words}`, asksFirst: true };
    }
    // Outward tools (a post, a publish) always wait for the owner's OK (G-3).
    return { id, label: t.title, does: doesOf(t.title), asksFirst: t.effect === "outward" };
  });
}

async function peopleOf(db: TenantDb, agentId: string): Promise<{ canAsk: AgentProfilePerson[]; askedBy: AgentProfilePerson[] }> {
  const r = await db.execute<{ dir: "to" | "from"; id: string; name: string; description: string; avatar_seed: string | null }>(sql`
    select 'to' as dir, a.id, a.name, a.description, a.avatar_seed
      from delegation_edges e join agents a on a.id = e.to_agent_id and a.deleted_at is null
      where e.from_agent_id = ${agentId}
    union all
    select 'from' as dir, a.id, a.name, a.description, a.avatar_seed
      from delegation_edges e join agents a on a.id = e.from_agent_id and a.deleted_at is null
      where e.to_agent_id = ${agentId}
    order by name`);
  const person = (x: (typeof r.rows)[number]): AgentProfilePerson => ({ id: x.id, name: x.name, job: x.description, avatarSeed: x.avatar_seed });
  return {
    canAsk: r.rows.filter((x) => x.dir === "to").map(person),
    askedBy: r.rows.filter((x) => x.dir === "from").map(person),
  };
}

async function spendOf(db: TenantDb, agent: Agent, timezone: string): Promise<AgentProfileDto["spend"]> {
  const since = await weekStart(db, timezone);
  const week = await agentSpendSince(db, agent.id, since, { includeSpend: true });
  const settings = await getSpaceSettings(db);
  const est = await db.execute<{ e: boolean }>(
    sql`select exists(select 1 from runs where agent_id = ${agent.id} and cost_estimated and created_at >= ${since.toISOString()}::timestamptz) as e`,
  );
  // The engine's budget reads the same: the agent's own weekly cap, else the space's per-agent cap.
  const own = agent.weekCapMicrousd;
  const cap = own ?? settings.agentWeekCapMicrousd;
  const none = cap >= NO_LIMIT_MICROUSD;
  return {
    weekUsd: week / 1_000_000,
    limitUsd: none ? null : cap / 1_000_000,
    limitFrom: none ? "none" : own !== null ? "agent" : "space",
    estimated: Boolean(est.rows[0]?.e),
  };
}

const OUTCOME: Record<string, AgentProfileDto["recentWork"][number]["outcome"]> = {
  succeeded: "done",
  failed: "failed",
  timed_out: "failed",
  cancelled: "stopped",
  capped: "stopped",
  queued: "working",
  running: "working",
};

const oneLine = (text: string) => {
  const line = (text.split("\n").find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
  return line.length > 72 ? `${line.slice(0, 69).trimEnd()}...` : line;
};

async function recentWorkOf(db: TenantDb, agentId: string): Promise<AgentProfileDto["recentWork"]> {
  const r = await db.execute<{ id: string; status: string; at: Date | string; prompt: string | null; title: string; waiting: boolean }>(sql`
    select r.id, r.status, coalesce(r.finished_at, r.created_at) as at, s.title,
      (select m.text from messages m where m.run_id = r.id and m.author_kind <> 'agent' order by m.seq limit 1) as prompt,
      exists(select 1 from approvals ap where ap.run_id = r.id and ap.status = 'pending') as waiting
    from runs r join sessions s on s.id = r.session_id
    where r.agent_id = ${agentId}
    order by r.created_at desc, r.id
    limit ${RECENT}`);
  return r.rows.map((x) => ({
    id: x.id,
    title: oneLine(x.prompt ?? "") || oneLine(x.title) || "A task",
    outcome: x.waiting && (x.status === "running" || x.status === "queued") ? "waiting" : (OUTCOME[x.status] ?? "stopped"),
    at: new Date(x.at).toISOString(),
  }));
}

async function profileOf(ctx: RouteContext, space: SpaceRef, db: TenantDb, id: string): Promise<AgentProfileDto | null> {
  const dto = await loadAgentDto(db, id, ctx.market);
  const agent = await getAgent(db, id);
  if (!dto || !agent) return null;
  const facts = await factsOf(ctx, space, db);
  const skills = await listAgentSkills(db, id);
  const granted = new Set(dto.credentialIds ?? []);
  const logins = granted.size
    ? (await ctx.deps.credentials.list(space)).filter((c) => granted.has(c.id)).map((c) => ({ id: c.id, name: c.label }))
    : [];
  const ws = agent.defaultWorkspaceId
    ? (await db.execute<{ id: string; name: string }>(sql`select id, name from workspaces where id = ${agent.defaultWorkspaceId} and archived_at is null`)).rows[0]
    : undefined;
  // The other folders it may use, in order (`dto.workspaceIds` lists the default first).
  const others: { id: string; name: string }[] = [];
  for (const wid of (dto.workspaceIds ?? []).filter((x) => x !== agent.defaultWorkspaceId)) {
    const row = (await db.execute<{ id: string; name: string }>(sql`select id, name from workspaces where id = ${wid} and archived_at is null`)).rows[0];
    if (row) others.push({ id: row.id, name: row.name });
  }
  const program = agent.harness ? facts.programs.find((p) => p.id === agent.harness) : undefined;
  return {
    agentId: id,
    paused: agent.pausedAt !== null,
    readiness: readinessOf(agent, facts),
    skills: skills.map((s) => ({ id: s.id, name: s.name, summary: s.description })),
    access: {
      workspace: ws ? { id: ws.id, name: ws.name } : null,
      ...(others.length > 0 ? { otherWorkspaces: others } : {}),
      tools: toolsOf(ctx, space, agent.allowedTools),
      logins,
    },
    ...(await peopleOf(db, id)),
    thinksWith: agent.harness
      ? {
          harness: agent.harness,
          harnessName: program?.name ?? agent.harness,
          model: agent.model,
          modelName: agent.model ? (program?.models.find((m) => m.id === agent.model)?.name ?? agent.model) : null,
        }
      : null,
    spend: await spendOf(db, agent, space.timezone),
    recentWork: await recentWorkOf(db, id),
    source: {
      kind: agent.sourcePlugin ? "marketplace" : "yours",
      entryId: agent.sourcePlugin ? agent.sourceKey : null,
      version: agent.sourcePlugin ? agent.sourceVersion : null,
      edited: dto.editedSinceInstall === true,
      updateAvailable: ctx.market.updateAvailable("agent", agent),
      updateNote: null,
    },
  };
}

export function agentProfileRoutes(app: ZApp, ctx: RouteContext): void {
  app.get("/api/agents/:id/profile", { schema: { params: idParam, response: { 200: agentProfileSchema } } }, async (req) => {
    const p = await inSpace(req, (db) => profileOf(ctx, spaceOf(req), db, req.params.id));
    if (!p) throw notFound("That agent");
    return p;
  });

  app.get("/api/agent-status", { schema: { response: { 200: z.object({ items: z.array(agentStatusSchema) }) } } }, async (req) =>
    inSpace(req, async (db) => {
      const facts = await factsOf(ctx, spaceOf(req), db);
      return { items: (await listAgents(db)).map((a) => statusOf(a, facts)) };
    }),
  );

  app.post("/api/agents/:id/pause", { schema: { params: idParam, body: agentPauseInput, response: { 200: agentStatusSchema } } }, async (req) =>
    inSpace(req, async (db) => {
      const current = await getAgent(db, req.params.id);
      if (!current || current.deletedAt) throw notFound("That agent");
      const a = (await setAgentPaused(db, current.id, req.body.paused)) ?? current;
      return statusOf(a, await factsOf(ctx, spaceOf(req), db));
    }),
  );
}
