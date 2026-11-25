// The duplex runner (`runHarnessDuplex`) and the scripted ACP agent (`bin/fake-acp.mjs`): a small
// sample adapter on both passes the harness conformance suite, then the runner's own promises.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  failedHandle,
  parseJsonLine,
  runHarnessDuplex,
  type DuplexRunOptions,
  type HarnessTransport,
} from "../../src/harness/index.js";
import {
  checkHarness,
  type Harness,
  type PreparedRun,
  type RunRequest,
} from "../../src/index.js";
import {
  FAKE_ACP_PATH,
  collectRun,
  createFakeHarness,
  harnessConformance,
  registerConformance,
  removeRunDirs,
  tempRunRequest,
  type HarnessScenario,
} from "../../src/testing/index.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (ok: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return ok();
};
/** The fake's two pids, once the file holds both. */
const pidsOf = async (path: string) => {
  const read = () =>
    existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map(Number) : [];
  await waitFor(() => read().length === 2 && read().every((n) => n > 0));
  return read() as [number, number];
};
/** What the fake received: the first line is `{ argv, env, cwd }`, then one message per line. */
const recorded = (req: RunRequest) =>
  readFileSync(req.env.FAKE_ACP_RECORD!, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

// --- a JSON-RPC client over a transport, just enough for the tests ----------------------------

type Message = Record<string, unknown> & { id?: number | string; method?: string };

function rpc(t: HarnessTransport, o: { onUpdate?(u: Record<string, unknown>): void } = {}) {
  let next = 0;
  const pending = new Map<string, { ok(m: Message): void; fail(e: Error): void }>();
  const reading = (async () => {
    for await (const line of t.lines) {
      const m = parseJsonLine(line) as Message | undefined;
      if (!m) continue;
      if (m.method === "session/update")
        o.onUpdate?.((m.params as { update: Record<string, unknown> }).update);
      else if (m.method === "session/request_permission") {
        const { options } = m.params as { options: { optionId: string; kind: string }[] };
        const allow = options.find((x) => x.kind === "allow_once");
        const outcome = allow
          ? { outcome: "selected", optionId: allow.optionId }
          : { outcome: "cancelled" };
        t.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome } }));
      } else if (m.id !== undefined) pending.get(String(m.id))?.ok(m);
    }
    for (const p of pending.values()) p.fail(new Error("the agent went away"));
  })();
  return {
    reading,
    call(method: string, params: Record<string, unknown> = {}): Promise<Message> {
      next += 1;
      t.write(JSON.stringify({ jsonrpc: "2.0", id: next, method, params }));
      return new Promise((ok, fail) => pending.set(String(next), { ok, fail }));
    },
  };
}

// --- the sample adapter -----------------------------------------------------------------------

/** A duplex adapter in thirty lines: initialize, new or resume, one prompt, the result. */
function sampleDrive(req: RunRequest): DuplexRunOptions["drive"] {
  return async (t, emit) => {
    let text = "";
    let turns = 0;
    const c = rpc(t, {
      onUpdate(u) {
        if (u.sessionUpdate === "agent_message_chunk") {
          const delta = (u.content as { text: string }).text;
          text += delta;
          emit({ kind: "text", messageId: "m1", text: delta, delta: true });
        } else if (u.sessionUpdate === "tool_call") {
          emit({ kind: "turn", n: (turns += 1) });
          const callId = u.toolCallId as string;
          emit({ kind: "tool", callId, name: "shell", phase: "start", origin: "harness", summary: u.title as string });
        } else if (u.sessionUpdate === "tool_call_update" && u.status === "completed") {
          const callId = u.toolCallId as string;
          emit({ kind: "tool", callId, name: "shell", phase: "end", origin: "harness", summary: "", ok: true });
        }
      },
    });
    await c.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const opened = req.conversationId
      ? await c.call("session/resume", { sessionId: req.conversationId, cwd: req.workdir, mcpServers: [] })
      : await c.call("session/new", { cwd: req.workdir, mcpServers: [] });
    const sessionId = req.conversationId ?? (opened.result as { sessionId: string }).sessionId;
    emit({ kind: "conversation", id: sessionId });
    const res = await c.call("session/prompt", { sessionId, prompt: [{ type: "text", text: req.prompt }] });
    if (res.error) {
      const message = (res.error as { message: string }).message;
      emit({ kind: "result", ok: false, text: message, stopReason: "error" });
      return;
    }
    const { stopReason } = res.result as { stopReason: string };
    emit({ kind: "result", ok: stopReason === "end_turn", text, stopReason });
  };
}

