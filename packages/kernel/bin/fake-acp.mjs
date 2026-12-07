#!/usr/bin/env node
// A stand-in for an ACP agent: a scripted JSON-RPC 2.0 peer over stdio, one message per line.
// Plain Node, no dependency. Driven by env, like fake-cli.mjs, which an adapter passes through
// from RunRequest.env.
//
//   FAKE_ACP_SCRIPT    path of a JSON file, the script (required). Shape in the kernel README.
//   FAKE_ACP_RECORD    every message received is appended there as one JSON line, after a first
//                      line {argv, env, cwd}. Tests assert on it.
//   FAKE_ACP_PIDFILE   a `hang` step writes "<pid>\n<child pid>\n" there.
//
// It answers initialize, session/new, session/load, session/resume, session/set_mode,
// session/set_config_option and session/prompt, and takes session/cancel. A session/prompt plays
// the script's `turn`. When its stdin ends it exits 0, unless a `hang` step is holding it.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const env = process.env;
const fail = (code, text) => {
  process.stderr.write(`fake-acp: ${text}\n`);
  process.exit(code);
};
if (!env.FAKE_ACP_SCRIPT) fail(64, "FAKE_ACP_SCRIPT is not set");
const script = JSON.parse(readFileSync(env.FAKE_ACP_SCRIPT, "utf8"));
const record = (value) => {
  if (env.FAKE_ACP_RECORD) appendFileSync(env.FAKE_ACP_RECORD, `${JSON.stringify(value)}\n`);
};
record({ argv: process.argv.slice(2), env, cwd: process.cwd() });

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const reply = (id, result) => send({ id, result });
const replyError = (id, error) => send({ id, error });
const notify = (update) =>
  send({ method: "session/update", params: { sessionId: state.sessionId, update } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const modes = script.modes ?? ["default"];
const models = script.models ?? [];
const state = {
  sessionId: script.sessionId ?? "sess-1",
  mode: script.startMode ?? modes[0],
  config: models.length ? { model: models[0] } : {},
  cancelled: false,
  hanging: false,
};

// --- the agent's own requests (session/request_permission) ---------------------------------

let nextId = 0;
const pending = new Map();
function request(method, params) {
  nextId += 1;
  const id = script.stringIds ? String(nextId) : nextId;
  send({ id, method, params });
  return new Promise((resolve) => pending.set(String(id), resolve));
}

// --- session state as ACP reports it --------------------------------------------------------

const modeState = () => ({
  currentModeId: state.mode,
  availableModes: modes.map((id) => ({ id, name: id })),
});
const configOptions = () =>
  Object.entries(state.config).map(([id, value]) => ({
    id,
    name: id,
    type: "select",
    currentValue: value,
    options: (id === "model" ? models : [value]).map((v) => ({ value: v, name: v })),
  }));
const sessionState = () => ({
  modes: modeState(),
  ...(models.length
    ? {
        models: {
          currentModelId: state.config.model,
          availableModels: models.map((modelId) => ({ modelId, name: modelId })),
        },
      }
    : {}),
  configOptions: configOptions(),
});

const AUTH_REQUIRED = { code: -32000, message: "Authentication required" };
/** A scripted error for `method` (`errors` in the script), or the sign-in refusal. */
function scriptedError(method) {
  const own = script.errors?.[method];
  if (own) return own;
  const authMethods = ["session/new", "session/load", "session/resume"];
  return script.authRequired && authMethods.includes(method) ? AUTH_REQUIRED : null;
}

function afterLoad() {
  state.mode = script.modeAfterLoad ?? script.startMode ?? modes[0];
  if (script.modelAfterLoad) state.config.model = script.modelAfterLoad;
}

// --- the turn -------------------------------------------------------------------------------

/** Plays `steps`; returns the prompt's answer, or null when the turn already answered. */
async function play(steps) {
  for (const step of steps) {
    if (state.cancelled) return { stopReason: "cancelled" };
    if (step.update) notify(step.update);
    else if (step.raw !== undefined) process.stdout.write(`${step.raw}\n`);
    else if (step.sleepMs !== undefined) await sleep(step.sleepMs);
    else if (step.permission) {
      const answer = await askPermission(step);
      if (answer) return answer;
    } else if (step.hang) await hang();
    else if (step.exit !== undefined) {
      if (step.stderr) process.stderr.write(`${step.stderr}\n`);
      process.exit(step.exit);
    } else if (step.error) return { error: step.error };
    else if (step.stop) {
      return { stopReason: step.stop, ...(step.usage ? { usage: step.usage } : {}), ...(step.meta ? { _meta: step.meta } : {}) };
    }
  }
  return null;
}

async function askPermission(step) {
  const res = await request("session/request_permission", {
    sessionId: state.sessionId,
    ...step.permission,
  });
  const outcome = res?.result?.outcome;
  const picked = outcome?.outcome === "selected" ? outcome.optionId : null;
  if (step.expectOption !== undefined && picked !== step.expectOption)
    fail(9, `permission answered ${JSON.stringify(outcome)}, expected ${step.expectOption}`);
  const option = step.permission.options?.find((o) => o.optionId === picked);
  const allowed = option?.kind === "allow_once" || option?.kind === "allow_always";
  return play((allowed ? step.onAllow : step.onReject) ?? []);
}

async function hang() {
  state.hanging = true;
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  if (env.FAKE_ACP_PIDFILE) writeFileSync(env.FAKE_ACP_PIDFILE, `${process.pid}\n${child.pid}\n`);
  await new Promise(() => {});
}

async function prompt(id) {
  state.cancelled = false;
  const answer = (await play(script.turn ?? [])) ?? { stopReason: "end_turn" };
  if (state.cancelled) reply(id, { stopReason: "cancelled" });
  else if (answer.error) replyError(id, answer.error);
  else reply(id, answer);
}

// --- dispatch -------------------------------------------------------------------------------

function setMode(id, params) {
  reply(id, {});
  if (!script.ignoreSetMode) state.mode = params.modeId;
  // ACP reports the mode in an update; "none" leaves the host waiting, for its timeout.
  if (script.modeReply !== "none")
    notify({ sessionUpdate: "current_mode_update", currentModeId: state.mode });
}

function setConfig(id, params) {
  // `configEcho`: the agent takes a value under another name (an alias for a full id, or not).
  state.config[params.configId] = script.configEcho?.[params.value] ?? params.value;
  reply(id, { configOptions: configOptions() });
}

const handlers = {
  initialize: (id) =>
    reply(id, {
      protocolVersion: script.protocolVersion ?? 1,
      agentCapabilities: script.capabilities ?? {},
      agentInfo: script.agentInfo ?? { name: "fake", version: "1.0.0" },
      authMethods: [],
    }),
  "session/new": (id) => reply(id, { sessionId: state.sessionId, ...sessionState() }),
  "session/load": (id, params) => {
    state.sessionId = params.sessionId;
    afterLoad();
    reply(id, sessionState());
  },
  "session/resume": (id, params) => {
    state.sessionId = params.sessionId;
    afterLoad();
    reply(id, sessionState());
  },
  "session/set_mode": setMode,
  "session/set_config_option": setConfig,
  "session/prompt": (id) => void prompt(id),
};

function onMessage(message) {
  if (message.method === undefined) {
    // An answer to one of our own requests.
    pending.get(String(message.id))?.(message);
    pending.delete(String(message.id));
    return;
  }
  if (message.method === "session/cancel") {
    state.cancelled = true;
    return;
  }
  if (message.id === undefined) return; // another notification
  const error = scriptedError(message.method);
  if (error) return replyError(message.id, error);
  const handler = handlers[message.method];
  if (!handler) return replyError(message.id, { code: -32601, message: "Method not found" });
  handler(message.id, message.params ?? {});
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return fail(65, "a line that is not JSON");
  }
  record(message);
  onMessage(message);
});
rl.on("close", () => {
  if (!state.hanging) process.exit(0);
});
