// A scripted stand-in for pi 1.8.0's CLI, for the harness and conformance tests: no model, no
// network. It speaks what the plugin uses of `--mode rpc` (get_state, prompt, get_session_stats,
// clear_queue, abort, extension_ui_request/response), `auth check --provider <p> --json` and
// `--version`. It loads the `-e` extensions it is given (polvo's gate) with a small `pi.on` and
// `ctx.ui.confirm` shaped like pi's, so the gate runs as written.
//
// Env (set by the test in the run's env):
//   FAKE_PI_SCENARIO  reply (default) | tool | error | crash | hang | mcp_error | dialog | handled
//                     | refuse_prompt | compacted | no_state
//   FAKE_PI_TOOL      tool scenario: the tool name (default bash); FAKE_PI_TOOL_INPUT its input (JSON)
//   FAKE_PI_RECORD    a JSON-lines file: `{ argv, env, cwd }` first, then what happened (after the
//                     extensions load: `{ loaded: { commandEnv, requestHeaders, keyFileLeft } }`;
//                     each prompt's text: `{ prompt }`)
import { appendFileSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const env = process.env;
const record = (rec) => {
  if (env.FAKE_PI_RECORD) appendFileSync(env.FAKE_PI_RECORD, `${JSON.stringify(rec)}\n`);
};
record({ argv, env: { ...env }, cwd: process.cwd() });

const flag = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const all = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));

if (argv.includes("--version")) {
  process.stdout.write("1.8.0\n");
  process.exit(0);
}

if (argv[0] === "auth" || argv.includes("auth")) {
  const provider = flag("--provider");
  const keys = {
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    openrouter: "OPENROUTER_API_KEY",
  };
  const key = keys[provider];
  if (!key) {
    process.stdout.write(
      `${JSON.stringify({ status: "not_ready", provider, reason: "provider_not_found" })}\n`,
    );
    process.exit(1);
  }
  if (env[key]) {
    process.stdout.write(`${JSON.stringify({ status: "ready", provider, authType: "api_key" })}\n`);
    process.exit(0);
  }
  process.stdout.write(
    `${JSON.stringify({ status: "not_ready", provider, reason: "credentials_not_configured" })}\n`,
  );
  process.exit(1);
}

if (flag("--mode") !== "rpc") {
  process.stderr.write("fake pi: only --mode rpc, auth check and --version\n");
  process.exit(2);
}

const scenario = env.FAKE_PI_SCENARIO || "reply";
const out = (rec) => process.stdout.write(`${JSON.stringify(rec)}\n`);

// The session file, as pi 1.8.0 reports it in get_state.
const sessionDir = flag("--session-dir");
let sessionFile;
if (argv.includes("--no-session")) sessionFile = undefined;
else if (flag("--session")) sessionFile = resolve(flag("--session"));
else if (flag("--fork")) {
  sessionFile = join(sessionDir, `fork-${process.pid}.jsonl`);
  copyFileSync(flag("--fork"), sessionFile);
} else sessionFile = join(sessionDir, `2026-12-07T00-00-00_${process.pid}.jsonl`);
const keepSession = (line) => {
  if (!sessionFile) return;
  mkdirSync(sessionDir ?? ".", { recursive: true });
  if (!existsSync(sessionFile)) writeFileSync(sessionFile, "");
  appendFileSync(sessionFile, `${JSON.stringify(line)}\n`);
};

// Extensions: `-e <file>`, never `builtin:*` (the fake has no MCP client).
const handlers = new Map();
const piApi = {
  on(event, handler) {
    if (!handlers.has(event)) handlers.set(event, []);
    handlers.get(event).push(handler);
  },
};
const keyFile = env.POLVO_GATE_KEY_FILE;
for (const ext of all("-e")) {
  if (ext.startsWith("builtin:")) continue;
  const mod = await import(pathToFileURL(resolve(ext)).href);
  mod.default(piApi);
}

// What pi 1.8.0 does next with the gate loaded: its commands get `process.env` as it is now
// (`getShellEnv`), and a model request carries models.json's key, then the gate's headers
// (`before_provider_headers`, handlers mutate the headers in place).
const requestHeaders = { "x-api-key": "polvo-gate-sets-the-key" };
for (const handler of handlers.get("before_provider_headers") ?? [])
  await handler({ type: "before_provider_headers", headers: requestHeaders }, {});
record({
  loaded: {
    commandEnv: { ...process.env },
    requestHeaders,
    keyFileLeft: keyFile ? existsSync(keyFile) : null,
  },
});

let uiId = 0;
const dialogs = new Map();
const ask = (method, fields) =>
  new Promise((done) => {
    const id = `ui-${++uiId}`;
    dialogs.set(id, done);
    out({ type: "extension_ui_request", id, method, ...fields });
  });
const ctx = {
  ui: {
    confirm: async (title, message) => {
      const r = await ask("confirm", { title, message });
      return r.cancelled ? false : r.confirmed === true;
    },
  },
};

const assistant = (text, stopReason = "stop", extra = {}) => ({
  role: "assistant",
  content: text ? [{ type: "text", text }] : [],
  usage: { input: 120, output: 30, cacheRead: 10, cacheWrite: 0 },
  stopReason,
  ...extra,
});