function createSampleAcpHarness(): Harness {
  const prepare = (req: RunRequest): Promise<PreparedRun> =>
    Promise.resolve({ argv: [FAKE_ACP_PATH], env: { ...req.env }, cleanup: () => Promise.resolve() });
  const run = async (req: RunRequest) =>
    runHarnessDuplex({ req, prepared: await prepare(req), name: "sample-acp", drive: sampleDrive(req), settleMs: 300 });
  return {
    id: "sample-acp",
    name: "Sample ACP agent",
    capabilities: {
      resume: true,
      tools: false,
      cost: "none",
      usage: false,
      textDeltas: true,
      images: false,
      hardBudget: false,
      toolCallHoldMs: 45_000,
      contextUsage: false,
      compaction: "engine",
    },
    approvals: "ask",
    modelHosts: ["api.sample.invalid"],
    models: () => Promise.resolve([{ id: "fast", name: "Fast", tier: "fast" as const }]),
    probe: (opts) =>
      Promise.resolve(
        existsSync(opts.binary ?? FAKE_ACP_PATH)
          ? { status: "ok" as const, message: "ready" }
          : { status: "unavailable" as const, message: "The agent was not found. Install it." },
      ),
    prepare,
    start: run,
    resume: (req) =>
      req.conversationId ? run(req) : Promise.resolve(failedHandle("cannot resume: no conversation id")),
  };
}

// --- scripts ----------------------------------------------------------------------------------

const say = (text: string) => ({
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
});
const TURNS: Record<HarnessScenario, unknown[]> = {
  reply: [say("Hel"), say("lo."), { stop: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } }],
  resume: [say("Again."), { stop: "end_turn" }],
  tool: [
    { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "touch x", kind: "execute", status: "pending" } },
    {
      permission: {
        toolCall: { toolCallId: "t1", kind: "execute", title: "touch x" },
        options: [
          { optionId: "a", kind: "allow_once" },
          { optionId: "b", kind: "allow_always" },
          { optionId: "c", kind: "reject_once" },
        ],
      },
      expectOption: "a",
      onAllow: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } }],
      onReject: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" } }],
    },
    say("Done."),
    { stop: "end_turn" },
  ],
  error: [{ error: { code: -32603, message: "the model refused" } }],
  crash: [say("Hm"), { exit: 3, stderr: "boom" }],
  hang: [say("Working"), { hang: true }],
};

/** A request whose env points the fake at a script (written into the run's home, not its workdir). */
function request(scenario: HarnessScenario, script: Record<string, unknown> = {}): RunRequest {
  const req = tempRunRequest({
    mcp: { name: "polvo", url: "http://127.0.0.1:1/mcp", token: "f".repeat(64), tools: [] },
  });
  made.push(req);
  const file = join(req.home, "script.json");
  writeFileSync(file, JSON.stringify({ sessionId: "sess-1", turn: TURNS[scenario], ...script }));
  req.env = {
    ...req.env,
    FAKE_ACP_SCRIPT: file,
    FAKE_ACP_RECORD: join(req.home, "record.jsonl"),
    FAKE_ACP_PIDFILE: join(req.home, "pids"),
  };
  if (scenario === "resume") req.conversationId = "sess-earlier";
  return req;
}

const prepared = (req: RunRequest, cleanup: () => Promise<void> = () => Promise.resolve()) => ({
  argv: [FAKE_ACP_PATH],
  env: req.env,
  cleanup,
});

// --- tests ------------------------------------------------------------------------------------

describe("a duplex adapter built on runHarnessDuplex and fake-acp.mjs", () => {
  registerConformance(
    harnessConformance(createSampleAcpHarness, {
      request: (scenario) => request(scenario),
      secrets: ["f".repeat(64)],
      recordFile: (req) => req.env.FAKE_ACP_RECORD!,
    }),
    it,
  );

  it("plays the script: text, the permission answered allow_once, the result", async () => {
    const req = request("tool");
    const { events, exit } = await collectRun(await createSampleAcpHarness().start(req));
    expect(exit.code).toBe(0);
    expect(events.map((e) => e.kind)).toEqual(["conversation", "turn", "tool", "tool", "text", "result"]);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "Done." });
    const log = recorded(req);
    expect(log[0]).toMatchObject({ argv: [], cwd: req.workdir });
    expect(log.slice(1).map((m) => m.method ?? "answer")).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
      "answer",
    ]);
  });
});

