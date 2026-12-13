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
import { GATE_TITLE, GATE_WHY_TITLE } from "./gate-extension.js";
import { decidePiPermission, parseGateCall, type PiDecision, type PiPermissionInput } from "./permissions.js";
import { createPiStreamState, mapCompactionResult, mapPiEvent, type PiStreamState } from "./stream.js";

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
type Reply =
  { ok: true; data: Rec } | { ok: false; kind: "error" | "timeout" | "closed"; message: string };

/** Requests that only inform; pi waits for no answer. */
const FIRE_AND_FORGET = new Set([
  "notify",
  "setStatus",
  "setWidget",
  "setTitle",
  "set_editor_text",
]);

const firstLine = (s: string) => s.split("\n")[0]!.trim();

/** The line of `message` that names `server` as pi's MCP extension does (`polvo: failed ...`). */
const serverLine = (message: string, server: string): string | null =>
  message
    .split("\n")
    .find((l) => l.trim().startsWith(`${server}:`))
    ?.trim() ?? null;

/**
 * What a notice says about polvo's tools not loading, or null: an error from pi's MCP extension
 * (starting "MCP", as in "MCP failed to load: ..."; its first line) or naming polvo's server as a
 * `polvo:` line, or pi 1.8.0's one startup warning listing the servers that failed
 * (`reportProblems` in its MCP extension: "MCP servers need attention:\n  polvo: failed ..."),
 * polvo's line of it. Never a bare mention of "polvo": polvo's own folders (the run's, the
 * space's state and skills) carry it in their paths, so any error naming one would match.
 */
function toolsFailed(n: Rec, server: string): string | null {
  const message = typeof n.message === "string" ? n.message.trimStart() : "";
  if (n.notifyType === "error")
    return /^MCP\b/.test(message) ? firstLine(message) : serverLine(message, server);
  if (n.notifyType !== "warning" || !/^MCP servers need attention/.test(message)) return null;
  return serverLine(message, server);
}

/** The longest refusal reason sent back to the model. */
const REASON_MAX = 500;
/** Refusals kept for the gate's why dialog at most. */
const REFUSALS_MAX = 100;
/** Keeps why a call was refused for the gate's why dialog, and logs it. */
function keepRefusal(
  refusals: Map<string, string>,
  call: { toolCallId: string; toolName: string },
  decision: Extract<PiDecision, { allow: false }>,
  { log, req, permissions: { permissions, space } }: PiDriverOptions,
): void {
  const { message, rule, matchedText } = decision;
  const who = decision.by === "owner" ? "the owner refused" : "polvo refused";
  refusals.set(call.toolCallId, `${who} this tool call: ${message}`.slice(0, REASON_MAX));
  // Only a gate that never asks leaves one behind: the oldest go first.
  if (refusals.size > REFUSALS_MAX) refusals.delete(refusals.keys().next().value!);
  log?.info({ runId: req.runId, tool: call.toolName, why: message }, "pi tool call refused");
  if (!space || !rule) return;
  permissions?.refused?.(space, req.runId, {
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    reason: message,
    rule,
    matchedText,
  });
}

/** The answer to the gate's why dialog: the reason kept for the call it names, once; else cancelled. */
function whyAnswer(refusals: Map<string, string>, msg: Rec): Rec {
  const call = Array.isArray(msg.options) ? msg.options[0] : undefined;
  const why = typeof call === "string" ? refusals.get(call) : undefined;
  if (typeof call === "string") refusals.delete(call);
  return why ? { value: why } : { cancelled: true };
}

/** A failure a retry would meet again, whose child must stop at once. */
const STOP = { retry: false, kill: true } as const;

/** Commands with an id, each matched to its `response` and bounded by its own timeout. */
function createCalls(write: (rec: Rec) => void) {
  let nextId = 0;
  let closed = false;
  const pending = new Map<string, (r: Reply) => void>();
  const nextIdOf = () => `polvo-${++nextId}`;
  return {
    nextId: nextIdOf,
    call(type: string, extra: Rec, timeoutMs: number): Promise<Reply> {
      if (closed) return Promise.resolve({ ok: false, kind: "closed", message: "pi has gone" });
      const id = nextIdOf();
      return new Promise<Reply>((done) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          done({
            ok: false,
            kind: "timeout",
            message: `pi did not answer ${type} in ${timeoutMs} ms`,
          });
        }, timeoutMs);
        pending.set(id, (r) => {
          clearTimeout(timer);
          pending.delete(id);
          done(r);
        });
        write({ id, type, ...extra });
      });
    },
    /** A `response` record: settles the call with its id; one for no call of ours is dropped. */
    answer(msg: Rec): void {
      const done = typeof msg.id === "string" ? pending.get(msg.id) : undefined;
      if (!done) return;
      if (msg.success === true) done({ ok: true, data: isRecord(msg.data) ? msg.data : {} });
      else
        done({
          ok: false,
          kind: "error",
          message: typeof msg.error === "string" ? msg.error : "refused",
        });
    },
    /** pi has gone: every call still waiting is settled as closed, later ones at once. */
    close(): void {
      closed = true;
      for (const done of [...pending.values()])
        done({ ok: false, kind: "closed", message: "pi has gone" });
    },
  };
}

