// The fake harness: an in-process `Harness` that plays a script. The engine, the proxy and the
// automation runner are tested through it, so it behaves like a real adapter where it matters:
// the conversation id comes first, a run without a result ends in a fatal error, cancel ends the
// stream, and `callTool` goes through the real MCP proxy over HTTP with the run's token.
// Ported from cib:apps/agentd/src/harness/fake.ts.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { errorMessage } from "../errors.js";
import { eventQueue } from "../harness/queue.js";
import { failedHandle } from "../harness/run.js";
import type {
  Harness,
  HarnessBilling,
  HarnessCapabilities,
  HarnessEvent,
  HarnessExit,
  HarnessHealth,
  HarnessModel,
  PreparedRun,
  RunHandle,
  RunRequest,
} from "../points/harness.js";
import { mcpToolName } from "../points/tool.js";

const run = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type FakeMode = "start" | "resume";

export type FakeStep =
  | { emit: HarnessEvent }
  | { sleepMs: number }
  /**
   * A real MCP `tools/call` to `req.mcp.url` with the run's token. `follow` (default true): when
   * the proxy answers with a pending handle, keep calling `wait` until the result arrives.
   */
  | { callTool: { name: string; input: unknown; follow?: boolean } }
  /** Writes a file in the workdir. `path` is relative to it. */
  | { writeFile: { path: string; content: string } }
  /** `git add -A` and `git commit` in the workdir, as an agent that commits by itself. */
  | { gitCommit: string }
  /** Waits until the run is cancelled. */
  | { hang: true }
  /** Ends the process now with this exit. */
  | { exit: HarnessExit };

export type FakeScript = FakeStep[] | ((req: RunRequest, mode: FakeMode) => FakeStep[]);

export interface FakeToolResult {
  name: string;
  input: unknown;
  /** HTTP status of the last call, 0 when the request itself failed. */
  httpStatus: number;
  /** The JSON-RPC response body of the last call. */
  response: unknown;
  /** The tool's payload, parsed from `structuredContent` or the first text block. */
  payload: unknown;
  ok: boolean;
  /** How many `wait` calls it took after a pending handle. */
  waits: number;
}

export interface FakeHarnessOptions {
  id?: string;
  name?: string;
  capabilities?: Partial<HarnessCapabilities>;
  models?: HarnessModel[];
  modelHosts?: string[];
  /** What `probe` answers. Default: ok, unless a `binary` path is given that does not exist. */
  health?: HarnessHealth;
  /** The conversation id of the Nth `start` (0-based). Default `fake-conv-<n+1>`. Null: no conversation events. */
  conversationId?: ((n: number) => string) | null;
  /** Played by every run that has no queued script. Default: `fakeScripts.reply("done")`. */
  defaultScript?: FakeScript;
  /** `Harness.billing`. Absent: metered. */
  billing?: HarnessBilling;
  /** `Harness.reservedEnv`. Absent: none. */
  reservedEnv?: string[];
}

export interface FakeHarness extends Harness {
  /** Queues a script. Each run takes the oldest queued script; with none queued it plays the default. */
  script(steps: FakeScript): void;
  /** What the engine asked for, in order. */
  runs: RunRequest[];
  calls: { mode: FakeMode; req: RunRequest }[];
  /** The outcome of every `callTool` step, in order. */
  toolResults: FakeToolResult[];
  /** How many prepared runs have not been cleaned up. 0 when nothing is in flight. */
  readonly open: number;
}

export const FAKE_CAPABILITIES: HarnessCapabilities = {
  resume: true,
  tools: true,
  cost: "exact",
  usage: true,
  textDeltas: true,
  images: false,
  hardBudget: false,
  toolCallHoldMs: 45_000,
  contextUsage: true,
  compaction: "self",
  fork: true,
};

