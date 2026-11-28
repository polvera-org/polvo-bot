// Where literal secret values come from, besides decrypted credentials. Ported from
// `cib:packages/redact/src/redact.ts` (env values, URL parts, .env files).
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Env names whose values are never secret. */
const BENIGN_NAME =
  /^(PATH|HOME|PWD|OLDPWD|SHELL|USER|LOGNAME|LANG|TERM|TZ|NODE_ENV|HOSTNAME|TMPDIR|EDITOR|PAGER|COLORTERM|SHLVL|LC_.*|npm_.*|TERM_.*|XPC_.*|__CF.*|POLVO_ISOLATION|POLVO_DATA_DIR|POLVO_MAX_RUNS|POLVO_EGRESS_ALLOW|POLVO_PUBLIC_URL|POLVO_PAGES_URL|POLVO_VOICE_URL|POLVO_HOST)$/;
export const MIN_ENV_VALUE = 8;
export const MIN_FILE_VALUE = 6;
const MIN_URL_PASSWORD = 4;
const MIN_URL_USER = 6;
const TRIVIAL_VALUE = /^(true|false|null|yes|no|on|off|\d{1,8})$/i;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

/** Secret-bearing parts of a URL: the password and, when distinctive, the user name. */
export function urlParts(value: string): string[] {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return [];
  try {
    const u = new URL(value);
    const out: string[] = [];
    const pairs: [string, number][] = [
      [u.password, MIN_URL_PASSWORD],
      [u.username, MIN_URL_USER],
    ];
    for (const [part, min] of pairs) {
      if (!part) continue;
      let decoded = part;
      try {
        decoded = decodeURIComponent(part);
      } catch {
        // ignore: not URI-encoded, so the raw form is kept
      }
      for (const v of new Set([part, decoded])) if (v.length >= min) out.push(v);
    }
    return out;
  } catch {
    // ignore: not a URL: it holds no credential
    return [];
  }
}

/**
 * Values of the host process env that could be secrets: every value of at least
 * {@link MIN_ENV_VALUE} characters that is not a path and not under a benign name, plus the
 * password inside any URL value (a `DATABASE_URL`).
 */
export function envSecrets(env: Readonly<Record<string, string | undefined>>): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== "string" || BENIGN_NAME.test(name)) continue;
    if (value.length >= MIN_ENV_VALUE && !value.startsWith("/") && !TRIVIAL_VALUE.test(value))
      out.push(value);
    out.push(...urlParts(value));
  }
  return out;
}

/** Values from the `KEY=VALUE` lines of one .env file. */
export function parseDotenv(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    let v = (m[1] ?? "").trim();
    const quote = v[0] === '"' || v[0] === "'" ? v[0] : null;
    if (quote) {
      const end = v.indexOf(quote, 1);
      v = end > 0 ? v.slice(1, end) : v.slice(1);
    } else {
      v = v.replace(/\s+#.*$/, "");
    }
    if (v.length >= MIN_FILE_VALUE && !TRIVIAL_VALUE.test(v)) out.push(v);
    out.push(...urlParts(v));
  }
  return out;
}

/** Values of `.env*` files in `dir` and one level of subdirectories (skips node_modules, .git). */
export async function dotenvValues(dir: string): Promise<string[]> {
  const values: string[] = [];
  const scan = async (d: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      // ignore: an unreadable folder has nothing to add
      return;
    }
    for (const e of entries) {
      if (e.isFile() && e.name.startsWith(".env")) {
        try {
          values.push(...parseDotenv(await readFile(join(d, e.name), "utf8")));
        } catch {
          // ignore: an unreadable .env file has nothing to add
        }
      } else if (e.isDirectory() && depth < 1 && !SKIP_DIRS.has(e.name)) {
        await scan(join(d, e.name), depth + 1);
      }
    }
  };
  await scan(dir, 0);
  return values;
}
