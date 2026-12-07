// The duplex driver of one `pi --mode rpc` run, for `runHarnessDuplex`. pi 1.8.0's protocol
// (`docs/rpc*.md` of the pinned package): LF-only JSONL both ways (the kernel's `linesOf` splits
// on `\n` only, so U+2028 inside a string is safe); commands with an `id` get a `response` with the
// same id; events stream without one; `extension_ui_request`s are pi asking its "user", here polvo.
//
// The run, in order:
//   get_state       within SETUP_TIMEOUT_MS: the session file, reported as the conversation id
//                   (its path under the sessions folder) before any text, unless a fork or none
//   prompt          the run's context and prompt as one message, its images alongside
//   events          mapped by stream.ts while gate requests are answered through permissions.ts
//   agent_settled   the end: get_session_stats (bounded) for the context, then the one result
// Output is read the whole time, never paused, so pi never stalls on a full pipe. Cancel writes
// `clear_queue` then `abort` and does not wait: abort's response comes only after pi settles, and
// the kernel kills the process group after its grace anyway.
import { realpath, stat, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { SETUP_TIMEOUT_MS } from "@polvo/acp";
import { errorMessage, isRecord } from "@polvo/base";
import type { HarnessEvent, Logger, RunRequest } from "@polvo/kernel";
import type { HarnessTransport } from "@polvo/kernel/harness";

import { conversationIdOf } from "./files.js";
import { GATE_TITLE } from "./gate-extension.js";
import { decidePiPermission, parseGateCall, type PiPermissionInput } from "./permissions.js";
import { createPiStreamState, mapPiEvent } from "./stream.js";

/** How long `get_session_stats` may take once the run settled: the result waits for it. */
export const STATS_TIMEOUT_MS = 5_000;
/** One image attachment sent with the prompt, at most. */
export const PI_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** pi's `ImageContent`, as the `prompt` command takes it. */
export interface PiImage {
  type: "image";
  data: string;
  mimeType: string;
}

export interface PiDriverOptions {
  req: RunRequest;
  sessionsDir: string;
  /**
   * `report`: the session is the run's conversation, its id reported. `fork`: a copy whose file
   * goes once the run ends, never reported. `none`: `--no-session`, no file at all.
   */
  session: "report" | "fork" | "none";
  /** The prompt as sent: the run's context and prompt (`withRunContext`). */
  message: string;
  images: PiImage[];
  /** Polvo's tools are on: pi failing to load them stops the run. */
  mcpOn: boolean;
  /** What the gate's answers need besides the call and the run's state. */
  permissions: Omit<PiPermissionInput, "call" | "ready" | "req">;
  /** The session file pi opened, once known (the harness removes a fork's). */
  onSessionFile?(path: string): void;
  log?: Logger;
  setupTimeoutMs?: number;
  statsTimeoutMs?: number;
}

export interface PiDriver {
  drive(transport: HarnessTransport, emit: (ev: HarnessEvent) => void): Promise<void>;
  /** Synchronous, once: answers held gate requests, then `clear_queue` and `abort`. */
  onCancel(): void;
}

type Rec = Record<string, unknown>;
type Reply = { ok: true; data: Rec } | { ok: false; kind: "error" | "timeout" | "closed"; message: string };

/** Requests that only inform; pi waits for no answer. */
const FIRE_AND_FORGET = new Set(["notify", "setStatus", "setWidget", "setTitle", "set_editor_text"]);

const firstLine = (s: string) => s.split("\n")[0]!.trim();

/**
 * Whether a notice says polvo's tools did not load: an error about MCP or polvo, or pi 1.8.0's
 * one startup warning listing the servers that failed, naming polvo's (`reportProblems` in its
 * MCP extension: "MCP servers need attention:\n  polvo: failed ...").
 */
function toolsFailed(n: Rec, server: string): boolean {
  const message = typeof n.message === "string" ? n.message : "";
  if (n.notifyType === "error") return /\bmcp\b|polvo/i.test(message);
  if (n.notifyType === "warning" && /^MCP servers need attention/.test(message))
    return message.split("\n").some((l) => l.trim().startsWith(`${server}:`));
  return false;
}

export function createPiDriver(o: PiDriverOptions): PiDriver {
  const { req } = o;
  const log = o.log;
  let transport: HarnessTransport | null = null;
  let emit: (ev: HarnessEvent) => void = () => {};
  let nextId = 0;
  const pending = new Map<string, (r: Reply) => void>();
  /** Gate requests not answered yet: cancel answers them, so an aborting pi never waits on one. */
  const openGates = new Set<string>();
  let ready = false;
  let failed = false;
  let cancelled = false;
  let closed = false;
  let settle: (result: HarnessEvent | null) => void = () => {};
  const settled = new Promise<HarnessEvent | null>((r) => (settle = r));
  const state = createPiStreamState({ runId: req.runId, workdir: req.workdir });

  const write = (rec: Rec) => transport?.write(JSON.stringify(rec));

  function call(type: string, extra: Rec, timeoutMs: number): Promise<Reply> {
    if (closed) return Promise.resolve({ ok: false, kind: "closed", message: "pi has gone" });
    const id = `polvo-${++nextId}`;
    return new Promise<Reply>((done) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        done({ ok: false, kind: "timeout", message: `pi did not answer ${type} in ${timeoutMs} ms` });
      }, timeoutMs);
      pending.set(id, (r) => {
        clearTimeout(timer);
        pending.delete(id);
        done(r);
      });
      write({ id, type, ...extra });
    });
  }

  function fatal(message: string, o2: { retry?: boolean; kill?: boolean } = {}): void {
    if (failed || cancelled) return;
    failed = true;
    ready = false;
    emit({ kind: "error", message, fatal: true, ...(o2.retry === false ? { retry: false as const } : {}) });
    if (o2.kill) void transport?.kill();
    settle(null);
  }

  function answerUi(id: string, answer: Rec): void {
    openGates.delete(id);
    write({ type: "extension_ui_response", id, ...answer });
  }

  async function onGate(id: string, message: unknown): Promise<void> {
    openGates.add(id);
    const call = parseGateCall(message);
    let allow = false;
    if (call) {
      const d = await decidePiPermission({ ...o.permissions, req, call, ready: () => ready });
      allow = d.allow;
      if (!d.allow) log?.info({ runId: req.runId, tool: call.toolName, why: d.message }, "pi tool call refused");
    }
    // Cancel answered it meanwhile: never a second answer.
    if (openGates.has(id)) answerUi(id, { confirmed: allow });
  }

  function onUi(msg: Rec): void {
    const id = typeof msg.id === "string" ? msg.id : null;
    const method = typeof msg.method === "string" ? msg.method : "";
    if (method === "notify") {
      if (o.mcpOn && toolsFailed(msg, req.mcp?.name ?? "polvo"))
        fatal(`pi could not load polvo's tools (${firstLine(String(msg.message))}), so the run was stopped.`, {
          retry: false,
          kill: true,
        });
      return;
    }
    if (FIRE_AND_FORGET.has(method) || !id) return;
    if (method === "confirm" && msg.title === GATE_TITLE) {
      void onGate(id, msg.message).catch((err: unknown) => {
        log?.warn({ err, runId: req.runId }, "pi gate request refused: it could not be answered");
        if (openGates.has(id)) answerUi(id, { confirmed: false });
      });
      return;
    }
    // Any other dialog: polvo has no person to show it to, and pi must not wait.
    answerUi(id, { cancelled: true });
  }

  function onLine(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      // ignore: pi writes only JSON to stdout; anything else is not ours to read
      return;
    }
    if (!isRecord(msg)) return;
    if (msg.type === "response") {
      const id = typeof msg.id === "string" ? msg.id : null;
      const done = id ? pending.get(id) : undefined;
      if (!done) return;
      if (msg.success === true) done({ ok: true, data: isRecord(msg.data) ? msg.data : {} });
      else done({ ok: false, kind: "error", message: typeof msg.error === "string" ? msg.error : "refused" });
      return;
    }
    if (msg.type === "extension_ui_request") return onUi(msg);
    if (failed) return;
    for (const ev of mapPiEvent(msg, state)) {
      if (ev.kind !== "result") emit(ev);
      else settle(ev);
    }
  }

  async function read(t: HarnessTransport): Promise<void> {
    try {
      for await (const line of t.lines) onLine(line);
    } finally {
      closed = true;
      ready = false;
      for (const done of [...pending.values()]) done({ ok: false, kind: "closed", message: "pi has gone" });
      settle(null);
    }
  }

  /** The session file from get_state, reported as the conversation; false when the run must stop. */
  function openSession(data: Rec): boolean {
    if (o.session === "none") return true;
    const file = data.sessionFile;
    if (typeof file !== "string" || !file) {
      fatal("pi started without a session file, so the run was stopped.");
      return false;
    }
    let id: string;
    try {
      id = conversationIdOf(o.sessionsDir, file);
    } catch (err) {
      fatal(errorMessage(err), { retry: false });
      return false;
    }
    o.onSessionFile?.(file);
    if (o.session === "report") emit({ kind: "conversation", id });
    return true;
  }

  async function contextEvent(): Promise<HarnessEvent | null> {
    const r = await call("get_session_stats", {}, o.statsTimeoutMs ?? STATS_TIMEOUT_MS);
    if (!r.ok) return null;
    const usage = isRecord(r.data.contextUsage) ? r.data.contextUsage : null;
    const used = usage?.tokens;
    // Null right after a compaction, until a new reply reports usage.
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return null;
    const limit = usage?.contextWindow;
    const limitTokens = typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? limit : null;
    return { kind: "context", usedTokens: Math.round(used), limitTokens };
  }

  async function run(): Promise<void> {
    const setupMs = o.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
    const st = await call("get_state", {}, setupMs);
    if (!st.ok) {
      if (st.kind === "timeout") fatal(`pi did not answer in time (${st.message}).`, { kill: true });
      else if (st.kind === "error") fatal(`pi did not start (${st.message}).`);
      return;
    }
    if (!openSession(st.data) || cancelled) return;
    ready = true;
    const p = await call("prompt", { message: o.message, ...(o.images.length ? { images: o.images } : {}) }, setupMs);
    if (!p.ok) {
      if (p.kind === "timeout") fatal(`pi did not take the prompt in time (${p.message}).`, { kill: true });
      else if (p.kind === "error") fatal(`pi refused the prompt (${p.message}).`);
      return;
    }
    if (p.data.disposition === "handled") {
      ready = false;
      if (!cancelled && !failed) emit({ kind: "result", ok: true, text: "", stopReason: "handled", numTurns: 0 });
      return;
    }
    const result = await settled;
    ready = false;
    if (!result || cancelled || failed) return;
    const context = await contextEvent();
    if (cancelled || failed) return;
    if (context) emit(context);
    emit(result);
  }

  return {
    async drive(t, e) {
      transport = t;
      emit = e;
      const reading = read(t);
      try {
        await run();
      } finally {
        // The kernel ends input and stops the child once drive returns; the reader ends with it.
        void reading.catch(() => undefined);
      }
    },
    onCancel() {
      if (cancelled) return;
      cancelled = true;
      ready = false;
      for (const id of [...openGates]) answerUi(id, { cancelled: true });
      write({ id: `polvo-${++nextId}`, type: "clear_queue" });
      write({ id: `polvo-${++nextId}`, type: "abort" });
      settle(null);
    },
  };
}

