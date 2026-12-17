// The parity table (health design 1.5, 7.3): `loadConfig` is the only parser of the server's
// environment. One row per variable, with a valid value, an empty one and an invalid one, and what
// each gives: a value, a problem (the API refuses to start) or a warning (logged at boot, the
// default applies). A guard below fails when a source file reads a variable this table lacks.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "../src/config.js";
import type { ApiConfig } from "../src/config.js";
import { generateVapidKeys } from "../src/push/webpush.js";

type Env = Record<string, string | undefined>;

const BASE: Env = {
  POLVO_DATA_DIR: "/srv/polvo",
  POLVO_PUBLIC_URL: "https://polvo.example.com/",
  BETTER_AUTH_SECRET: "s".repeat(32),
  POLVO_AGENT_POOL: "61000-61009",
};

type Outcome = { problem: RegExp } | { warning: RegExp; value: unknown } | { value: unknown };

interface Row {
  name: string;
  /** What the variable sets. */
  pick: (c: ApiConfig) => unknown;
  valid: [string, unknown];
  /** Set to "" (the same as unset unless `unset` says otherwise). */
  empty: Outcome;
  invalid?: [string, Outcome];
  /** What else the row needs set. */
  with?: Env;
  /** Unset, when it differs from empty. */
  unset?: Outcome;
}

const vapid = generateVapidKeys();
const VAPID_ON: Env = {
  POLVO_VAPID_PUBLIC_KEY: vapid.publicKey,
  POLVO_VAPID_PRIVATE_KEY: vapid.privateKey,
  POLVO_VAPID_SUBJECT: "mailto:owner@example.com",
};
const NONE: Env = { POLVO_ISOLATION: "none", POLVO_UNSAFE_NO_ISOLATION: "1" };
const problem = (re: RegExp | string): Outcome => ({ problem: typeof re === "string" ? new RegExp(re) : re });
const value = (v: unknown): Outcome => ({ value: v });
const warning = (v: unknown, re: RegExp | string): Outcome => ({
  value: v,
  warning: typeof re === "string" ? new RegExp(re) : re,
});
const vapidRow = (name: string): Row => ({
  name,
  pick: (c) => c.vapid,
  with: VAPID_ON,
  valid: [VAPID_ON[name]!, { ...vapid, subject: "mailto:owner@example.com" }],
  empty: problem(`${name}.* missing`),
});

