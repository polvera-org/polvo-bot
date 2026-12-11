// One ACP run over a transport (design §3.2): initialize → session/new, or resume (load when
// resume is not offered) → harden → one session/prompt → the result. One process per run; the
// next turn starts a new process and resumes by session id.
//
// Hardening fails closed, on every new and resumed session alike: the mode polvo sets must be the
// one the agent then reports, never a forbidden one, and the model must be the one sent (or another
// name of it, per the profile's `sameModel`). Anything else ends the run before the prompt is
// sent. A forbidden or other mode reported later in the turn kills the agent. Nothing here sees a process, a pid or a file: only the transport.
import { isRecord } from "@polvo/base";
import { isAuxiliaryPurpose, type HarnessEvent, type RunRequest } from "@polvo/kernel";
import { withRunContext, type HarnessTransport } from "@polvo/kernel/harness";

import { answerPermission, unaskedCallProblem } from "./bridge.js";
import { openConnection, type AcpConnection, type RpcResult } from "./connection.js";
import {
  closeOpenTools,
  flushCompaction,
  createEventState,
  failTool,
  mapUpdate,
  modeOf,
  toolView,
  usageOfPrompt,
  type EventState,
} from "./events.js";
import type { AcpAuth, AcpFailure, AcpPluginOptions, AcpProfile } from "./profile.js";
import { acpSkillsIndex, acpSkillsRoot } from "./skills.js";

export const ACP_PROTOCOL_VERSION = 1;
/** A request before the prompt that gets no answer this long ends the run (design §3.6). */
export const SETUP_TIMEOUT_MS = 60_000;
/** How long the mode report may take after `session/set_mode` (design §3.2, 4b). */
export const MODE_REPORT_MS = 5_000;
const AUTH_REQUIRED = -32000;

export interface DriveInput {
  req: RunRequest;
  profile: AcpProfile;
  options: AcpPluginOptions;
  mode: "start" | "resume";
  /** The kind of sign-in the run was lent, for `options.onSignIn`. Absent: not reported. */
  auth?: AcpAuth["kind"];
}

export interface AcpDriver {
  drive(transport: HarnessTransport, emit: (ev: HarnessEvent) => void): Promise<void>;
  /** Best effort `session/cancel`, so the agent can save its transcript; the kernel then kills. */
  onCancel(): void;
}

interface Ctx extends DriveInput {
  emit: (ev: HarnessEvent) => void;
  transport: HarnessTransport;
  conn: AcpConnection;
  state: EventState;
  sessionId: string | null;
  current: string | null;
  /** The mode ids session/new, load or resume offered (`availableModes`), when it listed them. */
  offered: string[] | null;
  /** The `model` values session/new, load or resume offered (its `model` config option), when listed. */
  offeredModels: string[] | null;
  wanted: string | null;
  hardened: boolean;
  modeWaiters: ((mode: string) => void)[];
  replaying: boolean;
  cancelled: boolean;
  failed: boolean;
  /** Resolves when the run was failed mid-turn (a mode change): the prompt is not awaited further. */
  stop: Promise<null>;
  stopNow: () => void;
}

export const ATTACHMENTS_LINE = "Attached files, relative to the working directory:";

/**
 * The prompt, plus the attachments as paths relative to the working directory, behind the run's
 * framed context (`withRunContext`) when it has one. `nonce`: for tests.
 */
export function promptText(
  req: RunRequest,
  profile?: Pick<AcpProfile, "attachmentsLine">,
  nonce?: string,
): string {
  // A compaction is asked of the agent bare: a frame or a file list would not be the command.
  if (req.purpose === "compact") return req.prompt;
  let message = req.prompt;
  if (req.attachments.length > 0) {
    const list = req.attachments.map((a) => `- ${a.path} (${a.mime})`).join("\n");
    message = `${message}\n\n${profile?.attachmentsLine ?? ATTACHMENTS_LINE}\n${list}`;
  }
  return withRunContext(req, message, nonce);
}

/** The default reading of a JSON-RPC error, after the profile's own. */
export function classify(profile: AcpProfile, err: { code: number; message: string; data?: unknown }): AcpFailure | null {
  const own = profile.classifyError?.(err);
  if (own) return own;
  if (err.code === AUTH_REQUIRED || /auth(entication|orization)? required/i.test(err.message))
    return { message: profile.auth.notSignedIn, retry: false };
  return null;
}

