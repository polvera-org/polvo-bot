// The API's configuration, parsed once from an env-like object (architecture 14.4 names).
// Every problem is collected and reported together, so a misconfigured host fails at boot with
// one clear message instead of one variable at a time.
import { dbConfigFrom } from "@polvo/db";
import type { DbConfig } from "@polvo/db";
import { isWorkspaceContainer } from "@polvo/engine";

import { DEFAULT_TRUSTED_PROXY, parseTrustedProxy, trustsLoopback } from "./http/trusted-proxy.js";
import { checkVapidKeys } from "./push/webpush.js";
import type { VapidKeys } from "./push/webpush.js";

export type Isolation = "none" | "users";

export interface ApiConfig {
  /**
   * `POLVO_DB`: `postgres://…` or `sqlite:/absolute/dir`. `DATABASE_URL` alone still means
   * Postgres; neither means SQLite under `$POLVO_DATA_DIR/db`.
   */
  database: DbConfig;
  /** `POLVO_DATA_DIR`: repos, checkouts, pages, run files. */
  dataDir: string;
  /** `POLVO_PUBLIC_URL`: the origin the web app is served from. CSRF and auth check against it. */
  publicUrl: string;
  /** `POLVO_PUBLIC_URL` reduced to its origin (`scheme://host[:port]`). */
  publicOrigin: string;
  /** `POLVO_PAGES_URL`: where published pages are served. Null: pages are local-only. */
  pagesUrl: string | null;
  /** `POLVO_HOST`, default `127.0.0.1`. */
  host: string;
  /** `POLVO_PORT`, default 4420. */
  port: number;
  /** `BETTER_AUTH_SECRET`, at least 32 characters. */
  authSecret: string;
  /** `CREDENTIALS_MASTER_KEY` (64 hex). Null: credential writes answer 503 `not_configured`. */
  credentialsMasterKey: string | null;
  /** `POLVO_SETUP_TOKEN`. Null: setup is only possible where no token is required. */
  setupToken: string | null;
  /** `POLVO_OPENROUTER_API_KEY`. Null: the router and the drafting helpers are off. */
  openrouterApiKey: string | null;
  /**
   * `POLVO_TAVILY_API_KEY`: the `search_web` tool. Null: search works only in a space with a
   * Tavily key saved under Keys & logins. (`ask_web` uses the OpenRouter key the same way.)
   */
  tavilyApiKey: string | null;
  /** `POLVO_ROUTER_MODEL` / `POLVO_ROUTER_FALLBACK`. */
  routerModel: string | null;
  routerFallback: string | null;
  /** `POLVO_MAX_RUNS`, default 4. */
  maxRuns: number;
  /**
   * `POLVO_TEST_PG_URL`: a superuser of a SEPARATE Postgres where each run gets its own test
   * database (design 10.1). Never on the host and port of the live Postgres. Null: off. The engine
   * reads the same variable (`engineConfigFromEnv`).
   */
  testPgUrl?: string | null;
  /**
   * `POLVO_ISOLATION`, default `users` on every install. `none` (agents run as this OS user, no
   * wall) is the explicit unsafe option: accepted only with `POLVO_UNSAFE_NO_ISOLATION=1`, and
   * never inside the workspace container (design 7.3 and 14, amendment 2).
   */
  isolation: Isolation;
  /** `POLVO_AGENT_POOL`: the OS user pool range, `first-last` uids. Null with isolation `none`. */
  agentPool: { first: number; last: number } | null;
  /**
   * `POLVO_HARNESS_CHECK_UID`: the uid the harness installer runs a new CLI's `--version` as (review
   * M3). The workspace entrypoint sets it from the image (`polvo-harness-check`); no space ever
   * holds it, and the firewall refuses it everything. Null outside the container.
   */
  harnessCheckUid?: number | null;
  /**
   * `POLVO_HARNESS_LOGIN_UID`: the uid "Log in with your Claude account" runs `claude setup-token`
   * as. The workspace entrypoint sets it from the image (`polvo-harness-login`); no space holds it,
   * and the firewall lets it reach the egress proxy only. Null: the sign-in is not offered.
   */
  harnessLoginUid?: number | null;
  /** `POLVO_EGRESS_ALLOW`: extra hosts runs may reach with network off. */
  egressAllow: string[];
  /** `POLVO_WEB_DIST`: the built web app to serve. Null: the API serves no static files. */
  webDist: string | null;
  /** `NODE_ENV === "production"`: `__Host-` cookies, Secure. */
  production: boolean;
  /** `POLVO_LOG_LEVEL`, default `info`. */
  logLevel: string;
  /** No setup token on a development host bound to loopback (AUTH-1). */
  setupTokenRequired: boolean;
  /** `POLVO_AUTH_RATE_LIMIT`: sign-in and setup tries per client address per minute, default 10; 0 turns it off. */
  authRateLimit?: number;
  /**
   * Host names a request's `Host` header may carry (S-04, DNS rebinding): the hosts of
   * `POLVO_PUBLIC_URL` and `POLVO_PAGES_URL`, plus `POLVO_ALLOWED_HOSTS`. Loopback names are
   * always allowed on top. Unset (hand-built configs in tests): only loopback names.
   */
  allowedHosts?: string[];
  /**
   * `POLVO_TRUSTED_PROXY`: the peers whose `X-Forwarded-For` sets the client address, as
   * `address/prefix`, with `users` isolation only. Default (and absent, in hand-built configs):
   * `127.0.0.1/32`. See `http/trusted-proxy.ts`.
   */
  trustedProxy?: string[];
  /**
   * `POLVO_REQUIRE_ISOLATION=1`: the boot self-test of the walls (`@polvo/engine`'s `isolation/`)
   * must pass, or the API does not start. Needs `users` isolation. Off (and absent): a failed
   * self-test is logged and shown, and the API starts.
   */
  requireIsolation?: boolean;
  /**
   * `POLVO_VAPID_PUBLIC_KEY`, `POLVO_VAPID_PRIVATE_KEY`, `POLVO_VAPID_SUBJECT`: Web Push. All
   * three or none. Null or absent: push is off, and Settings › Notifications says so.
   */
  vapid?: VapidKeys | null;
  /**
   * `POLVO_HARNESS_AUTO_INSTALL`: harness CLIs (`claude`, `cursor`) the workspace container
   * installs in the background after start when none is installed yet. Empty (and absent): none;
   * the owner installs from the plugin's page. Ignored outside the container.
   */
  harnessAutoInstall?: string[];
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Configuration problems:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** The harness CLIs `POLVO_HARNESS_AUTO_INSTALL` may name: the harness plugins' ids. */
const AUTO_INSTALLABLE = ["claude", "cursor"];

/** Sign-in and setup tries per client address per minute. */
export const DEFAULT_AUTH_RATE_LIMIT = 10;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export const isLoopbackHost = (host: string): boolean =>
  LOOPBACK.has(host) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);

