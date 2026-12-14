// One call builds the whole API over real packages and a real database, with only the harness
// faked: a throwaway database per test file (from TEST_DATABASE_URL, never DATABASE_URL; or SQLite
// with POLVO_TEST_DB=sqlite), the
// real kernel, engine, automations, pages and bundles, and `app.inject` (no port is opened).
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createAutomations } from "@polvo/automations";
import type { Automations } from "@polvo/automations";
import { bundles, catalog } from "@polvo/bundles";
import {
  closeDatabase,
  getSpace,
  listPluginStates,
  migrateAll,
  openDatabase,
  savePluginData,
  savePluginState,
} from "@polvo/db";
import { pingServer } from "@polvo/db/testing";
import {
  DEFAULT_ENGINE_CONFIG,
  createBudgetService,
  createCredentialStore,
  createEngine,
  createSecretRedactor,
  isSensitivePath,
  isolationProof,
} from "@polvo/engine";
import type { CredentialStore, Engine } from "@polvo/engine";
import { Budget, DEFAULT_RUN_LIMITS, createKernel, defineTool, definePlugin } from "@polvo/kernel";
import type { Kernel, Plugin, PluginStateStore, SpaceRef } from "@polvo/kernel";
import { createLocalLauncher } from "@polvo/kernel/harness";
import { createFakeHarness, createMemoryLogger } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { pagesHost } from "@polvo/pages";
import { createTestPages } from "@polvo/pages/testing";
import type { TestPages } from "@polvo/pages/testing";
import { createAssist } from "@polvo/router";
import { webToolsHost, type FetchLike } from "@polvo/web-tools";
import { createWorkspaces } from "@polvo/workspaces";
import type { LightMyRequestResponse } from "fastify";
import { z } from "zod";

import { createApp } from "../../src/app.js";
import { createAuth } from "../../src/auth.js";
import type { PasswordHasher } from "../../src/auth.js";
import type { App } from "../../src/app.js";
import { createChangeProposals } from "../../src/change-proposals/index.js";
import type { ChangeProposalService } from "../../src/change-proposals/index.js";
import { registered } from "../../src/change-proposals/types.js";
import { agentHireHandler } from "../../src/change-proposals/handlers/agent-hire.js";
import { agentPromptHandler } from "../../src/change-proposals/handlers/agent-prompt.js";
import { automationHandler } from "../../src/change-proposals/handlers/automation.js";
import { skillHandler } from "../../src/change-proposals/handlers/skill.js";
import { loadConfig } from "../../src/config.js";
import type { ApiDeps } from "../../src/deps.js";
import { createApiLogger } from "../../src/logger.js";
import { createMarket } from "../../src/market/service.js";
import { webKeys } from "../../src/web-keys.js";
import { testDbReachable } from "../../../../vitest.shared.js";
import { throwawayDb } from "./test-db.js";

/** What `search_web` and `ask_web` sent out (a fake fetch: never the real APIs). */
export const webCalls: { url: string; authorization: string | null; body: unknown }[] = [];

const webFetch: FetchLike = (url, init) => {
  webCalls.push({
    url: String(url),
    authorization: new Headers(init?.headers).get("authorization"),
    body: JSON.parse(typeof init?.body === "string" ? init.body : "null") as unknown,
  });
  const reply = String(url).includes("tavily")
    ? { results: [{ title: "A result", url: "https://example.com/a", content: "Snippet.", published_date: "2026-11-01" }], usage: { credits: 1 } }
    : { choices: [{ message: { content: "An answer." } }], citations: ["https://example.com/a"], usage: { cost: 0.01 } };
  return Promise.resolve(new Response(JSON.stringify(reply), { status: 200 }));
};

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_api). API tests skipped.";

/**
 * True on SQLite (`POLVO_TEST_DB=sqlite`), or when TEST_DATABASE_URL is set and reachable.
 * Refuses the `polvo` database. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`.
 */
export function dbReachable(): Promise<boolean> {
  return testDbReachable(SKIP_MESSAGE, pingServer);
}

/**
 * A salted SHA-256 instead of BetterAuth's scrypt (~65 ms a hash; setup-race alone hashes ~120
 * times). A wrong password is still refused. The real scrypt runs in the contract and e2e suites,
 * which build the app with `compose()` / `dist/main.js`.
 */
