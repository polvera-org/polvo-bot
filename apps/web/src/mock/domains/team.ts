import { delegationEdgeInput } from "@polvo/shared";

import { conflict, parse, route } from "../http";
import { strip, T, type AgentRow, type EdgeRow } from "../types";
import { getInSpace, inSpace, items } from "./util";

export const routes = [
  route("GET", "/team/edges", (ctx) => items(inSpace<EdgeRow>(ctx, T.edges))),

  route(
    "POST",
    "/team/edges",
    (ctx) => {
      const v = parse(delegationEdgeInput, ctx.body);
      getInSpace<AgentRow>(ctx, T.agents, v.fromAgentId, "Agent");
      getInSpace<AgentRow>(ctx, T.agents, v.toAgentId, "Agent");
      if (
        inSpace<EdgeRow>(ctx, T.edges).some(
          (e) => e.fromAgentId === v.fromAgentId && e.toAgentId === v.toAgentId,
        )
      )
        throw conflict("That delegation already exists");
      return strip(
        ctx.db
          .table<EdgeRow>(T.edges)
          .insert({ ...v, id: ctx.uuid(), spaceId: ctx.space(), createdAt: ctx.now() }),
      );
    },
    201,
  ),

  route("DELETE", "/team/edges/:id", (ctx) => {
    const edge = getInSpace<EdgeRow>(ctx, T.edges, ctx.params.id ?? "", "Delegation");
    ctx.db.table<EdgeRow>(T.edges).remove(edge.id);
    return undefined;
  }),
];