function say(text, stopReason, extra) {
  out({ type: "message_start", message: { role: "assistant", content: [] } });
  if (text)
    out({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
    });
  const m = assistant(text, stopReason, extra);
  out({ type: "message_end", message: m });
  keepSession(m);
}

async function runTool() {
  const toolName = env.FAKE_PI_TOOL || "bash";
  const input = env.FAKE_PI_TOOL_INPUT
    ? JSON.parse(env.FAKE_PI_TOOL_INPUT)
    : { command: "echo hi" };
  const toolCallId = "tool-1";
  out({ type: "tool_execution_start", toolCallId, toolName, args: input });
  let blocked = null;
  for (const h of handlers.get("tool_call") ?? []) {
    const r = await h({ type: "tool_call", toolCallId, toolName, input }, ctx);
    if (r?.block) {
      blocked = r.reason ?? "blocked";
      break;
    }
  }
  record({ gate: blocked ? "blocked" : "allowed", toolName });
  out({
    type: "tool_execution_end",
    toolCallId,
    toolName,
    result: { content: [{ type: "text", text: blocked ?? "hi" }] },
    isError: Boolean(blocked),
  });
}

let running = false;
async function prompt(cmd) {
  out({
    id: cmd.id,
    type: "response",
    command: "prompt",
    success: true,
    data: { disposition: scenario === "handled" ? "handled" : "started" },
  });
  if (scenario === "handled") return;
  if (scenario === "crash") {
    process.stderr.write("boom\n");
    process.exit(3);
  }
  running = true;
  const options = { cwd: process.cwd() };
  for (const h of handlers.get("before_agent_start") ?? [])
    await h({ type: "before_agent_start", systemPromptOptions: options }, ctx);
  record({ cwdInPrompt: options.cwd });
  record({ prompt: cmd.message });
  out({ type: "agent_start" });
  out({ type: "turn_start" });
  out({
    type: "message_start",
    message: { role: "user", content: [{ type: "text", text: cmd.message }] },
  });
  out({
    type: "message_end",
    message: { role: "user", content: [{ type: "text", text: cmd.message }] },
  });
  keepSession({ role: "user", text: cmd.message });
  if (scenario === "hang") return;
  if (scenario === "dialog") {
    const r = await ask("select", { title: "Pick one", options: ["a", "b"] });
    record({ dialog: r });
  }
  if (scenario === "tool") {
    say("", "toolUse");
    await runTool();
    out({ type: "turn_end" });
    out({ type: "turn_start" });
  }
  if (scenario === "error") say("", "error", { errorMessage: "the model refused" });
  else say(scenario === "tool" ? "Done." : "Hello from pi.");
  out({ type: "turn_end" });
  out({ type: "agent_end" });
  if (scenario === "compacted") {
    out({ type: "compaction_start", reason: "threshold" });
    out({
      type: "compaction_end",
      reason: "threshold",
      result: { tokensBefore: 180000, summary: "s" },
    });
  }
  running = false;
  out({ type: "agent_settled" });
}

let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let nl;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (line.trim()) void handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
// pi takes SIGTERM as an orderly shutdown: what it already received is still handled.
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 100));

async function handle(cmd) {
  record({ cmd });
  switch (cmd.type) {
    case "get_state":
      // Started (a fork's copy already written), but never answers: the driver's setup times out.
      if (scenario === "no_state") return;
      if (scenario === "mcp_error")
        out({
          type: "extension_ui_request",
          id: "n-1",
          method: "notify",
          notifyType: "error",
          message: "MCP failed to load: connect ECONNREFUSED",
        });
      out({
        id: cmd.id,
        type: "response",
        command: "get_state",
        success: true,
        data: { sessionFile, sessionId: "fake", isStreaming: running },
      });
      return;
    case "prompt":
      if (scenario === "refuse_prompt") {
        out({
          id: cmd.id,
          type: "response",
          command: "prompt",
          success: false,
          error: "No API key found for anthropic",
        });
        return;
      }
      return prompt(cmd);
    case "get_session_stats": {
      const tokens = scenario === "compacted" ? null : 4321;
      out({
        id: cmd.id,
        type: "response",
        command: "get_session_stats",
        success: true,
        data: {
          sessionFile,
          contextUsage: { tokens, contextWindow: 200000, percent: tokens === null ? null : 2 },
        },
      });
      return;
    }
    case "clear_queue":
      out({
        id: cmd.id,
        type: "response",
        command: "clear_queue",
        success: true,
        data: { steering: [], followUp: [] },
      });
      return;
    case "abort":
      // pi answers abort only once the run settled.
      if (running) {
        running = false;
        out({ type: "agent_end" });
        out({ type: "agent_settled", aborted: true });
      }
      out({ id: cmd.id, type: "response", command: "abort", success: true });
      return;
    case "extension_ui_response": {
      const done = dialogs.get(cmd.id);
      dialogs.delete(cmd.id);
      done?.(cmd);
      return;
    }
    default:
      out({
        id: cmd.id,
        type: "response",
        command: cmd.type,
        success: false,
        error: `fake pi: ${cmd.type} not scripted`,
      });
  }
}
