// The server's `.env` for the ops CLI (`bin/polvo.mjs`), run by hand with no environment of its own.
// The shell always wins: a variable it set is never taken from the file. The database is one
// setting: when the shell set `POLVO_DB` or `DATABASE_URL`, neither comes from the file, so the
// caller's database wins as a whole and the two sources are never mixed.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

type Env = Record<string, string | undefined>;

/** The database pair: taken from the file together or not at all. */
export const DB_VARS = ["POLVO_DB", "DATABASE_URL"] as const;

/** The entries of `file` to set in `env`: each one the shell left unset, the DB pair as one. */
export function envFileEntries(env: Readonly<Env>, file: Readonly<Record<string, string>>): Record<string, string> {
  const shellDb = DB_VARS.some((k) => Boolean(env[k]?.trim()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(file)) {
    if (env[k] !== undefined) continue;
    if (shellDb && (DB_VARS as readonly string[]).includes(k)) continue;
    out[k] = v;
  }
  return out;
}

/** Reads `envFile` when it exists and sets what {@link envFileEntries} allows. Returns the names set. */
export function loadEnvFile(env: Env, envFile: string): string[] {
  if (!existsSync(envFile)) return [];
  const entries = envFileEntries(env, parseEnv(readFileSync(envFile, "utf8")) as Record<string, string>);
  Object.assign(env, entries);
  return Object.keys(entries);
}
