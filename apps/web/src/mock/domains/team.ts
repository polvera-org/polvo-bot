import {
  checkDelegationLine,
  checkDelegationSet,
  delegationEdgeInput,
  delegationSetInput,
  DELEGATION_MAX_DEPTH,
  isTerminalRunState,
  type DelegationLine,
  type DelegationRefusal,
} from "@polvo/shared";

import { CORE_TEAM, READY_MADE_AGENTS } from "../fixtures/team";
import { OWNER } from "../fixtures/ids";
import { conflict, HttpError, invalid, notFound, parse, route, type MockContext } from "../http";
import {
  strip,
  T,
  type AgentRow,
  type EdgeRow,
  type MarketInstallRow,
  type RunRow,
  type SessionRow,
} from "../types";
import { OFFICE, type OfficeRow } from "./office";
import { getInSpace, inSpace, slugify } from "./util";

/**
 * Mock only: "pretend this helper is working for that agent" until `until`, so the in-use state
 * can be seen without starting a real handed-off run. `id` is `<spaceId>:<from>><to>`.
 */
type BusyRow = {
  id: string;
  spaceId: string;
  fromAgentId: string;
  toAgentId: string;
  until: string;
};
const BUSY = "teamBusy";

const lineKey = (l: DelegationLine) => `${l.fromAgentId}>${l.toAgentId}`;

/**
 * Lines a helper is working on right now: a run that has not ended, in a session handed over by
 * another agent's session (`parentSessionId`). Plus the demo's pretend ones, and the office's.
 */
function linesInUse(ctx: MockContext): Set<string> {
  const space = ctx.space();
  const sessions = new Map(inSpace<SessionRow>(ctx, T.sessions).map((s) => [s.id, s]));
  const busy = new Set<string>();
  for (const run of ctx.db.table<RunRow>(T.runs).where((r) => r.spaceId === space)) {
    if (isTerminalRunState(run.status)) continue;
    const child = sessions.get(run.sessionId);
    const parent = child?.parentSessionId ? sessions.get(child.parentSessionId) : undefined;
    if (child && parent) busy.add(`${parent.agentId}>${child.agentId}`);
  }
  // The office's pretend runs hold their lines too, as real runs would.
  for (const a of ctx.db.table<OfficeRow>(OFFICE).get(space)?.agents ?? [])
    if (a.running > 0)
      for (const w of a.workingFor) if (w.kind === "agent") busy.add(`${w.agentId}>${a.agentId}`);
  const now = ctx.now();
  for (const b of inSpace<BusyRow>(ctx, BUSY))
    if (b.until > now) busy.add(lineKey(b));
    else ctx.db.table<BusyRow>(BUSY).remove(b.id);
  return busy;
}

function list(ctx: MockContext) {
  const busy = linesInUse(ctx);
  return {
    items: inSpace<EdgeRow>(ctx, T.edges)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((e) => ({ ...strip(e), inUse: busy.has(lineKey(e)) })),
  };
}

/** Words the API answers with. The screen writes its own, with names; these are a fallback. */
function refuse(refusal: DelegationRefusal, names: (id: string) => string): HttpError {
  const n = refusal.path.map(names);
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
      return new HttpError(
        "conflict",
        `${n[1]} is working on something ${n[0]} handed over. Try again when it is done.`,
        refusal,
      );
  }
}

function namesOf(ctx: MockContext): (id: string) => string {
  const agents = new Map(inSpace<AgentRow>(ctx, T.agents).map((a) => [a.id, a.name]));
  return (id) => agents.get(id) ?? "an agent";
}

function assertAgents(ctx: MockContext, lines: readonly DelegationLine[]) {
  const ids = new Set(inSpace<AgentRow>(ctx, T.agents).map((a) => a.id));
  for (const l of lines)
    for (const id of [l.fromAgentId, l.toAgentId]) if (!ids.has(id)) throw notFound("Agent");
}

/** Agent id in this space for each bundled key present: added from the market, or by slug. */
function bundledAgents(ctx: MockContext): Map<string, string> {
  const space = ctx.space();
  const byKey = new Map<string, string>();
  const agents = inSpace<AgentRow>(ctx, T.agents);
  const ids = new Set(agents.map((a) => a.id));
  for (const m of ctx.db
    .table<MarketInstallRow>(T.marketInstalls)
    .where((r) => r.spaceId === space && r.entryId.startsWith("core/")))
    if (ids.has(m.installedId)) byKey.set(m.entryId, m.installedId);
  for (const { key } of READY_MADE_AGENTS) {
    if (byKey.has(key)) continue;
    const slug = key.slice("core/".length);
    const a = agents.find((x) => x.isBundled && x.slug === slug);
    if (a) byKey.set(key, a.id);
  }
  return byKey;
}

/** Mock only, so no shared schema: the demo's body is checked by hand. */
type DemoInput =
  /** Put the eight bundled agents in this space (those not there yet). */
  | { scenario: "ready-made" }
  /** Pretend a helper is working for the agent that asked, for `seconds`. */
  | { scenario: "busy"; fromAgentId: string; toAgentId: string; seconds: number }
  /** Stop every pretend job. */
  | { scenario: "calm" };