type Env = Record<string, string | undefined>;

/** Parses the environment. Throws {@link ConfigError} listing every problem at once. */
export function loadConfig(env: Env): ApiConfig {
  const problems: string[] = [];
  const str = (name: string): string | null => {
    const v = env[name]?.trim();
    return v ? v : null;
  };
  const required = (name: string, what: string): string => {
    const v = str(name);
    if (!v) problems.push(`${name} is missing: ${what}.`);
    return v ?? "";
  };
  const int = (name: string, def: number, min: number, max: number): number => {
    const v = str(name);
    if (v === null) return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) {
      problems.push(`${name} must be a whole number from ${min} to ${max} (got "${v}").`);
      return def;
    }
    return n;
  };

  const dataDir = required("POLVO_DATA_DIR", "the folder for repos, checkouts and pages");
  let database: DbConfig = { kind: "sqlite", dir: "" };
  try {
    database = dbConfigFrom({ POLVO_DB: env.POLVO_DB, DATABASE_URL: env.DATABASE_URL, POLVO_DATA_DIR: env.POLVO_DATA_DIR });
  } catch (err) {
    problems.push(`POLVO_DB (or DATABASE_URL): ${err instanceof Error ? err.message : String(err)}`);
  }
  const databaseUrl = database.kind === "postgres" ? database.url : null;
  const publicUrl = required("POLVO_PUBLIC_URL", "the address the web app is opened at");
  let publicOrigin = "";
  if (publicUrl) {
    try {
      publicOrigin = new URL(publicUrl).origin;
    } catch {
      problems.push(`POLVO_PUBLIC_URL is not a URL (got "${publicUrl}").`);
    }
  }
  const pagesUrl = str("POLVO_PAGES_URL");
  if (pagesUrl) {
    try {
      new URL(pagesUrl);
    } catch {
      problems.push(`POLVO_PAGES_URL is not a URL (got "${pagesUrl}").`);
    }
  }
  const host = str("POLVO_HOST") ?? "127.0.0.1";
  const port = int("POLVO_PORT", 4420, 0, 65535);

  const authSecret = required("BETTER_AUTH_SECRET", "a random string of at least 32 characters");
  if (authSecret && authSecret.length < 32)
    problems.push("BETTER_AUTH_SECRET must be at least 32 characters.");

  const credentialsMasterKey = str("CREDENTIALS_MASTER_KEY");
  if (credentialsMasterKey && !/^[0-9a-fA-F]{64}$/.test(credentialsMasterKey))
    problems.push("CREDENTIALS_MASTER_KEY must be 64 hex characters (32 bytes).");

  const { isolation, valid: isolationValid } = isolationFrom(str, isWorkspaceContainer(env), problems);

  let agentPool: ApiConfig["agentPool"] = null;
  const rawPool = str("POLVO_AGENT_POOL");
  if (rawPool) {
    const m = /^(\d+)-(\d+)$/.exec(rawPool);
    const first = m ? Number(m[1]) : NaN;
    const last = m ? Number(m[2]) : NaN;
    if (!m || first > last) problems.push(`POLVO_AGENT_POOL must look like 61000-61099 (got "${rawPool}").`);
    else agentPool = { first, last };
  } else if (isolation === "users" && isolationValid) {
    problems.push("POLVO_AGENT_POOL is missing: the uid range of the agent users, like 61000-61099.");
  }
  // S-03: untrusted slots (design §6.4) must be uids of their own.
  const rawUntrusted = str("POLVO_UNTRUSTED_POOL");
  if (rawUntrusted) {
    const m = /^(\d+)-(\d+)$/.exec(rawUntrusted);
    const first = m ? Number(m[1]) : NaN;
    const last = m ? Number(m[2]) : NaN;
    if (!m || first > last)
      problems.push(`POLVO_UNTRUSTED_POOL must look like 62000-62003 (got "${rawUntrusted}").`);
    else if (agentPool && first <= agentPool.last && last >= agentPool.first)
      problems.push("POLVO_UNTRUSTED_POOL must not overlap POLVO_AGENT_POOL.");
  }
  /** A reserved uid from `name`: a uid outside both pools. Null when unset. */
  const reservedUid = (name: string): number | null => {
    const raw = str(name);
    if (!raw) return null;
    const uid = /^\d+$/.test(raw) ? Number(raw) : NaN;
    const inRange = (r: string | null) => {
      const m = r ? /^(\d+)-(\d+)$/.exec(r) : null;
      return m ? uid >= Number(m[1]) && uid <= Number(m[2]) : false;
    };
    if (!Number.isInteger(uid) || uid < 1 || uid > 65533) problems.push(`${name} must be a uid (got "${raw}").`);
    else if (inRange(rawPool) || inRange(rawUntrusted))
      problems.push(`${name} must lie outside POLVO_AGENT_POOL and POLVO_UNTRUSTED_POOL.`);
    else return uid;
    return null;
  };
  const harnessCheckUid = reservedUid("POLVO_HARNESS_CHECK_UID");
  const harnessLoginUid = reservedUid("POLVO_HARNESS_LOGIN_UID");
  if (harnessLoginUid !== null && harnessLoginUid === harnessCheckUid)
    problems.push("POLVO_HARNESS_LOGIN_UID must differ from POLVO_HARNESS_CHECK_UID.");

  const egressAllow = (str("POLVO_EGRESS_ALLOW") ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);

  const allowedHosts = new Set<string>();
  for (const u of [publicUrl, pagesUrl]) {
    if (!u) continue;
    try {
      allowedHosts.add(new URL(u).hostname.toLowerCase());
    } catch {
      // Reported above.
    }
  }
  for (const h of (str("POLVO_ALLOWED_HOSTS") ?? "").split(",")) {
    const name = h.trim().toLowerCase();
    if (!name) continue;
    if (!/^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/.test(name))
      problems.push(`POLVO_ALLOWED_HOSTS holds "${name}", which is not a host name (no scheme, port or path).`);
    else allowedHosts.add(name);
  }

  const testPgUrl = str("POLVO_TEST_PG_URL");
  if (testPgUrl) {
    const at = (u: string): string | null => {
      try {
        const p = new URL(u);
        if (!/^postgres(ql)?:$/.test(p.protocol)) return null;
        return `${p.hostname.toLowerCase()}:${p.port || "5432"}`;
      } catch {
        return null;
      }
    };
    const test = at(testPgUrl);
    if (!test) problems.push("POLVO_TEST_PG_URL must be a postgres:// URL.");
    else if (databaseUrl && test === at(databaseUrl))
      problems.push(
        "POLVO_TEST_PG_URL points at the host and port of the live Postgres (POLVO_DB or DATABASE_URL). It must be a separate Postgres.",
      );
  }

  const trustedProxy = trustedProxyFrom(str, isolation, isWorkspaceContainer(env), problems);
  const requireIsolation = requireIsolationFrom(str, isolation, problems);

  // Web Push and the harness CLIs installed at start: off unless set.
  const optional = optionalFrom(str, problems);

  if (problems.length) throw new ConfigError(problems);
  return {
    database,
    dataDir,
    publicUrl,
    publicOrigin,
    pagesUrl,
    host,
    port,
    authSecret,
    credentialsMasterKey,
    setupToken: str("POLVO_SETUP_TOKEN"),
    openrouterApiKey: str("POLVO_OPENROUTER_API_KEY"),
    tavilyApiKey: str("POLVO_TAVILY_API_KEY"),
    routerModel: str("POLVO_ROUTER_MODEL"),
    routerFallback: str("POLVO_ROUTER_FALLBACK"),
    maxRuns: int("POLVO_MAX_RUNS", 4, 1, 64),
    testPgUrl,
    isolation,
    agentPool,
    harnessCheckUid,
    harnessLoginUid,
    egressAllow,
    webDist: str("POLVO_WEB_DIST"),
    production: env.NODE_ENV === "production",
    logLevel: str("POLVO_LOG_LEVEL") ?? "info",
    setupTokenRequired: !(isolation === "none" && isLoopbackHost(host)),
    authRateLimit: int("POLVO_AUTH_RATE_LIMIT", DEFAULT_AUTH_RATE_LIMIT, 0, 10_000),
    allowedHosts: [...allowedHosts],
    trustedProxy,
    requireIsolation,
    ...optional,
  };
}

