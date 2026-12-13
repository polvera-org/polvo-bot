// The API's configuration, parsed once from an env-like object (architecture 14.4 names). This is
// the only parser of the server's environment: compose hands each package a typed slice of it, and
// plugins a string map built from it (`config/plugins.ts`). Every problem is collected and reported
// together, so a misconfigured host fails at boot with one clear message instead of one variable at
// a time. Values that were silently dropped before are dropped with a warning (`warnings`).
import path from "node:path";

import { CodedError, errorMessage } from "@polvo/base";
import { dbConfigFrom } from "@polvo/db";
import type { DbConfig } from "@polvo/db";
import type { EngineHostSettings } from "@polvo/engine";
import { HARNESS_ID_RE } from "@polvo/kernel";

import { engineSettingsFrom } from "./config/engine.js";
import { isWorkspaceContainer, isolationFrom, requireIsolationFrom } from "./config/isolation.js";
import type { Isolation } from "./config/isolation.js";
import { allowedHostsFrom, egressAllowFrom, githubFrom, sidePortsFrom, trustedProxyFrom } from "./config/network.js";
import type { GithubBases, SidePorts } from "./config/network.js";
import { createReader } from "./config/read.js";
import type { Env, Reader, UidRange } from "./config/read.js";
import { sandcrabFrom } from "./config/sandcrab.js";
import type { SandcrabSettings } from "./config/sandcrab.js";
import { vapidFrom } from "./config/vapid.js";
import { voiceFrom } from "./config/voice.js";
import type { VoiceSettings } from "./config/voice.js";
import type { VapidKeys } from "./push/webpush.js";

