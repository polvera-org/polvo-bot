import { asc, eq } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { agentSkills, agents, skills } from "../schema/tenant.js";
import { defined, one } from "./util.js";

export type Skill = typeof skills.$inferSelect;
export interface SkillFile {
  path: string;
  content: string;
}

export interface SkillCreate {
  name: string;
  description: string;
  body?: string;
  files?: SkillFile[];
  sourcePlugin?: string | null;
  sourceKey?: string | null;
  sourceVersion?: string | null;
  sourceHash?: string | null;
  contentHash?: string | null;
}
export type SkillPatch = Partial<SkillCreate>;

/** Unique violation (23505) when the name is taken in this space. */
export async function createSkill(db: TenantDb, input: SkillCreate): Promise<Skill> {
  return one(await db.insert(skills).values(input).returning(), "insert skills");
}

export async function getSkill(db: TenantDb, id: string): Promise<Skill | null> {
  const [row] = await db.select().from(skills).where(eq(skills.id, id));
  return row ?? null;
}

export async function getSkillByName(db: TenantDb, name: string): Promise<Skill | null> {
  const [row] = await db.select().from(skills).where(eq(skills.name, name));
  return row ?? null;
}

export function listSkills(db: TenantDb): Promise<Skill[]> {
  return db.select().from(skills).orderBy(asc(skills.name));
}

export async function updateSkill(
  db: TenantDb,
  id: string,
  patch: SkillPatch,
): Promise<Skill | null> {
  const [row] = await db
    .update(skills)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(eq(skills.id, id))
    .returning();
  return row ?? null;
}

/** `agent_skills` rows cascade. False when the skill does not exist. */
export async function deleteSkill(db: TenantDb, id: string): Promise<boolean> {
  const rows = await db.delete(skills).where(eq(skills.id, id)).returning({ id: skills.id });
  return rows.length > 0;
}

/** Agents a skill is attached to (live and deleted), for "used by" and edit guards. */
export async function listAgentIdsUsingSkill(db: TenantDb, skillId: string): Promise<string[]> {
  const rows = await db
    .select({ id: agents.id })
    .from(agentSkills)
    .innerJoin(agents, eq(agents.id, agentSkills.agentId))
    .where(eq(agentSkills.skillId, skillId));
  return rows.map((r) => r.id);
}
