// polvo's extension for pi: the permission gate, loaded with `-e <runDir>/pi-ext/gate.mjs` after
// `builtin:mcp`, so it sees each call last. pi has no approval gate of its own; this one sends
// every call of pi's own tools to the host (`ctx.ui.confirm`, an RPC `extension_ui_request` the
// driver answers through `decidePiPermission`) and allows polvo's tools by the run's grant. It
// fails closed: anything but a strict `true` from the host blocks the call.
//
// It also holds the run's model credential, so pi's commands never see it (#367): an agent may use
// a key, never read it. The host writes the credential's request headers to a key file, never to
// pi's env (a command could read pi's env from `/proc/<pid>/environ` all run long, even after a
// `delete process.env.X`); the gate reads the file when pi loads it, before any command can run,
// removes it, and sets those headers on every model request (`before_provider_headers`) over the
// placeholder key models.json gives pi. It drops every model credential variable from pi's env too,
// so pi's `bash` (which hands its commands `process.env`) passes none on. Anything wrong with the
// file (missing, unreadable, not removable) fails closed: the request goes out with the placeholder
// and the provider or the model proxy refuses it.
//
// One exception (#417): `OPENROUTER_API_KEY` and `OPENAI_API_KEY` stay when they hold exactly a
// credential proxy token (`polvo-cred-<64 hex>`), which the engine sets for a key granted to the
// agent, next to the base URLs on the proxy. That token is the run's to use and no key; pi's own
// credential never is one (it is the model proxy's run token or a provider key, and comes through
// the key file), and pi never sends a token it finds there: models.json names pi's key and base
// URL, and the gate's headers replace the key on every request (that the base URL variables do not
// move pi's own calls is read from pi 1.8.0's source; test/live/credential.test.ts checks it on the
// OpenAI provider). Any other value is dropped.
//
// Plain JavaScript with no imports, so it runs as written on pi's own Node and does not depend on
// pi's extension types, which change in minor releases (`node:fs` comes from Node itself, through
// `process.getBuiltinModule`, Node 22.3+; pi 1.8.0 needs 22.19). The file is the host's (0640), in
// a folder the run user can only read, so the run cannot change it. What it reads from pi's env:
//   POLVO_ALLOWED_APP_TOOLS  polvo's tools granted to the run, comma-separated (never `permission`)
//   POLVO_SESSION_CWD        pinned as the cwd in pi's system prompt, so the prompt (and the
//                            model's prompt cache) does not change with the run's folder path
//   POLVO_GATE_KEY_FILE      the key file: `{"headers": {"<name>": "<value>", ...}}`

import { CREDENTIAL_PROXY_SPECS, CREDENTIAL_PROXY_TOKEN_PATTERN } from "@polvo/base";

import { PI_PROVIDERS, PI_PROXY_TOKEN_ENV } from "./providers.js";

/** The confirm title the driver answers as a gate request; any other confirm is cancelled. */
export const GATE_TITLE = "polvo-gate";
/**
 * The select title the gate asks, after a refusal, for the host's reason (#501): a confirm carries
 * only yes or no. The one option is the call's id; the answer's value is the reason, or the dialog
 * is cancelled when the host has none.
 */
export const GATE_WHY_TITLE = "polvo-gate-why";
/** The file's name in the run's extension folder. */
export const GATE_FILE = "gate.mjs";
export const GATE_ALLOWED_TOOLS_ENV = "POLVO_ALLOWED_APP_TOOLS";
export const GATE_CWD_ENV = "POLVO_SESSION_CWD";
export const GATE_KEY_FILE_ENV = "POLVO_GATE_KEY_FILE";
const CREDENTIAL_KEY_VARS = new Set(Object.values(CREDENTIAL_PROXY_SPECS).map((s) => s.apiKeyVar));
const PROVIDER_KEY_VARS = Object.values(PI_PROVIDERS).map((p) => p.envKey);
/**
 * Key variables a granted key's credential proxy token may be in (#417): the gate keeps each that
 * holds exactly such a token, and drops it otherwise.
 */
export const GATE_PROXIED_ENV: readonly string[] = PROVIDER_KEY_VARS.filter((v) =>
  CREDENTIAL_KEY_VARS.has(v),
);
/** The variables that can carry a model credential and never a proxy token: always dropped. */
export const GATE_DROPPED_ENV: readonly string[] = [
  PI_PROXY_TOKEN_ENV,
  ...PROVIDER_KEY_VARS.filter((v) => !CREDENTIAL_KEY_VARS.has(v)),
];