describe("runHarnessDuplex", () => {
  it("cancel calls onCancel first, then kills the whole group, the hang step's child too", async () => {
    const req = request("hang");
    const order: string[] = [];
    let peerAliveAtCancel = false;
    const handle = runHarnessDuplex({
      req,
      prepared: prepared(req),
      name: "fake",
      drive: sampleDrive(req),
      onCancel() {
        order.push("onCancel");
        peerAliveAtCancel = alive(handle.pid!);
      },
    });
    const [parent, child] = await pidsOf(req.env.FAKE_ACP_PIDFILE!);
    expect(parent).toBe(handle.pid);
    const started = Date.now();
    await handle.cancel(300);
    order.push("cancelled");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(order).toEqual(["onCancel", "cancelled"]);
    expect(peerAliveAtCancel).toBe(true);
    expect(await waitFor(() => !alive(parent) && !alive(child))).toBe(true);
    const { events } = await collectRun(handle);
    expect(events.some((e) => e.kind === "result")).toBe(false);
    await handle.cancel(); // idempotent
  });

  it("drops every event after the result", async () => {
    const req = request("reply");
    const handle = runHarnessDuplex({
      req,
      prepared: prepared(req),
      name: "fake",
      async drive(t, emit) {
        await sampleDrive(req)(t, emit);
        emit({ kind: "text", messageId: "late", text: "late", delta: false });
        emit({ kind: "error", message: "late", fatal: true });
      },
    });
    const { events } = await collectRun(handle);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "Hello." });
    expect(events.filter((e) => e.kind === "result")).toHaveLength(1);
  });

  it("has run cleanup by the time exit resolves", async () => {
    const req = request("reply");
    let cleaned = false;
    const handle = runHarnessDuplex({
      req,
      prepared: prepared(req, () => {
        cleaned = true;
        return Promise.resolve();
      }),
      name: "fake",
      drive: sampleDrive(req),
    });
    await handle.exit;
    expect(cleaned).toBe(true);
    await collectRun(handle);
  });

  it("a throwing drive is one fatal error, and the peer is stopped", async () => {
    const req = request("hang");
    const handle = runHarnessDuplex({
      req,
      prepared: prepared(req),
      name: "fake",
      settleMs: 100,
      drive: () => Promise.reject(new Error("protocol mismatch")),
    });
    const { events } = await collectRun(handle);
    expect(events).toEqual([{ kind: "error", message: "fake: protocol mismatch", fatal: true }]);
    expect(alive(handle.pid!)).toBe(false);
  });

  it("after drive returns: ends stdin, and kills a peer that stays after settleMs", async () => {
    const req = request("hang");
    const seen: { transport?: HarnessTransport } = {};
    const handle = runHarnessDuplex({
      req,
      prepared: prepared(req),
      name: "fake",
      settleMs: 200,
      async drive(t, emit) {
        seen.transport = t;
        const c = rpc(t);
        await c.call("initialize");
        await c.call("session/new");
        void c.call("session/prompt").catch(() => undefined); // hangs: never answered
        await pidsOf(req.env.FAKE_ACP_PIDFILE!);
        emit({ kind: "result", ok: true, text: "", stopReason: "end_turn" });
      },
    });
    const [parent, child] = await pidsOf(req.env.FAKE_ACP_PIDFILE!);
    const { events, exit } = await collectRun(handle);
    expect(events.at(-1)).toMatchObject({ kind: "result" });
    expect(exit.signal).not.toBeNull();
    expect(await waitFor(() => !alive(parent) && !alive(child))).toBe(true);
    expect(await seen.transport!.closed).toMatchObject({ signal: exit.signal });
    seen.transport!.write("{}"); // a no-op once the peer has gone
  });

  it("a peer that ends without a result is the 'exited without a result' error, once", async () => {
    const req = request("reply");
    const handle = runHarnessDuplex({
      req,
      prepared: prepared(req),
      name: "fake",
      drive: async (t) => {
        await rpc(t).call("initialize");
      },
    });
    const { events, exit } = await collectRun(handle);
    expect(exit.code).toBe(0); // stdin ended, the fake left by itself
    expect(events).toEqual([
      { kind: "error", message: "fake exited without a result (code 0, signal none)", fatal: true },
    ]);
  });

  it("a binary that cannot start never reaches drive", async () => {
    const req = request("reply");
    let called = false;
    const handle = runHarnessDuplex({
      req,
      prepared: { ...prepared(req), argv: ["/nonexistent/polvo-acp"] },
      name: "fake",
      drive: () => {
        called = true;
        return Promise.resolve();
      },
    });
    const { events } = await collectRun(handle);
    expect(called).toBe(false);
    expect(events).toEqual([
      { kind: "error", message: "could not start fake: ENOENT", fatal: true },
    ]);
  });

  it("refuses an empty command line without starting anything", async () => {
    const req = request("reply");
    const { events } = await collectRun(
      runHarnessDuplex({ req, prepared: { ...prepared(req), argv: [] }, name: "fake", drive: () => Promise.resolve() }),
    );
    expect(events).toEqual([
      { kind: "error", message: "fake: prepare returned an empty command line", fatal: true },
    ]);
  });
});

