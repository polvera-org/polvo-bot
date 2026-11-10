import { agentInputSchema, agentPatchSchema } from "@polvo/shared";

import { OWNER } from "../fixtures";
import { conflict, invalid, parse, route } from "../http";
import { strip, T, type AgentRow, type EdgeRow, type SkillRow, type WorkspaceRow } from "../types";
import { getInSpace, inSpace, items, slugify } from "./util";

function checkRefs(
  ctx: Parameters<typeof inSpace>[0],
  v: { skills?: string[]; defaultWorkspaceId?: string | null },
) {
  const skills = new Set(inSpace<SkillRow>(ctx, T.skills).map((s) => s.id));
  if (v.skills?.some((id) => !skills.has(id))) throw invalid("Unknown skill");
  if (v.defaultWorkspaceId)
    getInSpace<WorkspaceRow>(ctx, T.workspaces, v.defaultWorkspaceId, "Workspace");
}

export const routes = [
  route("GET", "/agents", (ctx) =>
    items(inSpace<AgentRow>(ctx, T.agents).sort((a, b) => a.name.localeCompare(b.name))),
  ),

  route("GET", "/agents/:id", (ctx) =>
    strip(getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent")),
  ),

  route(
    "POST",
    "/agents",
    (ctx) => {
      const v = parse(agentInputSchema, ctx.body);
      checkRefs(ctx, v);
      const slug = v.slug ?? slugify(v.name);
      if (inSpace<AgentRow>(ctx, T.agents).some((a) => a.slug === slug))
        throw conflict(`An agent called "${slug}" already exists`);
      const now = ctx.now();
      const row: AgentRow = {
        ...v,
        id: ctx.uuid(),
        spaceId: ctx.space(),
        slug,
        isBundled: false,
        bundledVersion: null,
        createdByKind: "user",
        createdById: OWNER.id,
        createdAt: now,
        updatedAt: now,
      };
      return strip(ctx.db.table<AgentRow>(T.agents).insert(row));
    },
    201,
  ),

  route("PATCH", "/agents/:id", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const v = parse(agentPatchSchema, ctx.body);
    checkRefs(ctx, v);
    const next = ctx.db.table<AgentRow>(T.agents).update(agent.id, { ...v, updatedAt: ctx.now() });
    return strip(next ?? agent);
  }),

  route("DELETE", "/agents/:id", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    ctx.db.table<AgentRow>(T.agents).remove(agent.id);
    ctx.db
      .table<EdgeRow>(T.edges)
      .removeWhere((e) => e.fromAgentId === agent.id || e.toAgentId === agent.id);
    return undefined;
  }),
];
