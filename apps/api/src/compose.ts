// The composition root (step `assemble`): builds every package for real and wires them into one
// process, in the order the package READMEs require.
//
//   safety (redactor, credentials, budget, workspaces, egress) → kernel → engine (+ delegation)
//   → engine.provide() (+ Budget, Redact) → kernel.load(plugins) → engine.start()
//   → per space: kernel.openSpace → delegation.recoverSpace → engine.openSpace → automations.openSpace
//   → pages.reconcile → automations.start()
//
// Nothing here is a fake. Tests inject fakes through `ComposeOptions` (a harness plugin in place of
// Claude and Cursor, the Slack plugin pointed at its fake, a clock for the scheduler).
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAutomations } from "@polvo/automations";
import type { Automations, AutomationsDeps } from "@polvo/automations";
import { bundles, catalog } from "@polvo/bundles";
import {
  agents as agentsTable,
  closePool,
  createAgent,
  createPool,
  createSkill,
  isUniqueViolation,
  listPluginStates,
  getSpace,
  listSpaces,
  migrateAll,
  updateSpace,
  savePluginState,
  setAgentSkills,
  skills as skillsTable,
  withLandlordDb,
  withSpaceDb,
  withSpaceTx,
} from "@polvo/db";
import type { TenantDb } from "@polvo/db";
import {
  createBudgetService,
  createCredentialStore,
  createDelegation,
  createEgressProxy,
  createEngine,
  createSecretRedactor,
  engineConfigFromEnv,
  isSensitivePath,
} from "@polvo/engine";
import type { EgressProxy, Engine, EngineConfig, RouterCandidate, RouterHook } from "@polvo/engine";
import {
  Budget,
  PluginFailures,
  Redact,
  createKernel,
  noopPluginFailures,
} from "@polvo/kernel";
import type { BundledAgent, BundledSkill, Kernel, Plugin, PluginStateStore, SpaceRef } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import {
  createDbPagesRepo,
  createDbSpaceResolver,
  createDeployStore,
  createLocalTarget,
  createPagesServer,
  createPagesService,
  pagesHost,
} from "@polvo/pages";
import type { PagesServer, PagesService } from "@polvo/pages";
import { claudePlugin, createClaudeHarness } from "@polvo/plugin-claude";
import { createCursorHarness, cursorPlugin } from "@polvo/plugin-cursor";
import { createResearchPlugin } from "@polvo/plugin-research";
import { slackPlugin } from "@polvo/plugin-slack";
import { createAssist, createRouter, routerConfigFromEnv } from "@polvo/router";
import type { Candidate } from "@polvo/router";
import type { HarnessCheck } from "@polvo/shared";
import { webToolsHost, type FetchLike } from "@polvo/web-tools";
import { createWorkspaces } from "@polvo/workspaces";
import { and, eq, isNull } from "drizzle-orm";
import type { DestinationStream, Logger } from "pino";

import { createApp } from "./app.js";
import type { App } from "./app.js";
import { createAuth, toHeaders } from "./auth.js";
import type { Auth } from "./auth.js";
import type { ApiConfig } from "./config.js";
import type { ApiDeps } from "./deps.js";
import { createApiLogger } from "./logger.js";
import { createMarket } from "./market/service.js";
import { spaceRefOf } from "./routes/instance.js";
import { webKeys } from "./web-keys.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface ComposeOptions {
  /** The host environment: HOME, USER, PATH, POLVO_* ports and binaries. Default `process.env`. */
  env?: Env;
  /** Replaces the harness plugins (Claude Code and Cursor). Tests pass the kernel's fake harness. */
  harnessPlugins?: Plugin[];
  /** Replaces the Slack plugin (tests: `createSlackPluginForFake`). */
  slackPlugin?: Plugin;
  /** Replaces the research plugin (tests: one over the plugin's fake clients). */
  researchPlugin?: Plugin;
  /** The fetch behind `search_web` and `ask_web` (tests: a fake; never the real APIs). */
  webFetch?: FetchLike;
  /** Loaded after the others. */
  extraPlugins?: Plugin[];
  /** Overrides of the engine's configuration (tests: short timeouts). */
  engine?: Partial<EngineConfig>;
  /** The scheduler's clock and timers (tests). */
  automations?: Pick<AutomationsDeps, "now" | "timers" | "tickMs" | "graceMs">;
  /** Replaces the setup screen's CLI check (tests: no real CLI is asked). */
  harnessProbe?: ApiDeps["harnessProbe"];
  /** Where log lines go. Default stdout. */
  logDestination?: DestinationStream;
  /** SSE comment interval (tests). */
  sseHeartbeatMs?: number;
  version?: string;
  hostLabel?: string;
}

