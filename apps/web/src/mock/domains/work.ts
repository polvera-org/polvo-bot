import {
  EGRESS_DAYS_MAX,
  type RunEgressDto,
  type SessionWorkDto,
  type SpaceEgressDto,
  type WorkDiff,
  type WorkLoopGoalsDto,
} from "@polvo/shared";

import { invalid, notFound, route } from "../http";
import type { MockContext } from "../http";
import { strip, T, type RunRow, type Scoped, type ThreadRow } from "../types";
import { ORCH, type ChildRow } from "./orchestration";
import { getInSpace, inSpace } from "./util";

/**
 * The agent's computer (agent-computer design 8.5 and 10, the API's `modules/work/work.routes.ts`
 * and `modules/runs/runs.routes.ts`): a chat's work on GitHub and where runs' network went. Both are
 * reads: the mock keeps the rows the work watcher and the egress proxy would have written, seeded
 * in `fixtures/work.ts`, and changes nothing.
 */

/**
 * Table names. A work row's `id` is its session id; an egress row's is run, host, port, verdict;
 * a goals row's is its space's id (the space's `work-loop.md`, as the API reads it).
 */
export const WORK = { sessions: "sessionWork", egress: "runEgress", goals: "workLoopGoals" } as const;

/** One folder of a chat with pushed or unpushed work (the API's `session_work`). */
export type SessionWorkRow = Scoped<SessionWorkDto & { id: string }>;
/** What `work-loop.md` in a space's shared memory holds. No row: the note is missing. */
export type WorkLoopGoalsRow = Scoped<WorkLoopGoalsDto & { id: string }>;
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

/** A pushed folder's branch, base to tip: a made-up patch per commit the row stands for. */
function workDiff(r: SessionWorkRow): WorkDiff {
  const slug = (r.remoteBranch ?? "work").replace(/^[^/]+\//, "");
  const n = Math.max(1, Math.min(r.unpushed + 1, 3));
  const files = Array.from({ length: n }, (_, i) => {
    const path = `${slug}/part-${i + 1}.md`;
    return {
      path,
      status: "modified" as const,
      additions: 2,
      deletions: 1,
      hidden: false,
      patch: [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        "@@ -1,2 +1,3 @@",
        ` # Part ${i + 1}`,
        "-An older line.",
        "+A new line.",
        "+Another new line.",
        "",
      ].join("\n"),
    };
  });
  return {
    sessionId: r.sessionId,
    workspaceId: r.workspaceId,
    branch: r.remoteBranch ?? "",
    base: r.pr?.base ?? "main",
    baseSha: "0".repeat(40),
    tipSha: r.tipSha ?? "0".repeat(40),
    files,
    additions: files.length * 2,
    deletions: files.length,
    truncated: false,
  };
}

export const routes = [
  route("GET", "/work-loop/goals", (ctx): WorkLoopGoalsDto => {
    const row = inSpace<WorkLoopGoalsRow>(ctx, WORK.goals)[0];
    if (!row) return { state: "missing", goals: [], modifiedAt: null };
    return {
      state: row.state,
      goals: row.state === "set" ? row.goals : [],
      modifiedAt: row.modifiedAt,
    };
  }),

  route("GET", "/sessions/:id/work/diff", (ctx) => {
    const workspaceId = ctx.query.get("workspaceId");
    if (!workspaceId) throw invalid("workspaceId is required");
    const row = inSpace<SessionWorkRow>(ctx, WORK.sessions).find(
      (r) => r.sessionId === ctx.params.id && r.workspaceId === workspaceId,
    );
    if (!row) throw notFound("That folder's work");
    return workDiff(row);
  }),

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