const ROWS: Row[] = [
  // Where things live and who may reach them.
  { name: "POLVO_DATA_DIR", pick: (c) => c.dataDir, valid: ["/srv/other", "/srv/other"], empty: problem("POLVO_DATA_DIR is missing") },
  {
    name: "POLVO_DB",
    pick: (c) => c.database,
    valid: ["sqlite:/srv/db", { kind: "sqlite", dir: "/srv/db" }],
    empty: value({ kind: "sqlite", dir: "/srv/polvo/db" }),
    invalid: ["mysql://x", problem("POLVO_DB")],
  },
  {
    name: "DATABASE_URL",
    pick: (c) => c.database.kind,
    valid: ["postgres://u@db.lan/polvo", "postgres"],
    empty: value("sqlite"),
    invalid: ["postgres://u@db.lan/polvo", problem("not both")],
  },
  {
    name: "POLVO_PUBLIC_URL",
    pick: (c) => c.publicOrigin,
    valid: ["http://127.0.0.1:4420/app", "http://127.0.0.1:4420"],
    empty: problem("POLVO_PUBLIC_URL is missing"),
    invalid: ["not a url", problem("POLVO_PUBLIC_URL is not a URL")],
  },
  {
    name: "POLVO_VOICE_URL",
    pick: (c) => c.voice,
    valid: ["https://voice.example.com/", { url: "https://voice.example.com", port: 4440 }],
    empty: value(null),
    invalid: ["voice.example.com", problem("POLVO_VOICE_URL must be a http:// or https:// URL")],
  },
  {
    name: "POLVO_VOICE_PORT",
    pick: (c) => c.voice?.port,
    with: { POLVO_VOICE_URL: "https://voice.example.com" },
    valid: ["4441", 4441],
    empty: value(4440),
    invalid: ["x", problem("POLVO_VOICE_PORT must be")],
  },
  { name: "POLVO_HOST", pick: (c) => c.host, valid: ["0.0.0.0", "0.0.0.0"], empty: value("127.0.0.1") },
  {
    name: "POLVO_PORT",
    pick: (c) => c.port,
    valid: ["4500", 4500],
    empty: value(4420),
    invalid: ["nope", problem("POLVO_PORT must be a whole number")],
  },
  {
    name: "POLVO_ALLOWED_HOSTS",
    pick: (c) => c.allowedHosts,
    valid: ["Polvo.LAN, x.lan", ["polvo.example.com", "polvo.lan", "x.lan"]],
    empty: value(["polvo.example.com"]),
    invalid: ["http://x.lan", problem("POLVO_ALLOWED_HOSTS holds")],
  },
  {
    name: "POLVO_TRUSTED_PROXY",
    pick: (c) => c.trustedProxy,
    valid: ["172.30.44.1", ["172.30.44.1/32"]],
    empty: value(["127.0.0.1/32"]),
    invalid: ["nope", problem("POLVO_TRUSTED_PROXY")],
  },
  { name: "POLVO_MCP_PORT", pick: (c) => c.ports.mcp, valid: ["0", 0], empty: value(4421), invalid: ["70000", problem("POLVO_MCP_PORT must be")] },
  { name: "POLVO_EGRESS_PORT", pick: (c) => c.ports.egress, valid: ["0", 0], empty: value(4422), invalid: ["-1", problem("POLVO_EGRESS_PORT must be")] },
  { name: "NODE_ENV", pick: (c) => c.production, valid: ["production", true], empty: value(false), invalid: ["prod", value(false)] },

  // Secrets and keys.
  {
    name: "BETTER_AUTH_SECRET",
    pick: (c) => c.authSecret,
    valid: ["t".repeat(40), "t".repeat(40)],
    empty: problem("BETTER_AUTH_SECRET is missing"),
    invalid: ["short", problem("at least 32 characters")],
  },
  {
    name: "CREDENTIALS_MASTER_KEY",
    pick: (c) => c.credentialsMasterKey,
    valid: ["ab".repeat(32), "ab".repeat(32)],
    empty: value(null),
    invalid: ["short", problem("64 hex characters")],
  },
  { name: "POLVO_SETUP_TOKEN", pick: (c) => c.setupToken, valid: [" code ", "code"], empty: value(null) },
  { name: "POLVO_OPENROUTER_API_KEY", pick: (c) => c.openrouterApiKey, valid: ["or-key", "or-key"], empty: value(null) },
  { name: "POLVO_TAVILY_API_KEY", pick: (c) => c.tavilyApiKey, valid: ["tv-key", "tv-key"], empty: value(null) },
  { name: "POLVO_ROUTER_MODEL", pick: (c) => c.routerModel, valid: ["m/a", "m/a"], empty: value(null) },
  { name: "POLVO_ROUTER_FALLBACK", pick: (c) => c.routerFallback, valid: ["m/b", "m/b"], empty: value(null) },
  vapidRow("POLVO_VAPID_PUBLIC_KEY"),
  vapidRow("POLVO_VAPID_PRIVATE_KEY"),
  { ...vapidRow("POLVO_VAPID_SUBJECT"), invalid: ["owner", problem("POLVO_VAPID_SUBJECT must be")] },

  // Isolation and the uid pools.
  {
    name: "POLVO_ISOLATION",
    pick: (c) => [c.isolation, c.sandcrab?.template ?? null],
    valid: ["sandcrab", ["users", "polvo"]],
    empty: value(["users", "polvo"]),
    invalid: ["users", warning(["users", null], "POLVO_ISOLATION=users is an internal test/dev mode, not for installs")],
  },
  {
    name: "POLVO_SANDCRAB_SOCKET",
    pick: (c) => c.sandcrab?.socketPath,
    with: { POLVO_ISOLATION: "sandcrab" },
    valid: ["/run/other/server.sock", "/run/other/server.sock"],
    empty: value("/run/sandcrab-server/server.sock"),
    invalid: ["run/server.sock", problem("POLVO_SANDCRAB_SOCKET must be a plain absolute path")],
  },
  {
    name: "POLVO_SANDCRAB_TEMPLATE",
    pick: (c) => c.sandcrab?.template,
    with: { POLVO_ISOLATION: "sandcrab" },
    valid: ["polvo-2", "polvo-2"],
    empty: value("polvo"),
    invalid: ["polvo 2", problem("POLVO_SANDCRAB_TEMPLATE must be a template name")],
  },
  {
    name: "POLVO_SANDCRAB_OWNER",
    pick: (c) => c.sandcrab?.owner,
    with: { POLVO_ISOLATION: "sandcrab" },
    valid: ["polvo-dev", "polvo-dev"],
    empty: value("polvo"),
    invalid: ["a/b", problem("POLVO_SANDCRAB_OWNER must be letters")],
  },
  {
    name: "POLVO_UNSAFE_NO_ISOLATION",
    pick: (c) => c.isolation,
    with: { POLVO_ISOLATION: "none" },
    valid: ["1", "none"],
    empty: problem("POLVO_ISOLATION=none is unsafe"),
    invalid: ["yes", problem("POLVO_UNSAFE_NO_ISOLATION must be 1 or 0")],
  },
  {
    name: "POLVO_WORKSPACE",
    pick: (c) => c.workspaceContainer,
    with: { POLVO_TRUSTED_PROXY: "172.30.44.1" },
    valid: [" container ", true],
    empty: value(false),
    invalid: ["docker", value(false)],
  },
  {
    name: "POLVO_REQUIRE_ISOLATION",
    pick: (c) => c.requireIsolation,
    valid: ["1", true],
    empty: value(false),
    invalid: ["yes", problem("POLVO_REQUIRE_ISOLATION must be 1 or 0")],
  },
  {
    name: "POLVO_AGENT_POOL",
    pick: (c) => c.agentPool,
    valid: ["61000 - 61003", { first: 61000, last: 61003 }],
    empty: problem("POLVO_AGENT_POOL is missing"),
    invalid: ["0-10", problem("POLVO_AGENT_POOL must look like")],
  },
  {
    name: "POLVO_UNTRUSTED_POOL",
    pick: (c) => c.untrustedPool,
    valid: ["62000 -62003", { first: 62000, last: 62003 }],
    empty: value(null),
    invalid: ["62003-62000", problem("POLVO_UNTRUSTED_POOL must look like")],
  },
  {
    name: "POLVO_HARNESS_CHECK_UID",
    pick: (c) => c.harnessCheckUid,
    valid: ["60998", 60998],
    empty: value(null),
    invalid: ["61001", problem("must lie outside")],
  },
  {
    name: "POLVO_HARNESS_LOGIN_UID",
    pick: (c) => c.harnessLoginUid,
    valid: ["60997", 60997],
    empty: value(null),
    invalid: ["x", problem("POLVO_HARNESS_LOGIN_UID must be a uid")],
  },

  // Runs, the engine and the sandbox.
  { name: "POLVO_MAX_RUNS", pick: (c) => c.maxRuns, valid: ["8", 8], empty: value(4), invalid: ["100", problem("POLVO_MAX_RUNS must be a whole number from 1 to 64")] },
  {
    name: "POLVO_AUTH_RATE_LIMIT",
    pick: (c) => c.authRateLimit,
    valid: ["0", 0],
    empty: value(10),
    invalid: ["lots", problem("POLVO_AUTH_RATE_LIMIT must be a whole number")],
  },
  {
    name: "POLVO_EGRESS_ALLOW",
    pick: (c) => c.egressAllow,
    valid: ["a.com b.com,*.C.org.", ["a.com", "b.com", "*.c.org"]],
    empty: value([]),
    invalid: ["a.com bad_host!", warning(["a.com"], 'POLVO_EGRESS_ALLOW holds "bad_host!", which is not a host name; it is ignored')],
  },
  {
    name: "POLVO_EGRESS_TRUSTED_HOSTS",
    pick: (c) => c.egressTrusted,
    valid: ["10.0.0.5:22, Build.Lan:2222", [{ host: "10.0.0.5", port: 22 }, { host: "build.lan", port: 2222 }]],
    empty: value([]),
    invalid: ["10.0.0.5:22 10.0.0.6", warning([{ host: "10.0.0.5", port: 22 }], 'POLVO_EGRESS_TRUSTED_HOSTS holds "10.0.0.6", which has no port')],
  },
  {
    name: "POLVO_TEST_PG_URL",
    pick: (c) => c.testPgUrl,
    valid: ["postgres://t@test.lan/x", "postgres://t@test.lan/x"],
    empty: value(null),
    invalid: ["http://test.lan", problem("POLVO_TEST_PG_URL must be a postgres:// URL")],
  },
  { name: "POLVO_AUTONOMY", pick: (c) => c.engine.autonomyOff, valid: [" ON ", false], empty: value(false), invalid: ["of", value(true)] },
  { name: "POLVO_COMPUTER", pick: (c) => c.engine.computerOn, valid: [" ON ", true], empty: value(false), invalid: ["onn", value(false)] },
  {
    name: "POLVO_PROTECTED_BRANCHES",
    pick: (c) => c.engine.protectedBranches,
    valid: ["release, prod", ["release", "prod"]],
    empty: value([]),
  },
  {
    name: "POLVO_MIN_FREE_GB",
    pick: (c) => c.engine.minFreeGb,
    valid: ["2.5", 2.5],
    empty: value(5),
    invalid: ["5GB", problem("POLVO_MIN_FREE_GB must be a number of GB")],
  },
  { name: "POLVO_MODEL_PROXY", pick: (c) => c.engine.modelProxyOff, valid: ["OFF", true], empty: value(false), invalid: ["nope", value(false)] },
  {
    name: "POLVO_MODEL_PROXY_PORT",
    pick: (c) => c.engine.modelProxyPort,
    valid: ["4500", 4500],
    empty: value(undefined),
    invalid: ["x", warning(undefined, "POLVO_MODEL_PROXY_PORT must be a whole number")],
  },
  {
    name: "POLVO_SANDBOX_REGISTRY",
    pick: (c) => c.engine.sandboxRegistry,
    valid: ["registry.npmjs.org, pypi.org", ["registry.npmjs.org", "pypi.org"]],
    // Set to nothing: no registry, as before. Unset: the npm registry.
    empty: value([]),
    unset: value(["registry.npmjs.org"]),
  },
  {
    name: "POLVO_CHECK_TIMEOUT_MS",
    pick: (c) => c.engine.checkTimeoutMs,
    valid: ["1500", 1500],
    empty: value(undefined),
    invalid: ["nope", warning(undefined, "POLVO_CHECK_TIMEOUT_MS must be a whole number")],
  },
  {
    name: "POLVO_SANDBOX_CONCURRENCY",
    pick: (c) => c.engine.sandboxConcurrency,
    valid: ["3", 3],
    empty: value(undefined),
    invalid: ["0", warning(undefined, "POLVO_SANDBOX_CONCURRENCY must be a whole number")],
  },

  // Harnesses and plugins.
  {
    name: "POLVO_HARNESS_AUTO_INSTALL",
    pick: (c) => c.harnessAutoInstall,
    valid: [" Claude, cursor,claude ", ["claude", "cursor"]],
    empty: value([]),
    invalid: ["code x", problem('POLVO_HARNESS_AUTO_INSTALL holds "code x"')],
  },
  // POLVO_<ID>_BIN, by recipe id: the two older names and the new ones read the same way.
  { name: "POLVO_CLAUDE_BIN", pick: (c) => c.harness.bins.claude ?? null, valid: [" /opt/claude ", "/opt/claude"], empty: value(null) },
  { name: "POLVO_CURSOR_BIN", pick: (c) => c.harness.bins.cursor ?? null, valid: ["/opt/cursor", "/opt/cursor"], empty: value(null) },
  { name: "POLVO_CLAUDE_ACP_BIN", pick: (c) => c.harness.bins["claude-acp"] ?? null, valid: ["/opt/acp/index.js", "/opt/acp/index.js"], empty: value(null) },
  { name: "POLVO_CODEX_BIN", pick: (c) => c.harness.bins.codex ?? null, valid: ["/opt/codex", "/opt/codex"], empty: value(null) },
  { name: "POLVO_ANTIGRAVITY_BIN", pick: (c) => c.harness.bins.antigravity ?? null, valid: ["/opt/agy", "/opt/agy"], empty: value(null) },
  { name: "POLVO_CRABAGENT_BIN", pick: (c) => c.harness.bins.crabagent ?? null, valid: ["/opt/crabagent", "/opt/crabagent"], empty: value(null) },
  { name: "POLVO_PI_BIN", pick: (c) => c.harness.bins.pi ?? null, valid: ["/opt/pi/dist/bundle/cli.js", "/opt/pi/dist/bundle/cli.js"], empty: value(null) },
  {
    name: "POLVO_BUILD_PATH",
    pick: (c) => c.harness.buildPath,
    valid: [["/a", "", "/b"].join(path.delimiter), ["/a", "/b"]],
    empty: value(null),
  },
  { name: "POLVO_SANDBOX_DOMAINS", pick: (c) => c.harness.sandboxDomains, valid: ["a.com b.com", "a.com b.com"], empty: value(null) },
  {
    name: "POLVO_IMAGE_VERSION",
    pick: (c) => c.imageVersion,
    valid: ["0.5.0-pre.1287.g3f2a9c1b7d04", "0.5.0-pre.1287.g3f2a9c1b7d04"],
    empty: value(null),
  },
  { name: "POLVO_BUILD", pick: (c) => c.build, valid: ["3f2a9c1b7d04", "3f2a9c1b7d04"], empty: value(null) },
  { name: "POLVO_SLACK_API_BASE", pick: (c) => c.slackApiBase, valid: ["http://127.0.0.1:9/api", "http://127.0.0.1:9/api"], empty: value(null) },
  { name: "POLVO_ELEVENLABS_API_BASE", pick: (c) => c.elevenlabsApiBase, valid: ["http://127.0.0.1:9", "http://127.0.0.1:9"], empty: value(null) },
  {
    name: "POLVO_PLUGIN_STRICT",
    pick: (c) => c.pluginStrict,
    valid: ["1", true],
    empty: value(false),
    invalid: ["yes", warning(false, "POLVO_PLUGIN_STRICT must be 1 or 0")],
  },
  {
    name: "POLVO_GITHUB_API_BASE",
    pick: (c) => c.github.apiBase,
    valid: ["http://127.0.0.1:5480/api/", "http://127.0.0.1:5480/api"],
    empty: value(null),
    invalid: ["github", problem("POLVO_GITHUB_API_BASE must be a http:// or https:// URL")],
  },
  {
    name: "POLVO_GITHUB_GIT_BASE",
    pick: (c) => c.github,
    valid: [
      "http://127.0.0.1:5480/git/",
      { apiBase: null, gitBase: "http://127.0.0.1:5480/git", loopbackGitBase: "http://127.0.0.1:5480/git" },
    ],
    empty: value({ apiBase: null, gitBase: null, loopbackGitBase: null }),
    invalid: ["ftp://x", problem("POLVO_GITHUB_GIT_BASE must be")],
  },

  // The rest: logs and the web app.
  { name: "POLVO_WEB_DIST", pick: (c) => c.webDist, valid: ["/srv/web", "/srv/web"], empty: value(null) },
  { name: "POLVO_LOG_LEVEL", pick: (c) => c.logLevel, valid: ["debug", "debug"], empty: value("info") },

  // The host's own: passed on as set.
  { name: "HOME", pick: (c) => c.hostEnv.home, valid: ["/home/p", "/home/p"], empty: value(""), unset: value(null) },
  { name: "USER", pick: (c) => c.hostEnv.user, valid: ["p", "p"], empty: value(""), unset: value(null) },
  { name: "PATH", pick: (c) => c.hostEnv.path, valid: ["/usr/bin:/bin", "/usr/bin:/bin"], empty: value(""), unset: value(null) },
];