const FAST_PASSWORDS: PasswordHasher = {
  hash(password) {
    const salt = randomBytes(8).toString("hex");
    return Promise.resolve(`${salt}:${createHash("sha256").update(salt + password).digest("hex")}`);
  },
  verify({ hash, password }) {
    const [salt, digest] = hash.split(":");
    const want = Buffer.from(digest ?? "", "hex");
    const got = createHash("sha256").update((salt ?? "") + password).digest();
    return Promise.resolve(want.length === got.length && timingSafeEqual(want, got));
  },
};

export const PUBLIC_URL = "http://127.0.0.1:4420";
export const ORIGIN = new URL(PUBLIC_URL).origin;

/** Logins posted by the outward test tool, so a test can tell an approved call ran. */
export const posted: string[] = [];

const testPost = defineTool({
  name: "test_post",
  title: "Post",
  description: "Posts text somewhere outside.",
  input: z.object({ text: z.string() }),
  output: z.object({ posted: z.string() }),
  effect: "outward",
  confirm: (i) => Promise.resolve({ action: "Post", summary: `Post "${i.text}"`, details: [{ label: "Text", value: i.text }], binding: i }),
  execute(i) {
    posted.push(i.text);
    return Promise.resolve({ output: { posted: i.text } });
  },
});

/** A plugin with a settings form: for validation issues, secret slots, health and actions. */
const echoPlugin = definePlugin({
  manifest: {
    id: "echo",
    name: "Echo",
    version: "1.0.0",
    apiVersion: 1,
    summary: "Says things back.",
    description: "A plugin with settings, for the API tests.",
    provides: ["tool_provider"],
    settings: {
      fields: [
        { key: "channel", kind: "text", label: "Channel", required: true },
        { key: "limit", kind: "number", label: "Limit" },
        { key: "token", kind: "secret", label: "Token", credentialType: "api_key" },
        { key: "loud", kind: "toggle", label: "Loud" },
        // A channel plugin's sender allowlist (design 19): owner-only, whatever the plugin.
        { key: "trustedSenders", kind: "text", label: "Trusted senders" },
      ],
      actions: [
        { id: "ping", label: "Try it" },
        { id: "check", label: "Check" },
        { id: "uncheck", label: "Forget the check" },
      ],
    },
  },
  health: () => Promise.resolve({ status: "ok", message: "Echo is fine." }),
  // "Loud" only after "Check" (kept in the plugin's data), like Cursor's Continue chats.
  settingLocks: (ctx) => ({
    loud: ctx.data.get("checked") === true ? null : { reason: "Press Check first.", final: true },
  }),
  async action(ctx, id) {
    if (id === "check" || id === "uncheck") await ctx.data.set("checked", id === "check");
    return { ok: true, message: `did ${id}` };
  },
});

/** The kernel's plugin state in the space's `plugin_state` table (what `assemble` wires too). */
const dbPluginStore: PluginStateStore = {
  async list(space) {
    const rows = await listPluginStates(space);
    return rows.map((r) => ({ pluginId: r.pluginId, enabled: r.enabled, config: (r.config as Record<string, unknown>) ?? {}, data: (r.data as Record<string, unknown>) ?? {} }));
  },
  async save(space, s) {
    await savePluginState(space, s);
  },
  async saveData(space, pluginId, data) {
    await savePluginData(space, pluginId, data);
  },
};

export interface WorldOptions {
  env?: Record<string, string>;
  /** More plugins, loaded after the test kit, echo and the starter catalog. */
  plugins?: Plugin[];
}

export interface World {
  app: App;
  deps: ApiDeps;
  kernel: Kernel;
  engine: Engine;
  automations: Automations;
  credentials: CredentialStore;
  pages: TestPages;
  harness: FakeHarness;
  dataDir: string;
  /** `app.inject` with the app's origin (CSRF) and, when given, a cookie and a space. */
  call(
    method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT",
    url: string,
    o?: { body?: unknown; cookie?: string; space?: string; headers?: Record<string, string> },
  ): Promise<LightMyRequestResponse>;
  /** Runs setup and answers the owner's cookie and first space. */
  setup(o?: { firstAgent?: string; email?: string }): Promise<{ cookie: string; spaceId: string; agentId: string | null; userId: string }>;
  spaceRef(spaceId: string): Promise<SpaceRef>;
  /** A git repository with one commit, under the data dir. */
  gitRepo(name?: string): string;
  close(): Promise<void>;
}

/** `name=value` pairs of every Set-Cookie, joined for a Cookie header. */
export function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((c) => c.split(";")[0]!).filter((c) => !c.endsWith("=")).join("; ");
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@test.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: "pipe",
  });