export interface Listening {
  api: string;
  pages: string;
  mcp: string;
}

export interface Composed {
  app: App;
  deps: ApiDeps;
  kernel: Kernel;
  engine: Engine;
  automations: Automations;
  pages: PagesService;
  auth: Auth;
  /** The site-kit and build tools runs see first on their PATH. */
  buildPath: string[];
  /** Listens on the API port and the pages port. Resolves with the bound URLs. */
  start(): Promise<Listening>;
  /** Stops in reverse order. Safe to call twice. */
  stop(): Promise<void>;
}

/** Ports beside the API's own, from the env (architecture 14.1). 0 picks a free one. */
export function sidePorts(env: Env): { mcp: number; pages: number; egress: number } {
  const port = (name: string, def: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${name} must be a port number (got "${raw}").`);
    return n;
  };
  return { mcp: port("POLVO_MCP_PORT", 4421), pages: port("POLVO_PAGES_PORT", 4430), egress: port("POLVO_EGRESS_PORT", 4422) };
}

const API_VERSION = "0.1.0";
/** Bounds the research stages (15 min) and anything else an automation step runs. */
const TOOL_TIMEOUT_MS = 16 * 60_000;
const PROBE_CACHE_MS = 60_000;

const tenant = (space: Pick<SpaceRef, "id" | "schemaName">) => ({ spaceId: space.id, schemaName: space.schemaName });

/** The kernel's plugin state in the space's `plugin_state` table. */
const dbPluginStore: PluginStateStore = {
  async list(space) {
    const rows = await withSpaceDb(tenant(space), (db) => listPluginStates(db));
    return rows.map((r) => ({ pluginId: r.pluginId, enabled: r.enabled, config: (r.config as Record<string, unknown>) ?? {} }));
  },
  async save(space, s) {
    await withSpaceDb(tenant(space), (db) => savePluginState(db, s));
  },
};

// ── Build path: what a run's PATH starts with ─────────────────────────────────────────────────

const which = (bin: string, searchPath: string | undefined): string | null => {
  for (const dir of (searchPath ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

const realDir = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * The directories of node, pnpm/npm and git, plus what `polvo-site` needs: a `polvo-site`
 * executable (a small wrapper under the data directory), the site-kit package, `@polvo/ui` and
 * pnpm's package store. The Claude plugin puts these first on every run's PATH and makes them
 * readable inside its sandbox, so an agent can build a page with nothing installed in its folder.
 */
export function harnessBuildPath(env: Env, dataDir: string): string[] {
  const base = env.POLVO_BUILD_PATH?.trim()
    ? env.POLVO_BUILD_PATH.split(path.delimiter).filter(Boolean)
    : [
        path.dirname(process.execPath),
        ...["pnpm", "npm", "git"].flatMap((b) => {
          const found = which(b, env.PATH);
          return found ? [path.dirname(found)] : [];
        }),
      ];
  const kit = siteKitPaths(dataDir);
  return [...new Set([...(kit ? [kit.wrapperBin] : []), ...base, ...(kit ? kit.readable : [])])];
}

function siteKitPaths(dataDir: string): { wrapperBin: string; readable: string[] } | null {
  let entry: string;
  try {
    entry = fileURLToPath(import.meta.resolve("@polvo/site-kit"));
  } catch {
    return null;
  }
  const root = realDir(path.resolve(path.dirname(entry), ".."));
  const cli = path.join(root, "bin", "polvo-site.mjs");
  if (!existsSync(cli)) return null;
  // `polvo-site` by name: the package ships `polvo-site.mjs`.
  const wrapperBin = path.join(dataDir, "tools", "polvo-site", "bin");
  mkdirSync(wrapperBin, { recursive: true });
  writeFileSync(
    path.join(wrapperBin, "polvo-site"),
    `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`,
    { mode: 0o755 },
  );
  const readable = [path.join(root, "bin")];
  const ui = path.join(root, "node_modules", "@polvo", "ui");
  if (existsSync(ui)) readable.push(realDir(ui));
  const vite = path.join(root, "node_modules", "vite");
  if (existsSync(vite)) {
    const real = realDir(vite);
    const at = real.lastIndexOf(`${path.sep}.pnpm${path.sep}`);
    if (at > 0) readable.push(real.slice(0, at + "/.pnpm".length));
  }
  return { wrapperBin, readable };
}

/** What plugins see as `HostContext.env` (the harness plugins' table in their READMEs). */
function kernelEnv(env: Env, config: ApiConfig, buildPath: string[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {
    POLVO_ISOLATION: config.isolation,
    HOME: env.HOME,
    USER: env.USER,
    PATH: env.PATH,
    POLVO_BUILD_PATH: buildPath.join(path.delimiter),
  };
  for (const k of ["POLVO_CLAUDE_BIN", "POLVO_CURSOR_BIN", "POLVO_SANDBOX_DOMAINS", "POLVO_SLACK_API_BASE", "COREPACK_HOME"])
    if (env[k]?.trim()) out[k] = env[k];
  // Never POLVO_PERMISSION_TOOL=unavailable: the engine always serves `permission`.
  return out;
}

// ── Router hook ───────────────────────────────────────────────────────────────────────────────

const DEFAULT_MODEL = "default";

/** `@polvo/router` behind the engine's `RouterHook`. Without a key it answers at once, with no call. */
export function routerHook(router: ReturnType<typeof createRouter>): RouterHook {
  const toCandidate = (c: RouterCandidate): Candidate => ({
    harness: c.harness,
    model: c.model ?? DEFAULT_MODEL,
    name: [c.harnessName, c.modelName].filter(Boolean).join(" "),
    tier: c.tier ?? "balanced",
  });
  return {
    async pick(_space, req) {
      const decision = await router.route(
        {
          prompt: req.prompt,
          agent: req.agent,
          candidates: req.candidates.map(toCandidate),
          hasWorkspace: false,
          hasAttachments: req.hasAttachments,
        },
        toCandidate(req.fallback),
      );
      const chosen =
        req.candidates.find(
          (c) => c.harness === decision.candidate.harness && (c.model ?? DEFAULT_MODEL) === decision.candidate.model,
        ) ?? req.fallback;
      return {
        harness: chosen.harness,
        model: chosen.model,
        source: decision.source,
        reason: decision.reason,
        costMicrousd: decision.costMicrousd,
        ...(decision.skipped ? { skipped: decision.skipped } : {}),
      };
    },
  };
}

// ── Harness probe for the setup screen ────────────────────────────────────────────────────────

function createHarnessProbe(env: Env, config: ApiConfig, buildPath: string[]): ApiDeps["harnessProbe"] {
  let cached: { at: number; value: HarnessCheck[] } | null = null;
  let inFlight: Promise<HarnessCheck[]> | null = null;
  const devLogin = config.isolation === "none" && env.HOME && env.USER ? { home: env.HOME, user: env.USER } : null;

  async function probeAll(): Promise<HarnessCheck[]> {
    const home = mkdtempSync(path.join(tmpdir(), "polvo-probe-"));
    try {
      const probeEnv = buildHarnessEnv({ home });
      const claude = createClaudeHarness({
        bin: env.POLVO_CLAUDE_BIN?.trim() || "claude",
        searchPath: env.PATH,
        auth: () => Promise.resolve(devLogin ? { kind: "login" as const, ...devLogin } : { kind: "none" as const }),
        buildPath,
      });
      const cursor = createCursorHarness({
        bin: env.POLVO_CURSOR_BIN?.trim() || "cursor-agent",
        searchPath: env.PATH,
        auth: () => Promise.resolve(devLogin ? { kind: "login" as const, ...devLogin } : { kind: "none" as const }),
        buildPath,
      });
      const results = await Promise.all(
        [claude, cursor].map(async (h) => ({ h, health: await h.probe({ env: probeEnv }) })),
      );
      return results.map(({ h, health }) => ({
        id: h.id,
        name: h.name,
        installed: health.status === "ok" || Boolean(health.version),
        version: health.version ?? null,
        ready: health.status === "ok",
        hint: health.status === "ok" ? null : health.message,
      }));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  return async ({ recheck }) => {
    if (!recheck && cached && Date.now() - cached.at < PROBE_CACHE_MS) return cached.value;
    inFlight ??= probeAll().finally(() => {
      inFlight = null;
    });
    const value = await inFlight;
    cached = { at: Date.now(), value };
    return value;
  };
}

// ── Agents and skills a plugin's bundled automation needs ─────────────────────────────────────

const slugOf = (name: string): string => {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38);
  return /^[a-z0-9]/.test(s) && s.length >= 2 ? s : `agent-${s || "x"}`;
};

/**
 * The marketplace installs from `@polvo/bundles` only. A plugin's own bundle (research's editor
 * and skills) is installed here, from the plugin's registered bundle, with `source_plugin` set to
 * that plugin. Already installed: reused.
 */
async function installPluginBundleDeps(
  kernel: Kernel,
  space: SpaceRef,
  req: { pluginId: string; agents: string[]; skills: string[] },
  known: Record<string, string>,
): Promise<Record<string, string>> {
  const bundle = kernel
    .registry(space.id)
    .bundles()
    .find((b) => b.pluginId === req.pluginId)?.value;
  if (!bundle) return known;
  const agentEntries = new Map((bundle.agents ?? []).map((a) => [a.key, a]));
  const skillEntries = new Map((bundle.skills ?? []).map((s) => [s.key, s]));
  const out = { ...known };

  const findSkill = async (db: TenantDb, key: string) =>
    (
      await db
        .select()
        .from(skillsTable)
        .where(and(eq(skillsTable.sourcePlugin, req.pluginId), eq(skillsTable.sourceKey, key)))
    )[0] ?? null;
  const findAgent = async (db: TenantDb, key: string) =>
    (
      await db
        .select()
        .from(agentsTable)
        .where(and(eq(agentsTable.sourcePlugin, req.pluginId), eq(agentsTable.sourceKey, key), isNull(agentsTable.deletedAt)))
    )[0] ?? null;

  async function skill(db: TenantDb, e: BundledSkill): Promise<string> {
    const existing = await findSkill(db, e.key);
    if (existing) return existing.id;
    const base = (e.key.split("/").pop() ?? e.key).toLowerCase().replace(/[^a-z0-9]+/g, "-");
    for (let n = 1; n < 20; n++) {
      try {
        const row = await createSkill(db, {
          name: n === 1 ? base : `${base}-${n}`,
          description: e.description,
          body: e.body,
          files: e.files ?? [],
          sourcePlugin: req.pluginId,
          sourceKey: e.key,
          sourceVersion: String(e.version),
        });
        return row.id;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error(`No free name for the skill "${base}".`);
  }

  async function agent(db: TenantDb, e: BundledAgent): Promise<string> {
    const existing = await findAgent(db, e.key);
    if (existing) return existing.id;
    const skillIds: string[] = [];
    for (const k of e.skills) {
      const s = skillEntries.get(k);
      if (s) skillIds.push(await skill(db, s));
    }
    const base = slugOf(e.name);
    for (let n = 1; n < 20; n++) {
      try {
        const row = await createAgent(db, {
          name: e.name,
          slug: n === 1 ? base : `${base}-${n}`,
          description: e.description,
          instructions: e.instructions,
          allowedTools: e.tools,
          avatarSeed: e.avatarSeed,
          directChat: e.directChat,
          sourcePlugin: req.pluginId,
          sourceKey: e.key,
          sourceVersion: String(e.version),
        });
        await setAgentSkills(db, row.id, skillIds);
        return row.id;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error(`No free name for the agent "${e.name}".`);
  }

  await withSpaceTx(tenant(space), async (db) => {
    for (const k of req.skills) {
      const e = skillEntries.get(k);
      if (e) await skill(db, e);
    }
    for (const k of req.agents) {
      if (out[k]) continue;
      const e = agentEntries.get(k);
      if (e) out[k] = await agent(db, e);
    }
  });
  return out;
}

// ── The agent user pool (architecture 14.2) ───────────────────────────────────────────────────

/**
 * With `users` isolation a space needs its own harness uid. A space without one gets the lowest
 * free uid of `POLVO_AGENT_POOL` (gid = uid). A full pool refuses with a sentence that says how to
 * extend it. Race-safe: `harness_uid` is unique, so a lost race retries with the next free uid.
 */
async function ensureHarnessUser(config: ApiConfig, space: SpaceRef): Promise<void> {
  if (config.isolation !== "users") return;
  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await withLandlordDb((db) => getSpace(db, space.id));
    if (!row) throw new Error(`The space ${space.slug} does not exist.`);
    if (row.harnessUid !== null && row.harnessGid !== null) return;
    if (!config.agentPool)
      throw new Error(`The space ${space.slug} has no harness user and POLVO_AGENT_POOL is not set: set it to a uid range like 61000-61099.`);
    const taken = new Set(
      (await withLandlordDb((db) => listSpaces(db, { includeArchived: true })))
        .map((s) => s.harnessUid)
        .filter((u): u is number => u !== null),
    );
    let uid: number | null = null;
    for (let u = config.agentPool.first; u <= config.agentPool.last; u++)
      if (!taken.has(u)) {
        uid = u;
        break;
      }
    if (uid === null)
      throw new Error(
        `The agent user pool (POLVO_AGENT_POOL=${config.agentPool.first}-${config.agentPool.last}) is full, so the space ${space.slug} cannot get a harness user. Widen the range and create the extra users with deploy/homelab.`,
      );
    try {
      await withLandlordDb((db) => updateSpace(db, space.id, { harnessUid: uid, harnessGid: uid }));
      return;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error(`Could not assign a harness user to the space ${space.slug}.`);
}

// ── The composition ───────────────────────────────────────────────────────────────────────────

export async function compose(config: ApiConfig, opts: ComposeOptions = {}): Promise<Composed> {
  const env: Env = opts.env ?? process.env;
  const ports = sidePorts(env);
  mkdirSync(config.dataDir, { recursive: true });
  const dataDir = realpathSync(config.dataDir);

  // Safety first: everything below logs through the redactor.
  const redactor = createSecretRedactor({ hostEnv: env });
  const log: Logger = createApiLogger({ level: config.logLevel, redactor }, opts.logDestination);
  if (config.isolation === "none")
    log.warn(
      "Development mode (POLVO_ISOLATION=none): agents run as this OS user with its own Claude Code login. Only the no-credentials wall applies; there is no separate user and no egress filter.",
    );

  // Migrations run before anything opens a space (architecture 11.4).
  await migrateAll(config.databaseUrl);
  await closePool();
  const pool = createPool(config.databaseUrl);

  const credentials = createCredentialStore({ masterKey: config.credentialsMasterKey, redactor });
  const budget = createBudgetService();
  const workspaces = createWorkspaces({ dataDir, isSensitivePath, knownHostsFile: path.join(dataDir, "known_hosts") });
  let egress: EgressProxy | null = null;
  if (config.isolation === "users") {
    egress = createEgressProxy({ port: ports.egress, log: log.child({ area: "egress" }) });
    await egress.listen();
  }

  const buildPath = harnessBuildPath(env, dataDir);

  // Pages: the store, the service, the target. The listener starts in `start()`.
  const pagesBase = (config.pagesUrl ?? `http://127.0.0.1:${ports.pages}`).replace(/\/+$/, "");
  const store = createDeployStore(path.join(dataDir, "pages"));
  const pages = createPagesService({
    repo: createDbPagesRepo(),
    spaces: createDbSpaceResolver(),
    store,
    target: createLocalTarget(store, { baseUrl: pagesBase }),
    log: log.child({ area: "pages" }),
  });
  await pages.init();

  // The kernel is built with `automations.host` in it; automations read the kernel lazily.
  // eslint-disable-next-line prefer-const -- assigned below, read later by closures
  let kernel!: Kernel;
  // eslint-disable-next-line prefer-const -- same
  let market!: ReturnType<typeof createMarket>;
  const automations = createAutomations({
    kernel: () => kernel,
    log: log.child({ area: "automations" }),
    bundleDeps: async (space, req) => {
      const fromCatalog = await market.bundleDeps(space, req);
      return { agents: await installPluginBundleDeps(kernel, space, req, fromCatalog.agents) };
    },
    ...opts.automations,
  });
  kernel = createKernel({
    store: dbPluginStore,
    log: log.child({ area: "kernel" }),
    secrets: (space, pluginId) => credentials.pluginSecrets(space, pluginId),
    host: [
      automations.host,
      pagesHost(pages),
      // `search_web` and `ask_web`: every agent has them (a sandboxed run cannot reach the web).
      webToolsHost({ keys: webKeys(config, credentials, log), ...(opts.webFetch ? { fetch: opts.webFetch } : {}) }),
    ],
    env: kernelEnv(env, config, buildPath),
  });

  const routerCfg = routerConfigFromEnv({
    POLVO_OPENROUTER_API_KEY: config.openrouterApiKey ?? undefined,
    POLVO_ROUTER_MODEL: config.routerModel ?? undefined,
    POLVO_ROUTER_FALLBACK: config.routerFallback ?? undefined,
  });
  const redact = (t: string) => redactor.redact(t);
  const engineConfig = engineConfigFromEnv(
    { ...env, POLVO_ISOLATION: config.isolation },
    {
      dataDir,
      isolation: config.isolation,
      maxRuns: config.maxRuns,
      mcpPort: ports.mcp,
      egressAllow: config.egressAllow,
      toolTimeoutMs: TOOL_TIMEOUT_MS,
      ...opts.engine,
    },
  );
  const engineOptions = {
    config: engineConfig,
    log: log.child({ area: "engine" }),
    registry: (spaceId: string) => kernel.registry(spaceId),
    events: kernel.events,
    services: kernel.services,
    redactor,
    credentials,
    budget,
    workspaces,
    egress,
    router: routerHook(createRouter({ ...routerCfg, redact })),
  };
  const engine = createEngine(engineOptions);
  const delegation = createDelegation(engine, engineOptions);
  engine.extend(delegation);
  engine.provide();
  // `engine.provide()` may or may not register these (a parallel step adds Budget): never twice.
  if (!kernel.services.maybe(Budget)) kernel.services.provide(Budget, budget);
  if (!kernel.services.maybe(Redact)) kernel.services.provide(Redact, redactor);
  // A no-op until the failure ledger lands (design §5.1); callers can report from day one.
  if (!kernel.services.maybe(PluginFailures))
    kernel.services.provide(PluginFailures, noopPluginFailures());

  await kernel.load([
    ...(opts.harnessPlugins ?? [claudePlugin, cursorPlugin]),
    opts.slackPlugin ?? slackPlugin,
    opts.researchPlugin ?? createResearchPlugin(),
    bundles,
    ...(opts.extraPlugins ?? []),
  ]);
  const { mcpUrl } = await engine.start();

  const auth = createAuth(pool, config);
  const opened = new Set<string>();
  const deps: ApiDeps = {
    config,
    log,
    pool,
    kernel,
    engine,
    credentials,
    automations,
    pages: { service: pages },
    catalog,
    assist: createAssist({ ...routerCfg, redact }),
    redactor,
    spaces: {
      async open(space) {
        if (opened.has(space.id)) return;
        await ensureHarnessUser(config, space);
        await kernel.openSpace(space);
        // `engine.openSpace` runs each extension's recovery (delegation) before its own.
        await engine.openSpace(space);
        await automations.openSpace(space);
        opened.add(space.id);
      },
      async close(spaceId) {
        if (!opened.has(spaceId)) return;
        opened.delete(spaceId);
        await automations.closeSpace(spaceId);
        await engine.closeSpace(spaceId);
        await kernel.closeSpace(spaceId);
      },
    },
    harnessProbe: opts.harnessProbe ?? createHarnessProbe(env, config, buildPath),
    version: opts.version ?? API_VERSION,
    hostLabel: opts.hostLabel ?? (config.isolation === "none" ? "This computer (development mode)" : "This computer"),
  };
  market = createMarket(deps);

  // Every active space, recovered, then the scheduler.
  const active = (await withLandlordDb((db) => listSpaces(db))).map(spaceRefOf);
  for (const space of active) await deps.spaces.open(space);
  await pages.reconcile(active);
  automations.start();

  const app = await createApp(deps, { auth, ...(opts.sseHeartbeatMs ? { sseHeartbeatMs: opts.sseHeartbeatMs } : {}) });

  // The pages listener accepts the owner's session cookie: same host, another port. Its live-link
  // key is derived from the auth secret, so links survive a restart without a second secret.
  const pagesServer: PagesServer = createPagesServer({
    service: pages,
    secret: createHmac("sha256", config.authSecret).update("polvo-pages-live-links").digest(),
    appUrl: config.publicUrl,
    allowedHosts: config.allowedHosts ?? [],
    async verifySession(req) {
      try {
        const s = await auth.api.getSession({ headers: toHeaders(req.headers) });
        return Boolean(s?.user);
      } catch {
        return false;
      }
    },
  });

  let stopped: Promise<void> | null = null;
  let listening = false;
  const composed: Composed = {
    app,
    deps,
    kernel,
    engine,
    automations,
    pages,
    auth,
    buildPath,
    async start() {
      const api = await app.listen({ host: config.host, port: config.port });
      const pagesPort = await pagesServer.listen(ports.pages, config.host);
      listening = true;
      const host = config.host.includes(":") ? `[${config.host}]` : config.host;
      return { api, pages: `http://${host}:${pagesPort}`, mcp: mcpUrl };
    },
    stop() {
      stopped ??= (async () => {
        // Stop taking requests; long-lived streams are cut once the runs behind them have ended.
        const closing = listening ? app.close() : Promise.resolve();
        const pagesClosing = listening ? pagesServer.close() : Promise.resolve();
        await automations.stop();
        await engine.shutdown();
        app.server.closeAllConnections();
        await closing;
        await pagesClosing;
        if (!listening) await app.close();
        await kernel.dispose();
        if (egress) await egress.close();
        await closePool();
      })();
      return stopped;
    },
  };
  return composed;
}
