// The delegation hierarchy: "A may hand work to B". Edges have a composite key in the database;
// the DTO's `id` is a uuid derived from the pair, so it is stable and needs no column.
//
// The server refuses exactly what the team screen predicts: both use shared's
// `checkDelegationLine` / `checkDelegationSet` (self, loop, chain longer than the engine's depth
// limit), and a line a helper is working on right now (`inUse`, from active handed-off runs) cannot
// be removed. Refusals carry `details: DelegationRefusal`.
import { createHash } from "node:crypto";

import { addDelegationEdge, removeDelegationEdge } from "@polvo/db";
import type { TenantDb } from "@polvo/db";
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
import { sql } from "drizzle-orm";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { iso } from "../dto/map.js";
import { inSpace, inSpaceTx, spaceOf } from "../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../http/errors.js";

/** A name-based (v5-style) uuid of the pair. */
export function edgeId(fromAgentId: string, toAgentId: string): string {
  const h = createHash("sha1").update(`delegation:${fromAgentId}:${toAgentId}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

const lineKey = (l: DelegationLine) => `${l.fromAgentId}>${l.toAgentId}`;

/**
 * Lines a helper is working on right now: a run that has not ended, handed over by a run of the
 * asking agent (`parent_run_id`), or running in a child chat a lead started (the lead's chat is the
 * child chat's `parent_thread_id`). Keyed `from>to`.
 */
async function linesInUse(db: TenantDb): Promise<Set<string>> {
  const r = await db.execute<{ from_id: string; to_id: string }>(sql`
    select p.agent_id as from_id, c.agent_id as to_id
    from runs c join runs p on p.id = c.parent_run_id
    where c.status in ('queued', 'running') and c.agent_id is not null and p.agent_id is not null
    union
    select lt.agent_id as from_id, c.agent_id as to_id
    from runs c
    join threads ct on ct.id = c.thread_id
    join threads lt on lt.id = ct.parent_thread_id
    where c.status in ('queued', 'running') and c.agent_id is not null and lt.agent_id is not null`);
  return new Set(r.rows.map((x) => `${x.from_id}>${x.to_id}`));
}

/** Lines between live agents (a deleted agent keeps its row, so its lines are left out). */
async function listEdges(db: TenantDb): Promise<DelegationEdgeDto[]> {
  const rows = await db.execute<{ from_agent_id: string; to_agent_id: string; created_at: Date | string }>(sql`
    select e.from_agent_id, e.to_agent_id, e.created_at
    from delegation_edges e
    join agents f on f.id = e.from_agent_id and f.deleted_at is null
    join agents t on t.id = e.to_agent_id and t.deleted_at is null`);
  const busy = await linesInUse(db);
  return rows.rows
    .map((r) => ({
      id: edgeId(r.from_agent_id, r.to_agent_id),
      fromAgentId: r.from_agent_id,
      toAgentId: r.to_agent_id,
      createdAt: iso(new Date(r.created_at)),
      inUse: busy.has(`${r.from_agent_id}>${r.to_agent_id}`),
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

async function agentNames(db: TenantDb): Promise<Map<string, string>> {
  const r = await db.execute<{ id: string; name: string }>(sql`select id, name from agents where deleted_at is null`);
  return new Map(r.rows.map((x) => [x.id, x.name]));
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

async function assertAgents(db: TenantDb, lines: readonly DelegationLine[]): Promise<Map<string, string>> {
  const names = await agentNames(db);
  for (const l of lines)
    for (const id of [l.fromAgentId, l.toAgentId]) if (!names.has(id)) throw notFound("That agent");
  return names;
}

export function teamRoutes(app: ZApp, ctx: RouteContext): void {
  const items = z.object({ items: z.array(delegationEdgeSchema) });

  app.get("/api/team/edges", { schema: { response: { 200: items } } }, async (req) => ({
    items: await inSpace(req, (db) => listEdges(db)),
  }));

  /** Replace the whole set (architecture 12.2). Lines that stay keep their id and date. */
  app.put("/api/team/edges", { schema: { body: delegationSetInput, response: { 200: items } } }, async (req) => ({
    items: await inSpaceTx(req, async (db) => {
      const wanted = req.body.lines;
      const names = await assertAgents(db, wanted);
      const refusal = checkDelegationSet(wanted);
      if (refusal) throw refusalError(refusal, names);
      // Serialise concurrent saves of the set in this space.
      await db.execute(sql`lock table delegation_edges in share row exclusive mode`);
      const current = await listEdges(db);
      const keep = new Set(wanted.map(lineKey));
      const gone = current.filter((e) => !keep.has(lineKey(e)));
      const stuck = gone.find((e) => e.inUse);
      if (stuck) throw refusalError({ reason: "in_use", path: [stuck.fromAgentId, stuck.toAgentId] }, names);
      for (const e of gone) await removeDelegationEdge(db, e.fromAgentId, e.toAgentId);
      const have = new Set(current.map(lineKey));
      for (const l of wanted) {
        if (have.has(lineKey(l))) continue;
        have.add(lineKey(l));
        await addDelegationEdge(db, l.fromAgentId, l.toAgentId);
      }
      return listEdges(db);
    }),
  }));

  app.post("/api/team/edges", { schema: { body: delegationEdgeInput, response: { 201: delegationEdgeSchema } } }, async (req, reply) => {
    const line = req.body;
    const edge = await inSpaceTx(req, async (db) => {
      const names = await assertAgents(db, [line]);
      await db.execute(sql`lock table delegation_edges in share row exclusive mode`);
      const current = await listEdges(db);
      if (current.some((e) => lineKey(e) === lineKey(line)))
        throw conflict(`${names.get(line.fromAgentId)} can already ask ${names.get(line.toAgentId)} for help.`);
      const refusal = checkDelegationLine(current, line);
      if (refusal) throw refusalError(refusal, names);
      await addDelegationEdge(db, line.fromAgentId, line.toAgentId);
      return (await listEdges(db)).find((e) => lineKey(e) === lineKey(line))!;
    });
    return reply.code(201).send(edge);
  });

  app.delete("/api/team/edges/:id", { schema: { params: z.object({ id: z.uuid() }) } }, async (req, reply) => {
    await inSpaceTx(req, async (db) => {
      const edge = (await listEdges(db)).find((e) => e.id === req.params.id);
      if (!edge) throw notFound("That line");
      if (edge.inUse) throw refusalError({ reason: "in_use", path: [edge.fromAgentId, edge.toAgentId] }, await agentNames(db));
      await removeDelegationEdge(db, edge.fromAgentId, edge.toAgentId);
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
