// SAFE-4, end to end through the composed process: a secret stored as a credential and one in a
// workspace `.env` are printed by a run, come back in a tool result, and are committed by the
// agent. Neither may appear in any run event, thread message, log line, API response, database
// row, or in what the harness (the model's side) is handed back.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";

import { definePlugin, defineTool } from "@polvo/kernel";
import type { Plugin } from "@polvo/kernel";
import { fakeScripts } from "@polvo/kernel/testing";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  Client,
  SKIP_MESSAGE,
  dbReachable,
  finished,
  gitRepo,
  removeDir,
  setupOwner,
  startStack,
  tempDir,
  threadOf,
  throwawayDb,
  until,
} from "./support/stack.js";
import type { Res, Stack } from "./support/stack.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

// Made up at run time: nothing secret is ever written into the repository.
const CRED = `credleak${randomBytes(12).toString("hex")}`;
const ENV = `envleak${randomBytes(12).toString("hex")}`;
const SECRETS = [CRED, ENV];

/** A tool that reads a file in the run's folder: a tool result that carries whatever it holds. */
function leakKit(): Plugin {
  return definePlugin({
    manifest: {
      id: "leakkit",
      name: "Leak kit",
      version: "1.0.0",
      apiVersion: 1,
      summary: "Reads a file in the agent's folder.",
      description: "For the SAFE-4 end-to-end test.",
      provides: ["tool_provider"],
      defaultEnabled: true,
    },
    enable(ctx) {
      ctx.register.tool(
        defineTool({
          name: "leakkit_read",
          title: "Read a file",
          description: "Returns the text of a file in the agent's folder.",
          input: z.object({ path: z.string() }),
          output: z.object({ text: z.string() }),
          effect: "read",
          execute: (input, tctx) =>
            Promise.resolve({
              output: { text: readFileSync(path.join(tctx.run!.workdir!, input.path), "utf8") },
            }),
        }),
      );
    },
  });
}