export async function startWorld(o: WorldOptions = {}): Promise<World> {
  const db = await throwawayDb("polvo_api_t_", SKIP_MESSAGE);
  if (!db.migrated) await migrateAll(db.url);
  await closeDatabase();
  const database = openDatabase(db.config, { max: 8 });
  const dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-api-")));

  const config = loadConfig({
    POLVO_DATA_DIR: dataDir,
    POLVO_PUBLIC_URL: PUBLIC_URL,
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
    POLVO_ISOLATION: "none",
    POLVO_UNSAFE_NO_ISOLATION: "1",
    POLVO_HOST: "127.0.0.1",
    ...o.env,
    // The world's own database, whatever `o.env` names (a test's env may carry a dummy DATABASE_URL).
    DATABASE_URL: undefined,
    POLVO_DB: db.url,
  });
  const redactor = createSecretRedactor({});
  const log = createApiLogger({ level: process.env.TEST_LOG_LEVEL ?? "silent", redactor });
  const credentials = createCredentialStore({ masterKey: randomBytes(32).toString("hex"), redactor });
  const pages = await createTestPages({ baseUrl: "http://127.0.0.1:4430" });
  const harness = createFakeHarness();
  const klog = createMemoryLogger();

  // The kernel is built with `automations.host` in it; automations reads the kernel lazily.
  // eslint-disable-next-line prefer-const -- read lazily by closures made before it is assigned
  let kernel!: Kernel;
  // eslint-disable-next-line prefer-const -- same
  let market!: ReturnType<typeof createMarket>;
  const automations = createAutomations({
    kernel: () => kernel,
    log: klog,
    bundleDeps: (space, req) => market.bundleDeps(space, req),
  });
  kernel = createKernel({
    store: dbPluginStore,
    log: klog,
    secrets: (s, pluginId) => credentials.pluginSecrets(s, pluginId),
    host: [automations.host, pagesHost(pages.service), webToolsHost({ keys: webKeys(config, credentials), fetch: webFetch })],
  });
  await kernel.load([
    definePlugin({
      manifest: {
        id: "testkit",
        name: "Test kit",
        version: "1.0.0",
        apiVersion: 1,
        summary: "The fake harness and an outward tool.",
        description: "Registers what the API tests need.",
        provides: ["harness", "tool_provider"],
        defaultEnabled: true,
      },
      enable(ctx) {
        ctx.register.harness(harness);
        ctx.register.tool(testPost);
      },
    }),
    echoPlugin,
    bundles,
    ...(o.plugins ?? []),
  ]);

  const budget = createBudgetService();
  const engineConfig = {
    ...DEFAULT_ENGINE_CONFIG,
    dataDir,
    isolation: "none" as const,
    mcpPort: 0,
    coalesceMs: 5,
    checkpointEveryMs: 100,
    shutdownWaitMs: 3000,
    approvalSweepMs: 60_000,
    limits: { ...DEFAULT_RUN_LIMITS, killGraceMs: 300 },
  };
  // As compose proves its launcher, with no self-test: never proven, POLVO_ISOLATION=none's reason.
  const launcher = createLocalLauncher();
  launcher.prove(() => isolationProof(engineConfig, null));
  const engine = createEngine({
    config: engineConfig,
    launcher,
    log: klog,
    registry: (id) => kernel.registry(id),
    events: kernel.events,
    services: kernel.services,
    redactor,
    credentials,
    budget,
    workspaces: createWorkspaces({ dataDir, allowLocalRemotes: true, isSensitivePath }),
  });
  engine.provide();
  // The engine takes the budget but does not provide it; automations look it up as a service.
  if (!kernel.services.maybe(Budget)) kernel.services.provide(Budget, budget);
  await engine.start();

  const opened: string[] = [];
  const changeProposals: ChangeProposalService = createChangeProposals({ engine, kernel, log, redactor }, [
    registered(agentPromptHandler({ redactor, propose: (...args) => changeProposals.propose(...args) })),
    registered(
      automationHandler({ automations, redactor, propose: (...args) => changeProposals.propose(...args) }),
    ),
    registered(
      skillHandler({ redactor, propose: (...args) => changeProposals.propose(...args) }),
    ),
    registered(
      agentHireHandler({ engine, kernel, log, redactor, propose: (...args) => changeProposals.propose(...args) }),
    ),
  ]);
  engine.extend(changeProposals.extension);
  const deps: ApiDeps = {
    changeProposals,
    config,
    log,
    kernel,
    engine,
    credentials,
    automations,
    pages: { service: pages.service },
    catalog,
    assist: createAssist({ apiKey: null }),
    redactor,
    spaces: {
      async open(space) {
        await kernel.openSpace(space);
        await engine.openSpace(space);
        await automations.openSpace(space);
        pages.spaces.add(space);
        opened.push(space.id);
      },
      async close(spaceId) {
        await automations.closeSpace(spaceId);
        await engine.closeSpace(spaceId);
        await kernel.closeSpace(spaceId);
      },
    },
    harnessProbe: () =>
      Promise.resolve([{ id: "fake", name: "Fake", installed: true, version: "1.0.0", ready: true, hint: null }]),
    version: "0.0.0-test",
    hostLabel: "The test runner",
  };
  market = createMarket(deps);
  const app = await createApp(deps, { sseHeartbeatMs: 50, auth: createAuth(config, { password: FAST_PASSWORDS }) });
  await app.ready();

  const world: World = {
    app,
    deps,
    kernel,
    engine,
    automations,
    credentials,
    pages,
    harness,
    dataDir,
    call(method, url, c = {}) {
      return app.inject({
        method,
        url,
        headers: {
          origin: ORIGIN,
          ...(c.cookie ? { cookie: c.cookie } : {}),
          ...(c.space ? { "x-space-id": c.space } : {}),
          ...(c.body !== undefined ? { "content-type": "application/json" } : {}),
          ...c.headers,
        },
        ...(c.body !== undefined ? { payload: JSON.stringify(c.body) } : {}),
      });
    },
    async setup(s = {}) {
      const res = await world.call("POST", "/api/setup", {
        body: {
          name: "Owner",
          email: s.email ?? "owner@test.invalid",
          password: "correct horse battery",
          spaceName: "Home",
          ...(s.firstAgent ? { firstAgent: s.firstAgent } : {}),
        },
      });
      if (res.statusCode !== 201) throw new Error(`setup failed: ${res.statusCode} ${res.body}`);
      const body = res.json<{ user: { id: string }; spaceId: string; agentId: string | null }>();
      return { cookie: cookieOf(res), spaceId: body.spaceId, agentId: body.agentId, userId: body.user.id };
    },
    async spaceRef(spaceId) {
      const r = (await getSpace(spaceId))!;
      return { id: spaceId, schemaName: r.schemaName, slug: r.slug, timezone: r.timezone };
    },
    gitRepo(name = `repo-${randomBytes(3).toString("hex")}`) {
      const repo = path.join(dataDir, "sources", name);
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(path.join(repo, "README.md"), "# test\n");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "init");
      return repo;
    },
    // Every part is bounded (R-14): under load one part could wait for ever and fail the file's
    // `afterAll` with every test green. A part that runs late is named on stderr and left behind;
    // the forced drop of the throwaway database ends whatever it still holds.
    async close() {
      await bounded("app.close", () => app.close());
      await bounded("engine.shutdown", () => engine.shutdown());
      await bounded("automations.stop", () => automations.stop());
      await bounded("kernel.dispose", () => kernel.dispose());
      await bounded("pages.cleanup", () => pages.cleanup());
      await bounded("database.close", () => database.close(), 5_000);
      await bounded("db.drop", () => db.drop(), 15_000);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return world;
}

/**
 * Runs one part of a teardown for at most `ms`. Late or failed: says which on stderr, and moves on
 * (the part keeps running in the background; nothing awaits it again).
 */
async function bounded(name: string, fn: () => Promise<unknown>, ms = 6_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ms);
  });
  try {
    const r = await Promise.race([fn().then(() => "done" as const), late]);
    if (r === "late") console.warn(`world.close: ${name} still running after ${ms} ms; moving on`);
  } catch (err) {
    console.warn(`world.close: ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Polls until `fn` answers something truthy. */
export async function until<T>(fn: () => T | Promise<T>, what = "condition", ms = 10_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** The SSE frames of a body: `{ id, event, data }` each. */
export function frames(body: string): { id: number; event: string; data: unknown }[] {
  return body
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n").filter((l) => !l.startsWith(":") && l.length);
      if (!lines.length) return null;
      const get = (k: string) => lines.find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
      const id = get("id");
      const data = get("data");
      return id === undefined ? null : { id: Number(id), event: get("event") ?? "message", data: data ? (JSON.parse(data) as unknown) : null };
    })
    .filter((f): f is { id: number; event: string; data: unknown } => f !== null);
}