/** The `context` event of a `get_session_stats` answer; null right after a compaction. */
function contextOf(r: Reply): HarnessEvent | null {
  if (!r.ok) return null;
  const usage = isRecord(r.data.contextUsage) ? r.data.contextUsage : null;
  const used = usage?.tokens;
  // Null right after a compaction, until a new reply reports usage.
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return null;
  const limit = usage?.contextWindow;
  const limitTokens =
    typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? limit : null;
  return { kind: "context", usedTokens: Math.round(used), limitTokens };
}

/** The model's context window from `get_state`; null when it names none. */
function contextWindowOf(session: Rec): number | null {
  const w = isRecord(session.model) ? session.model.contextWindow : undefined;
  return typeof w === "number" && Number.isInteger(w) && w > 0 ? w : null;
}

/**
 * A `compact` run: pi's own command, never a prompt; it emits the events that end it (none if pi
 * went away). The gate stays shut: it asks pi for nothing else.
 */
async function compactRun(
  calls: ReturnType<typeof createCalls>,
  session: Rec,
  state: PiStreamState,
  timeoutMs: number,
  emit: (ev: HarnessEvent) => void,
): Promise<void> {
  state.manualCompact = true;
  state.contextLimit = contextWindowOf(session);
  const res = await calls.call("compact", {}, timeoutMs);
  if (res.ok || res.kind !== "closed") compactEnd(res, state).forEach(emit);
}

/**
 * The events that end a `compact` run, from pi's answer to the command: the compaction (unless
 * the `compaction_end` event reported it first, so it counts once), then the one result. A refused
 * command is a failed result with pi's reason. No `get_session_stats`: the size after is the one
 * the compaction gave.
 */
function compactEnd(res: Reply, state: PiStreamState): HarnessEvent[] {
  if (!res.ok)
    return [{ kind: "result", ok: false, text: res.message, stopReason: "error", numTurns: 0 }];
  const done: HarnessEvent[] = state.compactedEmitted ? [] : mapCompactionResult(res.data, "manual", state);
  return [...done, { kind: "result", ok: true, text: "", stopReason: "compacted", numTurns: 0 }];
}

/** The session file get_state named, and its conversation id; or why the run cannot go on. */
function sessionOf(
  sessionsDir: string,
  data: Rec,
): { file: string; id: string } | { problem: string; retry: boolean } {
  const file = data.sessionFile;
  if (typeof file !== "string" || !file)
    return { problem: "pi started without a session file, so the run was stopped.", retry: true };
  try {
    return { file, id: conversationIdOf(sessionsDir, file) };
  } catch (err) {
    return { problem: errorMessage(err), retry: false };
  }
}

/** One stdout line as a JSON object; null for anything else. */
function recordOf(line: string): Rec | null {
  try {
    const msg: unknown = JSON.parse(line);
    return isRecord(msg) ? msg : null;
  } catch {
    // ignore: pi writes only JSON to stdout; anything else is not ours to read
    return null;
  }
}

