// The composed process (`compose()` from src/compose.ts) on random ports, over a throwaway
// Postgres database and a temp data directory, driven over real HTTP. Only the harness (the
// kernel's fake, registered under the id `claude`) and Slack (the plugin's fake) are swapped, and
// only through `ComposeOptions`.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { definePlugin } from "@polvo/kernel";
import type { Plugin } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import pg from "pg";

import { compose } from "../../../src/compose.js";
import type { ComposeOptions, Composed, Listening } from "../../../src/compose.js";
import { loadConfig } from "../../../src/config.js";
import { reachableOrFail, skipOrFail } from "../../../../../vitest.shared.js";
import { createTestDatabase } from "../../support/test-db.js";

export const TEST_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;
export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_assemble). E2E tests skipped.";

/** The web app's origin as the tests claim it (CSRF): nothing listens there. */
export const ORIGIN = "http://localhost:4410";

/**
 * True when TEST_DATABASE_URL is set and reachable. Refuses the `polvo` database. With
 * `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`.
 */
export async function dbReachable(): Promise<boolean> {
  if (!TEST_URL) return skipOrFail(SKIP_MESSAGE);
  const url = TEST_URL;
  if (new URL(url).pathname.slice(1) === "polvo")
    throw new Error('TEST_DATABASE_URL points at "polvo", which tests must never use');
  return reachableOrFail(async () => {
    const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 });
    try {
      await c.connect();
    } finally {
      await c.end().catch(() => undefined);
    }
  }, SKIP_MESSAGE);
}

/** A database of its own (a copy of the run's migrated template, or empty; compose migrates it either way); dropped by `drop`. */
export async function throwawayDb(): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `polvo_e2e_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: TEST_URL });
  await admin.connect();
  await createTestDatabase(admin, name);
  await admin.end();
  const url = new URL(TEST_URL!);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const c = new pg.Client({ connectionString: TEST_URL });
      await c.connect();
      await c.query(`drop database if exists ${name} with (force)`);
      await c.end();
    },
  };
}

export const tempDir = (prefix = "polvo-e2e-"): string => realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));

/** A port free right now. Another process can take it before it is used: see `retryOnPortClash`. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

/** An `EADDRINUSE` error, or an error whose message (a child process's output) reports one. */
function isPortClash(err: unknown): boolean {
  if ((err as NodeJS.ErrnoException | null)?.code === "EADDRINUSE") return true;
  return err instanceof Error && err.message.includes("EADDRINUSE");
}

/**
 * Runs `start` (which picks its ports with `freePort()` and cleans up after itself when it throws)
 * again when a port it picked was taken in between, up to `tries` times. The pages port has to be
 * known before compose (its URL is in the config), so it cannot simply listen on port 0.
 */
export async function retryOnPortClash<T>(start: () => Promise<T>, tries = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await start();
    } catch (err) {
      if (attempt >= tries || !isPortClash(err)) throw err;
    }
  }
}

/** The env the composed process gets: no isolation (the unsafe option, acknowledged), loopback, random ports. */
export function stackEnv(o: { dbUrl: string; dataDir: string; pagesPort: number; secret?: string }): Record<string, string> {
  return {
    DATABASE_URL: o.dbUrl,
    POLVO_DATA_DIR: o.dataDir,
    POLVO_PUBLIC_URL: ORIGIN,
    POLVO_PAGES_URL: `http://127.0.0.1:${o.pagesPort}`,
    POLVO_HOST: "127.0.0.1",
    POLVO_PORT: "0",
    POLVO_MCP_PORT: "0",
    POLVO_PAGES_PORT: String(o.pagesPort),
    BETTER_AUTH_SECRET: o.secret ?? randomBytes(24).toString("hex"),
    CREDENTIALS_MASTER_KEY: randomBytes(32).toString("hex"),
    POLVO_ISOLATION: "none",
    POLVO_UNSAFE_NO_ISOLATION: "1",
    POLVO_LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? "silent",
    HOME: process.env.HOME ?? "",
    USER: process.env.USER ?? "",
    PATH: process.env.PATH ?? "",
  };
}

/** The fake harness as the `claude` plugin, so the composition's own defaults apply to it. */
export function fakeHarnessPlugin(fake: FakeHarness): Plugin {
  return definePlugin({
    manifest: {
      id: "claude",
      name: "Claude Code (fake)",
      version: "1.0.0",
      apiVersion: 1,
      summary: "The kernel's fake harness, registered as claude.",
      description: "For the end-to-end tests.",
      provides: ["harness"],
      defaultEnabled: true,
    },
    enable(ctx) {
      ctx.register.harness(fake);
    },
  });
}

