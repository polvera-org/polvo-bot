import { bool } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import { toAgent } from "./agents.js";
import type { Agent } from "./agents.js";
import { at, num, setList, stamp, strN } from "./rows.js";
import type { Raw } from "./rows.js";
import { one } from "./util.js";

export interface SpaceSettings {
  id: number;
  defaultAgentId: string | null;
  weekCapMicrousd: number;
  runCapMicrousd: number;
  agentWeekCapMicrousd: number;
  perCallCapMicrousd: number;
  automationDailyCapMicrousd: number;
  staleAfterDays: number;
  chatApprovalMinutes: number;
  mergeMaxLines: number;
  mergeMaxFiles: number;
  mergeMaxConflictFiles: number;
  maxChildren: number;
  /** On unless the owner turns it off. A missing column is read as on. */
  protectProduction: boolean;
  createdAt: Date;
  updatedAt: Date;
}
export type SpaceSettingsPatch = Partial<Omit<SpaceSettings, "id" | "createdAt" | "updatedAt">>;

const COLUMNS: Record<keyof SpaceSettingsPatch, string> = {
  defaultAgentId: "default_agent_id",
  weekCapMicrousd: "week_cap_microusd",
  runCapMicrousd: "run_cap_microusd",
  agentWeekCapMicrousd: "agent_week_cap_microusd",
  perCallCapMicrousd: "per_call_cap_microusd",
  automationDailyCapMicrousd: "automation_daily_cap_microusd",
  staleAfterDays: "stale_after_days",
  chatApprovalMinutes: "chat_approval_minutes",
  mergeMaxLines: "merge_max_lines",
  mergeMaxFiles: "merge_max_files",
  mergeMaxConflictFiles: "merge_max_conflict_files",
  maxChildren: "max_children",
  protectProduction: "protect_production",
};

function toSettings(r: Raw): SpaceSettings {
  return {
    id: num(r.id),
    defaultAgentId: strN(r.default_agent_id),
    weekCapMicrousd: num(r.week_cap_microusd),
    runCapMicrousd: num(r.run_cap_microusd),
    agentWeekCapMicrousd: num(r.agent_week_cap_microusd),
    perCallCapMicrousd: num(r.per_call_cap_microusd),
    automationDailyCapMicrousd: num(r.automation_daily_cap_microusd),
    staleAfterDays: num(r.stale_after_days),
    chatApprovalMinutes: num(r.chat_approval_minutes),
    mergeMaxLines: num(r.merge_max_lines),
    mergeMaxFiles: num(r.merge_max_files),
    mergeMaxConflictFiles: num(r.merge_max_conflict_files),
    maxChildren: num(r.max_children),
    protectProduction: r.protect_production == null ? true : bool.dec(r.protect_production, "pg"),
    createdAt: at(r.created_at),
    updatedAt: at(r.updated_at),
  };
}

/** The singleton; created with the schema, re-created defensively if missing. */
export async function getSpaceSettings(db: Db): Promise<SpaceSettings> {
  const row = await db.one(sql`SELECT * FROM space_settings WHERE id = 1`);
  if (row) return toSettings(row);
  const now = stamp(db.kind);
  await db.run(
    sql`INSERT INTO space_settings (id, created_at, updated_at) VALUES (1, ${now}, ${now}) ON CONFLICT DO NOTHING`,
  );
  return toSettings(
    one(await db.all(sql`SELECT * FROM space_settings WHERE id = 1`), "space_settings"),
  );
}

export async function updateSpaceSettings(
  db: Db,
  patch: SpaceSettingsPatch,
): Promise<SpaceSettings> {
  await getSpaceSettings(db);
  const set: Raw = { updated_at: stamp(db.kind) };
  for (const [k, col] of Object.entries(COLUMNS)) {
    const v = patch[k as keyof SpaceSettingsPatch];
    set[col] = typeof v === "boolean" ? bool.enc(v, db.kind) : v;
  }
  return toSettings(
    one(
      await db.all(sql`UPDATE space_settings SET ${setList(set)} WHERE id = 1 RETURNING *`),
      "update space_settings",
    ),
  );
}

/**
 * The space's main agent: the one routines, channels and the team lines start from.
 * 1. the agent `default_agent_id` names, when it is live and has direct chat (the main agent is
 *    one you chat with, as `makeMain` requires);
 * 2. otherwise the oldest live agent with Can lead and direct chat (a space set up before the
 *    setting was written resolves with no write);
 * 3. otherwise null.
 * Every reader asks this; nothing else reads `defaultAgentId` to find the main agent.
 */
export async function getMainAgent(db: Db): Promise<Agent | null> {
  const { defaultAgentId } = await getSpaceSettings(db);
  const yes = bool.enc(true, db.kind);
  if (defaultAgentId) {
    const row = await db.one(
      sql`SELECT * FROM agents
          WHERE id = ${defaultAgentId} AND deleted_at IS NULL AND direct_chat = ${yes}`,
    );
    if (row) return toAgent(row, db.kind);
  }
  const row = await db.one(
    sql`SELECT * FROM agents
        WHERE deleted_at IS NULL AND can_lead = ${yes} AND direct_chat = ${yes}
        ORDER BY created_at, id LIMIT 1`,
  );
  return row ? toAgent(row, db.kind) : null;
}
