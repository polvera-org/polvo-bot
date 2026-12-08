// A computer run (#345) on the real `crabagent acp --host-sandbox`, with no model spend: a loopback
// stand-in for Anthropic's streaming API, reached as polvo's model proxy, asks for one `bash` call
// that prints the variables a computer run's command must see; polvo's bridge allows it under the
// engine's gate, never asking; the next model request carries the command's output, read here.
// Skipped unless CRABAGENT_HOST_SANDBOX_BIN is set (the absolute path of a crabagent binary, e.g.
// the release `pin.ts` pins). Linux or macOS; no sandbox, no Docker.
//
// The run user is the test's own, so the run launcher here starts crabagent without `setpriv`
// (a run user's sweep would stop the test runner itself); what is checked is what crabagent hands
// its commands, which the launcher does not change.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createAcpHarness } from "@polvo/acp";
import { isRecord } from "@polvo/base";
import { asComputerRun } from "@polvo/acp/testing";
import type { RunAs, RunRequest } from "@polvo/kernel";
import { bindRunLauncher, createLocalLauncher } from "@polvo/kernel/harness";
import { collectRun, createMemoryLogger, removeRunDirs, tempRunRequest, testSpace } from "@polvo/kernel/testing";

import { CRABAGENT_BIN, crabagentProfile } from "../../src/profile.js";
import { options, permissions } from "../support.js";

const BIN = process.env.CRABAGENT_HOST_SANDBOX_BIN ?? "";
const TOKEN = `polvo-run-${"c".repeat(64)}`;
const RUN_AS: RunAs = { uid: process.getuid!(), gid: process.getgid!() };
/** What the command prints: one `NAME=value` line per variable, `-` when it is not set. */
const VARS = ["HOME", "PATH", "POLVO_BROKER_URL", "POLVO_BROKER_TOKEN_FILE", "HTTPS_PROXY", "ANTHROPIC_API_KEY"];
const COMMAND = VARS.map((v) => `printf '${v}=%s\\n' "\${${v}--}"`).join("; ");

const made: RunRequest[] = [];
const servers: Server[] = [];
afterAll(async () => {
  made.forEach(removeRunDirs);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

const event = (v: Record<string, unknown>) => `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;

/** One streamed Messages answer: a text or one `tool_use` block, then the stop. */
function sse(block: { text: string } | { tool: string; input: Record<string, unknown> }, stop: string): string {
  const start =
    "text" in block ? { type: "text", text: "" } : { type: "tool_use", id: "toolu_1", name: block.tool, input: {} };
  const delta =
    "text" in block ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) };
  return [
    event({ type: "message_start", message: { id: "m", model: "claude-haiku-5-5", usage: { input_tokens: 10, output_tokens: 1 } } }),
    event({ type: "content_block_start", index: 0, content_block: start }),
    event({ type: "content_block_delta", index: 0, delta }),
    event({ type: "content_block_stop", index: 0 }),
    event({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 7 } }),
    event({ type: "message_stop" }),
  ].join("");
}

/** The stand-in model: `bash` first, then "Done." once the request carries a tool result. */
async function model(): Promise<{ url: string; bodies: Record<string, unknown>[] }> {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      bodies.push({ ...body, _auth: req.headers["x-api-key"], _path: req.url });
      const answered = JSON.stringify(body.messages ?? []).includes("tool_result");
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(answered ? sse({ text: "Done." }, "end_turn") : sse({ tool: "bash", input: { command: COMMAND } }, "tool_use"));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies };
}

/** The text of a `tool_result` block: a string, or its text parts joined. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: unknown) => (isRecord(c) && typeof c.text === "string" ? c.text : "")).join("");
}

/** The text of every `tool_result` block of a Messages request, joined. */
function toolResults(body: Record<string, unknown>): string {
  const messages: unknown[] = Array.isArray(body.messages) ? body.messages : [];
  const blocks = messages.flatMap((m): unknown[] => (isRecord(m) && Array.isArray(m.content) ? m.content : []));
  return blocks
    .filter((b): b is Record<string, unknown> => isRecord(b) && b.type === "tool_result")
    .map((b) => resultText(b.content))
    .join("\n");
}

/** `NAME=value` lines of the command's stdout: the result as text, or crabagent's JSON with `stdout`. */
function printed(result: string): Record<string, string> {
  let out = result;
  try {
    const parsed = JSON.parse(result) as unknown;
    if (isRecord(parsed) && typeof parsed.stdout === "string") out = parsed.stdout;
  } catch {
    // ignore: the result is plain text
  }
  const lines = out.split("\n").filter((l) => VARS.some((v) => l.startsWith(`${v}=`)));
  return Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

describe.skipIf(!BIN)("crabagent acp --host-sandbox: a computer run's command sees the computer's environment", () => {
  it("HOME, PATH with the shims first and the broker's variables reach `bash`; the proxy token does not; nothing is asked", async () => {
    const { url, bodies } = await model();
    const profile = crabagentProfile(options({ backend: "polvo", provider: "anthropic", models: [] }));
    const asked = permissions(false);
    const harness = createAcpHarness(profile, {
      bins: { [CRABAGENT_BIN]: BIN },
      harnessRoot: dirname(BIN),
      approvals: "ask",
      permissions: asked,
      space: testSpace(),
      log: createMemoryLogger(),
      settleMs: 1000,
    });
    const req = tempRunRequest({ model: "claude-haiku-5-5", runAs: RUN_AS, modelProxy: { url, token: TOKEN } });
    made.push(req);
    asComputerRun(req);
    const local = createLocalLauncher();
    const unbind = bindRunLauncher({ ...local, spawn: (spec) => local.spawn({ ...spec, as: { kind: "run", runAs: null } }) });
    let events;
    try {
      ({ events } = await collectRun(await harness.start(req)));
    } finally {
      unbind();
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ kind: "result", ok: true, text: "Done." });
    expect(asked.asked).toEqual([]);
    expect(asked.allowedLog.map((r) => r.toolName)).toEqual(["bash"]);
    // The model was reached through the "proxy" with its token, twice.
    expect(bodies.map((b) => [b._path, b._auth])).toEqual([
      ["/v1/messages", TOKEN],
      ["/v1/messages", TOKEN],
    ]);
    const result = toolResults(bodies[1]!);
    const seen = printed(result);
    expect(seen, result).toEqual({
      HOME: req.env.HOME,
      PATH: req.env.PATH,
      POLVO_BROKER_URL: req.env.POLVO_BROKER_URL,
      POLVO_BROKER_TOKEN_FILE: join(req.runDir, "broker-token"),
      HTTPS_PROXY: req.env.HTTPS_PROXY,
      // crabagent keeps the model key variables from its commands.
      ANTHROPIC_API_KEY: "-",
    });
    expect(seen.PATH!.split(":")[0]).toBe("/opt/polvo/agent/bin");
  }, 60_000);
});
