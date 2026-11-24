// node scripts/db-boundary.mjs [--strict]: the dependency half of the database boundary. Only
// @polvo/db may depend on a database driver or on Drizzle; every other package reaches the
// database through @polvo/db's repositories and usecases. (The import half is ESLint's
// no-restricted-imports in eslint.config.js.)
//
// One line per package that lists a banned dependency. Warn-only while the migration to the
// Db port is underway: exit 0 unless --strict. `pnpm lint:root` runs it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { workspace } from "./cross-reads.mjs";

/** The package allowed to depend on them. */
export const DB_PACKAGE = "@polvo/db";
/** Drivers and the ORM. */
export const BANNED = ["drizzle-orm", "drizzle-kit", "pg", "@types/pg", "sqlite-vec", "better-sqlite3"];

/** [{ name, dir, deps: [banned names it lists] }] for every package but @polvo/db. */
export function check(root) {
  return workspace(root)
    .filter((p) => p.name !== DB_PACKAGE)
    .map((p) => ({ name: p.name, dir: p.dir, deps: p.deps.filter((d) => BANNED.includes(d)) }))
    .filter((p) => p.deps.length > 0);
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const strict = process.argv.includes("--strict");
  const bad = check(root);
  if (bad.length === 0) {
    process.stdout.write("db boundary: no package but @polvo/db depends on a driver or Drizzle\n");
    return;
  }
  for (const b of bad) {
    process.stdout.write(
      `${strict ? "error" : "warning"}: ${b.dir}/package.json lists ${b.deps.join(", ")}. ` +
        `Only ${DB_PACKAGE} may; go through its repositories and usecases.\n`,
    );
  }
  if (strict) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
