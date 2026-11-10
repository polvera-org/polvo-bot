// The delegation hierarchy: "A may hand work to B". Edges have a composite key in the database;
// the DTO's `id` is a uuid derived from the pair, so it is stable and needs no column.
import { createHash } from "node:crypto";

import { addDelegationEdge, delegationEdges, getAgent, removeDelegationEdge } from "@polvo/db";
import type { TenantDb } from "@polvo/db";
import { delegationEdgeInput, delegationEdgeSchema } from "@polvo/shared";
import type { DelegationEdgeDto } from "@polvo/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { iso } from "../dto/map.js";
import { inSpace } from "../http/context.js";
import { conflict, invalid, notFound } from "../http/errors.js";

/** A name-based (v5-style) uuid of the pair. */
export function edgeId(fromAgentId: string, toAgentId: string): string {
  const h = createHash("sha1").update(`delegation:${fromAgentId}:${toAgentId}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

async function listEdges(db: TenantDb): Promise<DelegationEdgeDto[]> {
  const rows = await db.select().from(delegationEdges);
  return rows
    .map((r) => ({ id: edgeId(r.fromAgentId, r.toAgentId), fromAgentId: r.fromAgentId, toAgentId: r.toAgentId, createdAt: iso(r.createdAt) }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function teamRoutes(app: ZApp, _ctx: RouteContext): void {
  app.get("/api/team/edges", { schema: { response: { 200: z.object({ items: z.array(delegationEdgeSchema) }) } } }, async (req) => ({
    items: await inSpace(req, (db) => listEdges(db)),
  }));

  app.post("/api/team/edges", { schema: { body: delegationEdgeInput, response: { 201: delegationEdgeSchema } } }, async (req, reply) => {
    const { fromAgentId, toAgentId } = req.body;
    const edge = await inSpace(req, async (db) => {
      const [from, to] = [await getAgent(db, fromAgentId), await getAgent(db, toAgentId)];
      if (!from || from.deletedAt || !to || to.deletedAt) throw invalid("Both agents must exist in this space.");
      const [existing] = await db
        .select()
        .from(delegationEdges)
        .where(and(eq(delegationEdges.fromAgentId, fromAgentId), eq(delegationEdges.toAgentId, toAgentId)));
      if (existing) throw conflict(`${from.name} may hand work to ${to.name} already.`);
      await addDelegationEdge(db, fromAgentId, toAgentId);
      return (await listEdges(db)).find((e) => e.fromAgentId === fromAgentId && e.toAgentId === toAgentId)!;
    });
    return reply.code(201).send(edge);
  });

  app.delete("/api/team/edges/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req, reply) => {
    await inSpace(req, async (db) => {
      const edge = (await listEdges(db)).find((e) => e.id === req.params.id);
      if (!edge) throw notFound("That line");
      await removeDelegationEdge(db, edge.fromAgentId, edge.toAgentId);
    });
    return reply.code(204).send();
  });
}