/** The acknowledgement `POLVO_ISOLATION=none` needs. Nothing in the repository sets it. */
export const UNSAFE_NO_ISOLATION = "POLVO_UNSAFE_NO_ISOLATION";

/**
 * `POLVO_ISOLATION`. Unset: `users`, on every install. `none` runs every agent as this OS user,
 * with its files, its logins and its network, so it is refused unless `POLVO_UNSAFE_NO_ISOLATION=1`
 * says the owner means it; inside the workspace container it is refused even then, since the
 * container exists to isolate. The flag has no effect with `users`. `valid`: the value itself
 * was readable (an unreadable one is not also reported as a missing pool).
 */
function isolationFrom(
  str: (name: string) => string | null,
  container: boolean,
  problems: string[],
): { isolation: Isolation; valid: boolean } {
  const raw = str("POLVO_ISOLATION");
  const ack = str(UNSAFE_NO_ISOLATION);
  if (ack !== null && ack !== "0" && ack !== "1")
    problems.push(`${UNSAFE_NO_ISOLATION} must be 1 or 0 (got "${ack}").`);
  if (raw === null || raw === "users") return { isolation: "users", valid: true };
  if (raw !== "none") {
    problems.push(`POLVO_ISOLATION must be "users" or "none" (got "${raw}"). Leave it unset for "users".`);
    return { isolation: "users", valid: false };
  }
  if (container)
    problems.push(
      "POLVO_ISOLATION=none is refused inside the workspace container: the container exists to keep agents apart. Remove it (the default is users).",
    );
  else if (ack !== "1")
    problems.push(
      `POLVO_ISOLATION=none is unsafe: every agent runs as this OS user, with its files, its logins and its network, and no wall between spaces. Remove it to run isolated (the default), or set ${UNSAFE_NO_ISOLATION}=1 as well if you mean it.`,
    );
  return { isolation: "none", valid: true };
}

