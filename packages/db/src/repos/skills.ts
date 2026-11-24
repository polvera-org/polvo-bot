import { json, ts } from "../codec.js";
import type { Db } from "../db.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import type { Dialect } from "../sql.js";
import { at, insertValues, newId, parsed, setList, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";
import { one } from "./util.js";

export interface Skill {
  id: string;
  name: string;
  description: string;
  body: string;
  files: unknown;
  sourcePlugin: string | null;
  sourceKey: string | null;
  sourceVersion: string | null;
  sourceHash: string | null;
  contentHash: string | null;
  createdAt: Date;
  updatedAt: Date;
}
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

/** A `skills` row (also read by the agents repository's joins). */
export const toSkill = (r: Raw, d: Dialect): Skill => ({
  id: r.id as string,
  name: r.name as string,
  description: r.description as string,
  body: r.body as string,
  files: parsed(r.files, d),
  sourcePlugin: strN(r.source_plugin),
  sourceKey: strN(r.source_key),
  sourceVersion: strN(r.source_version),
  sourceHash: strN(r.source_hash),
  contentHash: strN(r.content_hash),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

const skillColumns = (db: Db, s: SkillPatch): Raw => ({
  name: s.name,
  description: s.description,
  body: s.body,
  files: s.files === undefined ? undefined : json().enc(s.files, db.kind),
  source_plugin: s.sourcePlugin,
  source_key: s.sourceKey,
  source_version: s.sourceVersion,
  source_hash: s.sourceHash,
  content_hash: s.contentHash,
});

/** Unique violation (23505) when the name is taken in this space. */
async function createSkillImpl(db: Db, input: SkillCreate): Promise<Skill> {
  const t = ts.enc(new Date(), db.kind);
  const values = insertValues({
    id: newId(),
    ...skillColumns(db, input),
    created_at: t,
    updated_at: t,
  });
  return toSkill(one(await db.all(sql`INSERT INTO skills ${values} RETURNING *`), "insert skills"), db.kind);
}

async function getSkillImpl(db: Db, id: string): Promise<Skill | null> {
  const row = await db.one(sql`SELECT * FROM skills WHERE id = ${id}`);
  return row ? toSkill(row, db.kind) : null;
}

async function getSkillByNameImpl(db: Db, name: string): Promise<Skill | null> {
  const row = await db.one(sql`SELECT * FROM skills WHERE name = ${name}`);
  return row ? toSkill(row, db.kind) : null;
}

async function listSkillsImpl(db: Db): Promise<Skill[]> {
  return (await db.all(sql`SELECT * FROM skills ORDER BY name`)).map((r) => toSkill(r, db.kind));
}

async function updateSkillImpl(db: Db, id: string, patch: SkillPatch): Promise<Skill | null> {
  const set = setList({ ...skillColumns(db, patch), updated_at: ts.enc(new Date(), db.kind) });
  const row = await db.one(sql`UPDATE skills SET ${set} WHERE id = ${id} RETURNING *`);
  return row ? toSkill(row, db.kind) : null;
}

/** `agent_skills` rows cascade. False when the skill does not exist. */
async function deleteSkillImpl(db: Db, id: string): Promise<boolean> {
  return (await db.run(sql`DELETE FROM skills WHERE id = ${id}`)).changes > 0;
}

/** Agents a skill is attached to (live and deleted), for "used by" and edit guards. */
async function listAgentIdsUsingSkillImpl(db: Db, skillId: string): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    sql`SELECT a.id FROM agent_skills x JOIN agents a ON a.id = x.agent_id WHERE x.skill_id = ${skillId}`,
  );
  return rows.map((r) => r.id);
}

export const createSkill = spaceFn(createSkillImpl);
export const getSkill = spaceFn(getSkillImpl);
export const getSkillByName = spaceFn(getSkillByNameImpl);
export const listSkills = spaceFn(listSkillsImpl);
export const updateSkill = spaceFn(updateSkillImpl);
export const deleteSkill = spaceFn(deleteSkillImpl);
export const listAgentIdsUsingSkill = spaceFn(listAgentIdsUsingSkillImpl);
