import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";

import { errorMessage } from "@polvo/base";

import { DbError } from "../db-error.js";
/**
 * SQLite migrations: `migrations/sqlite/{landlord,space}/NNNN_name.sql`, applied in order, each
 * file in one transaction. `PRAGMA user_version` holds the number of files applied, so a file's
 * version is its `NNNN` + 1. Files are append-only: never edit one that has shipped.
 */

// Resolves from both `src/` and `dist/`.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations", "sqlite");
export const SQLITE_LANDLORD_MIGRATIONS = resolve(root, "landlord");
export const SQLITE_SPACE_MIGRATIONS = resolve(root, "space");

const FILE_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;

interface Migration {
  version: number;
  file: string;
}

function migrationsIn(folder: string): Migration[] {
  const list = readdirSync(folder)
    .filter((f) => FILE_RE.test(f))
    .sort()
    .map((file) => ({ version: Number(FILE_RE.exec(file)![1]) + 1, file }));
  list.forEach((m, i) => {
    if (m.version !== i + 1) throw new DbError("migration", `sqlite migrations: ${folder} has a gap before ${m.file}`);
  });
  return list;
}

/** The version a file of `folder` reaches once every migration ran: the number of files. */
export function latestSqliteVersion(folder: string): number {
  return migrationsIn(folder).length;
}

/** `PRAGMA user_version` of `db`. */
export function schemaVersion(db: DatabaseSync): number {
  return Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
}

/**
 * Applies the files of `folder` that `db` has not seen. Idempotent. Throws, leaving the failing
 * file rolled back, on a broken file or on a database newer than this code.
 */
export function migrateSqlite(db: DatabaseSync, folder: string): number {
  const list = migrationsIn(folder);
  const current = schemaVersion(db);
  if (current > list.length)
    throw new DbError("migration", `sqlite database is at version ${current}, newer than this polvo (${list.length})`);
  for (const m of list.slice(current)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(readFileSync(resolve(folder, m.file), "utf8"));
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new DbError("migration", `sqlite migration ${m.file} failed: ${errorMessage(err)}`, { cause: err });
    }
  }
  return list.length - current;
}