/** `loadConfig` over BASE plus `env`: the config, or its problems. */
function load(env: Env): { config: ApiConfig } | { problems: string[] } {
  try {
    return { config: loadConfig({ ...BASE, ...env }) };
  } catch (err) {
    if (err instanceof ConfigError) return { problems: err.problems };
    throw err;
  }
}

function expectOutcome(row: Row, env: Env, outcome: Outcome): void {
  const got = load({ ...row.with, ...env });
  if ("problem" in outcome) {
    expect("problems" in got ? got.problems.join("\n") : "(no problem)").toMatch(outcome.problem);
    return;
  }
  if (!("config" in got)) throw new Error(`${row.name}: unexpected problems:\n${got.problems.join("\n")}`);
  expect(row.pick(got.config)).toEqual(outcome.value);
  if ("warning" in outcome) expect(got.config.warnings.join("\n")).toMatch(outcome.warning);
  else expect(got.config.warnings).toEqual([]);
}

describe("loadConfig: the parity table", () => {
  it("the base environment loads with no warning", () => {
    const got = load({});
    expect("config" in got && got.config.warnings).toEqual([]);
  });

  describe.each(ROWS)("$name", (row) => {
    it("a valid value", () => {
      const env: Env = { [row.name]: row.valid[0] };
      // DATABASE_URL's invalid case is the pair: both set.
      expectOutcome(row, env, value(row.valid[1]));
    });
    it("an empty value", () => expectOutcome(row, { [row.name]: "" }, row.empty));
    it("unset", () => expectOutcome(row, { [row.name]: undefined }, row.unset ?? row.empty));
    it.runIf(row.invalid)("an invalid value", () => {
      const [raw, outcome] = row.invalid!;
      const env: Env = { [row.name]: raw, ...(row.name === "DATABASE_URL" ? { POLVO_DB: "sqlite:/srv/db" } : {}) };
      expectOutcome(row, env, outcome);
    });
  });

  it("covers every variable the configuration sources read", () => {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
    const files = [path.join(dir, "config.ts"), ...readdirSync(path.join(dir, "config")).map((f) => path.join(dir, "config", f))]
      // plugins.ts writes the plugins' map; it reads nothing.
      .filter((f) => !f.endsWith("plugins.ts"));
    const read = new Set<string>();
    for (const f of files) {
      const code = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      for (const m of code.matchAll(/\bPOLVO_[A-Z0-9_]+\b/g)) read.add(m[0]);
    }
    const rows = new Set(ROWS.map((r) => r.name));
    expect([...read].filter((n) => !rows.has(n)).sort()).toEqual([]);
  });
});