export const FAST_ENGINE: ComposeOptions["engine"] = {
  coalesceMs: 5,
  checkpointEveryMs: 100,
  shutdownWaitMs: 3000,
  approvalSweepMs: 60_000,
};

/**
 * A batch timer the test drives (orchestration's `timer`): nothing fires by the clock. `fire()`
 * runs every pending callback, as if each window had ended now; a cancelled timer (a stopped
 * stack disposes its own) is dropped.
 */
export interface ManualTimer {
  timer: (fn: () => void, ms: number) => { cancel(): void };
  pending(): number;
  fire(): number;
}

export function manualTimer(): ManualTimer {
  const waiting = new Set<() => void>();
  return {
    timer(fn) {
      const entry = () => fn();
      waiting.add(entry);
      return { cancel: () => void waiting.delete(entry) };
    },
    pending: () => waiting.size,
    fire() {
      const due = [...waiting];
      waiting.clear();
      for (const fn of due) fn();
      return due.length;
    },
  };
}

export interface Stack {
  composed: Composed;
  urls: Listening;
  fake: FakeHarness;
  dbUrl: string;
  dataDir: string;
  pagesPort: number;
  stop(): Promise<void>;
}

export async function startStack(o: {
  dbUrl: string;
  dataDir: string;
  pagesPort?: number;
  slackPlugin?: Plugin;
  clock?: { offsetMs: number };
  /** More plugins, loaded after the others (a test tool). */
  extraPlugins?: Plugin[];
  /** Where log lines go (default stdout), and at what level (default TEST_LOG_LEVEL or silent). */
  logDestination?: ComposeOptions["logDestination"];
  logLevel?: string;
  /** Orchestration's configuration (e.g. `timer: manualTimer().timer`). */
  orchestration?: ComposeOptions["orchestration"];
}): Promise<Stack> {
  // A port the caller chose is kept (and fails as it would); a picked one is picked again on a clash.
  return o.pagesPort !== undefined ? startStackOn(o, o.pagesPort) : retryOnPortClash(async () => startStackOn(o, await freePort()));
}

async function startStackOn(o: Parameters<typeof startStack>[0], pagesPort: number): Promise<Stack> {
  const env = {
    ...stackEnv({ dbUrl: o.dbUrl, dataDir: o.dataDir, pagesPort }),
    ...(o.logLevel ? { POLVO_LOG_LEVEL: o.logLevel } : {}),
  };
  const fake = createFakeHarness({
    id: "claude",
    name: "Claude Code",
    // As the real Claude plugin: extra folders come as `--add-dir`.
    capabilities: { extraDirs: true },
    // Runs nobody scripted answer with what they were asked.
    defaultScript: (req) => fakeScripts.reply(`echo: ${req.prompt.split("\n")[0]!.slice(0, 60)}`),
  });
  const composed = await compose(loadConfig(env), {
    env,
    harnessPlugins: [fakeHarnessPlugin(fake)],
    ...(o.slackPlugin ? { slackPlugin: o.slackPlugin } : {}),
    ...(o.extraPlugins ? { extraPlugins: o.extraPlugins } : {}),
    ...(o.logDestination ? { logDestination: o.logDestination } : {}),
    ...(o.orchestration ? { orchestration: o.orchestration } : {}),
    engine: FAST_ENGINE,
    ...(o.clock ? { automations: { now: () => new Date(Date.now() + o.clock!.offsetMs) } } : {}),
    harnessProbe: () =>
      Promise.resolve([{ id: "claude", name: "Claude Code", installed: true, version: "0.0.0-fake", ready: true, hint: null }]),
    sseHeartbeatMs: 200,
    version: "0.0.0-e2e",
  });
  const urls = await composed.start().catch(async (err: unknown) => {
    await composed.stop().catch(() => undefined);
    throw err;
  });
  return { composed, urls, fake, dbUrl: o.dbUrl, dataDir: o.dataDir, pagesPort, stop: () => composed.stop() };
}

// ── HTTP client with a cookie jar ───────────────────────────────────────────────────────────

export interface Res<T = unknown> {
  status: number;
  headers: Headers;
  text: string;
  json: T;
}

export class Client {
  cookie = "";
  space: string | null = null;
  constructor(readonly base: string) {}