describe("fake-acp.mjs", () => {
  /** Runs `steps` against the fake with `script`; returns what each call answered. */
  async function talk(script: Record<string, unknown>, steps: [string, Record<string, unknown>?][]) {
    const req = request("reply", script);
    const answers: Message[] = [];
    const updates: Record<string, unknown>[] = [];
    const handle = runHarnessDuplex({
      req,
      prepared: prepared(req),
      name: "fake",
      settleMs: 100,
      async drive(t, emit) {
        const c = rpc(t, { onUpdate: (u) => updates.push(u) });
        for (const [method, params] of steps) answers.push(await c.call(method, params));
        emit({ kind: "result", ok: true, text: "", stopReason: "end_turn" });
      },
    });
    const { exit } = await collectRun(handle);
    return { answers, updates, exit, req };
  }

  it("reports modes and models, and resets them after a load as scripted", async () => {
    const { answers, updates } = await talk(
      { startMode: "auto", modeAfterLoad: "default", models: ["fast", "deep"], modelAfterLoad: "deep" },
      [
        ["session/new"],
        ["session/set_mode", { modeId: "acceptEdits" }],
        ["session/set_config_option", { configId: "model", value: "fast" }],
        ["session/load", { sessionId: "sess-9" }],
      ],
    );
    expect(answers[0]!.result).toMatchObject({ sessionId: "sess-1", modes: { currentModeId: "auto" } });
    expect(updates).toContainEqual({ sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" });
    expect(answers[2]!.result).toMatchObject({ configOptions: [{ id: "model", currentValue: "fast" }] });
    expect(answers[3]!.result).toMatchObject({
      modes: { currentModeId: "default" },
      configOptions: [{ id: "model", currentValue: "deep" }],
    });
  });

  it("ignoreSetMode answers ok and keeps the mode; authRequired refuses session/new", async () => {
    const kept = await talk({ startMode: "auto", ignoreSetMode: true }, [
      ["session/new"],
      ["session/set_mode", { modeId: "default" }],
    ]);
    expect(kept.answers[1]!.result).toEqual({});
    expect(kept.updates).toContainEqual({ sessionUpdate: "current_mode_update", currentModeId: "auto" });
    const refused = await talk({ authRequired: true }, [["session/new"]]);
    expect(refused.answers[0]!.error).toEqual({ code: -32000, message: "Authentication required" });
  });

  it("exits 9 when a permission is answered with another option than expectOption", async () => {
    const req = request("reply", {
      turn: [
        {
          permission: {
            toolCall: { toolCallId: "t1", kind: "execute", title: "x" },
            options: [
              { optionId: "a", kind: "allow_once" },
              { optionId: "b", kind: "allow_always" },
            ],
          },
          expectOption: "b",
        },
        { stop: "end_turn" },
      ],
    });
    const { events, exit } = await collectRun(
      runHarnessDuplex({ req, prepared: prepared(req), name: "fake", drive: sampleDrive(req) }),
    );
    expect(exit.code).toBe(9);
    expect(exit.stderrTail).toContain("expected b");
    expect(events.at(-1)).toMatchObject({ kind: "error", fatal: true });
  });

  it("asks with string ids when the script says so, and records argv, env and cwd first", async () => {
    const req = request("tool", { stringIds: true });
    const { events } = await collectRun(
      runHarnessDuplex({ req, prepared: prepared(req), name: "fake", drive: sampleDrive(req) }),
    );
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const [first, ...messages] = recorded(req);
    expect(first).toMatchObject({ argv: [], cwd: req.workdir });
    expect((first!.env as Record<string, string>).FAKE_ACP_SCRIPT).toBe(req.env.FAKE_ACP_SCRIPT);
    expect(messages.find((m) => m.method === undefined)).toMatchObject({
      id: "1",
      result: { outcome: { outcome: "selected", optionId: "a" } },
    });
  });
});

describe("Harness.approvals", () => {
  it("checkHarness accepts ask and auto, and refuses anything else", () => {
    const h = createFakeHarness();
    expect(checkHarness({ ...h, approvals: "ask" })).toEqual([]);
    expect(checkHarness({ ...h, approvals: "auto" })).toEqual([]);
    expect(checkHarness({ ...h, approvals: "always" } as unknown as Harness)).toContain(
      "approvals must be one of ask, auto",
    );
  });
});
