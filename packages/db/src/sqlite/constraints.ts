import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { SQLITE_LANDLORD_MIGRATIONS, SQLITE_SPACE_MIGRATIONS } from "./migrate.js";

/**
 * SQLite names the columns of a failed unique constraint, not the constraint
 * (`UNIQUE constraint failed: agents.slug`), except for an index on expressions
 * (`… failed: index 'permission_rules_uq'`). This maps each unique index and UNIQUE / PRIMARY KEY
 * constraint of the SQLite migrations to the column list SQLite reports for it, so
 * `isUniqueViolation(err, name)` means the same on both backends. Read once, on first use.
 */
let byName: Map<string, string> | undefined;

const unquote = (s: string): string => s.trim().replace(/^"|"$/g, "");

/** `table.a, table.b` for a plain column list; undefined when it holds an expression. */
function columnsOf(table: string, list: string): string | undefined {
  if (list.includes("(")) return undefined;
  return list
    .split(",")
    .map((c) => `${unquote(table)}.${unquote(c)}`)
    .join(", ");
}

/** Adds the unique indexes and UNIQUE / PRIMARY KEY constraints of one migration file. */
function readFile(path: string, map: Map<string, string>): void {
  const text = readFileSync(path, "utf8").replace(/--[^\n]*/g, "");
  for (const m of text.matchAll(
    /CREATE UNIQUE INDEX (?:IF NOT EXISTS )?("?\w+"?) ON ("?\w+"?) \(([^;]*?)\)(?: WHERE|;)/g,
  )) {
    const cols = columnsOf(m[2]!, m[3]!);
    if (cols) map.set(unquote(m[1]!), cols);
  }
  for (const t of text.matchAll(/CREATE TABLE ("?\w+"?) \(([\s\S]*?)\n\)/g)) {
    for (const c of t[2]!.matchAll(/CONSTRAINT ("?\w+"?) (?:UNIQUE|PRIMARY KEY) \(([^)]*)\)/g)) {
      const cols = columnsOf(t[1]!, c[2]!);
      if (cols) map.set(unquote(c[1]!), cols);
    }
  }
}

function load(): Map<string, string> {
  const map = new Map<string, string>();
  for (const folder of [SQLITE_LANDLORD_MIGRATIONS, SQLITE_SPACE_MIGRATIONS]) {
    for (const file of readdirSync(folder).filter((f) => f.endsWith(".sql"))) {
      readFile(join(folder, file), map);
    }
  }
  return map;
}

/** True when a SQLite unique-violation message is the one `constraint` raises. */
export function sqliteUniqueMatches(message: string, constraint: string): boolean {
  if (message.includes(`index '${constraint}'`)) return true;
  byName ??= load();
  const cols = byName.get(constraint);
  return cols !== undefined && message === `UNIQUE constraint failed: ${cols}`;
}
