import {
  agentPauseInput,
  agentScorecardQuery,
  type AgentProfileDto,
  type AgentReadiness,
  type AgentStatusDto,
  type HarnessDto,
  type PluginDto,
} from "@polvo/shared";

import { demoScorecard } from "../fixtures/scorecard";
import { agentTools } from "../fixtures/agents";
import { pluginManifests } from "../fixtures/plugins";
import { profileExtras, startPaused, TOOL_FACTS, unknownTool } from "../fixtures/agentProfile";
import { notFound, parse, route, type MockContext } from "../http";
import {
  T,
  type AgentRow,
  type BudgetRow,
  type CredentialRow,
  type EdgeRow,
  type MessageRow,
  type RunRow,
  type SessionRow,
  type SkillRow,
  type WorkspaceRow,
} from "../types";
import { enabledPlugins, routes as pluginRoutes } from "./plugins";
import { getInSpace, inSpace } from "./util";

/** Mock-only table: which agents the owner paused. Filled from the fixtures on first use. */
const PAUSED = "agentPaused";
interface PausedRow {
  id: string;
  spaceId: string;
  paused: boolean;
}
const SEEDED = "__seeded";

function pausedTable(ctx: MockContext) {
  const table = ctx.db.table<PausedRow>(PAUSED);
  if (!table.get(SEEDED)) {
    table.insert({ id: SEEDED, spaceId: "", paused: false });
    const agents = ctx.db.table<AgentRow>(T.agents);
    for (const id of startPaused()) {
      const a = agents.get(id);
      if (a) table.insert({ id, spaceId: a.spaceId, paused: true });
    }
  }
  return table;
}

export const isPaused = (ctx: MockContext, agentId: string) =>
  pausedTable(ctx).get(agentId)?.paused === true;

/** Call another domain's read handler with the same context. */
function call<R>(
  method: "GET",
  path: string,
  ctx: MockContext,
  params: Record<string, string> = {},
): R {
  const r = pluginRoutes.find((x) => x.method === method && x.path === path);
  if (!r) throw notFound("Route");
  return r.handler({ ...ctx, params }) as R;
}

/** The program's plugin by its name on the plugins page ("Claude Code"); an unknown id as it is. */
const programName = (id: string) => pluginManifests.find((m) => m.id === id)?.name ?? id;

