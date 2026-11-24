import { eq } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { spaceSettings } from "../schema/tenant.js";
import { defined, one } from "./util.js";

export type SpaceSettings = typeof spaceSettings.$inferSelect;
export type SpaceSettingsPatch = Partial<Omit<SpaceSettings, "id" | "createdAt" | "updatedAt">>;

/** The singleton; created with the schema, re-created defensively if missing. */
export async function getSpaceSettings(db: TenantDb): Promise<SpaceSettings> {
  const [row] = await db.select().from(spaceSettings).where(eq(spaceSettings.id, 1));
  if (row) return row;
  await db.insert(spaceSettings).values({ id: 1 }).onConflictDoNothing();
  return one(
    await db.select().from(spaceSettings).where(eq(spaceSettings.id, 1)),
    "space_settings",
  );
}

export async function updateSpaceSettings(
  db: TenantDb,
  patch: SpaceSettingsPatch,
): Promise<SpaceSettings> {
  await getSpaceSettings(db);
  return one(
    await db
      .update(spaceSettings)
      .set({ ...defined(patch), updatedAt: new Date() })
      .where(eq(spaceSettings.id, 1))
      .returning(),
    "update space_settings",
  );
}
