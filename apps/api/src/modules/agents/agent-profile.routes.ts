// The agent profile screen's reads (`GET /agents/:id/profile`, `GET /agent-status`), the
// composer's list of the agent's skills (`GET /agents/:id/skills`) and pause
// (`POST /agents/:id/pause`). The facts come joined, so the screen needs no other request. A
// paused agent is refused new work by the engine itself (`pausedError`): chat, automation steps
// and work handed to it all start through `startInSession`.
import {
  agentSpendSince,
  getAgent,
  getOpenWorkspaceName,
  getSpaceSettings,
  hasEstimatedCostSince,
  listAgentPeople,
  listAgents,
  listAgentSkills,
  listBrokenWorkspaces,
  listRecentAgentRuns,
  setAgentPaused,
  weekStart,
} from "@polvo/db";
import type { Agent } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { agentScorecardQuery, agentScorecardSchema, agentPauseInput, agentProfileSchema, agentSkillSchema, agentStatusSchema } from "@polvo/shared";
import type {
  AgentProfileDto,
  AgentProfilePerson,
  AgentProgramOption,
  AgentReadiness,
  AgentStatusDto,
} from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf } from "../../http/context.js";
import { loadAgentDto } from "../../dto/load.js";
import { scorecardDto } from "../../dto/scorecard.js";
import { createScorecard, InvalidScorecardWindow } from "../../scorecard/index.js";
import { invalid, notFound } from "../../http/errors.js";
import { programOptions } from "./programs.js";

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

async function factsOf(ctx: RouteContext, space: SpaceRef): Promise<Facts> {
  const ws = await listBrokenWorkspaces(space);
  return {
    programs: await programOptions(ctx.deps, space),
    brokenWorkspaces: new Map(ws.map((w) => [w.id, w.name])),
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

async function peopleOf(space: SpaceRef, agentId: string): Promise<{ canAsk: AgentProfilePerson[]; askedBy: AgentProfilePerson[] }> {
  const rows = await listAgentPeople(space, agentId);
  const person = (x: (typeof rows)[number]): AgentProfilePerson => ({ id: x.id, name: x.name, job: x.description, avatarSeed: x.avatarSeed });
  return {
    canAsk: rows.filter((x) => x.dir === "to").map(person),
    askedBy: rows.filter((x) => x.dir === "from").map(person),
  };
}

async function spendOf(space: SpaceRef, agent: Agent, timezone: string): Promise<AgentProfileDto["spend"]> {
  const since = weekStart(timezone);
  const week = await agentSpendSince(space, agent.id, since, { includeSpend: true });
  const settings = await getSpaceSettings(space);
  const estimated = await hasEstimatedCostSince(space, since, agent.id);
  // The engine's budget reads the same: the agent's own weekly cap, else the space's per-agent cap.
  const own = agent.weekCapMicrousd;
  const cap = own ?? settings.agentWeekCapMicrousd;
  const none = cap >= NO_LIMIT_MICROUSD;
  return {
    weekUsd: week / 1_000_000,
    limitUsd: none ? null : cap / 1_000_000,
    limitFrom: none ? "none" : own !== null ? "agent" : "space",
    estimated,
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

async function recentWorkOf(space: SpaceRef, agentId: string): Promise<AgentProfileDto["recentWork"]> {
  const rows = await listRecentAgentRuns(space, agentId, RECENT);
  return rows.map((x) => ({
    id: x.id,
    title: oneLine(x.prompt ?? "") || oneLine(x.title) || "A task",
    outcome: x.waiting && (x.status === "running" || x.status === "queued") ? "waiting" : (OUTCOME[x.status] ?? "stopped"),
    at: x.at.toISOString(),
  }));
}

async function profileOf(ctx: RouteContext, space: SpaceRef, id: string): Promise<AgentProfileDto | null> {
  const dto = await loadAgentDto(space, id, ctx.market);
  const agent = await getAgent(space, id);
  if (!dto || !agent) return null;
  const facts = await factsOf(ctx, space);
  const skills = await listAgentSkills(space, id);
  const granted = new Set(dto.credentialIds ?? []);
  const logins = granted.size
    ? (await ctx.deps.credentials.list(space)).filter((c) => granted.has(c.id)).map((c) => ({ id: c.id, name: c.label }))
    : [];
  const ws = agent.defaultWorkspaceId ? await getOpenWorkspaceName(space, agent.defaultWorkspaceId) : null;
  // The other folders it may use, in order (`dto.workspaceIds` lists the default first).
  const others: { id: string; name: string }[] = [];
  for (const wid of (dto.workspaceIds ?? []).filter((x) => x !== agent.defaultWorkspaceId)) {
    const row = await getOpenWorkspaceName(space, wid);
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
    ...(await peopleOf(space, id)),
    thinksWith: agent.harness
      ? {
          harness: agent.harness,
          harnessName: program?.name ?? agent.harness,
          model: agent.model,
          modelName: agent.model ? (program?.models.find((m) => m.id === agent.model)?.name ?? agent.model) : null,
        }
      : null,
    spend: await spendOf(space, agent, space.timezone),
    recentWork: await recentWorkOf(space, id),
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
    const p = await profileOf(ctx, spaceOf(req), req.params.id);
    if (!p) throw notFound("That agent");
    return p;
  });

  const scorecard = ctx.deps.scorecard ?? createScorecard();
  app.get("/api/agents/:id/scorecard", { schema: {
    params: idParam, querystring: agentScorecardQuery, response: { 200: agentScorecardSchema },
  } }, async (req) => {
    const space = spaceOf(req);
    const agent = await getAgent(space, req.params.id);
    if (!agent || agent.deletedAt) throw notFound("That agent");
    try {
      const result = await scorecard.read(space, agent.id, req.query);
      return scorecardDto(result, ctx.deps.redactor);
    } catch (err) {
      if (err instanceof InvalidScorecardWindow) throw invalid(err.message);
      throw err;
    }
  });

  // The skills its runs get (the same list as `runs/request.ts`), for "/" in the composer.
  app.get("/api/agents/:id/skills", { schema: { params: idParam, response: { 200: z.object({ items: z.array(agentSkillSchema) }) } } }, async (req) => {
    const space = spaceOf(req);
    const agent = await getAgent(space, req.params.id);
    if (!agent || agent.deletedAt) throw notFound("That agent");
    return { items: (await listAgentSkills(space, agent.id)).map((s) => ({ name: s.name, description: s.description })) };
  });

  app.get("/api/agent-status", { schema: { response: { 200: z.object({ items: z.array(agentStatusSchema) }) } } }, async (req) => {
    const space = spaceOf(req);
    const facts = await factsOf(ctx, space);
    return { items: (await listAgents(space)).map((a) => statusOf(a, facts)) };
  });

  app.post("/api/agents/:id/pause", { schema: { params: idParam, body: agentPauseInput, response: { 200: agentStatusSchema } } }, async (req) => {
    const space = spaceOf(req);
    const current = await getAgent(space, req.params.id);
    if (!current || current.deletedAt) throw notFound("That agent");
    const a = (await setAgentPaused(space, current.id, req.body.paused)) ?? current;
    return statusOf(a, await factsOf(ctx, space));
  });
}
