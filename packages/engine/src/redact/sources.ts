// Where literal secret values come from, besides decrypted credentials. Ported from
// `cib:packages/redact/src/redact.ts` (env values, URL parts, .env files).
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Env names, in the host env and in `.env` files, whose values are never secret: the system's
 * and conventional ones that hold only a path, mode, host, port, locale, log setting or region.
 * Exact names or tight prefixes; never a `*_URL` (it can carry a password). polvo's own names
 * are in POLVO_SETTINGS.
 */
const BENIGN_NAME = new RegExp(
  "^(" +
    [
      // system
      "PATH|HOME|PWD|OLDPWD|SHELL|USER|LOGNAME|TERM|TMPDIR|EDITOR|PAGER|BROWSER|COLORTERM|SHLVL",
      "LANG|LANGUAGE|LOCALE|TZ|LC_.*|npm_.*|TERM_.*|XPC_.*|__CF.*",
      // mode
      "NODE_ENV|APP_ENV|ENV|ENVIRONMENT|RAILS_ENV|RACK_ENV|FLASK_ENV|FLASK_DEBUG|MIX_ENV|GO_ENV",
      "DJANGO_SETTINGS_MODULE|DEBUG|CI|NEXT_TELEMETRY_DISABLED|PYTHONUNBUFFERED",
      "PYTHONDONTWRITEBYTECODE|NODE_OPTIONS|NODE_VERSION",
      // host, port, log, region
      "HOST|HOSTNAME|PORT|BIND|VITE_HOST|VITE_PORT|LOG_LEVEL|LOG_FORMAT",
      "AWS_REGION|AWS_DEFAULT_REGION",
    ].join("|") +
    ")$",
);
/** A name with one of these words may hold a credential (`npm_config__authToken`), prefix or not. */
const CREDENTIAL_WORD = /KEY|TOKEN|SECRET|PASS|AUTH(?!OR)|CREDENTIAL|PRIVATE|DSN/i;

/**
 * Every env name polvo itself reads or sets (apps/api/src/config*, deploy/workspace's entrypoint,
 * Dockerfile ENV, compose files and env.example), by whether its value is a secret. A `plain` value is
 * configuration and is never masked as a whole (`POLVO_WORKSPACE=container` would otherwise mask
 * the word "container" everywhere); a password inside a `plain` URL still is. A `secret` value is
 * masked like any unknown name's. packages/engine/test/redact/settings.test.ts fails on a name in
 * those deploy files that is missing here.
 */