/** What the gate sends the host for one call (the confirm's message, as JSON). */
export interface GateCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

const SOURCE = `// polvo's permission gate for pi. Written by polvo for this run; changes are not kept.
const PREFIX = "mcp__polvo__";
const GATE_TITLE = ${JSON.stringify(GATE_TITLE)};
const GATE_WHY_TITLE = ${JSON.stringify(GATE_WHY_TITLE)};
const allowed = new Set(
  String(process.env[${JSON.stringify(GATE_ALLOWED_TOOLS_ENV)}] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "permission"),
);
const cwd = process.env[${JSON.stringify(GATE_CWD_ENV)}] || "";
const KEY_FILE_ENV = ${JSON.stringify(GATE_KEY_FILE_ENV)};
const DROPPED = ${JSON.stringify(GATE_DROPPED_ENV)};
// Kept only when they hold exactly a credential proxy token (a key granted to the agent).
const PROXIED = ${JSON.stringify(GATE_PROXIED_ENV)};
const PROXY_TOKEN = ${CREDENTIAL_PROXY_TOKEN_PATTERN.toString()};

// The key file's headers, or null; the file is removed either way, and pi's env loses every
// variable that can carry a credential, but a proxy token. A file that stays is not used: the run
// could read it.
function takeKey() {
  const path = process.env[KEY_FILE_ENV] || "";
  for (const name of [KEY_FILE_ENV, ...DROPPED]) delete process.env[name];
  for (const name of PROXIED) if (!PROXY_TOKEN.test(String(process.env[name] ?? ""))) delete process.env[name];
  const fs = path && typeof process.getBuiltinModule === "function" ? process.getBuiltinModule("node:fs") : null;
  if (!fs) return null;
  let headers = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path, "utf8"));
    const h = parsed && typeof parsed === "object" ? parsed.headers : null;
    if (h && typeof h === "object" && !Array.isArray(h)) {
      const entries = Object.entries(h);
      if (entries.length > 0 && entries.every(([, v]) => typeof v === "string" && v)) headers = h;
    }
  } catch {
    headers = null;
  }
  try {
    fs.unlinkSync(path);
  } catch (err) {
    if (!err || err.code !== "ENOENT") return null;
  }
  return headers;
}

export default function polvoGate(pi) {
  const key = takeKey();
  if (key) {
    const names = new Set(Object.keys(key).map((k) => k.toLowerCase()));
    pi.on("before_provider_headers", (event) => {
      const headers = event?.headers;
      if (!headers || typeof headers !== "object") return;
      for (const name of Object.keys(headers)) if (names.has(name.toLowerCase())) delete headers[name];
      Object.assign(headers, key);
    });
  }
  pi.on("tool_call", async (event, ctx) => {
    const name = String(event?.toolName ?? "");
    if (name.startsWith(PREFIX))
      return allowed.has(name.slice(PREFIX.length))
        ? undefined
        : { block: true, reason: "polvo did not give this run that tool." };
    let ok = false;
    try {
      const message = JSON.stringify({ toolCallId: event.toolCallId, toolName: name, input: event.input });
      ok = (await ctx.ui.confirm(GATE_TITLE, message)) === true;
    } catch {
      ok = false;
    }
    if (ok) return undefined;
    // The model reads this as the tool's error: say why, so it can change course and go on.
    let why = "";
    try {
      const answer = await ctx.ui.select(GATE_WHY_TITLE, [String(event.toolCallId)]);
      if (typeof answer === "string") why = answer.trim();
    } catch {
      why = "";
    }
    var reason = "polvo refused this tool call.";
    if (why) {
      reason =
        why.indexOf("the owner refused") === 0 || why.indexOf("polvo refused") === 0
          ? why
          : "polvo refused this tool call: " + why;
    }
    return { block: true, reason: reason };
  });
  if (cwd)
    pi.on("before_agent_start", (event) => {
      const options = event?.systemPromptOptions;
      if (options && typeof options === "object") options.cwd = cwd;
    });
}
`;

/** The gate's source, as written to `gate.mjs`. */
export function gateExtensionSource(): string {
  return SOURCE;
}
