import path from "node:path";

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
    throw new Error("Set POLVO_DB or DATABASE_URL, not both. POLVO_DB replaces DATABASE_URL.");
  if (polvoDb) return parsePolvoDb(polvoDb);
  if (url) return { kind: "postgres", url };
  const dataDir = env.POLVO_DATA_DIR?.trim();
  if (!dataDir) throw new Error("POLVO_DB is not set, and there is no POLVO_DATA_DIR to default to");
  return { kind: "sqlite", dir: path.join(path.resolve(dataDir), "db") };
}

function parsePolvoDb(v: string): DbConfig {
  if (/^postgres(ql)?:\/\//.test(v)) return { kind: "postgres", url: v };
  if (v.startsWith("sqlite:")) {
    const dir = v.slice("sqlite:".length);
    if (!path.isAbsolute(dir))
      throw new Error("POLVO_DB=sqlite:<dir> needs an absolute directory, for example sqlite:/var/lib/polvo/db");
    return { kind: "sqlite", dir: path.normalize(dir) };
  }
  throw new Error("POLVO_DB must start with postgres:// or sqlite:");
}