describe("loadConfig: rules across variables", () => {
  const problems = (env: Env) => {
    const got = load(env);
    return "problems" in got ? got.problems.join("\n") : "";
  };

  it("the voice address is https: plain http only on localhost or 127.0.0.1", () => {
    for (const url of ["http://voice.example.com", "http://100.64.0.7:4440", "http://my-mac.tail1234.ts.net"])
      expect(problems({ POLVO_VOICE_URL: url })).toMatch(/POLVO_VOICE_URL must be an https:\/\/ address/);
    for (const url of ["https://my-mac.tail1234.ts.net", "http://localhost:4440", "http://127.0.0.1:4440"]) {
      const got = load({ POLVO_VOICE_URL: url });
      if (!("config" in got)) throw new Error(got.problems.join("\n"));
      expect(got.config.voice?.url).toBe(url);
    }
  });

  it("the untrusted pool never overlaps the agent pool", () => {
    expect(problems({ POLVO_UNTRUSTED_POOL: "61005-61020" })).toMatch(/POLVO_UNTRUSTED_POOL must not overlap POLVO_AGENT_POOL/);
  });

  it("a reserved uid lies outside both parsed pools, spaces and all", () => {
    expect(problems({ POLVO_UNTRUSTED_POOL: "62000 - 62003", POLVO_HARNESS_CHECK_UID: "62002" })).toMatch(
      /POLVO_HARNESS_CHECK_UID must lie outside/,
    );
    expect(problems({ POLVO_AGENT_POOL: "61000 -61009", POLVO_HARNESS_LOGIN_UID: "61009" })).toMatch(
      /POLVO_HARNESS_LOGIN_UID must lie outside/,
    );
  });

  it("the loopback git base is a dev and test setting: never in production, never a remote host", () => {
    const github = (env: Env) => {
      const got = load(env);
      if (!("config" in got)) throw new Error(got.problems.join("\n"));
      return got.config.github;
    };
    const base = "http://127.0.0.1:5480/git";
    expect(github({ POLVO_GITHUB_GIT_BASE: base, NODE_ENV: "production" }).loopbackGitBase).toBeNull();
    expect(github({ POLVO_GITHUB_GIT_BASE: base, NODE_ENV: "production" }).gitBase).toBe(base);
    for (const b of ["https://github.com", "http://10.0.0.1:5480/git", "http://u:p@127.0.0.1/git", "https://127.0.0.1:5480/git"])
      expect(github({ POLVO_GITHUB_GIT_BASE: b }).loopbackGitBase).toBeNull();
  });

  it("an empty or blank run cap and auth rate limit mean the defaults, with no warning", () => {
    for (const blank of ["", "  "]) {
      const got = load({ POLVO_MAX_RUNS: blank, POLVO_AUTH_RATE_LIMIT: blank });
      if (!("config" in got)) throw new Error(got.problems.join("\n"));
      expect(got.config.maxRuns).toBe(4);
      expect(got.config.authRateLimit).toBe(10);
      expect(got.config.warnings).toEqual([]);
    }
  });

  it("with isolation none no pool is required", () => {
    const got = load({ ...NONE, POLVO_AGENT_POOL: undefined });
    expect("config" in got && got.config.agentPool).toBeNull();
  });

  it("POLVO_EGRESS_TRUSTED_HOSTS: host:port entries, each bad one a warning and ignored", () => {
    const got = load({
      POLVO_EGRESS_TRUSTED_HOSTS:
        "10.0.0.5:22 [FD7A:115C:A1E0::1]:22,box.tail1234.ts.net:22 100.101.102.103:22 10.0.0.5:22 *.lan:22 nas.lan:* 0x7f.1:22 127.0.0.1:5432 169.254.169.254:80 localhost:22",
    });
    if (!("config" in got)) throw new Error(got.problems.join("\n"));
    expect(got.config.egressTrusted).toEqual([
      { host: "10.0.0.5", port: 22 },
      { host: "fd7a:115c:a1e0::1", port: 22 },
      { host: "box.tail1234.ts.net", port: 22 },
      { host: "100.101.102.103", port: 22 },
    ]);
    expect(got.config.warnings).toEqual([
      'POLVO_EGRESS_TRUSTED_HOSTS holds "*.lan:22", which is not a host name or an IP address (no *.domain; IPv6 in brackets, as [fd7a::1]:22); it is ignored.',
      'POLVO_EGRESS_TRUSTED_HOSTS holds "nas.lan:*", which has no port from 1 to 65535 (host:port, one port per entry); it is ignored.',
      'POLVO_EGRESS_TRUSTED_HOSTS holds "0x7f.1:22", which is not a host name or an IP address (no *.domain; IPv6 in brackets, as [fd7a::1]:22); it is ignored.',
      'POLVO_EGRESS_TRUSTED_HOSTS holds "127.0.0.1:5432", which is loopback, link-local or another address no run may reach; it is ignored.',
      'POLVO_EGRESS_TRUSTED_HOSTS holds "169.254.169.254:80", which is loopback, link-local or another address no run may reach; it is ignored.',
      'POLVO_EGRESS_TRUSTED_HOSTS holds "localhost:22", which is loopback, link-local or another address no run may reach; it is ignored.',
    ]);
  });

  it("POLVO_EGRESS_TRUSTED_HOSTS unset: no trusted host, and POLVO_EGRESS_ALLOW as it was", () => {
    const got = load({ POLVO_EGRESS_ALLOW: "registry.npmjs.org" });
    if (!("config" in got)) throw new Error(got.problems.join("\n"));
    expect(got.config.egressTrusted).toEqual([]);
    expect(got.config.egressAllow).toEqual(["registry.npmjs.org"]);
    expect(got.config.warnings).toEqual([]);
  });

  it("collects every warning, each once", () => {
    const got = load({ POLVO_EGRESS_ALLOW: "x! y!", POLVO_PLUGIN_STRICT: "true", POLVO_SANDBOX_CONCURRENCY: "many" });
    if (!("config" in got)) throw new Error(got.problems.join("\n"));
    expect(got.config.warnings).toHaveLength(4);
  });
});