  async call<T = unknown>(method: string, url: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res<T>> {
    const res = await fetch(new URL(url, this.base), {
      method,
      redirect: "manual",
      headers: {
        origin: ORIGIN,
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.space ? { "x-space-id": this.space } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extra,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const cookies = res.headers.getSetCookie();
    if (cookies.length) {
      const jar = new Map(this.cookie.split("; ").filter(Boolean).map((c) => c.split("=", 2) as [string, string]));
      for (const c of cookies) {
        const [pair] = c.split(";");
        const at = pair!.indexOf("=");
        const k = pair!.slice(0, at);
        const v = pair!.slice(at + 1);
        if (v) jar.set(k, v);
        else jar.delete(k);
      }
      this.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json: json as T };
  }

  get = <T = unknown>(url: string) => this.call<T>("GET", url);
  post = <T = unknown>(url: string, body?: unknown) => this.call<T>("POST", url, body ?? {});
  patch = <T = unknown>(url: string, body: unknown) => this.call<T>("PATCH", url, body);

  /** Reads a run's SSE stream until the server closes it (after the terminal event). */
  async stream(runId: string): Promise<{ raw: string; frames: Frame[] }> {
    const res = await fetch(new URL(`/api/runs/${runId}/events?space=${this.space}`, this.base), {
      headers: { cookie: this.cookie, accept: "text/event-stream" },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status !== 200) throw new Error(`SSE answered ${res.status}`);
    const raw = await res.text();
    return { raw, frames: frames(raw) };
  }
}

export interface Frame {
  id: number;
  event: string;
  data: Record<string, unknown>;
}

export function frames(body: string): Frame[] {
  return body
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n").filter((l) => l && !l.startsWith(":"));
      const get = (k: string) => lines.find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
      const id = get("id");
      const data = get("data");
      return id === undefined ? null : { id: Number(id), event: get("event") ?? "message", data: (data ? JSON.parse(data) : {}) as Record<string, unknown> };
    })
    .filter((f): f is Frame => f !== null);
}

export async function until<T>(fn: () => T | Promise<T>, what: string, ms = 15_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** First-run setup, then the cookie and space of the owner. */
export async function setupOwner(c: Client, firstAgent?: string): Promise<{ spaceId: string; agentId: string | null; userId: string }> {
  const res = await c.post<{ user: { id: string }; spaceId: string; agentId: string | null }>("/api/setup", {
    name: "Owner",
    email: "owner@test.invalid",
    password: "correct horse battery",
    spaceName: "Home",
    ...(firstAgent ? { firstAgent } : {}),
  });
  if (res.status !== 201) throw new Error(`setup failed: ${res.status} ${res.text}`);
  c.space = res.json.spaceId;
  return { spaceId: res.json.spaceId, agentId: res.json.agentId, userId: res.json.user.id };
}

export async function signIn(c: Client): Promise<void> {
  const res = await c.post("/api/auth/sign-in", { email: "owner@test.invalid", password: "correct horse battery" });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${res.text}`);
}

/** The agent's thread id (opened on first read of the thread list or created with the agent). */
export async function threadOf(c: Client, agentId: string): Promise<string> {
  return until(async () => {
    const list = await c.get<{ items: { id: string; kind: string; agentId: string | null }[] }>("/api/threads");
    return list.json.items.find((t) => t.kind === "agent" && t.agentId === agentId)?.id;
  }, `the thread of ${agentId}`);
}

export async function send(c: Client, threadId: string, text: string): Promise<{ runId: string; sessionId: string }> {
  const res = await c.post<{ message: { sessionId: string }; run: { id: string } | null }>(`/api/threads/${threadId}/messages`, { text });
  if (res.status !== 201 || !res.json.run) throw new Error(`send failed: ${res.status} ${res.text}`);
  return { runId: res.json.run.id, sessionId: res.json.message.sessionId };
}

export async function runOf(c: Client, runId: string): Promise<{ status: string; endReason: string | null; costUsd: number | null }> {
  return (await c.get<{ status: string; endReason: string | null; costUsd: number | null }>(`/api/runs/${runId}`)).json;
}

export const TERMINAL = new Set(["succeeded", "failed", "cancelled", "capped", "timed_out"]);

export async function finished(c: Client, runId: string, ms = 20_000) {
  return until(async () => {
    const r = await runOf(c, runId);
    return TERMINAL.has(r.status) ? r : null;
  }, `run ${runId} to end`, ms);
}

/** A git repository with one commit. */
export function gitRepo(dir: string): string {
  const repo = path.join(dir, `repo-${randomBytes(3).toString("hex")}`);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@test.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "README.md"), "# test\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return repo;
}

/** Removes a temp dir, including the read-only folders the pages store seals. */
export function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    execFileSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}
