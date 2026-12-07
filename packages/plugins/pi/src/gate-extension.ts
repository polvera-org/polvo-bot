// polvo's extension for pi: the permission gate, loaded with `-e <runDir>/pi-ext/gate.mjs` after
// `builtin:mcp`, so it sees each call last. pi has no approval gate of its own; this one sends
// every call of pi's own tools to the host (`ctx.ui.confirm`, an RPC `extension_ui_request` the
// driver answers through `decidePiPermission`) and allows polvo's tools by the run's grant. It
// fails closed: anything but a strict `true` from the host blocks the call.
//
// Plain JavaScript with no imports, so it runs as written on pi's own Node and does not depend on
// pi's extension types, which change in minor releases. The file is the host's (0640), in a folder
// the run user can only read, so the run cannot change it. What it reads from pi's env:
//   POLVO_ALLOWED_APP_TOOLS  polvo's tools granted to the run, comma-separated (never `permission`)
//   POLVO_SESSION_CWD        pinned as the cwd in pi's system prompt, so the prompt (and the
//                            model's prompt cache) does not change with the run's folder path

/** The confirm title the driver answers as a gate request; any other confirm is cancelled. */
export const GATE_TITLE = "polvo-gate";
/** The file's name in the run's extension folder. */
export const GATE_FILE = "gate.mjs";
export const GATE_ALLOWED_TOOLS_ENV = "POLVO_ALLOWED_APP_TOOLS";
export const GATE_CWD_ENV = "POLVO_SESSION_CWD";

/** What the gate sends the host for one call (the confirm's message, as JSON). */
export interface GateCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

const SOURCE = `// polvo's permission gate for pi. Written by polvo for this run; changes are not kept.
const PREFIX = "mcp__polvo__";
const GATE_TITLE = ${JSON.stringify(GATE_TITLE)};
const allowed = new Set(
  String(process.env[${JSON.stringify(GATE_ALLOWED_TOOLS_ENV)}] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "permission"),
);
const cwd = process.env[${JSON.stringify(GATE_CWD_ENV)}] || "";

export default function polvoGate(pi) {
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
    return ok ? undefined : { block: true, reason: "polvo refused this tool call." };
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