export const FAKE_MODELS: HarnessModel[] = [
  {
    id: "fake-fast",
    name: "Fake Fast",
    tier: "fast",
    price: {
      inputMicrousdPerMTok: 1_000_000,
      outputMicrousdPerMTok: 5_000_000,
      pricedAt: "2026-11-10",
    },
    contextWindowTokens: 200_000,
  },
  {
    id: "fake-deep",
    name: "Fake Deep",
    tier: "deep",
    price: {
      inputMicrousdPerMTok: 5_000_000,
      outputMicrousdPerMTok: 25_000_000,
      pricedAt: "2026-11-10",
    },
    contextWindowTokens: 200_000,
  },
];

// --- ready-made scripts ----------------------------------------------------------------------

const text = (messageId: string, t: string, delta = true): FakeStep => ({
  emit: { kind: "text", messageId, text: t, delta },
});
const result = (t: string, ok = true, stopReason = ok ? "end_turn" : "error"): FakeStep => ({
  emit: { kind: "result", ok, text: t, stopReason, numTurns: 1, durationMs: 5 },
});
const turn = (n = 1): FakeStep => ({ emit: { kind: "turn", n } });
const cost = (microusd: number): FakeStep => ({
  emit: { kind: "cost", microusd, mode: "total", estimated: false },
});
const usage = (inputTokens: number, outputTokens: number): FakeStep => ({
  emit: { kind: "usage", inputTokens, outputTokens, mode: "total" },
});

