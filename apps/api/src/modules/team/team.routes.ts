// The delegation hierarchy: "A may hand work to B". Edges have a composite key in the database;
// the DTO's `id` is a uuid derived from the pair, so it is stable and needs no column.
//
// The server refuses exactly what the team screen predicts: both use shared's
// `checkDelegationLine` / `checkDelegationSet` (self, loop, chain longer than the engine's depth
// limit), and a line a helper is working on right now (`inUse`, from active handed-off runs) cannot
// be removed. Refusals carry `details: DelegationRefusal`.
import { createHash } from "node:crypto";

import { inAgentsTx, withAgents } from "@polvo/db";
import type { AgentOps } from "@polvo/db";
import {
  DELEGATION_MAX_DEPTH,
  checkDelegationLine,
  checkDelegationSet,
  delegationEdgeInput,
  delegationEdgeSchema,
  delegationSetInput,
  teamSuggestionSchema,
} from "@polvo/shared";
import type { DelegationEdgeDto, DelegationLine, DelegationRefusal } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { iso } from "../../dto/map.js";
import { spaceOf } from "../../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../../http/errors.js";

/** A name-based (v5-style) uuid of the pair. */
export function edgeId(fromAgentId: string, toAgentId: string): string {
  const h = createHash("sha1").update(`delegation:${fromAgentId}:${toAgentId}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

const lineKey = (l: DelegationLine) => `${l.fromAgentId}>${l.toAgentId}`;

/** Lines between live agents (a deleted agent keeps its row, so its lines are left out). */
async function listEdges(tx: AgentOps): Promise<DelegationEdgeDto[]> {
  const rows = await tx.liveEdges();
  // Lines a helper is working on right now (`inUse`), keyed `from>to`.
  const busy = await tx.linesInUse();
  return rows
    .map((r) => ({
      id: edgeId(r.fromAgentId, r.toAgentId),
      fromAgentId: r.fromAgentId,
      toAgentId: r.toAgentId,
      createdAt: iso(r.createdAt),
      inUse: busy.has(`${r.fromAgentId}>${r.toAgentId}`),
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** The refusal as an API error, with the screen's own reason in `details`. */
export function refusalError(refusal: DelegationRefusal, names: Map<string, string>): ApiError {
  const n = refusal.path.map((id) => names.get(id) ?? "an agent");
  switch (refusal.reason) {
    case "self":
      return invalid("An agent cannot ask itself for help.", refusal);
    case "loop":
      return invalid(`That would let them pass work in a circle: ${n.join(" → ")}.`, refusal);
    case "too_long":
      return invalid(
        `That chain is too long: ${n.join(" → ")}. Work can be handed on at most ${DELEGATION_MAX_DEPTH} times in a row.`,
        refusal,
      );
    case "in_use":
      return conflict(`${n[1]} is working on something ${n[0]} handed over. Try again when it is done.`, refusal);
  }
}

async function assertAgents(tx: AgentOps, lines: readonly DelegationLine[]): Promise<Map<string, string>> {
  const names = await tx.agentNames();
  for (const l of lines)
    for (const id of [l.fromAgentId, l.toAgentId]) if (!names.has(id)) throw notFound("That agent");
  return names;
}

export function teamRoutes(app: ZApp, ctx: RouteContext): void {
  const items = z.object({ items: z.array(delegationEdgeSchema) });

  app.get("/api/team/edges", { schema: { response: { 200: items } } }, async (req) => ({
    items: await withAgents(spaceOf(req), listEdges),
  }));

  /** Replace the whole set (architecture 12.2). Lines that stay keep their id and date. */
  app.put("/api/team/edges", { schema: { body: delegationSetInput, response: { 200: items } } }, async (req) => ({
    items: await inAgentsTx(spaceOf(req), async (tx) => {
      const wanted = req.body.lines;
      const names = await assertAgents(tx, wanted);
      const refusal = checkDelegationSet(wanted);
      if (refusal) throw refusalError(refusal, names);
      // Serialise concurrent saves of the set in this space.
      await tx.lockDelegationLines();
      const current = await listEdges(tx);
      const keep = new Set(wanted.map(lineKey));
      const gone = current.filter((e) => !keep.has(lineKey(e)));
      const stuck = gone.find((e) => e.inUse);
      if (stuck) throw refusalError({ reason: "in_use", path: [stuck.fromAgentId, stuck.toAgentId] }, names);
      for (const e of gone) await tx.removeDelegationEdge(e.fromAgentId, e.toAgentId);
      const have = new Set(current.map(lineKey));
      for (const l of wanted) {
        if (have.has(lineKey(l))) continue;
        have.add(lineKey(l));
        await tx.addDelegationEdge(l.fromAgentId, l.toAgentId);
      }
      return listEdges(tx);
    }),
  }));

  app.post("/api/team/edges", { schema: { body: delegationEdgeInput, response: { 201: delegationEdgeSchema } } }, async (req, reply) => {
    const line = req.body;
    const edge = await inAgentsTx(spaceOf(req), async (tx) => {
      const names = await assertAgents(tx, [line]);
      await tx.lockDelegationLines();
      const current = await listEdges(tx);
      if (current.some((e) => lineKey(e) === lineKey(line)))
        throw conflict(`${names.get(line.fromAgentId)} can already ask ${names.get(line.toAgentId)} for help.`);
      const refusal = checkDelegationLine(current, line);
      if (refusal) throw refusalError(refusal, names);
      await tx.addDelegationEdge(line.fromAgentId, line.toAgentId);
      return (await listEdges(tx)).find((e) => lineKey(e) === lineKey(line))!;
    });
    return reply.code(201).send(edge);
  });

  app.delete("/api/team/edges/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req, reply) => {
    await inAgentsTx(spaceOf(req), async (tx) => {
      const edge = (await listEdges(tx)).find((e) => e.id === req.params.id);
      if (!edge) throw notFound("That line");
      if (edge.inUse) throw refusalError({ reason: "in_use", path: [edge.fromAgentId, edge.toAgentId] }, await tx.agentNames());
      await tx.removeDelegationEdge(edge.fromAgentId, edge.toAgentId);
    });
    return reply.code(204).send();
  });

  /**
   * The catalog's team shape for the ready-made agents in this space, as agent ids (the screen
   * applies it with `PUT /team/edges`). The same lines `POST /market/team` adds.
   */
  app.get("/api/team/suggested", { schema: { response: { 200: teamSuggestionSchema } } }, async (req) => ({
    lines: await ctx.market.suggestedTeam(spaceOf(req)),
  }));
}
