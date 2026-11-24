import { ts } from "../codec.js";
import type { Db } from "../db.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { at, num, setList, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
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
    createdAt: at(r.created_at),
    updatedAt: at(r.updated_at),
  };
}

/** The singleton; created with the schema, re-created defensively if missing. */
async function getSpaceSettingsImpl(db: Db): Promise<SpaceSettings> {
  const row = await db.one(sql`SELECT * FROM space_settings WHERE id = 1`);
  if (row) return toSettings(row);
  const now = ts.enc(new Date(), db.kind);
  await db.run(
    sql`INSERT INTO space_settings (id, created_at, updated_at) VALUES (1, ${now}, ${now}) ON CONFLICT DO NOTHING`,
  );
  return toSettings(
    one(await db.all(sql`SELECT * FROM space_settings WHERE id = 1`), "space_settings"),
  );
}

async function updateSpaceSettingsImpl(
  db: Db,
  patch: SpaceSettingsPatch,
): Promise<SpaceSettings> {
  await getSpaceSettingsImpl(db);
  const set: Raw = { updated_at: ts.enc(new Date(), db.kind) };
  for (const [k, col] of Object.entries(COLUMNS)) set[col] = patch[k as keyof SpaceSettingsPatch];
  return toSettings(
    one(
      await db.all(sql`UPDATE space_settings SET ${setList(set)} WHERE id = 1 RETURNING *`),
      "update space_settings",
    ),
  );
}

export const getSpaceSettings = spaceFn(getSpaceSettingsImpl);
export const updateSpaceSettings = spaceFn(updateSpaceSettingsImpl);