/**
 * The run's image attachments as pi's `images`: files inside the workdir (by their real path, so
 * a link out is refused), each at most `maxBytes`. One that cannot be sent is skipped with a
 * warning; the prompt still lists every attachment by path.
 */
export async function promptImages(
  req: Pick<RunRequest, "workdir" | "attachments">,
  o: { log?: Logger; maxBytes?: number } = {},
): Promise<PiImage[]> {
  const max = o.maxBytes ?? PI_IMAGE_MAX_BYTES;
  const out: PiImage[] = [];
  let root: string;
  try {
    root = await realpath(req.workdir);
  } catch (err) {
    o.log?.warn({ err }, "pi attachments not sent: the run's folder cannot be read");
    return out;
  }
  for (const a of req.attachments) {
    if (!a.mime.startsWith("image/")) continue;
    try {
      const path = await realpath(resolve(root, a.path));
      const rel = relative(root, path);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("it is outside the run's folder");
      const st = await stat(path);
      if (!st.isFile()) throw new Error("it is not a file");
      if (st.size > max) throw new Error(`it is larger than ${max} bytes`);
      out.push({ type: "image", data: (await readFile(path)).toString("base64"), mimeType: a.mime });
    } catch (err) {
      o.log?.warn({ err, path: a.path }, "pi image attachment not sent");
    }
  }
  return out;
}