/**
 * `POLVO_TRUSTED_PROXY`, default 127.0.0.1, plus the pool-range check (spike S5): in the
 * workspace container loopback is the API's own processes and the agents' runs, never the proxy,
 * so trusting it would let a run that reaches the API pick its own client address and dodge the
 * per-address limits. Read only with `users` isolation; without it no proxy is trusted.
 */
function trustedProxyFrom(
  str: (name: string) => string | null,
  isolation: Isolation,
  container: boolean,
  problems: string[],
): string[] {
  let entries = [...DEFAULT_TRUSTED_PROXY];
  const raw = str("POLVO_TRUSTED_PROXY");
  if (raw) {
    const parsed = parseTrustedProxy(raw);
    problems.push(...parsed.problems);
    entries = parsed.entries;
  }
  if (isolation === "users" && container && trustsLoopback(entries))
    problems.push(
      `POLVO_TRUSTED_PROXY ${raw ? "includes" : "is unset, so it defaults to"} loopback, which inside the workspace container is the agents' runs, not a proxy. Set it to the bridge gateway the proxy connects from.`,
    );
  return entries;
}

function optionalFrom(
  str: (name: string) => string | null,
  problems: string[],
): Pick<ApiConfig, "vapid" | "harnessAutoInstall"> {
  return { vapid: vapidFrom(str, problems), harnessAutoInstall: harnessAutoInstallFrom(str, problems) };
}

