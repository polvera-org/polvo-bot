import {
  isTerminalRunState,
  type CapacityDto,
  type OfficeAgentDto,
  type OfficeAsker,
  type OfficeDto,
} from "@polvo/shared";

import { route, type MockContext } from "../http";
import { T, type AgentRow, type RunRow, type SessionRow, type ThreadRow } from "../types";
import { mustBeSignedIn } from "./auth";
import { ORCH, type CapacityRow } from "./orchestration";
import { inSpace } from "./util";

/**
 * The office (`GET /office`): who is running right now in this space, how many runs each, and
 * who they work for. Like the API, it counts the runs that go now (a message you send, a child
 * chat a lead spawned); on top, a fixed picture per space (`fixtures/office.ts`) so several runs
 * of one agent can be seen without starting them.
 */

/** Table name of this domain. One row per space, `id` = the space id. */
export const OFFICE = "office";

/** An asker as stored: the name is looked up on read. */
type StoredAsker = { kind: "owner"; agentId: null } | { kind: "agent"; agentId: string };
export type OfficeRow = {
  id: string;
  spaceId: string;
  agents: (Omit<OfficeAgentDto, "workingFor"> & { workingFor: StoredAsker[] })[];
};

function capacity(ctx: MockContext): CapacityDto {
  const row = ctx.db.table<CapacityRow>(ORCH.capacity).get("capacity");
  return { max: row?.max ?? 4, running: row?.running ?? 0, queued: row?.queued ?? 0 };
}

type Tally = OfficeRow["agents"][number];

/**
 * The runs that really go in the mock right now, as the API counts them: a queued run waits, any
 * other run that has not ended runs. Each works for the agent of its parent session (a handed-off
 * run), or for the agent of the lead's chat (a child chat), or else for you.
 */
function liveRuns(ctx: MockContext): Tally[] {
  const sessions = new Map(inSpace<SessionRow>(ctx, T.sessions).map((s) => [s.id, s]));
  const threads = inSpace<ThreadRow>(ctx, T.threads);
  const threadOf = new Map(
    threads.flatMap((t) => (t.currentSessionId ? [[t.currentSessionId, t]] : [])),
  );
  const byIdThread = new Map(threads.map((t) => [t.id, t]));
  const out = new Map<string, Tally>();
  for (const run of inSpace<RunRow>(ctx, T.runs)) {
    if (isTerminalRunState(run.status)) continue;
    const session = sessions.get(run.sessionId);
    if (!session) continue;
    const parentSession = session.parentSessionId
      ? sessions.get(session.parentSessionId)
      : undefined;
    const lead = threadOf.get(session.id)?.parentThreadId;
    const leadAgent = lead ? byIdThread.get(lead)?.agentId : null;
    const askerId = parentSession?.agentId ?? leadAgent ?? null;
    const t = out.get(session.agentId) ?? {
      agentId: session.agentId,
      running: 0,
      waiting: 0,
      workingFor: [],
    };
    if (run.status === "queued") t.waiting++;
    else t.running++;
    // Like the API, a waiting run names who it is for too; each asker once.
    const asker: StoredAsker = askerId
      ? { kind: "agent", agentId: askerId }
      : { kind: "owner", agentId: null };
    if (!t.workingFor.some((w) => w.kind === asker.kind && w.agentId === asker.agentId))
      t.workingFor.push(asker);
    out.set(session.agentId, t);
  }
  return [...out.values()];
}

/** The fixed picture plus the live runs, one entry per agent. */
function merge(fixed: readonly Tally[], live: readonly Tally[]): Tally[] {
  const out = new Map<string, Tally>(
    fixed.map((a) => [a.agentId, { ...a, workingFor: [...a.workingFor] }]),
  );
  for (const l of live) {
    const a = out.get(l.agentId);
    if (!a) out.set(l.agentId, l);
    else {
      a.running += l.running;
      a.waiting += l.waiting;
      for (const w of l.workingFor)
        if (!a.workingFor.some((x) => x.kind === w.kind && x.agentId === w.agentId))
          a.workingFor.push(w);
    }
  }
  return [...out.values()];
}

/** The API names the owner "you" (`apps/api/src/modules/office/office.routes.ts`). */
const OWNER_ASKER: OfficeAsker = { kind: "owner", agentId: null, name: "you" };

/** As the API orders them: the owner first, then agents by name. */
const byAsker = (x: OfficeAsker, y: OfficeAsker) =>
  (x.kind === "owner" ? 0 : 1) - (y.kind === "owner" ? 0 : 1) || x.name.localeCompare(y.name);

function read(ctx: MockContext): OfficeDto {
  const names = new Map(inSpace<AgentRow>(ctx, T.agents).map((a) => [a.id, a.name]));
  const row = ctx.db.table<OfficeRow>(OFFICE).get(ctx.space());
  const agents = merge(row?.agents ?? [], liveRuns(ctx))
    // An agent deleted since the fixture was written runs nothing.
    .filter((a) => names.has(a.agentId) && a.running + a.waiting > 0)
    .map((a) => ({
      ...a,
      workingFor: a.workingFor
        .flatMap((w): OfficeAsker[] =>
          w.kind === "owner"
            ? [OWNER_ASKER]
            : names.has(w.agentId)
              ? [{ kind: "agent" as const, agentId: w.agentId, name: names.get(w.agentId)! }]
              : [],
        )
        .sort(byAsker),
    }))
    .sort((x, y) => x.agentId.localeCompare(y.agentId));
  return { agents, capacity: capacity(ctx) };
}

export const routes = [
  route("GET", "/office", (ctx): OfficeDto => {
    mustBeSignedIn(ctx);
    return read(ctx);
  }),
];