/** Can this agent work right now? Paused, its program not ready, or its folder not ready. */
function readinessOf(ctx: MockContext, agent: AgentRow): AgentReadiness {
  const ready: AgentReadiness = { status: "ready", reason: null, fixLabel: null, fixTo: null };
  if (isPaused(ctx, agent.id))
    return {
      status: "paused",
      reason: "Paused. It won't take work until you resume it.",
      fixLabel: null,
      fixTo: null,
    };
  if (agent.harness) {
    const name = programName(agent.harness);
    if (!enabledPlugins(ctx).has(agent.harness))
      return {
        status: "blocked",
        reason: `Its program, ${name}, is switched off.`,
        fixLabel: `Open ${name}`,
        fixTo: `/plugins/${encodeURIComponent(agent.harness)}`,
      };
    const plugin = call<PluginDto>("GET", "/plugins/:id", ctx, { id: agent.harness });
    if (plugin.status.health && plugin.status.health.status !== "ok") {
      const notSignedIn = /not signed in/i.test(plugin.status.health.message);
      return {
        status: "blocked",
        reason: notSignedIn
          ? `Its program, ${name}, isn't signed in.`
          : `Its program, ${name}, isn't working right now.`,
        fixLabel: `Open ${name}`,
        fixTo: `/plugins/${encodeURIComponent(agent.harness)}`,
      };
    }
  }
  if (agent.defaultWorkspaceId) {
    const ws = ctx.db.table<WorkspaceRow>(T.workspaces).get(agent.defaultWorkspaceId);
    if (ws && ws.status !== "ready" && ws.status !== "cloning")
      return {
        status: "blocked",
        reason: `Its folder, ${ws.name}, can't be found.`,
        fixLabel: "Open folders",
        fixTo: "/settings/workspaces",
      };
  }
  return ready;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function spendOf(ctx: MockContext, agent: AgentRow): AgentProfileDto["spend"] {
  const since = Date.parse(ctx.now()) - WEEK_MS;
  const runs = inSpace<RunRow>(ctx, T.runs).filter(
    (r) => r.agentId === agent.id && Date.parse(r.createdAt) >= since,
  );
  const week = runs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  const budget = ctx.db.table<BudgetRow>(T.budgets).get(ctx.space());
  const own = agent.weeklyLimitUsd ?? null;
  // The space's limit is kept per month; a week of it is 12/52.
  const space =
    budget?.monthlyLimitUsd != null
      ? Math.round(((budget.monthlyLimitUsd * 12) / 52) * 100) / 100
      : null;
  return {
    weekUsd: Math.round(week * 100) / 100,
    limitUsd: own ?? space,
    limitFrom: own != null ? "agent" : space != null ? "space" : "none",
    estimated: runs.some((r) => r.costUsd === null),
  };
}

const oneLine = (text: string) => {
  const line = (text.split("\n").find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
  return line.length > 72 ? `${line.slice(0, 69).trimEnd()}...` : line;
};

function outcomeOf(status: RunRow["status"]): "done" | "failed" | "stopped" | "working" {
  if (status === "succeeded") return "done";
  if (status === "failed") return "failed";
  if (status === "queued" || status === "running") return "working";
  return "stopped";
}

function recentWorkOf(ctx: MockContext, agent: AgentRow): AgentProfileDto["recentWork"] {
  const sessions = new Set(
    inSpace<SessionRow>(ctx, T.sessions)
      .filter((s) => s.agentId === agent.id)
      .map((s) => s.id),
  );
  const runs = new Map(inSpace<RunRow>(ctx, T.runs).map((r) => [r.id, r]));
  return inSpace<MessageRow>(ctx, T.messages)
    .filter((m) => sessions.has(m.sessionId) && m.runId && m.author !== "system" && m.text.trim())
    .map((m) => ({ m, run: runs.get(m.runId ?? "") }))
    .filter((x): x is { m: MessageRow; run: RunRow } => x.run !== undefined)
    .sort((a, b) => b.m.createdAt.localeCompare(a.m.createdAt))
    .slice(0, 8)
    .map(({ m, run }) => ({
      id: run.id,
      title: oneLine(m.text),
      outcome: outcomeOf(run.status),
      at: run.finishedAt ?? run.createdAt,
    }));
}

/** The other folders it may use, as the real API answers them (absent with none). */
function otherFolders(ctx: MockContext, agent: AgentRow) {
  const others = (agent.workspaceIds ?? [])
    .filter((id) => id !== agent.defaultWorkspaceId)
    .flatMap((id) => {
      const w = ctx.db.table<WorkspaceRow>(T.workspaces).get(id);
      return w ? [{ id: w.id, name: w.name }] : [];
    });
  return others.length > 0 ? { otherWorkspaces: others } : {};
}

function buildProfile(ctx: MockContext, agent: AgentRow): AgentProfileDto {
  const skillRows = inSpace<SkillRow>(ctx, T.skills);
  const workspace = agent.defaultWorkspaceId
    ? ctx.db.table<WorkspaceRow>(T.workspaces).get(agent.defaultWorkspaceId)
    : undefined;
  const logins = new Set(agent.credentialIds ?? []);
  const toolLabel = new Map(agentTools().map((t) => [t.id, t.label]));
  const agents = inSpace<AgentRow>(ctx, T.agents);
  const edges = inSpace<EdgeRow>(ctx, T.edges);
  const person = (id: string) => {
    const a = agents.find((x) => x.id === id);
    return a ? [{ id: a.id, name: a.name, job: a.job, avatarSeed: a.avatarSeed }] : [];
  };
  const harnesses = call<{ items: HarnessDto[] }>("GET", "/harnesses", ctx).items;
  const program = agent.harness ? harnesses.find((h) => h.id === agent.harness) : undefined;
  const extra = profileExtras()[agent.id];
  return {
    agentId: agent.id,
    paused: isPaused(ctx, agent.id),
    readiness: readinessOf(ctx, agent),
    skills: agent.skills.flatMap((id) => {
      const s = skillRows.find((x) => x.id === id);
      return s ? [{ id: s.id, name: s.name, summary: s.description }] : [];
    }),
    access: {
      workspace: workspace ? { id: workspace.id, name: workspace.name } : null,
      ...otherFolders(ctx, agent),
      // Every agent also has the always-on tools (web search), unlisted, as the real API says.
      tools: [
        ...agent.allowedTools,
        ...agentTools()
          .filter((t) => t.alwaysOn && !agent.allowedTools.includes(t.id))
          .map((t) => t.id),
      ].map((id) => {
        const f = TOOL_FACTS[id] ?? unknownTool(id);
        return { id, label: toolLabel.get(id) ?? f.label, does: f.does, asksFirst: f.asksFirst };
      }),
      logins: ctx.db
        .table<CredentialRow>(T.credentials)
        .where((c) => c.spaceId === ctx.space() && logins.has(c.id))
        .map((c) => ({ id: c.id, name: c.name })),
    },
    canAsk: edges.filter((e) => e.fromAgentId === agent.id).flatMap((e) => person(e.toAgentId)),
    askedBy: edges.filter((e) => e.toAgentId === agent.id).flatMap((e) => person(e.fromAgentId)),
    thinksWith: agent.harness
      ? {
          harness: agent.harness,
          harnessName: program?.name ?? programName(agent.harness),
          model: agent.model,
          modelName: agent.model
            ? (program?.models.find((m) => m.id === agent.model)?.name ?? agent.model)
            : null,
        }
      : null,
    spend: spendOf(ctx, agent),
    recentWork: recentWorkOf(ctx, agent),
    source: {
      kind: agent.isBundled ? "marketplace" : "yours",
      entryId: agent.isBundled ? (extra?.entryId ?? null) : null,
      version: agent.bundledVersion,
      edited: agent.editedSinceInstall === true,
      updateAvailable: agent.updateAvailable ?? extra?.updateNote !== undefined,
      updateNote: extra?.updateNote ?? null,
    },
  };
}

const statusOf = (ctx: MockContext, agent: AgentRow): AgentStatusDto => ({
  agentId: agent.id,
  paused: isPaused(ctx, agent.id),
  readiness: readinessOf(ctx, agent),
});

/** The agent profile screen's extra reads, and pause. */
export const routes = [
  route("GET", "/agents/:id/profile", (ctx) =>
    buildProfile(ctx, getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent")),
  ),

  route("GET", "/agents/:id/scorecard", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const { days } = parse(agentScorecardQuery, Object.fromEntries(ctx.query));
    return demoScorecard(agent.id, days ?? 30);
  }),

  route("GET", "/agents/:id/skills", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const skillRows = inSpace<SkillRow>(ctx, T.skills);
    return {
      items: agent.skills.flatMap((id) => {
        const s = skillRows.find((x) => x.id === id);
        return s ? [{ name: s.name, description: s.description }] : [];
      }),
    };
  }),

  route("GET", "/agent-status", (ctx) => ({
    items: inSpace<AgentRow>(ctx, T.agents).map((a) => statusOf(ctx, a)),
  })),

  route("POST", "/agents/:id/pause", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const { paused } = parse(agentPauseInput, ctx.body);
    const table = pausedTable(ctx);
    if (table.get(agent.id)) table.update(agent.id, { paused });
    else table.insert({ id: agent.id, spaceId: agent.spaceId, paused });
    return statusOf(ctx, agent);
  }),
];
