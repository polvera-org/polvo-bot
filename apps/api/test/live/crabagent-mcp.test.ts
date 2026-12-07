// crabagent, the real binary, on polvo's real tool path: the engine starts the run, hands the
// harness its MCP proxy and a per-run bearer token, crabagent connects to it from its own process
// and the model calls polvo's tools through it. What is real: the engine (threads, runs, the tool
// pipeline, the MCP proxy and its token, approvals, holds, Stop), the ACP base, the crabagent
// profile built from the plugin's settings, the binary, its Sandcrab sandbox and the model. What
// is not: the two tools are test tools (`defineTool`, one read, one that asks the owner), the
// harness is registered by the test kit and not by the plugin's own `enable`, the database is the
// test database, and there is no run user (isolation `none`).
//
// Skipped unless CRABAGENT_LIVE_BIN, CRABAGENT_LIVE_BASE_URL and CRABAGENT_LIVE_MODEL are set; the
// variables are those of `packages/plugins/crabagent/test/live/real.test.ts`. Lines starting
// `live:` on stdout are what it measured.
//
// It lives in the API's tests, not the engine's: only @polvo/api may list a plugin
// (scripts/package-edges.mjs). It uses the engine's own test kit, as test/isolation/purge.test.ts
// does.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { createAcpHarness } from "@polvo/acp";
import { defineTool, RunPermissions } from "@polvo/kernel";
import type { Harness, RunRequest } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { CRABAGENT_BIN, CRABAGENT_SETTLE_MS, crabagentProfile, profileOptions } from "@polvo/plugin-crabagent";

import { owner, startEngine, until } from "../../../../packages/engine/test/support/engine.js";
import type { TestEngine } from "../../../../packages/engine/test/support/engine.js";
import { openTestDb, postgresReachable } from "../../../../packages/engine/test/support/safety-db.js";
import type { TestDb } from "../../../../packages/engine/test/support/safety-db.js";

const env = process.env;
const BIN = env.CRABAGENT_LIVE_BIN ?? "";
const MODEL = env.CRABAGENT_LIVE_MODEL ?? "";
const live = BIN !== "" && MODEL !== "" && (env.CRABAGENT_LIVE_BASE_URL ?? "") !== "" && (await postgresReachable());
/** A real sandbox start and a few model requests per test. */
const TIMEOUT_MS = 240_000;

const note = (what: string, value: unknown) => console.info(`live: ${what} ${JSON.stringify(value)}`);

const read: string[] = [];
const posted: string[] = [];
const tools = [
  defineTool({
    name: "test_read",
    title: "Read",
    description: "Echoes the text it is given.",
    input: z.object({ text: z.string() }),
    output: z.object({ text: z.string() }),
    effect: "read",
    execute(i) {
      read.push(i.text);
      return Promise.resolve({ output: { text: `echo:${i.text}` } });
    },
  }),
  defineTool({
    name: "test_post",
    title: "Post",
    description: "Posts the text somewhere outside. The owner must approve each post.",
    input: z.object({ text: z.string() }),
    output: z.object({ posted: z.string() }),
    effect: "outward",
    confirm: (i) => Promise.resolve({ action: "Post", summary: `Post "${i.text}"`, binding: { text: i.text } }),
    execute(_i, ctx) {
      const binding = ctx.approved!.binding as { text: string };
      posted.push(binding.text);
      return Promise.resolve({ output: { posted: binding.text } });
    },
  }),
];

