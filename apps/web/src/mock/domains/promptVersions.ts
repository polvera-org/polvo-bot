import type { PromptVersion } from "@polvo/shared";

import { uuid } from "../ids";
import { conflict, notFound, route, type MockContext } from "../http";
import { strip, T, type AgentRow, type Scoped } from "../types";
import { getInSpace, inSpace, items } from "./util";

export const PROMPT_VERSIONS = "agent_prompt_versions";
type Row = Scoped<PromptVersion>;
const rows = (ctx: MockContext, agentId: string) =>
  inSpace<Row>(ctx, PROMPT_VERSIONS)
    .filter((v) => v.agentId === agentId)
    .sort((a, b) => b.version - a.version);

/** As the API: the first change snapshots the prompt held now as v1, then adds the new one. */
export function recordPromptVersion(
  ctx: MockContext,
  agent: AgentRow,
  next: string,
  v: { source: "owner" | "rollback"; note?: string },
) {
  if (next === agent.instructions) return;
  const table = ctx.db.table<Row>(PROMPT_VERSIONS);
  const at = new Date(ctx.now()).toISOString();
  const make = (version: number, instructions: string, source: PromptVersion["source"], note: string | null): Row => ({
    spaceId: agent.spaceId,
    id: uuid(),
    agentId: agent.id,
    version,
    instructions,
    contentHash: `hash-${version}-${instructions.length}`,
    source,
    proposalId: null,
    note,
    createdBy: "owner",
    createdAt: at,
  });
  let n = rows(ctx, agent.id)[0]?.version ?? 0;
  if (n === 0) table.insert(make(++n, agent.instructions, "initial", null));
  table.insert(make(n + 1, next, v.source, v.note ?? null));
}

export const routes = [
  route("GET", "/agents/:id/prompt-versions", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    return items(rows(ctx, agent.id));
  }),
  route("POST", "/agents/:id/prompt-versions/:versionId/rollback", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const target = rows(ctx, agent.id).find((v) => v.id === ctx.params.versionId);
    if (!target) throw notFound("That version");
    if (target.instructions === agent.instructions)
      throw conflict("The agent already works from this version.");
    recordPromptVersion(ctx, agent, target.instructions, {
      source: "rollback",
      note: `Rolled back to v${target.version}`,
    });
    const next = ctx.db
      .table<AgentRow>(T.agents)
      .update(agent.id, { instructions: target.instructions, updatedAt: ctx.now() });
    return strip(next ?? agent);
  }),
];