/** Scripts for the situations the engine has to handle. Compose them or write steps by hand. */
export const fakeScripts = {
  /** Streams `reply` in two deltas, reports usage and cost, succeeds. */
  reply(reply = "done", o: { costMicrousd?: number } = {}): FakeStep[] {
    const half = Math.ceil(reply.length / 2);
    return [
      text("m1", reply.slice(0, half)),
      text("m1", reply.slice(half)),
      turn(),
      usage(1200, 80),
      cost(o.costMicrousd ?? 12_000),
      result(reply),
    ];
  },
  /** One of the harness's own tools (start and end), then a reply. */
  harnessTool(name = "Edit", summary = "Edit src/a.ts", reply = "edited"): FakeStep[] {
    return [
      {
        emit: {
          kind: "tool",
          callId: "t1",
          name,
          phase: "start",
          origin: "harness",
          summary,
          input: { file_path: "src/a.ts" },
        },
      },
      {
        emit: {
          kind: "tool",
          callId: "t1",
          name,
          phase: "end",
          origin: "harness",
          summary,
          ok: true,
        },
      },
      turn(),
      text("m1", reply, false),
      cost(8_000),
      result(reply),
    ];
  },
  /** Calls an app tool through the MCP proxy, then replies. */
  appTool(name: string, input: unknown, reply = "done"): FakeStep[] {
    return [
      text("m1", "Calling a tool."),
      { callTool: { name, input } },
      turn(),
      text("m2", reply, false),
      cost(9_000),
      result(reply),
    ];
  },
  /**
   * Approval: calls an outward app tool. The proxy raises the approval and holds the call; the
   * script continues once the owner decided (or the hold ran out and `wait` returned).
   */
  approval(name: string, input: unknown, reply = "done"): FakeStep[] {
    return fakeScripts.appTool(name, input, reply);
  },
  /** Delegation: calls the host tool `delegate`, then reports what the child said. */
  delegation(toAgentId: string, task: string, reply = "The delegate finished."): FakeStep[] {
    return fakeScripts.appTool("delegate", { agentId: toAgentId, task }, reply);
  },
  /** The harness reports a failed result (rate limit, refusal, max budget). */
  failedResult(message = "the model refused", stopReason = "error"): FakeStep[] {
    return [text("m1", "Trying."), turn(), cost(3_000), result(message, false, stopReason)];
  },
  /** The process dies without a result: a fatal error event and a non-zero exit. */
  crash(stderrTail = "boom: something broke", code = 3): FakeStep[] {
    return [text("m1", "Working"), { exit: { code, signal: null, stderrTail } }];
  },
  /** Says one thing, then never ends: for the wall-clock and idle timeouts, and for stop. */
  hang(): FakeStep[] {
    return [text("m1", "Working..."), { hang: true }];
  },
  /** Works for `ms`, emitting a text delta every `everyMs`, then succeeds. */
  slow(ms: number, everyMs = 50, reply = "done"): FakeStep[] {
    const steps: FakeStep[] = [];
    for (let t = 0; t < ms; t += everyMs) steps.push(text("m1", "."), { sleepMs: everyMs });
    return [...steps, turn(), cost(5_000), result(reply)];
  },
  /**
   * Context compaction by the harness itself (capability `compaction: 'self'`): context usage near
   * the limit, a `compacted` signal with the counts before and after, usage low again, then a reply.
   */
  compaction(
    o: {
      limitTokens?: number;
      reply?: string;
      trigger?: "auto" | "manual";
      /** Mark `postTokens` as the harness's own estimate. */
      postTokensEstimated?: boolean;
    } = {},
  ): FakeStep[] {
    const limit = o.limitTokens ?? 200_000;
    const pre = Math.round(limit * 0.96);
    const post = Math.round(limit * 0.2);
    return [
      { emit: { kind: "context", usedTokens: pre, limitTokens: limit } },
      {
        emit: {
          kind: "compacted",
          trigger: o.trigger ?? "auto",
          preTokens: pre,
          postTokens: post,
          ...(o.postTokensEstimated ? { postTokensEstimated: true } : {}),
        },
      },
      { emit: { kind: "context", usedTokens: post, limitTokens: limit } },
      ...fakeScripts.reply(o.reply ?? "done after compaction"),
    ];
  },
  /**
   * A harness that does not compact (capability `compaction: 'engine'`) ending a turn with its
   * context nearly full. The engine should summarise and open a new segment before the next turn.
   */
  contextNearlyFull(o: { limitTokens?: number; reply?: string } = {}): FakeStep[] {
    const limit = o.limitTokens ?? 200_000;
    return [
      ...fakeScripts.reply(o.reply ?? "done").slice(0, -1),
      { emit: { kind: "context", usedTokens: Math.round(limit * 0.95), limitTokens: limit } },
      result(o.reply ?? "done"),
    ];
  },
  /** The answer to a `summaryRequest`: the hand-over note as the result text. */
  summary(
    note = "The owner asked for a landing page. The hero is done; the footer is not.",
  ): FakeStep[] {
    return [text("m1", note, false), turn(), cost(2_000), result(note)];
  },
};

// --- the harness -----------------------------------------------------------------------------

type McpConfig = NonNullable<RunRequest["mcp"]>;

async function mcpCall(
  mcp: McpConfig,
  id: number,
  name: string,
  args: unknown,
  signal: AbortSignal,
): Promise<{ httpStatus: number; response: unknown }> {
  try {
    const res = await fetch(mcp.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${mcp.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal,
    });
    const body = await res.text();
    let response: unknown = body;
    try {
      response = JSON.parse(body);
    } catch {
      /* keep the raw text */
    }
    return { httpStatus: res.status, response };
  } catch (err) {
    return { httpStatus: 0, response: { error: { message: errorMessage(err) } } };
  }
}

/** The tool's own payload inside a JSON-RPC `tools/call` response. */
function mcpPayload(response: unknown): { payload: unknown; ok: boolean } {
  const r = response as {
    error?: unknown;
    result?: {
      isError?: boolean;
      structuredContent?: unknown;
      content?: { type?: string; text?: string }[];
    };
  } | null;
  if (!r || typeof r !== "object" || r.error || !r.result) return { payload: null, ok: false };
  const ok = !r.result.isError;
  if (r.result.structuredContent !== undefined) return { payload: r.result.structuredContent, ok };
  const first = r.result.content?.find((c) => c.type === "text")?.text;
  if (first === undefined) return { payload: null, ok };
  try {
    return { payload: JSON.parse(first) as unknown, ok };
  } catch {
    return { payload: first, ok };
  }
}