/** `POLVO_HARNESS_AUTO_INSTALL`: harness plugin ids, comma-separated, each at most once. */
function harnessAutoInstallFrom(str: (name: string) => string | null, problems: string[]): string[] {
  const ids = [...new Set((str("POLVO_HARNESS_AUTO_INSTALL") ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean))];
  for (const h of ids)
    if (!AUTO_INSTALLABLE.includes(h))
      problems.push(`POLVO_HARNESS_AUTO_INSTALL holds "${h}": it takes ${AUTO_INSTALLABLE.join(" and ")}, comma-separated.`);
  return ids;
}

/** `POLVO_REQUIRE_ISOLATION`: 1 or 0, default 0. 1 makes sense only with `users` isolation. */
function requireIsolationFrom(str: (name: string) => string | null, isolation: Isolation, problems: string[]): boolean {
  const raw = str("POLVO_REQUIRE_ISOLATION");
  if (raw && raw !== "0" && raw !== "1") problems.push(`POLVO_REQUIRE_ISOLATION must be 1 or 0 (got "${raw}").`);
  if (raw === "1" && isolation === "none")
    problems.push("POLVO_REQUIRE_ISOLATION=1 needs POLVO_ISOLATION=users: with none there is no wall to require.");
  return raw === "1";
}

const VAPID_NAMES = ["POLVO_VAPID_PUBLIC_KEY", "POLVO_VAPID_PRIVATE_KEY", "POLVO_VAPID_SUBJECT"] as const;

/** The VAPID keys of an environment, for `polvo push-test`: null and the problems, or the keys. */
export function vapidFromEnv(env: Env): { vapid: VapidKeys | null; problems: string[] } {
  const problems: string[] = [];
  const vapid = vapidFrom((n) => env[n]?.trim() || null, problems);
  return { vapid, problems };
}

/** All three VAPID variables, checked as a pair and a contact; none of them: push is off. */
function vapidFrom(str: (name: string) => string | null, problems: string[]): VapidKeys | null {
  const [publicKey, privateKey, subject] = VAPID_NAMES.map(str);
  if (!publicKey && !privateKey && !subject) return null;
  const missing = VAPID_NAMES.filter((n) => !str(n));
  if (missing.length) {
    problems.push(
      `${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} missing: Web Push needs all three VAPID variables, or none. \`polvo vapid-keys\` makes a pair.`,
    );
    return null;
  }
  const found = checkVapidKeys(publicKey!, privateKey!);
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject!))
    found.push(`POLVO_VAPID_SUBJECT must be a mailto: address or an https:// URL (got "${subject}").`);
  problems.push(...found);
  return found.length ? null : { publicKey: publicKey!, privateKey: privateKey!, subject: subject! };
}
