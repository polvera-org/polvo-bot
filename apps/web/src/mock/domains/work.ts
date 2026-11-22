import {
  EGRESS_DAYS_MAX,
  type RunEgressDto,
  type SessionWorkDto,
  type SpaceEgressDto,
} from "@polvo/shared";

import { invalid, route } from "../http";
import type { MockContext } from "../http";
import { strip, T, type RunRow, type Scoped, type ThreadRow } from "../types";
import { ORCH, type ChildRow } from "./orchestration";
import { getInSpace, inSpace } from "./util";

/**
 * The agent's computer (agent-computer design 8.5 and 10, the API's `routes/work.ts` and
 * `routes/runs.ts`): a chat's Work strip and where runs' network went. Both are reads: the mock
 * keeps the rows the work watcher and the egress proxy would have written, seeded in
 * `fixtures/work.ts`, and changes nothing.
 */

/** Table names. A work row's `id` is its session id; an egress row's is run, host, port, verdict. */
export const WORK = { sessions: "sessionWork", egress: "runEgress" } as const;

/** One folder of a chat with pushed or unpushed work (the API's `session_work`). */
export type SessionWorkRow = Scoped<SessionWorkDto & { id: string }>;
/** One host a run reached or was refused (the API's `run_egress`). */
export type RunEgressRow = Scoped<RunEgressDto & { id: string; runId: string }>;

const DAY_MS = 24 * 60 * 60_000;

/** The chat's own rows, then its children's, like the API (its segments' order is session order). */
function threadWork(ctx: MockContext, thread: ThreadRow): SessionWorkDto[] {
  const childThreads = ctx.db
    .table<ChildRow>(ORCH.children)
    .where((c) => c.leadThreadId === thread.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((c) => ctx.db.table<ThreadRow>(T.threads).get(c.threadId))
    .filter((t): t is ThreadRow => !!t);
  const sessionIds = [thread, ...childThreads]
    .map((t) => t.currentSessionId)
    .filter((id): id is string => id !== null);
  const rows = inSpace<SessionWorkRow>(ctx, WORK.sessions);
  return sessionIds
    .map((id) => rows.find((r) => r.id === id))
    .filter((r): r is SessionWorkRow => !!r)
    .filter((r) => r.remoteBranch !== null || r.unpushed > 0 || r.pr !== null)
    .map((r) => {
      const { id: _id, ...dto } = strip(r);
      return dto;
    });
}

const runEgress = (r: RunEgressRow): RunEgressDto => {
  const { id: _id, runId: _run, ...dto } = strip(r);
  return dto;
};

/** The space's hosts over `days`, one line per host, port and verdict, most connections first. */
export function spaceEgress(
  rows: readonly RunEgressRow[],
  o: { days: number; refused: boolean; now: number },
): SpaceEgressDto[] {
  const since = o.now - o.days * DAY_MS;
  const lines = new Map<string, SpaceEgressDto & { runIds: Set<string> }>();
  for (const r of rows) {
    if (Date.parse(r.lastAt) < since) continue;
    if (o.refused && r.allowed) continue;
    const key = `${r.host}:${r.port}:${r.allowed}`;
    const line = lines.get(key);
    if (!line) {
      lines.set(key, {
        host: r.host,
        port: r.port,
        allowed: r.allowed,
        reason: r.reason,
        connects: r.connects,
        runs: 1,
        lastAt: r.lastAt,
        runIds: new Set([r.runId]),
      });
      continue;
    }
    line.connects += r.connects;
    line.runIds.add(r.runId);
    line.runs = line.runIds.size;
    if (r.lastAt > line.lastAt) {
      line.lastAt = r.lastAt;
      line.reason = r.reason;
    }
  }
  return [...lines.values()]
    .sort((a, b) => b.connects - a.connects || a.host.localeCompare(b.host))
    .map(({ runIds: _ids, ...dto }) => dto);
}

export const routes = [
  route("GET", "/threads/:id/work", (ctx) => {
    const thread = getInSpace<ThreadRow>(ctx, T.threads, ctx.params.id ?? "", "That chat");
    return { items: threadWork(ctx, thread) };
  }),

  route("GET", "/runs/:id/egress", (ctx) => {
    const run = getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    return {
      items: inSpace<RunEgressRow>(ctx, WORK.egress)
        .filter((r) => r.runId === run.id)
        .sort((a, b) => b.connects - a.connects || a.host.localeCompare(b.host))
        .map(runEgress),
    };
  }),

  route("GET", "/space/egress", (ctx) => {
    const days = Number(ctx.query.get("days") ?? "7");
    const refused = ctx.query.get("refused") ?? "false";
    if (!Number.isInteger(days) || days < 1 || days > EGRESS_DAYS_MAX)
      throw invalid(`days is a whole number from 1 to ${EGRESS_DAYS_MAX}`);
    if (refused !== "true" && refused !== "false") throw invalid("refused is true or false");
    return {
      items: spaceEgress(inSpace<RunEgressRow>(ctx, WORK.egress), {
        days,
        refused: refused === "true",
        now: Date.parse(ctx.now()),
      }),
    };
  }),
];