export const POLVO_SETTINGS: Readonly<Record<string, "plain" | "secret">> = {
  BETTER_AUTH_SECRET: "secret",
  CREDENTIALS_MASTER_KEY: "secret",
  DATABASE_URL: "secret",
  NODE_DISABLE_COMPILE_CACHE: "plain",
  POLVO_AGENT_POOL: "plain",
  POLVO_ALLOWED_HOSTS: "plain",
  POLVO_ANTIGRAVITY_BIN: "plain",
  POLVO_AUTH_RATE_LIMIT: "plain",
  POLVO_AUTONOMY: "plain",
  // The commit the image was built from (deploy/workspace/Dockerfile), reported by /api/about.
  POLVO_BUILD: "plain",
  POLVO_BUILD_PATH: "plain",
  POLVO_CHECK_TIMEOUT_MS: "plain",
  POLVO_CLAUDE_ACP_BIN: "plain",
  POLVO_CLAUDE_BIN: "plain",
  POLVO_CODEX_BIN: "plain",
  POLVO_COMPUTER: "plain",
  POLVO_CRABAGENT_BIN: "plain",
  POLVO_CURSOR_BIN: "plain",
  POLVO_DATA_DIR: "plain",
  // A Postgres URL with its password, like DATABASE_URL: masked whole, not only by urlParts.
  POLVO_DB: "secret",
  POLVO_EGRESS_ALLOW: "plain",
  POLVO_EGRESS_TRUSTED_HOSTS: "plain",
  POLVO_EGRESS_PORT: "plain",
  POLVO_ELEVENLABS_API_BASE: "plain",
  POLVO_GID: "plain",
  POLVO_GITHUB_API_BASE: "plain",
  POLVO_GITHUB_GIT_BASE: "plain",
  // Derived from CREDENTIALS_MASTER_KEY (apps/api/src/config/plugins.ts).
  POLVO_GITHUB_MARK_KEY: "secret",
  POLVO_HARNESS_AUTO_INSTALL: "plain",
  POLVO_HARNESS_CHECK_UID: "plain",
  POLVO_HARNESS_LOGIN_UID: "plain",
  POLVO_HOST: "plain",
  // The version the image was built as (deploy/workspace/Dockerfile), reported by /health.
  POLVO_IMAGE_VERSION: "plain",
  POLVO_ISOLATION: "plain",
  POLVO_LOG_LEVEL: "plain",
  POLVO_MAX_RUNS: "plain",
  POLVO_MCP_PORT: "plain",
  POLVO_MIN_FREE_GB: "plain",
  POLVO_MODEL_PROXY: "plain",
  POLVO_MODEL_PROXY_PORT: "plain",
  POLVO_OPENROUTER_API_KEY: "secret",
  POLVO_PAGES_PORT: "plain",
  POLVO_PAGES_URL: "plain",
  POLVO_PERMISSION_TOOL: "plain",
  POLVO_PI_BIN: "plain",
  POLVO_PLUGIN_STRICT: "plain",
  POLVO_PORT: "plain",
  POLVO_PUBLIC_URL: "plain",
  POLVO_REQUIRE_ISOLATION: "plain",
  POLVO_ROUTER_FALLBACK: "plain",
  POLVO_ROUTER_MODEL: "plain",
  POLVO_SANDBOX_CONCURRENCY: "plain",
  POLVO_SANDBOX_DOMAINS: "plain",
  POLVO_SANDBOX_REGISTRY: "plain",
  POLVO_SANDCRAB_OWNER: "plain",
  POLVO_SANDCRAB_SOCKET: "plain",
  POLVO_SANDCRAB_TEMPLATE: "plain",
  POLVO_SETUP_TOKEN: "secret",
  POLVO_SLACK_API_BASE: "plain",
  POLVO_TAVILY_API_KEY: "secret",
  POLVO_TEST_PG_URL: "secret",
  POLVO_TRUSTED_PROXY: "plain",
  POLVO_UID: "plain",
  POLVO_UNSAFE_NO_ISOLATION: "plain",
  POLVO_UNTRUSTED_POOL: "plain",
  POLVO_VAPID_PRIVATE_KEY: "secret",
  POLVO_VAPID_PUBLIC_KEY: "plain",
  POLVO_VAPID_SUBJECT: "plain",
  POLVO_VOICE_PORT: "plain",
  POLVO_VOICE_URL: "plain",
  POLVO_WEB_DIST: "plain",
  POLVO_WORKSPACE: "plain",
};

const isPlain = (name: string): boolean =>
  (BENIGN_NAME.test(name) && !CREDENTIAL_WORD.test(name)) || POLVO_SETTINGS[name] === "plain";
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
 * {@link MIN_ENV_VALUE} characters that is not a path and not under a plain name, plus the
 * password inside any URL value (a `DATABASE_URL`), a plain name's included.
 */
export function envSecrets(env: Readonly<Record<string, string | undefined>>): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    const whole =
      !isPlain(name) &&
      value.length >= MIN_ENV_VALUE &&
      !value.startsWith("/") &&
      !TRIVIAL_VALUE.test(value);
    if (whole) out.push(value);
    out.push(...urlParts(value));
  }
  return out;
}

/**
 * Values from the `KEY=VALUE` lines of one .env file: every value of at least
 * {@link MIN_FILE_VALUE} characters not under a plain name, plus the password inside any URL value.
 */
export function parseDotenv(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    const name = m[1] ?? "";
    let v = (m[2] ?? "").trim();
    const quote = v[0] === '"' || v[0] === "'" ? v[0] : null;
    if (quote) {
      const end = v.indexOf(quote, 1);
      v = end > 0 ? v.slice(1, end) : v.slice(1);
    } else {
      v = v.replace(/\s+#.*$/, "");
    }
    if (!isPlain(name) && v.length >= MIN_FILE_VALUE && !TRIVIAL_VALUE.test(v)) out.push(v);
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