export { engineConfigOf, engineSettingsFrom, TOOL_TIMEOUT_MS } from "./config/engine.js";
export {
  UNSAFE_NO_ISOLATION,
  isWorkspaceContainer,
  isolationFrom,
  isolationOf,
  requireIsolationFrom,
} from "./config/isolation.js";
export type { Isolation, IsolationMode } from "./config/isolation.js";
export { SANDCRAB_DEFAULTS, sandcrabFrom } from "./config/sandcrab.js";
export type { SandcrabSettings } from "./config/sandcrab.js";
export {
  allowedHostsFrom,
  egressAllowFrom,
  githubFrom,
  loopbackGitBaseOf,
  sidePortsFrom,
  trustedProxyFrom,
} from "./config/network.js";
export type { GithubBases, SidePorts } from "./config/network.js";
export { harnessBinVar, harnessBins, pluginHostEnv } from "./config/plugins.js";
export { createReader } from "./config/read.js";
export type { Env, Reader, UidRange } from "./config/read.js";
export { vapidFrom, vapidFromEnv } from "./config/vapid.js";
export { voiceFrom } from "./config/voice.js";
export type { VoiceSettings } from "./config/voice.js";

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
  /**
   * `POLVO_VOICE_URL` and `POLVO_VOICE_PORT` (4440): the voice listener, ElevenLabs'
   * `POST /v1/responses` only. Null (and absent, in hand-built configs): it does not start.
   */
  voice?: VoiceSettings | null;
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
   * gets it through `engineConfigOf`.
   */
  testPgUrl?: string | null;
  /**
   * The walls: `users` with `POLVO_ISOLATION=sandcrab`, the default on every install. `none`
   * (agents run as this OS user, no wall) is the explicit unsafe option: accepted only with `POLVO_UNSAFE_NO_ISOLATION=1`, and
   * never inside the workspace container (design 7.3 and 14, amendment 2).
   */
  isolation: Isolation;
  /**
   * `POLVO_ISOLATION=sandcrab`: `isolation` is `users`, and each harness run starts in a Sandcrab
   * sandbox of its own (`src/sandcrab.ts`); every other process stays on the local launcher. Null
   * (and absent, in hand-built configs) with `none` or the internal `users`: nothing of Sandcrab is touched.
   */
  sandcrab?: SandcrabSettings | null;
  /** `POLVO_AGENT_POOL`: the OS user pool range, `first-last` uids from 1 up. Null with isolation `none`. */
  agentPool: UidRange | null;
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
  /**
   * `POLVO_EGRESS_ALLOW`: extra hosts (or `*.domain`) runs may reach with network off, split on
   * commas and white space and normalized. An entry that is not a host name is a warning.
   */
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
   * `POLVO_HARNESS_AUTO_INSTALL`: harness recipe ids (`claude`, `cursor`, ...) the workspace
   * container installs in the background after start when none is installed yet. Empty (and
   * absent): none; the owner installs from the plugin's page. Ignored outside the container. An id
   * no recipe has is a boot warning (`autoInstallHarnesses`), not a problem: the recipes live in
   * the plugin registry, not here.
   */
  harnessAutoInstall?: string[];
  /** `POLVO_MCP_PORT` (4421), `POLVO_PAGES_PORT` (4430), `POLVO_EGRESS_PORT` (4422): 0 to 65535, 0 picks one. */
  ports: SidePorts;
  /**
   * `POLVO_UNTRUSTED_POOL` (`first-last` uids from 1 up): slots for untrusted runs and sandboxed
   * checks (design §6.4, S-03). Never overlaps `agentPool`. Null: off.
   */
  untrustedPool: UidRange | null;
  /** `POLVO_WORKSPACE=container`: the workspace entrypoint started this process (`isWorkspaceContainer`). */
  workspaceContainer: boolean;
  /** `POLVO_GITHUB_API_BASE` and `POLVO_GITHUB_GIT_BASE`: dev and test setups (a fake GitHub) only. */
  github: GithubBases;
  /** The engine's host settings (`config/engine.ts`): autonomy, computer, disk floor, model proxy, sandbox. */
  engine: EngineHostSettings;
  harness: {
    /**
     * `POLVO_<ID>_BIN` by harness recipe id (`POLVO_CLAUDE_BIN` → `claude`, `POLVO_CLAUDE_ACP_BIN`
     * → `claude-acp`, `POLVO_CURSOR_BIN` → `cursor`). Unset: the installed CLI in the container,
     * else the plugin's own default on PATH.
     */
    bins: Record<string, string>;
    /** `POLVO_BUILD_PATH`, split on the path delimiter. Null: derived from node, pnpm, npm and git. */
    buildPath: string[] | null;
    /** `POLVO_SANDBOX_DOMAINS`, passed to the plugins as written (the Claude plugin parses it). */
    sandboxDomains: string | null;
  };
  /**
   * `POLVO_IMAGE_VERSION`: the version the image was built as (its Dockerfile sets it from the
   * build), which a pre-release's image carries (`0.5.0-pre.1287.g3f2a9c1b7d04`). Null: unset or
   * empty, and `API_VERSION` is reported.
   */
  imageVersion: string | null;
  /** `POLVO_BUILD`: the commit the image was built from, 12 hex (the Dockerfile sets it). Null: unset. */
  build: string | null;
  /** `POLVO_SLACK_API_BASE`: the Slack plugin's API base (tests: its fake). Null: slack.com. */
  slackApiBase: string | null;
  /** `POLVO_ELEVENLABS_API_BASE`: the Voice calls plugin's API base (dev and tests: its fake). Null: api.elevenlabs.io. */
  elevenlabsApiBase: string | null;
  /** `POLVO_PLUGIN_STRICT=1`: a plugin's undeclared service use is refused, not only audited. */
  pluginStrict: boolean;
  /** `HOME`, `USER`, `PATH` of this process, as set (untrimmed). Null: unset. */
  hostEnv: { home: string | null; user: string | null; path: string | null };
  /** Boot warnings: values that are ignored. Compose logs each once at warn. */
  warnings: string[];
}

