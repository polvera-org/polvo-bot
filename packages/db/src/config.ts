import { existsSync, readdirSync } from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";

import { isErrno } from "@polvo/base/node";

import { DbError } from "./db-error.js";
import { LANDLORD_FILE } from "./sqlite/adapter.js";

/** Which backend and where. Parsed by the host from its env (`dbConfigFrom`); this package never reads env. */
export type DbConfig = { kind: "postgres"; url: string } | { kind: "sqlite"; dir: string };

export interface DbEnv {
  POLVO_DB?: string;
  DATABASE_URL?: string;
  POLVO_DATA_DIR?: string;
}

/**
 * `POLVO_DB`: `postgres://…` or `sqlite:/absolute/dir`. `DATABASE_URL` alone still means Postgres
 * (existing installs). Neither: SQLite under `$POLVO_DATA_DIR/db`. Both: an error, since the
 * two could name different databases.
 */
export function dbConfigFrom(env: DbEnv): DbConfig {
  const polvoDb = env.POLVO_DB?.trim();
  const url = env.DATABASE_URL?.trim();
  if (polvoDb && url)
    throw new DbError("config", "Set POLVO_DB or DATABASE_URL, not both. POLVO_DB replaces DATABASE_URL.");
  if (polvoDb) return parsePolvoDb(polvoDb);
  if (url) return { kind: "postgres", url };
  const dataDir = env.POLVO_DATA_DIR?.trim();
  if (!dataDir) throw new DbError("config", "POLVO_DB is not set, and there is no POLVO_DATA_DIR to default to");
  return { kind: "sqlite", dir: path.join(path.resolve(dataDir), "db") };
}

function parsePolvoDb(v: string): DbConfig {
  if (/^postgres(ql)?:\/\//.test(v)) return { kind: "postgres", url: v };
  if (v.startsWith("sqlite:")) {
    const dir = v.slice("sqlite:".length);
    if (!path.isAbsolute(dir))
      throw new DbError("config", "POLVO_DB=sqlite:<dir> needs an absolute directory, for example sqlite:/var/lib/polvo/db");
    return { kind: "sqlite", dir: path.normalize(dir) };
  }
  throw new DbError("config", "POLVO_DB must start with postgres:// or sqlite:");
}

/** The backend and where it is, for the boot log: `sqlite <dir>` or `postgres <host>/<db>`. Never credentials. */
export function describeDb(cfg: DbConfig): string {
  if (cfg.kind === "sqlite") return `sqlite ${cfg.dir}`;
  if (!URL.canParse(cfg.url)) return "postgres";
  const u = new URL(cfg.url);
  return `postgres ${u.host}${u.pathname}`;
}

/** Env vars that name a Postgres the host may have meant: libpq's and the usual compose ones. */
const PG_HINTS = [
  "PGHOST",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
  "POSTGRES_URL",
  "POSTGRES_HOST",
  "POSTGRES_DB",
  "POSTGRES_PASSWORD",
];

/**
 * True when `dir` has a file anywhere below it (the folder `skip` aside, a few levels deep). Only
 * folders is what a new install looks like: the container's entrypoint makes the data folders
 * before the first boot. Files are what an install that already ran leaves (homes, memory, checkouts).
 */
function holdsFiles(dir: string, skip: string, depth = 4): boolean {
  if (depth === 0 || !existsSync(dir)) return false;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // A folder polvo cannot read (a run user's home) was made by a run: data.
    if (isErrno(err, "EACCES")) return true;
    throw err;
  }
  return entries.some((e) =>
    e.name === skip ? false : !e.isDirectory() || holdsFiles(path.join(dir, e.name), "", depth - 1),
  );
}

/**
 * A loud warning for the boot log when SQLite is the backend only by default (no `POLVO_DB`, no
 * `DATABASE_URL`) but the host looks like it meant Postgres: a Postgres env var is set, or the
 * data directory already holds files but no SQLite database yet (an install whose `DATABASE_URL`
 * was lost would otherwise boot empty, into first-run setup; a new install has only empty
 * folders). Call before opening the database.
 */
export function implicitSqliteWarning(
  env: Record<string, string | undefined>,
  cfg: DbConfig,
): string | undefined {
  if (cfg.kind !== "sqlite" || env.POLVO_DB?.trim() || env.DATABASE_URL?.trim()) return undefined;
  const hints = PG_HINTS.filter((k) => env[k]?.trim());
  const dataDir = path.dirname(cfg.dir);
  const strayData =
    !existsSync(path.join(cfg.dir, LANDLORD_FILE)) && holdsFiles(dataDir, path.basename(cfg.dir));
  const why = [
    hints.length > 0 ? `${hints.join(", ")} ${hints.length === 1 ? "is" : "are"} set` : "",
    strayData ? `${dataDir} already holds data but no SQLite database` : "",
  ].filter(Boolean);
  if (why.length === 0) return undefined;
  return (
    `POLVO_DB and DATABASE_URL are unset, so polvo starts on a new SQLite database in ${cfg.dir}, ` +
    `yet ${why.join(", and ")}. If this install ran on Postgres, set POLVO_DB=postgres://… and ` +
    `restart; to keep SQLite and silence this, set POLVO_DB=sqlite:${cfg.dir}.`
  );
}