function demoInput(body: unknown): DemoInput {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.scenario === "ready-made" || b.scenario === "calm") return { scenario: b.scenario };
  if (
    b.scenario === "busy" &&
    typeof b.fromAgentId === "string" &&
    typeof b.toAgentId === "string"
  ) {
    const seconds = typeof b.seconds === "number" ? Math.min(3600, Math.max(1, b.seconds)) : 120;
    return { scenario: "busy", fromAgentId: b.fromAgentId, toAgentId: b.toAgentId, seconds };
  }
  throw invalid("Unknown demo scenario");
}

export const routes = [
  route("GET", "/team/edges", (ctx) => list(ctx)),

  /** Replace the whole set (architecture 12.2). Lines that stay keep their id and date. */
  route("PUT", "/team/edges", (ctx) => {
    const v = parse(delegationSetInput, ctx.body);
    assertAgents(ctx, v.lines);
    const names = namesOf(ctx);
    const refusal = checkDelegationSet(v.lines);
    if (refusal) throw refuse(refusal, names);

    const current = inSpace<EdgeRow>(ctx, T.edges);
    const wanted = new Set(v.lines.map(lineKey));
    const busy = linesInUse(ctx);
    const gone = current.filter((e) => !wanted.has(lineKey(e)));
    const stuck = gone.find((e) => busy.has(lineKey(e)));
    if (stuck)
      throw refuse({ reason: "in_use", path: [stuck.fromAgentId, stuck.toAgentId] }, names);

    const table = ctx.db.table<EdgeRow>(T.edges);
    for (const e of gone) table.remove(e.id);
    const have = new Set(current.map(lineKey));
    for (const l of v.lines) {
      if (have.has(lineKey(l))) continue;
      have.add(lineKey(l));
      table.insert({ ...l, id: ctx.uuid(), spaceId: ctx.space(), createdAt: ctx.now() });
    }
    return list(ctx);
  }),

  route(
    "POST",
    "/team/edges",
    (ctx) => {
      const v = parse(delegationEdgeInput, ctx.body);
      getInSpace<AgentRow>(ctx, T.agents, v.fromAgentId, "Agent");
      getInSpace<AgentRow>(ctx, T.agents, v.toAgentId, "Agent");
      const current = inSpace<EdgeRow>(ctx, T.edges);
      if (current.some((e) => lineKey(e) === lineKey(v)))
        throw conflict("That agent can already ask for this help");
      const refusal = checkDelegationLine(current, v);
      if (refusal) throw refuse(refusal, namesOf(ctx));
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
    if (linesInUse(ctx).has(lineKey(edge)))
      throw refuse({ reason: "in_use", path: [edge.fromAgentId, edge.toAgentId] }, namesOf(ctx));
    ctx.db.table<EdgeRow>(T.edges).remove(edge.id);
    return undefined;
  }),

  /** The catalog's shape, limited to the bundled agents in this space. */
  route("GET", "/team/suggested", (ctx) => {
    const byKey = bundledAgents(ctx);
    return {
      lines: CORE_TEAM.flatMap((l) => {
        const fromAgentId = byKey.get(l.from);
        const toAgentId = byKey.get(l.to);
        return fromAgentId && toAgentId ? [{ fromAgentId, toAgentId, why: l.why }] : [];
      }),
    };
  }),

  /** Mock only: states that are hard to reach by hand. The team screen's "Demo states" uses it. */
  route("POST", "/team/demo", (ctx) => {
    const v = demoInput(ctx.body);
    const space = ctx.space();
    if (v.scenario === "ready-made") {
      const present = bundledAgents(ctx);
      const taken = new Set(inSpace<AgentRow>(ctx, T.agents).map((a) => a.slug));
      let added = 0;
      for (const r of READY_MADE_AGENTS) {
        if (present.has(r.key)) continue;
        let slug = r.key.slice("core/".length);
        for (let n = 2; taken.has(slug); n++) slug = slugify(`${r.key.slice(5)}-${n}`);
        taken.add(slug);
        const now = ctx.now();
        ctx.db.table<AgentRow>(T.agents).insert({
          id: ctx.uuid(),
          spaceId: space,
          name: r.name,
          slug,
          job: r.job,
          instructions: "",
          harness: null,
          model: null,
          defaultWorkspaceId: null,
          allowedTools: [],
          skills: [],
          avatarSeed: r.avatarSeed,
          directChat: true,
          traits: [],
          credentialIds: [],
          perRunLimitUsd: null,
          weeklyLimitUsd: null,
          isBundled: true,
          bundledVersion: "1.0.0",
          createdByKind: "user",
          createdById: OWNER.id,
          createdAt: now,
          updatedAt: now,
        });
        added += 1;
      }
      return { added };
    }
    if (v.scenario === "busy") {
      const line = { fromAgentId: v.fromAgentId, toAgentId: v.toAgentId };
      if (!inSpace<EdgeRow>(ctx, T.edges).some((e) => lineKey(e) === lineKey(line)))
        throw notFound("Delegation");
      const until = new Date(Date.parse(ctx.now()) + v.seconds * 1000).toISOString();
      const id = `${space}:${lineKey(line)}`;
      const table = ctx.db.table<BusyRow>(BUSY);
      table.remove(id);
      table.insert({ id, spaceId: space, ...line, until });
      return { until };
    }
    ctx.db.table<BusyRow>(BUSY).removeWhere((b) => b.spaceId === space);
    // The office's pretend runs too (`fixtures/office.ts`).
    ctx.db.table<OfficeRow>(OFFICE).remove(space);
    return { calm: true };
  }),
];