const pendingHandle = (payload: unknown): string | null => {
  const p = payload as { status?: unknown; handle?: unknown } | null;
  return p && typeof p === "object" && p.status === "pending" && typeof p.handle === "string"
    ? p.handle
    : null;
};

export function createFakeHarness(o: FakeHarnessOptions = {}): FakeHarness {
  const capabilities: HarnessCapabilities = { ...FAKE_CAPABILITIES, ...o.capabilities };
  const queue: FakeScript[] = [];
  const runs: RunRequest[] = [];
  const calls: FakeHarness["calls"] = [];
  const toolResults: FakeToolResult[] = [];
  const conversationId =
    o.conversationId === undefined ? (n: number) => `fake-conv-${n + 1}` : o.conversationId;
  let starts = 0;
  let open = 0;
  let rpcId = 0;

  function prepare(req: RunRequest): Promise<PreparedRun> {
    open += 1;
    let cleaned = false;
    return Promise.resolve({
      argv: ["fake-harness", req.conversationId ? "--resume" : "--start"],
      stdin: req.prompt,
      env: { ...req.env },
      cleanup() {
        if (!cleaned) open -= 1;
        cleaned = true;
        return Promise.resolve();
      },
    });
  }

  async function play(req: RunRequest, mode: FakeMode): Promise<RunHandle> {
    calls.push({ mode, req });
    runs.push(req);
    const prepared = await prepare(req);
    if (mode === "resume" && !req.conversationId)
      return failedHandle("cannot resume: no conversation id", prepared);

    const script = queue.shift() ?? o.defaultScript ?? fakeScripts.reply("done");
    const steps = typeof script === "function" ? script(req, mode) : script;
    const q = eventQueue<HarnessEvent>();
    const abort = new AbortController();
    let cancelled = false;
    let gotResult = false;
    let gotFatal = false;
    let release = () => {};
    const cancelSignal = new Promise<void>((r) => {
      release = r;
    });
    const put = (ev: HarnessEvent) => {
      if (ev.kind === "result") gotResult = true;
      if (ev.kind === "error" && ev.fatal) gotFatal = true;
      q.put(ev);
    };

    async function callTool(step: { name: string; input: unknown; follow?: boolean }) {
      const callId = `app-${toolResults.length + 1}`;
      const shown = mcpToolName(step.name);
      put({
        kind: "tool",
        callId,
        name: shown,
        phase: "start",
        origin: "app",
        summary: shown,
        input: step.input,
      });
      const record: FakeToolResult = {
        name: step.name,
        input: step.input,
        httpStatus: 0,
        response: null,
        payload: null,
        ok: false,
        waits: 0,
      };
      if (!req.mcp) {
        record.response = { error: { message: "this run has no MCP proxy" } };
      } else {
        let answer = await mcpCall(req.mcp, (rpcId += 1), step.name, step.input, abort.signal);
        let parsed = mcpPayload(answer.response);
        while (step.follow !== false && !cancelled && record.waits < 1000) {
          const handle = pendingHandle(parsed.payload);
          if (!handle) break;
          record.waits += 1;
          answer = await mcpCall(req.mcp, (rpcId += 1), "wait", { handle }, abort.signal);
          parsed = mcpPayload(answer.response);
        }
        Object.assign(record, answer, parsed);
      }
      toolResults.push(record);
      put({
        kind: "tool",
        callId,
        name: shown,
        phase: "end",
        origin: "app",
        summary: shown,
        ok: record.ok,
      });
    }

    const exit = (async (): Promise<HarnessExit> => {
      let ended: HarnessExit | null = null;
      if (conversationId !== null)
        put({
          kind: "conversation",
          // A fork is a new conversation that starts as a copy of the resumed one.
          id: mode === "resume" && !req.fork ? req.conversationId! : conversationId(starts++),
        });
      for (const step of steps) {
        if (cancelled) break;
        try {
          if ("emit" in step) put(step.emit);
          else if ("sleepMs" in step) await Promise.race([sleep(step.sleepMs), cancelSignal]);
          else if ("callTool" in step) await callTool(step.callTool);
          else if ("writeFile" in step) {
            const target = resolve(req.workdir, step.writeFile.path);
            const rel = relative(req.workdir, target);
            if (rel.startsWith("..") || isAbsolute(rel))
              throw new Error(`writeFile: ${step.writeFile.path} is outside the workdir`);
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, step.writeFile.content);
          } else if ("gitCommit" in step) {
            const git = (...args: string[]) =>
              run(
                "git",
                [
                  "-c",
                  "user.name=agent",
                  "-c",
                  "user.email=agent@polvo.invalid",
                  "-c",
                  "commit.gpgsign=false",
                  ...args,
                ],
                { cwd: req.workdir },
              );
            await git("add", "-A");
            await git("commit", "-m", step.gitCommit);
          } else if ("hang" in step) await cancelSignal;
          else if ("exit" in step) {
            ended = step.exit;
            break;
          }
        } catch (err) {
          put({
            kind: "error",
            message: `fake harness step failed: ${errorMessage(err)}`,
            fatal: false,
          });
        }
      }
      await prepared.cleanup();
      if (cancelled) {
        q.close();
        return { code: null, signal: "SIGTERM", stderrTail: "" };
      }
      const done = ended ?? { code: 0, signal: null, stderrTail: "" };
      if (!gotResult && !gotFatal)
        put({
          kind: "error",
          message: `fake exited without a result (code ${done.code ?? "none"}, signal ${done.signal ?? "none"})`,
          fatal: true,
        });
      q.close();
      return done;
    })();

    return {
      events: q.iterable,
      async cancel() {
        cancelled = true;
        abort.abort();
        release();
        await exit;
      },
      exit,
    };
  }

  return {
    id: o.id ?? "fake",
    name: o.name ?? "Fake harness",
    capabilities,
    ...(o.billing ? { billing: o.billing } : {}),
    ...(o.reservedEnv ? { reservedEnv: [...o.reservedEnv] } : {}),
    modelHosts: o.modelHosts ?? ["fake.invalid"],
    models: () => Promise.resolve(o.models ?? FAKE_MODELS),
    probe(opts) {
      if (o.health) return Promise.resolve(o.health);
      if (opts.binary && !existsSync(opts.binary))
        return Promise.resolve({
          status: "unavailable",
          message: `${opts.binary} was not found. Install it or fix the path in the plugin's settings.`,
        });
      return Promise.resolve({ status: "ok", version: "fake-1.0.0", message: "ready" });
    },
    prepare,
    start: (req) => play(req, "start"),
    resume(req) {
      if (!capabilities.resume)
        return Promise.reject(new Error("this harness cannot resume a conversation"));
      return play(req, "resume");
    },
    script(steps) {
      queue.push(steps);
    },
    runs,
    calls,
    toolResults,
    get open() {
      return open;
    },
  };
}

/** Where `fake-cli.mjs` lives: a script that replays a recorded JSONL fixture on stdout. */
export const FAKE_CLI_PATH = fileURLToPath(new URL("../../bin/fake-cli.mjs", import.meta.url));

/**
 * Where `fake-acp.mjs` lives: a scripted ACP agent (JSON-RPC over stdio) for duplex adapters.
 * Driven by `FAKE_ACP_SCRIPT`, `FAKE_ACP_RECORD` and `FAKE_ACP_PIDFILE` (kernel README).
 */
export const FAKE_ACP_PATH = fileURLToPath(new URL("../../bin/fake-acp.mjs", import.meta.url));