function fatal(ctx: Ctx, message: string, retry = true, kill = false): false {
  if (ctx.failed || ctx.cancelled) return false;
  ctx.failed = true;
  ctx.emit({ kind: "error", message, fatal: true, ...(retry ? {} : { retry: false as const }) });
  if (kill) void ctx.transport.kill();
  ctx.stopNow();
  return false;
}

/** How much of an error's `data` the message shows; the log keeps it whole. */
const MAX_CAUSE_CHARS = 200;
const REDACTED = "[redacted]";

/** `value` with the run's own MCP token taken out, at any depth: the agent may echo its config. */
function scrubToken<T>(ctx: Ctx, value: T): T {
  const token = ctx.req.mcp?.token;
  if (!token || value === undefined) return value;
  return JSON.parse(JSON.stringify(value).replaceAll(JSON.stringify(token).slice(1, -1), REDACTED)) as T;
}

/** `text` with the run's token and the space's stored secrets and token shapes taken out. */
function redactText(ctx: Ctx, text: string): string {
  const scrubbed = scrubToken(ctx, text);
  return ctx.options.redact?.redact(scrubbed) ?? scrubbed;
}

/**
 * What a JSON-RPC error's `data` says beyond its message, as one short line, or null. Agents put
 * the real error there behind a generic message: the Codex adapter answers "Internal error" with
 * `{ details: <the error's message> }`. `data` is redacted whole, keys included, before it becomes
 * text, and the text again before it is cut: a cut secret no longer matches a stored key or a
 * token shape, and a value under a key such as `token` is masked only while it is still JSON.
 */
function causeOf(ctx: Ctx, data: unknown, message: string): string | null {
  const scrubbed = scrubToken(ctx, data);
  const clean = ctx.options.redact ? ctx.options.redact.redactJson(scrubbed) : scrubbed;
  const said = typeof clean === "string" ? clean
    : isRecord(clean) && typeof clean.details === "string" ? clean.details
    : isRecord(clean) && typeof clean.message === "string" ? clean.message
    : clean === undefined || clean === null ? "" : JSON.stringify(clean);
  const line = redactText(ctx, said).replace(/\s+/g, " ").trim();
  if (!line || line === message.trim()) return null;
  return line.length > MAX_CAUSE_CHARS ? `${line.slice(0, MAX_CAUSE_CHARS - 1)}…` : line;
}

/** The error's message, and its cause when `data` adds one: "Internal error: <cause>". Redacted. */
function rpcErrorText(ctx: Ctx, r: { message: string; data?: unknown }): string {
  const message = redactText(ctx, r.message);
  const cause = causeOf(ctx, r.data, message);
  return cause ? `${message}: ${cause}` : message;
}

/**
 * A failed call, whole, in the server log: what the run's card shows is one line of it. The token
 * of this run is taken out here; the log sink's redactor takes out the stored secrets.
 */
function logFailure(ctx: Ctx, method: string, r: RpcResult<unknown> & { ok: false }): void {
  if (r.kind === "closed") return;
  ctx.options.log.warn(
    {
      runId: ctx.req.runId,
      harness: ctx.profile.id,
      method,
      code: r.code,
      error: scrubToken(ctx, r.message),
      ...(r.kind === "error" && r.data !== undefined ? { details: scrubToken(ctx, r.data) } : {}),
    },
    "an agent call failed",
  );
}

/**
 * Why the agent said "not signed in", from what its launch wrote on stderr (`auth.signInProblem`),
 * or null. The agent is stopped first: its stderr is whole only once it has ended. Logged whole
 * (the log sink redacts), shown redacted.
 */
async function signInProblem(ctx: Ctx): Promise<string | null> {
  const read = ctx.profile.auth.signInProblem;
  if (!read) return null;
  await ctx.transport.kill();
  const { stderrTail } = await ctx.transport.closed;
  const problem = read(scrubToken(ctx, stderrTail));
  if (!problem) return null;
  ctx.options.log.warn({ runId: ctx.req.runId, harness: ctx.profile.id, problem }, "the run could not read its sign-in");
  return redactText(ctx, problem);
}

