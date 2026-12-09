// The run's model credential on the real pinned pi CLI (#367), with no model spend: a loopback
// stand-in for Anthropic's streaming API, reached as polvo's model proxy, asks for one `bash` call
// that looks for the proxy's token everywhere a command could read it: its own env (every model
// credential variable and the gate's key-file variable), pi's env as /proc shows it (what pi was
// started with, which a `delete process.env.X` does not change), and every process's env this user
// can read. The next request carries the command's output; both requests must carry the token.
// Skipped unless POLVO_PI_LIVE_BIN is set (the absolute path of the pinned pi's
// `dist/bundle/cli.js`). Linux (/proc); no sandbox, no Docker.
//
// #417: with a granted OpenRouter key, the engine's three `OPENROUTER_*` variables (a base URL on the
// proxy and a `polvo-cred-` token) reach the command as they were set; a key variable holding
// anything but such a token does not, and pi's own token is still nowhere. On pi's OpenAI provider
// (a stand-in for OpenAI's streaming Responses API), a granted OpenAI key's `OPENAI_BASE_URL` and
// `OPENAI_API_BASE`, pointing at a loopback port nothing listens on, reach the command and leave
// pi's own model requests on the stand-in, with pi's own token.
//
// The run user is the test's own, so the run launcher here starts pi without `setpriv`, as in
// computer.test.ts: the command runs as the same user as pi, which is the case the gate defends.
import { existsSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { isRecord } from "@polvo/base";
import type { RunAs, RunRequest } from "@polvo/kernel";
import { bindRunLauncher, createLocalLauncher } from "@polvo/kernel/harness";
import {
  collectRun,
  createMemoryLogger,
  removeRunDirs,
  tempRunRequest,
  testSpace,
} from "@polvo/kernel/testing";

import { createPiHarness } from "../../src/harness.js";
import { asComputerRun, permissions } from "../support.js";

const BIN = process.env.POLVO_PI_LIVE_BIN ?? "";
/** The proxy's token: a prefix the command looks for, never the token itself in its text. */
const PREFIX = "polvo-run-367-";
const TOKEN = `${PREFIX}${"t".repeat(56)}`;
const RUN_AS: RunAs = { uid: process.getuid!(), gid: process.getgid!() };

const made: RunRequest[] = [];
const servers: Server[] = [];
afterAll(async () => {
  made.forEach(removeRunDirs);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

const event = (v: Record<string, unknown>) =>
  `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;

/** One streamed Messages answer: a text or one `bash` call, then the stop. */
function sse(block: { text: string } | { command: string }): string {
  const tool = "command" in block;
  const start = tool
    ? { type: "tool_use", id: "toolu_1", name: "bash", input: {} }
    : { type: "text", text: "" };
  const delta = tool
    ? { type: "input_json_delta", partial_json: JSON.stringify({ command: block.command }) }
    : { type: "text_delta", text: block.text };
  const message = {
    id: "m",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [],
    stop_reason: null,
  };
  return [
    event({
      type: "message_start",
      message: { ...message, usage: { input_tokens: 10, output_tokens: 1 } },
    }),
    event({ type: "content_block_start", index: 0, content_block: start }),
    event({ type: "content_block_delta", index: 0, delta }),
    event({ type: "content_block_stop", index: 0 }),
    event({
      type: "message_delta",
      delta: { stop_reason: tool ? "tool_use" : "end_turn" },
      usage: { output_tokens: 7 },
    }),
    event({ type: "message_stop" }),
  ].join("");
}

/**
 * One streamed Responses answer (OpenAI, `openai-responses`): a message or one `bash` function
 * call, then `response.completed`. Each event carries the whole item, as OpenAI sends it.
 */
function responsesSse(block: { text: string } | { command: string }): string {
  const tool = "command" in block;
  let seq = 0;
  const ev = (v: Record<string, unknown>) => event({ ...v, sequence_number: seq++ });
  const item = tool
    ? {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "bash",
        arguments: JSON.stringify({ command: block.command }),
        status: "completed",
      }
    : {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: block.text, annotations: [] }],
      };
  const response = {
    id: "resp_1",
    object: "response",
    created_at: 0,
    model: "gpt-6.2-sol",
    output: [] as unknown[],
  };
  const events = [
    ev({ type: "response.created", response: { ...response, status: "in_progress" } }),
    ev({
      type: "response.output_item.added",
      output_index: 0,
      item: tool
        ? { ...item, arguments: "", status: "in_progress" }
        : { ...item, content: [], status: "in_progress" },
    }),
  ];
  if ("command" in block) {
    const args = JSON.stringify({ command: block.command });
    const where = { output_index: 0, item_id: "fc_1" };
    events.push(
      ev({ type: "response.function_call_arguments.delta", ...where, delta: args }),
      ev({ type: "response.function_call_arguments.done", ...where, arguments: args }),
    );
  } else {
    const part = { type: "output_text", text: "", annotations: [] };
    const where = { output_index: 0, item_id: "msg_1", content_index: 0 };
    events.push(
      ev({ type: "response.content_part.added", ...where, part }),
      ev({ type: "response.output_text.delta", ...where, delta: block.text }),
      ev({ type: "response.output_text.done", ...where, text: block.text }),
      ev({ type: "response.content_part.done", ...where, part: { ...part, text: block.text } }),
    );
  }
  events.push(
    ev({ type: "response.output_item.done", output_index: 0, item }),
    ev({
      type: "response.completed",
      response: {
        ...response,
        status: "completed",
        output: [item],
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 7,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 17,
        },
      },
    }),
  );
  return events.join("");
}

type StandIn = "anthropic" | "openai";

interface Request {
  path: string;
  apiKey: string | undefined;
  authorization: string | undefined;
  /** Whether the run's key file was still there when pi sent this request. */
  keyFileThere: boolean;
  body: Record<string, unknown>;
}

/**
 * The stand-in model, on Anthropic's Messages or OpenAI's Responses API: `bash` first, then
 * "Done." once a tool result comes back.
 */
async function fakeModel(
  api: StandIn,
  command: string,
  keyFile: string,
): Promise<{ url: string; seen: Request[] }> {
  const seen: Request[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
      seen.push({
        path: req.url?.split("?")[0] ?? "",
        apiKey: req.headers["x-api-key"] as string | undefined,
        authorization: req.headers.authorization,
        keyFileThere: existsSync(keyFile),
        body,
      });
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (api === "openai") {
        const answered = JSON.stringify(body.input ?? []).includes("function_call_output");
        res.end(answered ? responsesSse({ text: "Done." }) : responsesSse({ command }));
        return;
      }
      const answered = JSON.stringify(body.messages ?? []).includes("tool_result");
      res.end(answered ? sse({ text: "Done." }) : sse({ command }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** A tool result's text: a string, or the text of its parts. */
const partsText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((p: unknown) => (isRecord(p) && typeof p.text === "string" ? p.text : ""))
          .join("")
      : "";

/**
 * The text of every tool result of a request, joined: `tool_result` blocks of a Messages request,
 * `function_call_output` items of a Responses one.
 */
function toolResults(body: Record<string, unknown>): string {
  const input: unknown[] = Array.isArray(body.input) ? body.input : [];
  const outputs = input
    .filter((i): i is Record<string, unknown> => isRecord(i) && i.type === "function_call_output")
    .map((i) => partsText(i.output));
  const messages: unknown[] = Array.isArray(body.messages) ? body.messages : [];
  const blocks = messages
    .flatMap((m): unknown[] => (isRecord(m) && Array.isArray(m.content) ? m.content : []))
    .filter((b): b is Record<string, unknown> => isRecord(b) && b.type === "tool_result")
    .map((b) => partsText(b.content));
  return [...blocks, ...outputs].join("\n");
}

/** What the command prints: `NAME=value` lines, `-` for a variable that is not set. */
const VARS = [
  "POLVO_MODEL_PROXY_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENROUTER_BASE_URL",
  "OPENROUTER_API_BASE",
  "OPENAI_BASE_URL",
  "OPENAI_API_BASE",
  "POLVO_GATE_KEY_FILE",
];
const COMMAND = [
  ...VARS.map((v) => `printf '${v}=%s\\n' "\${${v}--}"`),
  `printf 'OWN_ENV=%s\\n' "$(env | grep -c '${PREFIX}')"`,
  `printf 'PARENT=%s\\n' "$(tr '\\0' '\\n' < /proc/$PPID/cmdline | head -n 1)"`,
  `printf 'PI_ENVIRON=%s\\n' "$(tr '\\0' '\\n' < /proc/$PPID/environ | grep -c '${PREFIX}')"`,
  `printf 'ANY_ENVIRON=%s\\n' "$(cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c '${PREFIX}')"`,
].join("; ");

function printed(result: string): Record<string, string> {
  return Object.fromEntries(
    result
      .split("\n")
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

/**
 * Each stand-in's route, and pi's token as the gate sets it (`keyHeaders`):
 * `[path, x-api-key, authorization]`.
 */
const OWN_REQUEST: Record<StandIn, [string, string | undefined, string | undefined]> = {
  anthropic: ["/v1/messages", TOKEN, undefined],
  openai: ["/v1/responses", undefined, `Bearer ${TOKEN}`],
};

/**
 * One run of the pinned pi on `provider` with `env` added to the engine's: the command's output,
 * as printed.
 */
async function liveRun(env: Record<string, string>, provider: StandIn = "anthropic") {
  const req = tempRunRequest({ runAs: RUN_AS, instructions: "" });
  made.push(req);
  asComputerRun(req);
  Object.assign(req.env, env);
  req.workdir = join(req.home, "agent");
  mkdirSync(req.workdir);
  const keyFile = join(req.runDir, "pi-key", "key.json");
  const model = await fakeModel(provider, COMMAND, keyFile);
  req.modelProxy = { url: model.url, token: TOKEN };
  const asked = permissions(false);
  const harness = createPiHarness({
    bin: BIN,
    node: process.execPath,
    provider,
    harnessRoot: dirname(BIN),
    approvals: "ask",
    permissions: asked,
    space: testSpace(),
    log: createMemoryLogger(),
    settleMs: 1000,
  });
  const local = createLocalLauncher();
  const unbind = bindRunLauncher({
    ...local,
    spawn: (spec) => local.spawn({ ...spec, as: { kind: "run", runAs: null } }),
  });
  let events;
  try {
    ({ events } = await collectRun(await harness.start(req)));
  } finally {
    unbind();
  }
  expect(events.at(-1), JSON.stringify(events)).toMatchObject({
    kind: "result",
    ok: true,
    text: "Done.",
  });
  expect(asked.allowedLog.map((r) => r.toolName)).toEqual(["bash"]);

  // pi's own model calls work: both reached the stand-in and carried the token, set by the gate
  // over the placeholder; the key file was gone before the first one.
  expect(model.seen.map((s) => [s.path, s.apiKey, s.authorization, s.keyFileThere])).toEqual([
    [...OWN_REQUEST[provider], false],
    [...OWN_REQUEST[provider], false],
  ]);
  const result = toolResults(model.seen[1]!.body);
  // The run's folders went with it, the key file's too.
  expect(existsSync(join(req.runDir, "pi-key"))).toBe(false);
  return { result, out: printed(result) };
}

/** What the command prints when pi's token is nowhere it could read. */
const NOWHERE = {
  OWN_ENV: "0",
  // The parent is pi (it names its process "pi"): the check below would prove nothing otherwise.
  PARENT: "pi",
  PI_ENVIRON: "0",
  ANY_ENVIRON: "0",
};

describe.skipIf(!BIN)("pi (pinned CLI): the run's model credential (#367)", () => {
  it("a command finds the proxy's token nowhere (its env, pi's /proc environ, any process's); both model requests carry it", async () => {
    const { result, out } = await liveRun({});
    expect(out, result).toEqual({ ...Object.fromEntries(VARS.map((v) => [v, "-"])), ...NOWHERE });
    expect(result).not.toContain(PREFIX);
  }, 90_000);
});

describe.skipIf(!BIN)(
  "pi (pinned CLI): a granted OpenRouter key through the credential proxy (#417)",
  () => {
    it("the command gets the three OPENROUTER_* variables; a key that is no proxy token is dropped; pi's token is still nowhere", async () => {
      const base = "http://127.0.0.1:4423/cred/0123456789abcdef/v1";
      const granted = {
        OPENROUTER_BASE_URL: base,
        OPENROUTER_API_BASE: base,
        OPENROUTER_API_KEY: `polvo-cred-${"5e".repeat(32)}`,
      };
      // Not a proxy token: a provider key in the engine's env must never reach the command.
      const { result, out } = await liveRun({
        ...granted,
        OPENAI_API_KEY: "sk-not-a-proxy-token-417",
      });
      expect(out, result).toEqual({
        ...Object.fromEntries(VARS.map((v) => [v, "-"])),
        ...granted,
        ...NOWHERE,
      });
      expect(result).not.toContain(PREFIX);
      expect(result).not.toContain("sk-not-a-proxy-token-417");
    }, 90_000);

    it("on pi's OpenAI provider, a granted OpenAI key's OPENAI_* variables reach the command and do not move pi's own calls", async () => {
      // A loopback port nothing listens on: had pi taken its base URL from these, both of its
      // requests would fail there instead of reaching the stand-in.
      const dead = await new Promise<number>((resolve) => {
        const probe = createServer().listen(0, "127.0.0.1", () => {
          const { port } = probe.address() as AddressInfo;
          probe.close(() => resolve(port));
        });
      });
      const base = `http://127.0.0.1:${dead}/cred/0123456789abcdef/v1`;
      const granted = {
        OPENAI_BASE_URL: base,
        OPENAI_API_BASE: base,
        OPENAI_API_KEY: `polvo-cred-${"a7".repeat(32)}`,
      };
      // liveRun asserts both model requests reached the stand-in at /v1/responses with pi's own
      // token as the bearer, not the granted key's token.
      const { result, out } = await liveRun(granted, "openai");
      expect(out, result).toEqual({
        ...Object.fromEntries(VARS.map((v) => [v, "-"])),
        ...granted,
        ...NOWHERE,
      });
      expect(result).not.toContain(PREFIX);
    }, 90_000);
  },
);