/** Every regular file under `dir`, for "this token is in no file" checks. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return filesUnder(p);
    return e.isFile() && statSync(p).size < 5_000_000 ? [p] : [];
  });
}

describe.skipIf(!live)("crabagent on polvo's tools, the real binary", () => {
  let db: TestDb;
  let t: TestEngine;
  /** Every request the engine handed the harness: the test reads the bearer tokens from them. */
  const requests: RunRequest[] = [];
  /** What the ACP base and the plugin's profile log. */
  const acpLog = createMemoryLogger();

  beforeAll(async () => {
    db = await openTestDb();
    const space = await db.space();
    const acp = createAcpHarness(
      crabagentProfile(
        profileOptions({
          provider: "openai-compatible",
          baseUrl: env.CRABAGENT_LIVE_BASE_URL,
          models: MODEL,
          backend: env.CRABAGENT_LIVE_BACKEND ?? "docker",
          template: env.CRABAGENT_LIVE_TEMPLATE ?? "ts-dev",
          templatesDir: env.CRABAGENT_LIVE_TEMPLATES_DIR,
          sandcrabHome: env.CRABAGENT_LIVE_SANDCRAB_HOME,
          crabdPath: env.CRABAGENT_LIVE_CRABD,
        }),
      ),
      {
        bins: { [CRABAGENT_BIN]: BIN },
        auth: (fn) => fn({ kind: "secret", value: env.CRABAGENT_LIVE_API_KEY ?? "placeholder-key-the-proxy-replaces" }),
        approvals: "ask",
        // The engine's own answerer, looked up when asked: it exists once the engine has started.
        permissions: {
          ask: (space, runId, request) => t.kernel.services.get(RunPermissions).ask(space, runId, request),
          allowed: (space, runId, request) => t.kernel.services.get(RunPermissions).allowed(space, runId, request),
        },
        space,
        log: acpLog,
        settleMs: CRABAGENT_SETTLE_MS,
      },
    );
    // The harness as it is, with the requests noted on the way in.
    const harness: Harness = new Proxy(acp, {
      get(target, key, receiver) {
        if (key === "start" || key === "resume")
          return (req: RunRequest) => {
            requests.push(req);
            return target[key](req);
          };
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    t = await startEngine({ space, harnesses: [harness], tools });
  }, TIMEOUT_MS);
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  async function begin(text: string) {
    const agent = await t.agent({ allowedTools: tools.map((x) => x.name), model: MODEL });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`not started: ${JSON.stringify(sent)}`);
    return { ...sent, threadId: ref.threadId };
  }
  const toolEvents = async (runId: string) =>
    (await t.events(runId)).filter((e) => /^(tool|approval)\./.test(e.type)).map((e) => e.type);
  const pendingApproval = (threadId: string) =>
    until(async () => (await t.engine.approvals.list(t.space, { status: "pending", threadId }))[0], "the approval", 120_000);

  it("the model calls a polvo tool through the MCP proxy; the bridge lets it through, the pipeline runs it", async () => {
    const sent = await begin('Call the tool test_read once with the text "crab-42". Then answer with exactly what it returned.');
    const outcome = await t.done(sent.runId, 200_000);
    const events = await t.events(sent.runId);
    note("read tool", { state: outcome.state, endReason: outcome.endReason, events: await toolEvents(sent.runId) });
    expect(outcome.state, JSON.stringify(events.slice(-6))).toBe("succeeded");
    expect(read).toEqual(["crab-42"]);
    expect(JSON.stringify(events)).toContain("echo:crab-42");
    // The session got the memory folders too (`sessionDirs`), or session/new would have refused them.
    expect(requests.at(-1)!.memoryDir).toBeTruthy();
  }, TIMEOUT_MS);

  it("a tool that asks the owner waits on polvo's approval, and runs once it is given", async () => {
    posted.length = 0;
    const sent = await begin('Call the tool test_post once with the text "hello from crab". Then answer with the single word: posted');
    const pending = await pendingApproval(sent.threadId);
    expect(pending).toMatchObject({ tool: "test_post", runId: sent.runId });
    expect(posted).toEqual([]);
    await t.engine.approvals.decide(t.space, pending.id, "approve", { userId: t.ownerId, via: "app" });
    const outcome = await t.done(sent.runId, 200_000);
    const kinds = await toolEvents(sent.runId);
    note("approved tool", { state: outcome.state, events: kinds });
    expect(outcome.state).toBe("succeeded");
    expect(posted).toEqual(["hello from crab"]);
    expect(kinds).toEqual(expect.arrayContaining(["approval.requested", "approval.resolved", "tool.finished"]));
  }, TIMEOUT_MS);

  it("Stop while polvo holds the tool call: the run ends cancelled and nothing is posted", async () => {
    posted.length = 0;
    const sent = await begin('Call the tool test_post once with the text "never sent". Then answer with the single word: posted');
    await pendingApproval(sent.threadId);
    await new Promise((r) => setTimeout(r, 1000));
    const t0 = Date.now();
    await t.engine.runs.stop(t.space, sent.runId, { userId: t.ownerId });
    const outcome = await t.done(sent.runId, 60_000);
    note("stop during a held call", { ms: Date.now() - t0, state: outcome.state, endReason: outcome.endReason });
    expect(outcome).toMatchObject({ state: "cancelled", endReason: "user" });
    expect(posted).toEqual([]);
    expect(await t.engine.approvals.list(t.space, { status: "pending", threadId: sent.threadId })).toEqual([]);
  }, TIMEOUT_MS);

  it("the bearer token is in nothing that was logged, stored as an event, or left on disk", async () => {
    const tokens = requests.flatMap((r) => (r.mcp ? [r.mcp.token] : []));
    expect(tokens.length).toBeGreaterThanOrEqual(3);
    const logged = t.log.text() + acpLog.text();
    const files = filesUnder(t.dataDir);
    note("token check", { tokens: tokens.length, logLines: t.log.entries.length + acpLog.entries.length, files: files.length });
    for (const token of tokens) {
      expect(logged.includes(token)).toBe(false);
      for (const r of requests) expect(JSON.stringify(await t.events(r.runId)).includes(token)).toBe(false);
      // The session journals (the space's state folder) are among these files.
      for (const f of files) expect(readFileSync(f, "utf8").includes(token), f).toBe(false);
    }
    expect(files.some((f) => f.includes(`${path.sep}crabagent${path.sep}sessions${path.sep}`))).toBe(true);
  }, TIMEOUT_MS);
});
