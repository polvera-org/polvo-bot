// The office (plan "office", decisions 7, 8 and 10): who is working right now, in the caller's
// space. Each agent with active runs, how many have started and how many wait for a slot, and who
// they work for. The page polls it every 2 seconds; there is no event stream.
import type { TenantDb } from "@polvo/db";
import { officeSchema } from "@polvo/shared";
import type { OfficeAgentDto, OfficeAsker } from "@polvo/shared";
import { sql } from "drizzle-orm";

import type { RouteContext, ZApp } from "../app.js";
import { inSpace } from "../http/context.js";

/** One active run, with the agent that asked for it when there is one. */
export type ActiveRunRow = {
  agent_id: string;
  status: string;
  origin: string | null;
  asker_id: string | null;
  asker_name: string | null;
};

const OWNER: OfficeAsker = { kind: "owner", agentId: null, name: "you" };

/**
 * Who a run works for:
 * - the agent of its parent run (a handed-off run), else
 * - for a run in a child chat, the agent of the lead's chat, else
 * - the owner, for a run in the owner's own chat.
 * A routine's run (`automation`) and a channel's (someone outside the app) work for nobody in the
 * picture: they are counted, not listed. An asker that was deleted, or the agent itself, is left out.
 */
export function askerOf(row: ActiveRunRow): OfficeAsker | null {
  if (row.asker_id) {
    if (row.asker_id === row.agent_id || row.asker_name === null) return null;
    return { kind: "agent", agentId: row.asker_id, name: row.asker_name };
  }
  if (row.origin === "automation" || row.origin === "channel") return null;
  return OWNER;
}

/** Groups the rows by agent: counts, and the askers deduped, the owner first then by name. */
export function officeAgents(rows: readonly ActiveRunRow[]): OfficeAgentDto[] {
  const by = new Map<string, { running: number; waiting: number; askers: Map<string, OfficeAsker> }>();
  for (const r of rows) {
    let a = by.get(r.agent_id);
    if (!a) by.set(r.agent_id, (a = { running: 0, waiting: 0, askers: new Map() }));
    if (r.status === "running") a.running += 1;
    else a.waiting += 1;
    const asker = askerOf(r);
    if (asker) a.askers.set(asker.agentId ?? "owner", asker);
  }
  const rank = (x: OfficeAsker) => (x.kind === "owner" ? 0 : 1);
  return [...by.entries()]
    .map(([agentId, a]) => ({
      agentId,
      running: a.running,
      waiting: a.waiting,
      workingFor: [...a.askers.values()].sort(
        (x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name) || (x.agentId ?? "").localeCompare(y.agentId ?? ""),
      ),
    }))
    .sort((x, y) => x.agentId.localeCompare(y.agentId));
}

/**
 * Every run that has not ended, of an agent that is not deleted. `running` means the run has
 * started (it holds a slot, or is a helper running inside its caller's); `queued` waits for one.
 */
async function activeRuns(db: TenantDb): Promise<ActiveRunRow[]> {
  const r = await db.execute<ActiveRunRow>(sql`
    select r.agent_id, r.status, r.origin,
      coalesce(p.agent_id, lt.agent_id) as asker_id,
      ask.name as asker_name
    from runs r
    join agents a on a.id = r.agent_id and a.deleted_at is null
    left join runs p on p.id = r.parent_run_id
    left join threads ct on ct.id = r.thread_id
    left join threads lt on lt.id = ct.parent_thread_id
    left join agents ask on ask.id = coalesce(p.agent_id, lt.agent_id) and ask.deleted_at is null
    where r.status in ('queued', 'running')`);
  return r.rows;
}

export function officeRoutes(app: ZApp, ctx: RouteContext): void {
  app.get("/api/office", { schema: { response: { 200: officeSchema } } }, async (req) => ({
    agents: officeAgents(await inSpace(req, (db) => activeRuns(db))),
    capacity: ctx.deps.engine.runs.capacity(),
  }));
}
