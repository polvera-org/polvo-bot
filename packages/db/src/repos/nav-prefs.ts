import { json, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import { defined, one } from "./util.js";
import { stamp } from "./rows.js";

/**
 * Sidebar preferences per user and space (landlord, `nav_prefs`): section order, agent order and
 * each agent's dropdown. Stored raw; the API filters ids and enforces limits.
 */

export interface NavPrefs {
  sectionOrder: string[];
  agentOrder: string[];
  agentOpen: { agentId: string; open: boolean }[];
  /** Last save; null when the user never saved in this space. */
  updatedAt: Date | null;
}

type Lists = Partial<Pick<NavPrefs, "sectionOrder" | "agentOrder" | "agentOpen">>;

const strings = json<string[]>();
const opens = json<NavPrefs["agentOpen"]>();
const optTs = nullable(ts);

const toPrefs = (r: Record<string, unknown>, db: Db): NavPrefs => ({
  sectionOrder: strings.dec(r.section_order, db.kind),
  agentOrder: strings.dec(r.agent_order, db.kind),
  agentOpen: opens.dec(r.agent_open, db.kind),
  updatedAt: optTs.dec(r.updated_at, db.kind),
});

export const getNavPrefs = async (db: Db, userId: string, spaceId: string): Promise<NavPrefs> => {
  const row = await db.one(sql`
    SELECT section_order, agent_order, agent_open, updated_at FROM nav_prefs
    WHERE user_id = ${userId} AND space_id = ${spaceId}`);
  return row ? toPrefs(row, db) : { sectionOrder: [], agentOrder: [], agentOpen: [], updatedAt: null };
};

const COLUMNS = {
  sectionOrder: "section_order",
  agentOrder: "agent_order",
  agentOpen: "agent_open",
} as const;

/** Saves the lists the patch names (undefined is left alone) and returns the row. */
export const putNavPrefs = async (
  db: Db,
  userId: string,
  spaceId: string,
  patch: Lists,
): Promise<NavPrefs> => {
  const set = defined(patch);
  const now = stamp(db.kind);
  const val = (k: keyof typeof COLUMNS) => {
    const v = set[k];
    const enc = (k === "agentOpen" ? opens : strings).enc((v ?? []) as never, db.kind);
    return db.kind === "pg" ? sql`${enc}::jsonb` : sql`${enc}`;
  };
  const sets = (Object.keys(COLUMNS) as (keyof typeof COLUMNS)[])
    .filter((k) => k in set)
    .map((k) => sql`${sql.id(COLUMNS[k])} = excluded.${sql.id(COLUMNS[k])}`);
  sets.push(sql`updated_at = excluded.updated_at`);
  const row = one(
    await db.all(sql`
      INSERT INTO nav_prefs (user_id, space_id, section_order, agent_order, agent_open, created_at, updated_at)
      VALUES (${userId}, ${spaceId}, ${val("sectionOrder")}, ${val("agentOrder")}, ${val("agentOpen")}, ${now}, ${now})
      ON CONFLICT (user_id, space_id) DO UPDATE SET ${sql.join(sets)}
      RETURNING section_order, agent_order, agent_open, updated_at`),
    "putNavPrefs",
  );
  return toPrefs(row, db);
};