/** `options.onSignIn`, when the run's sign-in kind is known. A throw is logged, never the run's. */
function signInSeen(ctx: Ctx, accepted: boolean): void {
  const tell = ctx.options.onSignIn;
  if (!tell || ctx.auth === undefined) return;
  try {
    tell({ req: ctx.req, auth: ctx.auth, accepted });
  } catch (err) {
    ctx.options.log.warn({ err, runId: ctx.req.runId, harness: ctx.profile.id }, "the sign-in report failed");
  }
}

/** A failed call before the prompt: the agent went away (the kernel says so), or a fatal error. */
async function setupFailed(ctx: Ctx, method: string, what: string, r: RpcResult<unknown> & { ok: false }, retry = true): Promise<false> {
  if (r.kind === "closed") return false;
  logFailure(ctx, method, r);
  if (r.kind === "error") {
    const known = classify(ctx.profile, r);
    if (known) {
      const refused = known.message === ctx.profile.auth.notSignedIn;
      if (refused) signInSeen(ctx, false);
      const why = refused ? await signInProblem(ctx) : null;
      return fatal(ctx, why ?? known.message, known.retry);
    }
  }
  return fatal(ctx, `${ctx.profile.name} ${what} (${rpcErrorText(ctx, r)}).`, retry, r.kind === "timeout");
}

function onUpdate(ctx: Ctx, params: Record<string, unknown>): void {
  if (ctx.replaying || ctx.failed) return;
  const update = isRecord(params.update) ? params.update : {};
  const mode = modeOf(update);
  if (mode !== null) return onMode(ctx, mode);
  const events = mapUpdate({ update, state: ctx.state, profile: ctx.profile, req: ctx.req });
  if (watchCall(ctx, update, events)) return;
  for (const ev of events) ctx.emit(ev);
}

/**
 * For an agent that writes in its folder without asking (`unaskedWrites`): a tool call it reports
 * that names a control file, or changes something in a read run, ends the run (review H2). True
 * when it did. The call's entry is shown and closed as failed before the error (review N3): its
 * start if this update opened it, else its `update` (what it learned, e.g. a path moved onto a
 * control file), never the end its own update reported, then every other open one.
 */
function watchCall(ctx: Ctx, update: Record<string, unknown>, events: HarnessEvent[]): boolean {
  if (!ctx.profile.unaskedWrites) return false;
  const id = update.toolCallId ?? update.tool_call_id;
  const view = typeof id === "string" ? toolView(ctx.state, id) : undefined;
  const problem = view ? unaskedCallProblem(ctx.profile, ctx.req, view) : null;
  if (!problem || !view || typeof id !== "string") return false;
  for (const ev of events) if (!(ev.kind === "tool" && ev.phase === "end")) ctx.emit(ev);
  for (const ev of [...failTool(ctx.state, ctx.profile, id), ...closeOpenTools(ctx.state, ctx.profile)]) ctx.emit(ev);
  fatal(ctx, `${ctx.profile.name} ran ${view.title || view.kind} without asking, and ${problem}, so polvo stopped the run.`, false, true);
  return true;
}

function onMode(ctx: Ctx, mode: string): void {
  ctx.current = mode;
  for (const w of ctx.modeWaiters.splice(0)) w(mode);
  if (ctx.hardened && (mode !== ctx.wanted || ctx.profile.forbiddenModes.includes(mode)))
    fatal(ctx, `${ctx.profile.name} switched to the permission mode "${mode}" during the run, so polvo stopped it.`, false, true);
}

/** The next mode the agent reports, or null after `ms`. */
function nextMode(ctx: Ctx, ms: number): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    ctx.modeWaiters.push((mode) => {
      clearTimeout(timer);
      resolve(mode);
    });
  });
}

// --- 1, 2, 3: initialize and the session -------------------------------------------------------

interface AgentFeatures {
  resume: boolean;
  load: boolean;
}

