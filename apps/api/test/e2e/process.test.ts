// The built entry (`dist/main.js`) as a real child process, with the real Claude plugin pointed at
// a stand-in binary (support/fake-claude.mjs). Covers what only a separate process can show: a
// reply through the real adapter with its cost recorded, a crash mid-run followed by recovery on
// the next boot, and a SIGTERM that leaves no harness process behind.
//
// Needs `pnpm build` first (it runs apps/api/dist/main.js).
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Client, SKIP_MESSAGE, dbReachable, finished, freePort, removeDir, retryOnPortClash, runOf, send, setupOwner, signIn, stackEnv, tempDir, threadOf, throwawayDb, until } from "./support/stack.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.resolve(here, "../../dist/main.js");
const FAKE_CLAUDE = path.join(here, "support/fake-claude.mjs");

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);
if (reachable && !existsSync(MAIN)) throw new Error(`${MAIN} is missing: run \`pnpm build\` first.`);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

interface Server {
  child: ChildProcess;
  exited: Promise<number | null>;
  output: () => string;
}

/** Starts dist/main.js and waits for its "polvo api" line. */
async function boot(env: Record<string, string>): Promise<Server> {
  const child = spawn(process.execPath, [MAIN], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c: Buffer) => (out += c.toString()));
  child.stderr.on("data", (c: Buffer) => (out += c.toString()));
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  await until(() => out.includes("polvo api ") || child.exitCode !== null, "the server to listen", 60_000);
  if (child.exitCode !== null) throw new Error(`the server exited with ${child.exitCode}:\n${out}`);
  return { child, exited, output: () => out };
}

const pidsIn = (dir: string): number[] | null => {
  try {
    const pids = readFileSync(path.join(dir, "pids"), "utf8").trim().split("\n").map(Number);
    return pids.length === 2 && pids.every((p) => p > 0) ? pids : null;
  } catch {
    return null;
  }
};

describe.skipIf(!reachable)("the built process", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let pidDir: string;
  let env: Record<string, string>;
  let server: Server | null = null;
  let c: Client;
  let agentId: string;
  const leftovers: number[] = [];

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    pidDir = tempDir("polvo-e2e-pids-");
    // Both ports are picked again when another process took one before the server listened.
    let apiPort = 0;
    server = await retryOnPortClash(async () => {
      apiPort = await freePort();
      env = {
        ...stackEnv({ dbUrl: db.url, dataDir, pagesPort: await freePort() }),
        POLVO_PORT: String(apiPort),
        POLVO_CLAUDE_BIN: FAKE_CLAUDE,
        POLVO_CURSOR_BIN: path.join(pidDir, "no-cursor-agent"),
        // No real CLI reachable by name, so a fallback to "claude" fails instead of spending.
        PATH: (process.env.PATH ?? "")
          .split(path.delimiter)
          .filter((d) => !existsSync(path.join(d, "claude")) && !existsSync(path.join(d, "cursor-agent")))
          .join(path.delimiter),
      };
      return boot(env);
    });
    c = new Client(`http://127.0.0.1:${apiPort}`);
  }, 120_000);
  afterAll(async () => {
    if (server && server.child.exitCode === null) {
      server.child.kill("SIGKILL");
      await server.exited;
    }
    for (const pid of leftovers) if (alive(pid)) process.kill(pid, "SIGKILL");
    await db?.drop();
    if (dataDir) removeDir(dataDir);
    if (pidDir) removeDir(pidDir);
  }, 120_000);

  it("replies through the real Claude adapter and records the cost", async () => {
    const setup = await c.get<{ harnesses: { id: string; ready: boolean }[] }>("/api/setup");
    expect(setup.json.harnesses.find((h) => h.id === "claude")?.ready).toBe(true);
    const s = await setupOwner(c, "core/pixel");
    agentId = s.agentId!;
    const thread = await threadOf(c, agentId);
    const { runId } = await send(c, thread, "Reply with the single word: ok");
    const run = await finished(c, runId);
    expect(run.status).toBe("succeeded");
    const { frames } = await c.stream(runId);
    expect(frames.filter((f) => f.event === "text.delta").map((f) => f.data.text).join("")).toBe("ok");
    expect(run.costUsd).toBeGreaterThan(0);
  }, 120_000);

  it("a crash mid-run: the next boot closes the run, stops the orphaned harness, and the next message works", async () => {
    const thread = await threadOf(c, agentId);
    const { runId } = await send(c, thread, `[hang:${pidDir}] keep going`);
    const pids = await until(() => pidsIn(pidDir), "the harness pids");
    leftovers.push(...pids);
    await until(async () => (await runOf(c, runId)).status === "running", "the run to be running");

    server!.child.kill("SIGKILL");
    await server!.exited;
    // The harness outlived the server: its own process group.
    expect(pids.every(alive)).toBe(true);

    server = await boot(env);
    await until(() => !pids.some(alive), "recovery to stop the orphaned harness", 20_000);
    await signIn(c);
    const closed = await runOf(c, runId);
    expect(closed).toMatchObject({ status: "failed", endReason: "restart" });

    const next = await send(c, thread, "Reply with the single word: ok");
    expect((await finished(c, next.runId)).status).toBe("succeeded");
  }, 120_000);

  it("SIGTERM mid-run exits 0 within 30 s and leaves no child process", async () => {
    removeDir(path.join(pidDir, "pids"));
    const thread = await threadOf(c, agentId);
    await send(c, thread, `[hang:${pidDir}] keep going`);
    const pids = await until(() => pidsIn(pidDir), "the harness pids");
    leftovers.push(...pids);

    const t0 = Date.now();
    server!.child.kill("SIGTERM");
    const code = await server!.exited;
    expect(code, server!.output()).toBe(0);
    expect(Date.now() - t0).toBeLessThan(30_000);
    await until(() => !pids.some(alive), "the harness to be gone", 5_000);
  }, 120_000);
});
