// A complete harness adapter in sixty lines, for a made-up CLI whose output is the JSONL in
// test/fixtures/sample-*.jsonl. It is the worked example for adapter authors and the adapter the
// kernel's own tests run the conformance suite against, with bin/fake-cli.mjs as the binary.
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Harness, HarnessEvent, PreparedRun, RunRequest } from "../../src/index.js";
import { execCapture, failedHandle, runHarnessProcess } from "../../src/harness/index.js";

interface SampleLine {
  t: string;
  conversation?: string;
  id?: string;
  text?: string;
  name?: string;
  phase?: "start" | "end";
  input?: unknown;
  ok?: boolean;
  usd?: number;
  stop?: string;
  tokens?: { in: number; out: number };
  context?: { used: number; limit: number };
}

/** One line of the CLI's output to normalised events. All knowledge of the CLI's format is here. */
export function mapSampleLine(
  line: SampleLine,
  state: { turns: number; priorCostMicrousd: number },
): HarnessEvent[] {
  switch (line.t) {
    case "init":
      return [{ kind: "conversation", id: line.conversation! }];
    case "delta":
      return [{ kind: "text", messageId: line.id!, text: line.text!, delta: true }];
    case "message":
      return [{ kind: "text", messageId: line.id!, text: line.text!, delta: false }];
    case "tool":
      return [
        {
          kind: "tool",
          callId: line.id!,
          name: line.name!,
          phase: line.phase!,
          origin: line.name!.startsWith("mcp__polvo__") ? "app" : "harness",
          summary: line.name!,
          ...(line.phase === "start" ? { input: line.input } : { ok: line.ok ?? true }),
        },
      ];
    case "turn":
      return [
        { kind: "turn", n: (state.turns += 1) },
        {
          kind: "usage",
          inputTokens: line.tokens!.in,
          outputTokens: line.tokens!.out,
          mode: "delta",
        },
        { kind: "context", usedTokens: line.context!.used, limitTokens: line.context!.limit },
      ];
    case "result":
      return [
        // This CLI reports a total that is cumulative across resume, like Claude Code.
        {
          kind: "cost",
          microusd: Math.max(0, Math.round(line.usd! * 1e6) - state.priorCostMicrousd),
          mode: "total",
          estimated: false,
        },
        { kind: "result", ok: line.ok!, text: line.text!, stopReason: line.stop! },
      ];
    default:
      return [];
  }
}

export function createSampleHarness(o: { bin: string }): Harness {
  async function prepare(req: RunRequest): Promise<PreparedRun> {
    const written: string[] = [];
    const argv = [
      o.bin,
      "--print",
      ...(req.conversationId
        ? ["--resume", req.conversationId]
        : ["--session-id", `conv-${req.runId}`]),
    ];
    if (req.model) argv.push("--model", req.model);
    if (req.mcp) {
      // The token goes in a private file, never on argv.
      const file = join(req.runDir, "mcp.json");
      await writeFile(
        file,
        JSON.stringify({ servers: { [req.mcp.name]: { url: req.mcp.url, token: req.mcp.token } } }),
        { mode: 0o640 },
      );
      written.push(file);
      argv.push("--mcp-config", file);
    }
    return {
      argv,
      stdin: req.prompt,
      env: { ...req.env, SAMPLE_INSTRUCTIONS_BYTES: String(req.instructions.length) },
      cleanup: async () => {
        for (const f of written.splice(0)) await rm(f, { force: true });
      },
    };
  }

  async function run(req: RunRequest) {
    const prepared = await prepare(req);
    const state = { turns: 0, priorCostMicrousd: req.priorCostMicrousd };
    return runHarnessProcess({
      req,
      prepared,
      name: "sample",
      map: (m) => mapSampleLine(m as unknown as SampleLine, state),
    });
  }

  return {
    id: "sample",
    name: "Sample CLI",
    capabilities: {
      resume: true,
      tools: true,
      cost: "exact",
      usage: true,
      textDeltas: true,
      images: false,
      hardBudget: false,
      toolCallHoldMs: 45_000,
      contextUsage: true,
      compaction: "engine",
    },
    modelHosts: ["api.sample.invalid"],
    models: () =>
      Promise.resolve([
        {
          id: "sample-1",
          name: "Sample 1",
          tier: "balanced" as const,
          contextWindowTokens: 200_000,
        },
      ]),
    async probe(opts) {
      const bin = opts.binary ?? o.bin;
      if (!existsSync(bin))
        return {
          status: "unavailable",
          message: `${bin} was not found. Install the CLI or set its path in the plugin's settings.`,
        };
      const out = await execCapture(bin, [], {
        env: { ...opts.env, FAKE_CLI_SCENARIO: "echo" },
        timeoutMs: 5000,
      });
      return out.ok
        ? { status: "ok", version: "sample-1.0", message: "ready" }
        : { status: "unavailable", message: `the CLI did not start: ${out.error}` };
    },
    prepare,
    start: (req) => run(req),
    resume: (req) =>
      req.conversationId
        ? run(req)
        : Promise.resolve(failedHandle("cannot resume: no conversation id")),
  };
}