async function initialize(ctx: Ctx): Promise<AgentFeatures | null> {
  const r = await ctx.conn.call("initialize", {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      // Agents then report a compaction as `compaction_update` instead of a stand-in tool call.
      session: { compaction: {} },
    },
    clientInfo: { name: "polvo", version: "1" },
  }, SETUP_TIMEOUT_MS);
  if (!r.ok) {
    await setupFailed(ctx, "initialize", "did not start", r);
    return null;
  }
  if (r.value.protocolVersion !== ACP_PROTOCOL_VERSION) {
    const got = JSON.stringify(r.value.protocolVersion ?? null);
    fatal(ctx, `${ctx.profile.name} speaks ACP version ${got}; polvo speaks ${ACP_PROTOCOL_VERSION}, so the run was not started.`, false);
    return null;
  }
  const caps = isRecord(r.value.agentCapabilities) ? r.value.agentCapabilities : {};
  const sessionCaps = caps.sessionCapabilities ?? caps.session_capabilities;
  return {
    resume: isRecord(sessionCaps) && isRecord(sessionCaps.resume),
    load: caps.loadSession === true || caps.load_session === true,
  };
}

function sessionParams(ctx: Ctx): Record<string, unknown> {
  const { req, profile, options, mode } = ctx;
  const summary = isAuxiliaryPurpose(req.purpose);
  const meta = profile.sessionMeta({ req, mode, options });
  // The skills folder `local.ts` wrote: the agent reads `.agents/skills` in each extra folder.
  const skills = acpSkillsRoot(req, profile);
  const extra = [...new Set([...(req.extraDirs ?? []), ...(skills ? [skills] : []), ...(profile.sessionDirs?.(req) ?? [])])];
  return {
    cwd: req.workdir,
    ...(extra.length ? { additionalDirectories: extra } : {}),
    mcpServers: !summary && req.mcp ? [profile.mcpServer(req.mcp)] : [],
    ...(meta ? { _meta: meta } : {}),
  };
}

const currentModeOf = (value: Record<string, unknown>): string | null => {
  const modes = value.modes;
  if (isRecord(modes) && typeof modes.currentModeId === "string") return modes.currentModeId;
  return typeof value.currentModeId === "string" ? value.currentModeId : null;
};

const offeredModesOf = (value: Record<string, unknown>): string[] | null => {
  const modes = value.modes;
  if (!isRecord(modes) || !Array.isArray(modes.availableModes)) return null;
  return modes.availableModes.flatMap((m) => (isRecord(m) && typeof m.id === "string" ? [m.id] : []));
};

/** The values of the `model` config option (flat or grouped `options`), or null when not listed. */
const offeredModelsOf = (value: Record<string, unknown>): string[] | null => {
  const options: unknown[] = Array.isArray(value.configOptions) ? value.configOptions : [];
  const model = options.find((o) => isRecord(o) && o.id === "model");
  if (!isRecord(model) || !Array.isArray(model.options)) return null;
  const entries = model.options.flatMap((o: unknown) => (isRecord(o) && Array.isArray(o.options) ? o.options : [o]));
  return entries.flatMap((o: unknown) => (isRecord(o) && typeof o.value === "string" ? [o.value] : []));
};

/**
 * The `std` persona (design §2): the same on new, resume and load. `req.instructions` is the same
 * bytes on every run of a session, so resending it keeps the agent's system prompt, and the
 * model's prompt cache, as they were. An `index` agent's skills index follows them, the same bytes
 * for the same skills (`skills.ts`).
 */
function personaParams(ctx: Ctx): Record<string, unknown> {
  const { req, profile } = ctx;
  if (profile.persona !== "std") return {};
  const text = [req.instructions, acpSkillsIndex(req, profile)].filter(Boolean).join("\n\n---\n\n");
  if (!text) return {};
  return { systemPrompt: { mode: "append", content: [{ type: "text", text }] } };
}

