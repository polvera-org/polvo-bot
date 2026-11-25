// node scripts/db-boundary.mjs [--strict]: the dependency half of the database boundary. Only
// @polvo/db may depend on a database driver or on Drizzle; every other package reaches the
// database through @polvo/db's repositories and usecases. (The import half is ESLint's
// no-restricted-imports in eslint.config.js.)
//
// It also reads every source file outside packages/db for a driver specifier in any form ESLint's
// import rule cannot see: `import("pg")`, `require("pg")`, `createRequire(url)("node:sqlite")`, or
// a driver-only name such as "node:sqlite" held in a string.
//
// One line per package that lists a banned dependency and per file that names a driver; with
// --strict (as `pnpm lint:root` runs it) any such line fails the run.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIRS = ["apps", "packages", "packages/plugins"];

/** The package allowed to depend on them. */
export const DB_PACKAGE = "@polvo/db";
/** Drivers and the ORM. */
export const BANNED = [
  "drizzle-orm",
  "drizzle-kit",
  "pg",
  "@types/pg",
  "sqlite-vec",
  "better-sqlite3",
  "kysely",
];

/**
 * A driver specifier, quoted, after `from`, `import`, `import(`, `require(` or a call's `)(`.
 * The second list names a driver and nothing else, so it is wrong in any string outside @polvo/db.
 */
const LOADED =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\)\s*\(\s*)(["'`])(?:pg|node:sqlite|sqlite-vec|better-sqlite3|kysely|drizzle-orm|drizzle-kit)(?:\/[^"'`]*)?\1/;
const NAMED = /(["'`])(?:node:sqlite|sqlite-vec|better-sqlite3|kysely|drizzle-orm|drizzle-kit)(?:\/[^"'`]*)?\1/;
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo", ".next", "public"]);

/** [{ name, dir, deps: [banned names it lists] }] for every package but @polvo/db. */
export function check(root) {
  const out = [];
  for (const d of PACKAGE_DIRS) {
    const abs = path.join(root, d);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs).sort()) {
      const pj = path.join(abs, entry, "package.json");
      if (!existsSync(pj)) continue;
      const p = JSON.parse(readFileSync(pj, "utf8"));
      if (p.name === DB_PACKAGE) continue;
      const listed = Object.keys({
        ...p.dependencies,
        ...p.devDependencies,
        ...p.peerDependencies,
        ...p.optionalDependencies,
      });
      const deps = listed.filter((n) => BANNED.includes(n));
      if (deps.length > 0) out.push({ name: p.name, dir: `${d}/${entry}`, deps });
    }
  }
  return out;
}

/** Source files under `dir`, build output and dependencies left out. */
function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* sources(path.join(dir, entry.name));
    } else if (SOURCE.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      yield path.join(dir, entry.name);
    }
  }
}

/** [{ file, line, text }] for each source line outside @polvo/db that names a driver. */
export function scanSources(root) {
  const out = [];
  for (const d of PACKAGE_DIRS) {
    const abs = path.join(root, d);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs).sort()) {
      const pkgDir = path.join(abs, entry);
      const pj = path.join(pkgDir, "package.json");
      if (!existsSync(pj) || JSON.parse(readFileSync(pj, "utf8")).name === DB_PACKAGE) continue;
      for (const file of sources(pkgDir)) {
        readFileSync(file, "utf8")
          .split("\n")
          .forEach((text, i) => {
            if (LOADED.test(text) || NAMED.test(text))
              out.push({ file: path.relative(root, file), line: i + 1, text: text.trim() });
          });
      }
    }
  }
  return out;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const strict = process.argv.includes("--strict");
  const bad = check(root);
  const named = scanSources(root);
  if (bad.length === 0 && named.length === 0) {
    process.stdout.write("db boundary: no package but @polvo/db depends on or loads a driver or Drizzle\n");
    return;
  }
  const level = strict ? "error" : "warning";
  for (const b of bad) {
    process.stdout.write(
      `${level}: ${b.dir}/package.json lists ${b.deps.join(", ")}. ` +
        `Only ${DB_PACKAGE} may; go through its repositories and usecases.\n`,
    );
  }
  for (const n of named) {
    process.stdout.write(
      `${level}: ${n.file}:${n.line} names a database driver (${n.text}). ` +
        `Only ${DB_PACKAGE} may; go through its repositories and usecases.\n`,
    );
  }
  if (strict) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