export class ConfigError extends CodedError<"config"> {
  constructor(readonly problems: string[]) {
    super("config", `Configuration problems:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Sign-in and setup tries per client address per minute. */
export const DEFAULT_AUTH_RATE_LIMIT = 10;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export const isLoopbackHost = (host: string): boolean =>
  LOOPBACK.has(host) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);

/** Parses the environment. Throws {@link ConfigError} listing every problem at once. */
export function loadConfig(env: Env): ApiConfig {
  const problems: string[] = [];
  const warnings: string[] = [];
  const r = createReader(env, problems, warnings);
  const str = (name: string): string | null => r.str(name);
  const required = (name: string, what: string): string => {
    const v = str(name);
    if (!v) problems.push(`${name} is missing: ${what}.`);
    return v ?? "";
  };

  const dataDir = required("POLVO_DATA_DIR", "the folder for repos, checkouts and pages");
  let database: DbConfig = { kind: "sqlite", dir: "" };
  try {
    database = dbConfigFrom({ POLVO_DB: env.POLVO_DB, DATABASE_URL: env.DATABASE_URL, POLVO_DATA_DIR: env.POLVO_DATA_DIR });
  } catch (err) {
    problems.push(`POLVO_DB (or DATABASE_URL): ${errorMessage(err)}`);
  }
  const databaseUrl = database.kind === "postgres" ? database.url : null;
  const publicUrl = required("POLVO_PUBLIC_URL", "the address the web app is opened at");
  let publicOrigin = "";
  if (publicUrl) {
    try {
      publicOrigin = new URL(publicUrl).origin;
    } catch {
      // ignore: reported as a problem below
      problems.push(`POLVO_PUBLIC_URL is not a URL (got "${publicUrl}").`);
    }
  }
  const pagesUrl = str("POLVO_PAGES_URL");
  if (pagesUrl) {
    try {
      new URL(pagesUrl);
    } catch {
      // ignore: reported as a problem below
      problems.push(`POLVO_PAGES_URL is not a URL (got "${pagesUrl}").`);
    }
  }
  const voice = voiceFrom(r, problems);
  const host = str("POLVO_HOST") ?? "127.0.0.1";
  const port = r.int("POLVO_PORT", 4420, 0, 65535);
  const production = env.NODE_ENV === "production";

  const authSecret = required("BETTER_AUTH_SECRET", "a random string of at least 32 characters");
  if (authSecret && authSecret.length < 32)
    problems.push("BETTER_AUTH_SECRET must be at least 32 characters.");

  const credentialsMasterKey = str("CREDENTIALS_MASTER_KEY");
  if (credentialsMasterKey && !/^[0-9a-fA-F]{64}$/.test(credentialsMasterKey))
    problems.push("CREDENTIALS_MASTER_KEY must be 64 hex characters (32 bytes).");

  const workspaceContainer = isWorkspaceContainer(env);
  const { isolation, mode: isolationMode, valid: isolationValid } = isolationFrom(r, workspaceContainer, problems, warnings);
  const sandcrab = sandcrabFrom(r, isolationMode, problems, warnings);

  const agentPool = r.uidRange("POLVO_AGENT_POOL");
  if (!str("POLVO_AGENT_POOL") && isolation === "users" && isolationValid)
    problems.push("POLVO_AGENT_POOL is missing: the uid range of the agent users, like 61000-61099.");
  // S-03: untrusted slots (design §6.4) must be uids of their own.
  const untrustedPool = r.uidRange("POLVO_UNTRUSTED_POOL");
  if (untrustedPool && agentPool && overlaps(untrustedPool, agentPool))
    problems.push("POLVO_UNTRUSTED_POOL must not overlap POLVO_AGENT_POOL.");
  /** A reserved uid from `name`: a uid outside both pools. Null when unset. */
  const reservedUid = (name: string): number | null => {
    const raw = str(name);
    if (!raw) return null;
    const uid = /^\d+$/.test(raw) ? Number(raw) : NaN;
    const inRange = (range: UidRange | null) => (range ? uid >= range.first && uid <= range.last : false);
    if (!Number.isInteger(uid) || uid < 1 || uid > 65533) problems.push(`${name} must be a uid (got "${raw}").`);
    else if (inRange(agentPool) || inRange(untrustedPool))
      problems.push(`${name} must lie outside POLVO_AGENT_POOL and POLVO_UNTRUSTED_POOL.`);
    else return uid;
    return null;
  };
  const harnessCheckUid = reservedUid("POLVO_HARNESS_CHECK_UID");
  const harnessLoginUid = reservedUid("POLVO_HARNESS_LOGIN_UID");
  if (harnessLoginUid !== null && harnessLoginUid === harnessCheckUid)
    problems.push("POLVO_HARNESS_LOGIN_UID must differ from POLVO_HARNESS_CHECK_UID.");

  const egressAllow = egressAllowFrom(r, warnings);
  const allowedHosts = allowedHostsFrom(r, [publicUrl, pagesUrl], problems);

  const testPgUrl = str("POLVO_TEST_PG_URL");
  if (testPgUrl) {
    const at = (u: string): string | null => {
      try {
        const p = new URL(u);
        if (!/^postgres(ql)?:$/.test(p.protocol)) return null;
        return `${p.hostname.toLowerCase()}:${p.port || "5432"}`;
      } catch {
        // ignore: not a URL, reported by the caller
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

  const trustedProxy = trustedProxyFrom(r, isolation, workspaceContainer, problems);
  const requireIsolation = requireIsolationFrom(r, isolation, problems);
  const ports = sidePortsFrom(r);
  const github = githubFrom(r, production);
  const engine = engineSettingsFrom(r, problems);
  const buildPath = str("POLVO_BUILD_PATH")?.split(path.delimiter).filter(Boolean) ?? [];
  // Strict, as they always were: a bad value is a problem. Empty or unset means the default.
  const maxRuns = r.int("POLVO_MAX_RUNS", 4, 1, 64);
  const authRateLimit = r.int("POLVO_AUTH_RATE_LIMIT", DEFAULT_AUTH_RATE_LIMIT, 0, 10_000);
  const pluginStrict = pluginStrictFrom(r, warnings);

  // Web Push and the harness CLIs installed at start: off unless set.
  const vapid = vapidFrom(r, problems);
  const harnessAutoInstall = harnessAutoInstallFrom(r, problems);

  if (problems.length) throw new ConfigError(problems);
  return {
    database,
    dataDir,
    publicUrl,
    publicOrigin,
    pagesUrl,
    voice,
    host,
    port,
    authSecret,
    credentialsMasterKey,
    setupToken: str("POLVO_SETUP_TOKEN"),
    openrouterApiKey: str("POLVO_OPENROUTER_API_KEY"),
    tavilyApiKey: str("POLVO_TAVILY_API_KEY"),
    routerModel: str("POLVO_ROUTER_MODEL"),
    routerFallback: str("POLVO_ROUTER_FALLBACK"),
    maxRuns,
    testPgUrl,
    isolation,
    sandcrab,
    agentPool,
    harnessCheckUid,
    harnessLoginUid,
    egressAllow,
    webDist: str("POLVO_WEB_DIST"),
    production,
    logLevel: str("POLVO_LOG_LEVEL") ?? "info",
    setupTokenRequired: !(isolation === "none" && isLoopbackHost(host)),
    authRateLimit,
    allowedHosts,
    trustedProxy,
    requireIsolation,
    vapid,
    harnessAutoInstall,
    ports,
    untrustedPool,
    workspaceContainer,
    github,
    engine,
    harness: {
      bins: harnessBinsFrom(env, r),
      buildPath: buildPath.length ? buildPath : null,
      sandboxDomains: str("POLVO_SANDBOX_DOMAINS"),
    },
    imageVersion: str("POLVO_IMAGE_VERSION"),
    build: str("POLVO_BUILD"),
    slackApiBase: str("POLVO_SLACK_API_BASE"),
    elevenlabsApiBase: str("POLVO_ELEVENLABS_API_BASE"),
    pluginStrict,
    hostEnv: { home: env.HOME ?? null, user: env.USER ?? null, path: env.PATH ?? null },
    warnings,
  };
}

const overlaps = (a: UidRange, b: UidRange): boolean => a.first <= b.last && a.last >= b.first;

/**
 * `POLVO_PLUGIN_STRICT`: only `1` turns it on, as before. Any other value but `0` was silently
 * off; it still is, with a warning.
 */
function pluginStrictFrom(r: Reader, warnings: string[]): boolean {
  const v = r.str("POLVO_PLUGIN_STRICT");
  if (v !== null && v !== "0" && v !== "1")
    warnings.push(`POLVO_PLUGIN_STRICT must be 1 or 0 (got "${v}"); it is ignored, so plugins are only audited.`);
  return v === "1";
}

const BIN_VAR = /^POLVO_([A-Z][A-Z0-9_]*)_BIN$/;

/**
 * Every `POLVO_<ID>_BIN` set in the environment, by harness recipe id. Read by name rather than
 * from a list, so a new harness plugin needs no change here: `POLVO_CLAUDE_BIN` and
 * `POLVO_CURSOR_BIN` keep working as they always did.
 */
function harnessBinsFrom(env: Env, r: Pick<Reader, "str">): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of Object.keys(env).sort()) {
    const id = BIN_VAR.exec(name)?.[1]?.toLowerCase().replace(/_/g, "-");
    const value = r.str(name);
    if (id && value && HARNESS_ID_RE.test(id)) out[id] = value;
  }
  return out;
}

/** `POLVO_HARNESS_AUTO_INSTALL`: harness recipe ids, comma-separated, each at most once. */
function harnessAutoInstallFrom(r: Reader, problems: string[]): string[] {
  const ids = [...new Set(r.list("POLVO_HARNESS_AUTO_INSTALL", /,/).map((h) => h.toLowerCase()))];
  for (const h of ids)
    if (!HARNESS_ID_RE.test(h))
      problems.push(`POLVO_HARNESS_AUTO_INSTALL holds "${h}": it takes harness ids such as claude and cursor, comma-separated.`);
  return ids;
}