async function openSession(ctx: Ctx, features: AgentFeatures): Promise<boolean> {
  const { req, profile } = ctx;
  const base = { ...sessionParams(ctx), ...personaParams(ctx) };
  if (ctx.mode === "start") {
    const r = await ctx.conn.call("session/new", base, SETUP_TIMEOUT_MS);
    if (!r.ok) return setupFailed(ctx, "session/new", "could not start a conversation", r);
    signInSeen(ctx, true);
    if (typeof r.value.sessionId !== "string" || !r.value.sessionId)
      return fatal(ctx, `${profile.name} started a conversation without an id.`);
    ctx.sessionId = r.value.sessionId;
    ctx.current = currentModeOf(r.value);
    ctx.offered = offeredModesOf(r.value);
    ctx.offeredModels = offeredModelsOf(r.value);
    return true;
  }
  const sessionId = req.conversationId!;
  const method = features.resume ? "session/resume" : features.load ? "session/load" : null;
  if (!method) return fatal(ctx, `${profile.name} cannot continue a conversation.`);
  // A load replays the conversation as updates; they are not this run's.
  ctx.replaying = method === "session/load";
  const r = await ctx.conn.call(method, { sessionId, ...base }, SETUP_TIMEOUT_MS);
  ctx.replaying = false;
  if (!r.ok) return setupFailed(ctx, method, "could not continue the conversation", r);
  signInSeen(ctx, true);
  ctx.sessionId = sessionId;
  ctx.current = currentModeOf(r.value);
  ctx.offered = offeredModesOf(r.value);
  ctx.offeredModels = offeredModelsOf(r.value);
  return true;
}

// --- 4: harden ---------------------------------------------------------------------------------

function hardeningFailed(ctx: Ctx, what: string): false {
  return fatal(ctx, `${ctx.profile.name} did not accept the ${what} polvo set, so the run was not started.`, false, true);
}

async function setOption(ctx: Ctx, configId: string, value: string): Promise<boolean> {
  const r = await ctx.conn.call("session/set_config_option", { sessionId: ctx.sessionId, configId, value }, SETUP_TIMEOUT_MS);
  if (!r.ok) {
    logFailure(ctx, "session/set_config_option", r);
    return r.kind === "closed" ? false : hardeningFailed(ctx, `${configId} "${value}"`);
  }
  const options: unknown[] = Array.isArray(r.value.configOptions) ? r.value.configOptions : [];
  const echoed = options.find((o) => isRecord(o) && o.id === configId);
  if (!isRecord(echoed) || !sameValue(ctx, configId, echoed.currentValue, value))
    return hardeningFailed(ctx, `${configId} "${value}"`);
  return true;
}

/** The echo is the value sent, or for `model` another name of the same model (`sameModel`). */
function sameValue(ctx: Ctx, configId: string, echoed: unknown, value: string): boolean {
  if (echoed === value) return true;
  return configId === "model" && typeof echoed === "string" && ctx.profile.sameModel?.(echoed, value) === true;
}

/**
 * The `model` value to send: the profile's (`modelValue`), or the id itself when the session lists
 * the id but not that value (Claude's adapter, given a full id at start, lists it in place of its
 * alias).
 */
function modelValueFor(ctx: Ctx, model: string): string {
  const value = ctx.profile.modelValue?.(model) ?? model;
  const offered = ctx.offeredModels;
  return offered && !offered.includes(value) && offered.includes(model) ? model : value;
}

async function harden(ctx: Ctx): Promise<boolean> {
  const { req, profile } = ctx;
  const edit = req.permission === "edit" && !isAuxiliaryPurpose(req.purpose);
  const wanted = edit ? profile.modes.edit : profile.modes.read;
  ctx.wanted = wanted;
  if (ctx.offered && !ctx.offered.includes(wanted)) return hardeningFailed(ctx, "permission mode");
  // An agent that reports only changes says nothing when the session already is in the mode
  // (Codex and Antigravity, whose sessions start in it): the session's own report stands, and
  // any report that arrives meanwhile still counts (it moved `ctx.current`).
  const unchanged = profile.modeReport === "changes" && ctx.current === wanted;
  const reported = unchanged ? null : nextMode(ctx, MODE_REPORT_MS);
  const r = await ctx.conn.call("session/set_mode", { sessionId: ctx.sessionId, modeId: wanted }, SETUP_TIMEOUT_MS);
  if (!r.ok) {
    logFailure(ctx, "session/set_mode", r);
    return r.kind === "closed" ? false : hardeningFailed(ctx, "permission mode");
  }
  const mode = currentModeOf(r.value) ?? (reported ? await reported : ctx.current);
  if (mode !== null) ctx.current = mode;
  if (mode !== wanted || profile.forbiddenModes.includes(mode)) return hardeningFailed(ctx, "permission mode");
  const options = [
    ...(req.model ? [{ configId: "model", value: modelValueFor(ctx, req.model) }] : []),
    ...profile.modelOptions(req.model),
  ];
  for (const o of options) if (!(await setOption(ctx, o.configId, o.value))) return false;
  // A model change must not have moved the mode.
  if (ctx.current !== wanted) return hardeningFailed(ctx, "permission mode");
  ctx.hardened = true;
  return true;
}