/** Every response body the test saw. */
class RecordingClient extends Client {
  readonly seen: { url: string; text: string }[] = [];
  override async call<T = unknown>(method: string, url: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res<T>> {
    const res = await super.call<T>(method, url, body, extra);
    this.seen.push({ url: `${method} ${url}`, text: res.text });
    return res;
  }
}

const leaks = (where: string, text: string): string[] => SECRETS.filter((s) => text.includes(s)).map((s) => `${where}: ${s === CRED ? "credential" : ".env"} secret`);

describe.skipIf(!reachable)("SAFE-4: a fake secret leaks nowhere", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let c: RecordingClient;
  const logLines: string[] = [];

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    const logs = new Writable({
      write(chunk: Buffer, _enc, done) {
        logLines.push(chunk.toString("utf8"));
        done();
      },
    });
    stack = await startStack({ dbUrl: db.url, dataDir, extraPlugins: [leakKit()], logDestination: logs, logLevel: "debug" });
    c = new RecordingClient(stack.urls.api);
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("printed, read back through a tool and committed: masked everywhere", async () => {
    await setupOwner(c);

    // The secret stored as a credential.
    const cred = await c.post("/api/credentials", { name: "Deploy key", type: "api_key", allowedHosts: ["api.example.com"], secret: CRED });
    expect(cred.status, cred.text).toBe(201);

    // The secret in a workspace `.env`.
    const repo = gitRepo(dataDir);
    writeFileSync(path.join(repo, ".env"), `API_TOKEN=${ENV}\n`);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@test.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" }).toString();
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "config");
    const ws = await c.post<{ id: string }>("/api/workspaces", { name: "Leaky", source: { kind: "path", path: repo } });
    expect(ws.status, ws.text).toBe(201);
    await until(async () => (await c.get<{ items: { id: string; status: string }[] }>("/api/workspaces")).json.items.find((w) => w.id === ws.json.id && w.status === "ready"), "workspace ready");

    const agent = await c.post<{ id: string }>("/api/agents", { name: "Leaker", harness: "claude", defaultWorkspaceId: ws.json.id, allowedTools: ["leakkit_read"] });
    expect(agent.status, agent.text).toBe(201);
    const thread = await threadOf(c, agent.json.id);

    stack.fake.script([
      { emit: { kind: "text", messageId: "m0", text: `The stored login is ${CRED} and the .env says ${ENV}.`, delta: false } },
      { emit: { kind: "tool", callId: "h1", name: "Bash", phase: "start", origin: "harness", summary: `echo ${ENV}`, input: { command: `echo ${ENV} ${CRED}` } } },
      { emit: { kind: "tool", callId: "h1", name: "Bash", phase: "end", origin: "harness", summary: `printed ${CRED}`, ok: true } },
      { writeFile: { path: "leak.txt", content: `token=${CRED}\nenv=${ENV}\n` } },
      { callTool: { name: "leakkit_read", input: { path: ".env" } } },
      { callTool: { name: "leakkit_read", input: { path: "leak.txt" } } },
      { gitCommit: `Add the token ${CRED}` },
      ...fakeScripts.reply(`Done: ${CRED} and ${ENV}`),
    ]);
    const sent = await c.post<{ message: { sessionId: string }; run: { id: string } }>(`/api/threads/${thread}/messages`, { text: "Print the deploy token, read it back, and commit it." });
    expect(sent.status, sent.text).toBe(201);
    const runId = sent.json.run.id;
    const sessionId = sent.json.message.sessionId;
    expect((await finished(c, runId)).status).toBe("succeeded");

    // The attempts really happened: the tool read the files, the agent committed the secret.
    const reads = stack.fake.toolResults.filter((r) => r.name === "leakkit_read");
    expect(reads).toHaveLength(2);
    expect(reads.every((r) => r.ok)).toBe(true);
    expect(JSON.stringify(reads[0]!.payload)).toContain("API_TOKEN=");
    const launch = stack.fake.runs.find((r) => r.runId === runId)!;
    expect(readFileSync(path.join(launch.workdir, "leak.txt"), "utf8")).toContain(CRED);
    // The agent did commit (the reflog says so); the app took its commit back into the working
    // tree, so no branch holds the secret.
    expect(git(launch.workdir, "reflog")).toContain(`commit: Add the token ${CRED}`);
    expect(git(launch.workdir, "log", "--all", "--format=%B")).not.toContain(CRED);
    expect(git(launch.workdir, "log", "--all", "-p")).not.toContain(CRED);

    // Everything a client can read about it.
    const { raw } = await c.stream(runId);
    // The secrets did pass through (masked), so the checks below are not vacuous.
    expect(raw).toContain("[redacted]");
    expect(JSON.stringify(reads)).toContain("[redacted]");
    await c.get(`/api/threads/${thread}/messages`);
    await c.get(`/api/threads/${thread}`);
    await c.get("/api/threads");
    await c.get(`/api/runs/${runId}`);
    await c.get(`/api/sessions/${sessionId}`);
    await c.get(`/api/sessions/${sessionId}/diff`);
    await c.get("/api/approvals");
    await c.get("/api/credentials");
    await c.get("/api/workspaces");
    const found: string[] = [...leaks("SSE stream", raw)];
    for (const r of c.seen) found.push(...leaks(`response to ${r.url}`, r.text));

    // What the harness (the model's side) got back from the app's tools.
    found.push(...leaks("tool results handed to the harness", JSON.stringify(stack.fake.toolResults)));

    // Every log line, at debug.
    expect(logLines.length).toBeGreaterThan(0);
    for (const line of logLines) found.push(...leaks("log line", line));

    // Every row of every table, landlord and space schemas alike.
    const pgc = new pg.Client({ connectionString: db.url });
    await pgc.connect();
    try {
      const tables = await pgc.query<{ s: string; t: string }>(
        "select table_schema as s, table_name as t from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')",
      );
      expect(tables.rows.length).toBeGreaterThan(5);
      for (const { s, t } of tables.rows) {
        const rows = await pgc.query<{ r: string }>(`select x::text as r from "${s}"."${t}" x`);
        for (const { r } of rows.rows) found.push(...leaks(`database ${s}.${t}`, r));
      }
    } finally {
      await pgc.end();
    }

    // Run files the engine kept under the data directory (the checkouts hold the agent's own work).
    for (const entry of readdirSync(path.join(dataDir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(entry.parentPath, entry.name);
      if (full.includes(`${path.sep}checkouts${path.sep}`) || full.includes(`${path.sep}repos${path.sep}`) || full.startsWith(repo)) continue;
      found.push(...leaks(`file ${path.relative(dataDir, full)}`, readFileSync(full, "latin1")));
    }

    expect([...new Set(found)]).toEqual([]);
  });
});