export function createPiDriver(o: PiDriverOptions): PiDriver {
  const { req } = o;
  const log = o.log;
  let transport: HarnessTransport | null = null;
  let emit: (ev: HarnessEvent) => void = () => {};
  /** Gate requests not answered yet: cancel answers them, so an aborting pi never waits on one. */
  const openGates = new Set<string>();
  let ready = false;
  let failed = false;
  let cancelled = false;
  let settle: (result: HarnessEvent | null) => void = () => {};
  const settled = new Promise<HarnessEvent | null>((r) => (settle = r));
  const state = createPiStreamState({ runId: req.runId, workdir: req.workdir });

  const write = (rec: Rec) => transport?.write(JSON.stringify(rec));
  const calls = createCalls(write);
  const guarded = (e: HarnessEvent) => failed || cancelled || emit(e);

  function fatal(message: string, o2: { retry?: boolean; kill?: boolean } = {}): void {
    if (failed || cancelled) return;
    failed = true;
    ready = false;
    emit({
      kind: "error",
      message,
      fatal: true,
      ...(o2.retry === false ? { retry: false as const } : {}),
    });
    if (o2.kill) void transport?.kill();
    settle(null);
  }

  function answerUi(id: string, answer: Rec): void {
    openGates.delete(id);
    write({ type: "extension_ui_response", id, ...answer });
  }

  // Why each refused call was refused, kept until the gate asks (`GATE_WHY_TITLE`).
  const refusals = new Map<string, string>();

  async function onGate(id: string, message: unknown): Promise<void> {
    openGates.add(id);
    const call = parseGateCall(message);
    let allow = false;
    if (call) {
      const d = await decidePiPermission({ ...o.permissions, req, call, ready: () => ready });
      allow = d.allow;
      if (!d.allow) keepRefusal(refusals, call, d, o);
    }
    // Cancel answered it meanwhile: never a second answer.
    if (openGates.has(id)) answerUi(id, { confirmed: allow });
  }

  function onUi(msg: Rec): void {
    const id = typeof msg.id === "string" ? msg.id : null;
    const method = typeof msg.method === "string" ? msg.method : "";
    if (method === "notify") {
      const why = o.mcpOn ? toolsFailed(msg, req.mcp?.name ?? "polvo") : null;
      if (why) fatal(`pi could not load polvo's tools (${why}), so the run was stopped.`, STOP);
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
    if (method === "select" && msg.title === GATE_WHY_TITLE) {
      answerUi(id, whyAnswer(refusals, msg));
      return;
    }
    // Any other dialog: polvo has no person to show it to, and pi must not wait.
    answerUi(id, { cancelled: true });
  }

  function onLine(line: string): void {
    const msg = recordOf(line);
    if (!msg) return;
    if (msg.type === "response") return calls.answer(msg);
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
      ready = false;
      calls.close();
      settle(null);
    }
  }

  /** The session file from get_state, reported as the conversation; false when the run must stop. */
  function openSession(data: Rec): boolean {
    // A fatal error came first: nothing more is reported for this run.
    if (failed) return false;
    if (o.session === "none") return true;
    const opened = sessionOf(o.sessionsDir, data);
    if ("problem" in opened) {
      fatal(opened.problem, opened.retry ? {} : { retry: false });
      return false;
    }
    o.onSessionFile?.(opened.file);
    if (o.session === "report") emit({ kind: "conversation", id: opened.id });
    return true;
  }

  /** get_state or the prompt went wrong: fatal, the child stopped when it did not answer. */
  const setupFailed = (what: string, r: Reply) => {
    if (!r.ok && r.kind !== "closed")
      fatal(`pi ${what} (${r.message}).`, { kill: r.kind === "timeout" });
  };

  /** After agent_settled: the context (bounded wait), then the one result. */
  async function finish(): Promise<void> {
    const result = await settled;
    ready = false;
    if (!result || cancelled || failed) return;
    const stats = await calls.call("get_session_stats", {}, o.statsTimeoutMs ?? STATS_TIMEOUT_MS);
    const context = contextOf(stats);
    if (cancelled || failed) return;
    if (context) emit(context);
    emit(result);
  }

  async function run(): Promise<void> {
    const setupMs = o.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
    const st = await calls.call("get_state", {}, setupMs);
    // A fatal error or a cancel read while waiting ends the run here: the kill is asynchronous,
    // and lines pi already wrote (get_state's answer among them) keep arriving after it.
    if (failed || cancelled) return;
    if (!st.ok) return setupFailed("did not start", st);
    if (!openSession(st.data) || failed || cancelled) return;
    if (req.purpose === "compact") return compactRun(calls, st.data, state, req.limits.timeoutMs, guarded);
    ready = true;
    const images = o.images.length ? { images: o.images } : {};
    const p = await calls.call("prompt", { message: o.message, ...images }, setupMs);
    if (failed || cancelled) return;
    if (!p.ok) return setupFailed("did not take the prompt", p);
    if (p.data.disposition !== "handled") return finish();
    // pi handled the prompt itself (an extension command): no run started, nothing will settle.
    ready = false;
    if (!cancelled && !failed)
      emit({ kind: "result", ok: true, text: "", stopReason: "handled", numTurns: 0 });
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
        // ignore: the reader's end is the transport's, which the kernel reports
        void reading.catch(() => undefined);
      }
    },
    onCancel() {
      if (cancelled) return;
      cancelled = true;
      ready = false;
      for (const id of [...openGates]) answerUi(id, { cancelled: true });
      write({ id: calls.nextId(), type: "clear_queue" });
      write({ id: calls.nextId(), type: "abort" });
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
      if (!rel || rel.startsWith("..") || isAbsolute(rel))
        throw new Error("it is outside the run's folder");
      const st = await stat(path);
      if (!st.isFile()) throw new Error("it is not a file");
      if (st.size > max) throw new Error(`it is larger than ${max} bytes`);
      out.push({
        type: "image",
        data: (await readFile(path)).toString("base64"),
        mimeType: a.mime,
      });
    } catch (err) {
      o.log?.warn({ err, path: a.path }, "pi image attachment not sent");
    }
  }
  return out;
}