// --- 5, 6, 7: the prompt and the result --------------------------------------------------------

function finish(ctx: Ctx, result: Extract<HarnessEvent, { kind: "result" }>): void {
  for (const ev of closeOpenTools(ctx.state, ctx.profile)) ctx.emit(ev);
  for (const ev of flushCompaction(ctx.state, ctx.profile, ctx.req)) ctx.emit(ev);
  const dropped = ctx.conn.dropped();
  if (dropped > 0)
    ctx.emit({ kind: "error", message: `${ctx.profile.name} sent ${dropped} lines polvo could not read; they were ignored.`, fatal: false });
  ctx.emit({ ...result, numTurns: ctx.state.turns });
}

async function prompt(ctx: Ctx): Promise<void> {
  const call = ctx.conn.call("session/prompt", {
    sessionId: ctx.sessionId,
    prompt: [{ type: "text", text: promptText(ctx.req, ctx.profile) }],
  });
  const r = await Promise.race([call, ctx.stop]);
  if (!r || ctx.failed || ctx.cancelled) return;
  if (!r.ok) {
    if (r.kind !== "error") return; // the agent went away: the kernel reports the exit
    logFailure(ctx, "session/prompt", r);
    const known = classify(ctx.profile, r);
    if (known) {
      fatal(ctx, known.message, known.retry);
      return;
    }
    finish(ctx, { kind: "result", ok: false, text: rpcErrorText(ctx, r), stopReason: "error" });
    return;
  }
  const stopReason = typeof r.value.stopReason === "string" ? r.value.stopReason : "end_turn";
  if (ctx.profile.capabilities.usage) for (const ev of usageOfPrompt(r.value, ctx.profile)) ctx.emit(ev);
  const { text, deniedLast } = ctx.state;
  // An agent ends the turn itself after a refusal (Codex: `cancelled`): the session goes on.
  const ok = stopReason === "end_turn" || stopReason === "cancelled";
  const why = ok ? null : (ctx.profile.stopMessage?.(r.value) ?? null);
  const reply = why ?? (text || (deniedLast ? `Stopped: ${deniedLast}` : ""));
  finish(ctx, { kind: "result", ok, text: reply, stopReason });
}

/** The driver for one run. `drive` is handed to the kernel's duplex runner by `local.ts`. */
export function createAcpDriver(input: DriveInput): AcpDriver {
  let ctx: Ctx | null = null;
  let cancelled = false;
  return {
    async drive(transport, emit) {
      let stopNow = () => {};
      const stop = new Promise<null>((resolve) => {
        stopNow = () => resolve(null);
      });
      const run: Ctx = {
        ...input,
        emit,
        transport,
        conn: openConnection(transport, {
          onUpdate: (params) => onUpdate(run, params),
          onPermission: (params) =>
            answerPermission({
              params,
              state: run.state,
              profile: run.profile,
              req: run.req,
              options: run.options,
              ready: () => run.hardened && !run.failed && !run.cancelled,
            }),
        }),
        state: createEventState(),
        sessionId: null,
        current: null,
        offered: null,
        offeredModels: null,
        wanted: null,
        hardened: false,
        modeWaiters: [],
        replaying: false,
        cancelled,
        failed: false,
        stop,
        stopNow: () => stopNow(),
      };
      ctx = run;
      try {
        const features = await initialize(run);
        if (!features || !(await openSession(run, features))) return;
        run.emit({ kind: "conversation", id: run.sessionId! });
        if (await harden(run)) await prompt(run);
      } finally {
        run.conn.close();
      }
    },
    onCancel() {
      cancelled = true;
      if (!ctx) return;
      ctx.cancelled = true;
      if (ctx.sessionId) ctx.conn.notify("session/cancel", { sessionId: ctx.sessionId });
      ctx.stopNow();
    },
  };
}
