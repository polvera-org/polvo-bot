// In-memory implementations of every cross-package service key. They are small but honest: the
// approval decision is compare-and-set, idempotency keys return the first result, and the tool
// invoker walks the same steps as the real pipeline (architecture 7.2), so code written against
// them meets the real engine without surprises.
import { randomUUID } from "node:crypto";
import { basename } from "node:path";

import { errorMessage } from "../errors.js";
import type { Disposable, EventBus, Services, SpaceRef } from "../kernel.js";
import type { InboundMessage } from "../points/channel.js";
import type { EndReason } from "../points/harness.js";
import { AUTOMATION_APPROVAL_TTL_MS } from "../points/node.js";
import type { SegmentReason } from "../points/run-events.js";
import type { PluginSecrets } from "../points/secrets.js";
import { toolParameters, type ToolCallContext, type ToolDef, type ToolEmit } from "../points/tool.js";
import { createServices } from "../runtime/services.js";
import { createFakeAgentFiles, type FakeAgentFiles } from "./fake-agent-files.js";
import {
  AgentFiles,
  Approvals,
  Audit,
  Budget,
  Intake,
  Redact,
  Runs,
  Sessions,
  Tools,
  type ApprovalService,
  type AuditLog,
  type BudgetCap,
  type BudgetService,
  type CallStart,
  type CallToolCall,
  type ChannelIntake,
  type FastModelTool,
  type PostMessage,
  type Redactor,
  type RunOutcome,
  type RunService,
  type SessionService,
  type StartRunInput,
  type StartSegmentInput,
  type StartedRun,
  type ThreadFacts,
  type ThreadRef,
  type ToolCall,
  type ToolInvoker,
  type ToolOutcome,
} from "../services.js";
import type { Approval, ApprovalDraft, ApprovalStatus, Author } from "../types.js";
import { createFakeSecrets } from "./fake-secrets.js";
import { createMemoryLogger } from "./logger.js";

const now = () => new Date().toISOString();

/** Runs `fn` now and answers with a promise, so a throw becomes a rejection. */
const settled = <T>(fn: () => T): Promise<T> => new Promise((resolve) => resolve(fn()));

/** Resolves with `value()` once `ready()` holds, or with null at the timeout or on abort. */
function waitFor<T>(
  waiters: Set<() => void>,
  ready: () => boolean,
  value: () => T,
  opts: { timeoutMs: number; signal?: AbortSignal },
): Promise<T | null> {
  if (ready()) return Promise.resolve(value());
  if (opts.signal?.aborted || opts.timeoutMs <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (v: T | null) => {
      clearTimeout(timer);
      waiters.delete(check);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(v);
    };
    const check = () => {
      if (ready()) finish(value());
    };
    const onAbort = () => finish(null);
    const timer = setTimeout(() => finish(null), opts.timeoutMs);
    waiters.add(check);
    opts.signal?.addEventListener("abort", onAbort);
  });
}

// --- threads (shared by runs and sessions) ---------------------------------------------------

export interface FakeSegment extends ThreadRef {
  spaceId: string;
  /** Null for a thread's first segment. */
  reason: SegmentReason | null;
  workspaceId: string | null;
  summary?: string;
}

interface ThreadStore {
  segments: FakeSegment[];
  byOwner: Map<string, string>;
  current(threadId: string): FakeSegment | undefined;
  open(spaceId: string, threadId: string): FakeSegment;
  ofSession(sessionId: string): FakeSegment | undefined;
}

function createThreadStore(): ThreadStore {
  const segments: FakeSegment[] = [];
  const current = (threadId: string) => segments.filter((s) => s.threadId === threadId).at(-1);
  return {
    segments,
    byOwner: new Map(),
    current,
    open(spaceId, threadId) {
      const existing = current(threadId);
      if (existing) return existing;
      const first: FakeSegment = {
        spaceId,
        threadId,
        sessionId: randomUUID(),
        segmentIndex: 0,
        reason: null,
        workspaceId: null,
      };
      segments.push(first);
      return first;
    },
    ofSession: (sessionId) => segments.find((s) => s.sessionId === sessionId),
  };
}

const refOf = (s: FakeSegment): ThreadRef => ({
  threadId: s.threadId,
  sessionId: s.sessionId,
  segmentIndex: s.segmentIndex,
});

// --- runs ------------------------------------------------------------------------------------

export interface FakeRuns extends RunService {
  /** Every `start`, in order. A repeat with a known idempotency key is not added again. */
  started: { space: SpaceRef; input: StartRunInput; run: StartedRun }[];
  cancelled: { runId: string; reason: EndReason }[];
  /**
   * How runs end. Default: every run succeeds at once with summary `ok`. Return null to leave a
   * run running until `finish` is called.
   */
  respond(fn: (input: StartRunInput, run: StartedRun) => Partial<RunOutcome> | null): void;
  /** Ends a running run. Missing fields default to a success. */
  finish(runId: string, outcome?: Partial<RunOutcome>): RunOutcome;
  outcome(runId: string): RunOutcome | undefined;
}

function createFakeRuns(threads: ThreadStore, events?: EventBus): FakeRuns {
  const started: FakeRuns["started"] = [];
  const cancelled: FakeRuns["cancelled"] = [];
  const outcomes = new Map<string, RunOutcome>();
  const byKey = new Map<string, StartedRun>();
  const waiters = new Set<() => void>();
  let responder: Parameters<FakeRuns["respond"]>[0] = () => ({});

  const finish = (runId: string, partial: Partial<RunOutcome> = {}): RunOutcome => {
    const entry = started.find((s) => s.run.runId === runId);
    if (!entry) throw new Error(`fake runs: unknown run ${runId}`);
    const existing = outcomes.get(runId);
    if (existing) return existing;
    const outcome: RunOutcome = {
      ...entry.run,
      state: "succeeded",
      endReason: null,
      summary: "ok",
      costMicrousd: 0,
      estimated: false,
      ...partial,
    };
    outcomes.set(runId, outcome);
    for (const w of [...waiters]) w();
    events?.emit("run.finished", {
      spaceId: entry.space.id,
      sessionId: outcome.sessionId,
      threadId: outcome.threadId,
      runId,
      state: outcome.state,
      endReason: outcome.endReason,
    });
    return outcome;
  };

  return {
    started,
    cancelled,
    respond(fn) {
      responder = fn;
    },
    finish,
    outcome: (runId) => outcomes.get(runId),
    start(space, input) {
      const key = input.idempotencyKey ? `${space.id}:${input.idempotencyKey}` : null;
      const repeat = key ? byKey.get(key) : undefined;
      if (repeat) return Promise.resolve(repeat);
      if (input.threadId && input.sessionId)
        return Promise.reject(new Error("fake runs: set threadId or sessionId, not both"));

      const segment = input.threadId
        ? threads.open(space.id, input.threadId)
        : input.sessionId
          ? threads.ofSession(input.sessionId)
          : undefined;
      const run: StartedRun = {
        runId: randomUUID(),
        sessionId: segment?.sessionId ?? input.sessionId ?? randomUUID(),
        threadId: segment?.threadId ?? null,
        segmentIndex: segment?.segmentIndex ?? null,
      };
      if (key) byKey.set(key, run);
      started.push({ space, input, run });
      events?.emit("run.started", {
        spaceId: space.id,
        sessionId: run.sessionId,
        threadId: run.threadId,
        runId: run.runId,
        agentId: input.agentId,
      });
      const partial = responder(input, run);
      if (partial) finish(run.runId, partial);
      return Promise.resolve(run);
    },
    wait(_space, runId, opts) {
      return waitFor(
        waiters,
        () => outcomes.has(runId),
        () => outcomes.get(runId)!,
        opts,
      );
    },
    cancel(_space, runId, reason) {
      cancelled.push({ runId, reason });
      if (!outcomes.has(runId) && started.some((s) => s.run.runId === runId))
        finish(runId, { state: "cancelled", endReason: reason, summary: "" });
      return Promise.resolve();
    },
  };
}

// --- approvals -------------------------------------------------------------------------------

export interface FakeApprovals extends ApprovalService {
  all(): Approval[];
  pending(): Approval[];
  /** Moves a pending approval to `expired` or `cancelled`, as the sweeper or recovery would. */
  settle(approvalId: string, status: "expired" | "cancelled"): Approval;
  /** Marks an approved approval used. False when it was not approved or already used. */
  consume(approvalId: string): boolean;
}

function createFakeApprovals(events?: EventBus): FakeApprovals {
  const rows = new Map<string, { spaceId: string; approval: Approval }>();
  const waiters = new Set<() => void>();
  const copy = (a: Approval): Approval => structuredClone(a);
  const row = (approvalId: string) => {
    const r = rows.get(approvalId);
    if (!r) throw new Error(`fake approvals: unknown approval ${approvalId}`);
    return r;
  };
  const resolve = (approvalId: string, status: ApprovalStatus, patch: Partial<Approval> = {}) => {
    const r = row(approvalId);
    if (r.approval.status !== "pending") return copy(r.approval); // first decision wins
    Object.assign(r.approval, patch, { status, decidedAt: now() });
    for (const w of [...waiters]) w();
    events?.emit("approval.resolved", { spaceId: r.spaceId, approvalId, status });
    return copy(r.approval);
  };
  return {
    all: () => [...rows.values()].map((r) => copy(r.approval)),
    pending: () =>
      [...rows.values()]
        .filter((r) => r.approval.status === "pending")
        .map((r) => copy(r.approval)),
    settle: (approvalId, status) => resolve(approvalId, status),
    consume(approvalId) {
      const { approval } = row(approvalId);
      if (approval.status !== "approved" || approval.consumedAt) return false;
      approval.consumedAt = now();
      return true;
    },
    // A draft may carry `runId` and `rootRunId` (cast in a test): they are kept as given, so a
    // test can stand for an approval asked by a run, or by a run something delegated to.
    request(space, draft: ApprovalDraft) {
      const { expiresInMs, ...rest } = draft;
      const approval: Approval = {
        ...structuredClone(rest),
        id: randomUUID(),
        status: "pending",
        createdAt: now(),
        expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      };
      rows.set(approval.id, { spaceId: space.id, approval });
      events?.emit("approval.requested", { spaceId: space.id, approvalId: approval.id });
      return Promise.resolve({ approvalId: approval.id });
    },
    get: (_space, approvalId) => settled(() => copy(row(approvalId).approval)),
    decide: (_space, approvalId, decision, by) =>
      settled(() =>
        resolve(approvalId, decision === "approve" ? "approved" : "denied", {
          decidedBy: by.userId,
          decidedVia: by.via,
        }),
      ),
    wait(_space, approvalId, opts) {
      return waitFor(
        waiters,
        () => rows.get(approvalId)?.approval.status !== "pending",
        () => copy(row(approvalId).approval),
        opts,
      );
    },
  };
}

// --- sessions and threads --------------------------------------------------------------------

export interface FakeSessions extends SessionService {
  /** Every posted message, in order. A repeat with a known idempotency key is not added again. */
  messages: { space: SpaceRef; sessionId: string; messageId: string; msg: PostMessage }[];
  /** Every call session made, in order; `endedAt` is set by `endCall`. */
  calls: { spaceId: string; sessionId: string; agentId: string; userId: string; endedAt: string | null }[];
  /** Every segment of every thread, in creation order. */
  segments: FakeSegment[];
  /** The current segment of a thread. */
  current(threadId: string): FakeSegment | undefined;
  /**
   * What `thread` answers, by thread id: filled for the threads `agentThread` and
   * `routineThread` open, and by `addChat`. Change an entry to archive a chat or hand it to
   * another agent; delete it to stand for a deleted chat.
   */
  threadFacts: Map<string, ThreadFacts & { spaceId: string }>;
  /** Another chat with an agent, besides its main one (or a child chat, with `child`). */
  addChat(
    space: SpaceRef,
    chat: { agentId: string; archived?: boolean; child?: boolean },
  ): ThreadRef;
  /** What `mainAgent` answers for the space from now on; null (the start) for a space with none. */
  setMainAgent(space: SpaceRef, agentId: string | null): void;
}

function createFakeSessions(threads: ThreadStore, events?: EventBus): FakeSessions {
  const messages: FakeSessions["messages"] = [];
  const calls: FakeSessions["calls"] = [];
  const byKey = new Map<string, string>();
  const threadFacts: FakeSessions["threadFacts"] = new Map();
  const threadOf = (
    space: SpaceRef,
    owner: string,
    facts: Omit<ThreadFacts, "threadId">,
  ): ThreadRef => {
    const k = `${space.id}:${owner}`;
    let threadId = threads.byOwner.get(k);
    if (!threadId) {
      threads.byOwner.set(k, (threadId = randomUUID()));
      threadFacts.set(threadId, { spaceId: space.id, threadId, ...facts });
    }
    return refOf(threads.open(space.id, threadId));
  };
  const plain = { archived: false, child: false };
  const mainBySpace = new Map<string, string>();
  return {
    messages,
    calls,
    threadFacts,
    setMainAgent(space, agentId) {
      if (agentId === null) mainBySpace.delete(space.id);
      else mainBySpace.set(space.id, agentId);
    },
    mainAgent(space) {
      const id = mainBySpace.get(space.id);
      return Promise.resolve(id ? { id } : null);
    },
    addChat(space, chat) {
      const threadId = randomUUID();
      threadFacts.set(threadId, {
        spaceId: space.id,
        threadId,
        kind: "agent",
        agentId: chat.agentId,
        archived: chat.archived ?? false,
        child: chat.child ?? false,
      });
      return refOf(threads.open(space.id, threadId));
    },
    thread(space, threadId) {
      const facts = threadFacts.get(threadId);
      if (!facts || facts.spaceId !== space.id) return Promise.resolve(null);
      const { kind, agentId, archived, child } = facts;
      return Promise.resolve({ threadId, kind, agentId, archived, child });
    },
    segments: threads.segments,
    current: (threadId) => threads.current(threadId),
    post(space, sessionId, msg) {
      const key = msg.idempotencyKey ? `${space.id}:${msg.idempotencyKey}` : null;
      const repeat = key ? byKey.get(key) : undefined;
      if (repeat) return Promise.resolve({ messageId: repeat });
      const messageId = randomUUID();
      if (key) byKey.set(key, messageId);
      messages.push({ space, sessionId, messageId, msg: structuredClone(msg) });
      events?.emit("session.changed", {
        spaceId: space.id,
        sessionId,
        threadId: threads.ofSession(sessionId)?.threadId ?? null,
      });
      return Promise.resolve({ messageId });
    },
    createCall(space, input: CallStart) {
      const sessionId = randomUUID();
      calls.push({ spaceId: space.id, sessionId, ...input, endedAt: null });
      return Promise.resolve({ sessionId });
    },
    endCall(space, sessionId) {
      const call = calls.find((c) => c.spaceId === space.id && c.sessionId === sessionId);
      if (!call) return Promise.reject(new Error(`fake sessions: unknown call ${sessionId}`));
      call.endedAt ??= now();
      return Promise.resolve();
    },
    routineThread: (space, automationId) =>
      Promise.resolve(
        threadOf(space, `automation:${automationId}`, { kind: "routine", agentId: null, ...plain }),
      ),
    agentThread: (space, agentId) =>
      Promise.resolve(threadOf(space, `agent:${agentId}`, { kind: "agent", agentId, ...plain })),
    startSegment(space, threadId, input: StartSegmentInput) {
      const previous = threads.current(threadId);
      if (!previous) return Promise.reject(new Error(`fake sessions: unknown thread ${threadId}`));
      const next: FakeSegment = {
        spaceId: space.id,
        threadId,
        sessionId: randomUUID(),
        segmentIndex: previous.segmentIndex + 1,
        reason: input.reason,
        workspaceId: input.workspaceId === undefined ? previous.workspaceId : input.workspaceId,
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
      };
      threads.segments.push(next);
      events?.emit("thread.changed", { spaceId: space.id, threadId });
      return Promise.resolve(refOf(next));
    },
  };
}

// --- budget, audit, redaction, intake --------------------------------------------------------

export interface FakeBudget extends BudgetService {
  checks: { spaceId: string; agentId?: string; estimateMicrousd: number }[];
  recorded: {
    spaceId: string;
    kind: "router" | "assist" | "node" | "voice";
    microusd: number;
    estimated: boolean;
    ref?: string;
  }[];
  /** Every later check is refused with this cap, until `allow()`. */
  refuse(cap: BudgetCap, resetsAt?: string): void;
  allow(): void;
}

function createFakeBudget(): FakeBudget {
  let refusal: { cap: BudgetCap; resetsAt?: string } | null = null;
  const checks: FakeBudget["checks"] = [];
  const recorded: FakeBudget["recorded"] = [];
  return {
    checks,
    recorded,
    refuse(cap, resetsAt) {
      refusal = { cap, ...(resetsAt ? { resetsAt } : {}) };
    },
    allow() {
      refusal = null;
    },
    check(space, q) {
      checks.push({ spaceId: space.id, ...q });
      return Promise.resolve(refusal ? { ok: false as const, ...refusal } : { ok: true as const });
    },
    record(space, entry) {
      recorded.push({ spaceId: space.id, ...entry });
      return Promise.resolve();
    },
  };
}

export interface FakeAudit extends AuditLog {
  rows: {
    spaceId: string;
    actor: Author;
    action: string;
    target?: string;
    detail?: Record<string, unknown>;
  }[];
}

function createFakeAudit(): FakeAudit {
  const rows: FakeAudit["rows"] = [];
  return {
    rows,
    write(space, row) {
      rows.push({ spaceId: space.id, ...structuredClone(row) });
      return Promise.resolve();
    },
  };
}

export const REDACTED = "[redacted]";

export interface FakeRedactor extends Redactor {
  /** Makes the redactor replace this value wherever it appears. */
  addSecret(value: string): void;
}

/** Replaces known values with `[redacted]`. Sensitive paths: `.env*`, `*.pem`, `*.key`, `id_*`. */
export function createFakeRedactor(secrets: string[] = []): FakeRedactor {
  const known = new Set(secrets.filter((s) => s.length > 0));
  const redact = (text: string) => {
    let out = text;
    for (const s of known) out = out.replaceAll(s, REDACTED);
    return out;
  };
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return redact(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [redact(k), walk(v)]));
    return value;
  };
  return {
    addSecret: (value) => void (value.length > 0 && known.add(value)),
    redact,
    redactJson: <T>(value: T) => walk(value) as T,
    isSensitivePath(path) {
      const name = basename(path);
      return name.startsWith(".env") || /\.(pem|key)$/.test(name) || name.startsWith("id_");
    },
  };
}

export interface FakeIntake extends ChannelIntake {
  /** Every message a channel plugin handed over. */
  received: { space: SpaceRef; msg: InboundMessage }[];
  /** Messages no listener claimed: the ones that would start or continue a chat. */
  unclaimed: InboundMessage[];
}

function createFakeIntake(): FakeIntake {
  const received: FakeIntake["received"] = [];
  const unclaimed: InboundMessage[] = [];
  const listeners = new Set<{
    spaceId: string;
    channelId: string;
    fn: (m: InboundMessage) => Promise<boolean>;
  }>();
  return {
    received,
    unclaimed,
    async receive(space, msg) {
      received.push({ space, msg });
      for (const l of [...listeners]) {
        if (l.spaceId !== space.id || l.channelId !== msg.channelId) continue;
        if (await l.fn(msg)) return;
      }
      unclaimed.push(msg);
    },
    listen(space, channelId, fn): Disposable {
      const entry = { spaceId: space.id, channelId, fn };
      listeners.add(entry);
      return { dispose: () => void listeners.delete(entry) };
    },
  };
}

// --- tools -----------------------------------------------------------------------------------

export interface FakeTools extends ToolInvoker {
  /** Every invoke with its outcome, in order. */
  calls: { space: SpaceRef; call: ToolCall; outcome: ToolOutcome }[];
  /** Cards and progress lines the tools emitted. */
  emitted: { tool: string; event: ToolEmit }[];
  /**
   * Makes a real tool invocable. The fake walks the pipeline of architecture 7.2: grants, input
   * validation, budget, approval (with `confirm` and the binding), execute, output validation
   * and redaction.
   */
  add(tool: ToolDef, opts?: { secrets?: PluginSecrets }): void;
  /** Scripts the outcome for a tool name instead. Takes precedence over `add`. */
  handle(
    name: string,
    fn: (call: ToolCall, space: SpaceRef) => ToolOutcome | Promise<ToolOutcome>,
  ): void;
  /** An estimate above this needs approval even for a tool that is not outward. Default: no cap. */
  perCallCapMicrousd: number;
  /**
   * The tools an agent lists (`agents.allowed_tools`), for `readToolsFor` and `invokeForCall`.
   * Every added `everyAgent` tool is granted besides, as for a real run.
   */
  agentTools(agentId: string, names: string[]): void;
  /** Every `invokeForCall` with its outcome, in order (also in `calls`, as the call it became). */
  callCalls: { space: SpaceRef; call: CallToolCall; outcome: ToolOutcome }[];
}

function createFakeTools(deps: {
  services: Services;
  approvals: FakeApprovals;
  budget: FakeBudget;
  redact: FakeRedactor;
}): FakeTools {
  const added = new Map<string, { tool: ToolDef; secrets: PluginSecrets }>();
  const handlers = new Map<string, Parameters<FakeTools["handle"]>[1]>();
  const done = new Map<string, ToolOutcome>();
  const listed = new Map<string, string[]>();
  const log = createMemoryLogger();

  /** What the agent's run would be granted, of the tools added: its list, then `everyAgent` ones. */
  function agentGrants(agentId: string): string[] {
    const onAgent = (t: ToolDef) => !t.surface || t.surface.includes("agent");
    const out = (listed.get(agentId) ?? []).filter((n) => {
      const t = added.get(n)?.tool;
      return !!t && onAgent(t);
    });
    for (const { tool } of added.values())
      if (tool.everyAgent && onAgent(tool) && !out.includes(tool.name)) out.push(tool.name);
    return out;
  }

  async function run(
    self: FakeTools,
    space: SpaceRef,
    call: ToolCall,
    /** Set for a voice call's (`invokeForCall`): the tool sees it as `ctx.call`. */
    forCall: ToolCallContext["call"] | null = null,
  ): Promise<ToolOutcome> {
    const handler = handlers.get(call.tool);
    if (handler) return handler(call, space);
    const entry = added.get(call.tool);
    if (!entry)
      return {
        status: "refused",
        reason: "unavailable",
        message: `There is no tool "${call.tool}" in this space.`,
      };
    const { tool } = entry;
    if (!call.grants.tools.includes(tool.name))
      return {
        status: "refused",
        reason: "grant",
        message: `The tool "${tool.name}" is not granted.`,
      };

    const key = call.idempotencyKey ? `${space.id}:${tool.name}:${call.idempotencyKey}` : null;
    const first = key ? done.get(key) : undefined;
    if (first) return first;

    const parsed = tool.input.safeParse(call.input);
    if (!parsed.success)
      return { status: "error", message: `Invalid input: ${parsed.error.message}` };
    const input: unknown = parsed.data;

    const ctx: ToolCallContext = {
      callId: randomUUID(),
      space,
      origin: call.origin,
      ...(forCall ? { call: forCall } : {}),
      signal: new AbortController().signal,
      idempotencyKey: call.idempotencyKey ?? randomUUID(),
      secrets: entry.secrets,
      services: deps.services,
      emit: (event) => void self.emitted.push({ tool: tool.name, event }),
      log,
    };

    const estimate = tool.estimateCost?.(input, ctx) ?? 0;
    const budget = await deps.budget.check(space, { estimateMicrousd: estimate });
    if (!budget.ok)
      return {
        status: "refused",
        reason: "budget",
        message: `The ${budget.cap} budget is used up.`,
      };

    let execInput: unknown = input;
    if (tool.effect === "outward" || estimate > self.perCallCapMicrousd) {
      // A voice call cannot ask the owner: refused, never queued.
      if (forCall)
        return {
          status: "refused",
          reason: "budget",
          message: "This would need the owner's OK, which cannot be asked on a call.",
        };
      if (!call.approvalId) {
        const asked = (await tool.confirm?.(input, ctx)) ?? {
          action: tool.title,
          summary: `Costs about ${estimate} micro-USD.`,
          binding: input,
        };
        if ("blocked" in asked)
          return { status: "refused", reason: "blocked", message: asked.blocked };
        const { approvalId } = await deps.approvals.request(space, {
          origin: call.origin,
          tool: tool.name,
          action: asked.action,
          summary: asked.summary,
          ...(asked.details ? { details: asked.details } : {}),
          binding: asked.binding,
          expiresInMs: call.origin.kind === "automation" ? AUTOMATION_APPROVAL_TTL_MS : 15 * 60_000,
        });
        return { status: "needs_approval", approvalId };
      }
      const approval = await deps.approvals.get(space, call.approvalId);
      if (approval.tool !== tool.name)
        return {
          status: "refused",
          reason: "denied",
          message: "That approval is for another action.",
        };
      if (approval.status === "pending")
        return { status: "needs_approval", approvalId: approval.id };
      if (approval.status === "expired")
        return {
          status: "refused",
          reason: "expired",
          message: "The approval expired unanswered.",
        };
      if (approval.status !== "approved")
        return { status: "refused", reason: "denied", message: "The owner did not approve this." };
      if (!deps.approvals.consume(approval.id))
        return { status: "refused", reason: "denied", message: "That approval was already used." };
      ctx.approved = { approvalId: approval.id, binding: approval.binding };
      // Without a confirm of its own, the tool runs on the input that was approved (the binding).
      if (!tool.confirm) {
        const bound = tool.input.safeParse(approval.binding);
        if (!bound.success)
          return {
            status: "refused",
            reason: "denied",
            message: "That approval does not match this tool's input.",
          };
        execInput = bound.data;
      }
    }

    let outcome: ToolOutcome;
    try {
      const result = await tool.execute(execInput, ctx);
      const output = tool.output.safeParse(result.output);
      if (!output.success) {
        outcome = {
          status: "error",
          message: `The tool returned an invalid output: ${output.error.message}`,
        };
      } else {
        const clean: unknown = deps.redact.redactJson(output.data);
        outcome = {
          status: "ok",
          output: clean,
          text: JSON.stringify(clean),
          costMicrousd: result.costMicrousd ?? 0,
        };
      }
    } catch (err) {
      outcome = { status: "error", message: deps.redact.redact(errorMessage(err)) };
    }
    if (key && outcome.status === "ok") done.set(key, outcome);
    return outcome;
  }

  const self: FakeTools = {
    calls: [],
    callCalls: [],
    emitted: [],
    perCallCapMicrousd: Number.POSITIVE_INFINITY,
    agentTools(agentId, names) {
      listed.set(agentId, [...names]);
    },
    readToolsFor(_space, agentId) {
      const out: FastModelTool[] = [];
      for (const name of agentGrants(agentId)) {
        const tool = added.get(name)!.tool;
        if (tool.effect === "read")
          out.push({ name, description: tool.description, parameters: toolParameters(tool) });
      }
      return Promise.resolve(out);
    },
    async invokeForCall(space, c) {
      const tool = added.get(c.tool)?.tool;
      const grants = agentGrants(c.agentId);
      const call: ToolCall = {
        tool: c.tool,
        input: c.input,
        origin: { kind: "owner", userId: c.userId },
        grants: { tools: grants, credentials: [] },
        ...(c.idempotencyKey ? { idempotencyKey: c.idempotencyKey } : {}),
      };
      let outcome: ToolOutcome;
      if (!tool)
        outcome = { status: "refused", reason: "unavailable", message: `There is no tool "${c.tool}" in this space.` };
      else if (tool.effect !== "read")
        outcome = { status: "refused", reason: "grant", message: `A call may use read tools only; "${c.tool}" is not one.` };
      else if (!grants.includes(tool.name))
        outcome = { status: "refused", reason: "grant", message: `The tool "${tool.name}" is not granted.` };
      else
        outcome = await run(self, space, call, {
          callSessionId: c.callSessionId,
          agentId: c.agentId,
          credentialIds: [],
        });
      self.calls.push({ space, call, outcome });
      self.callCalls.push({ space, call: c, outcome });
      return outcome;
    },
    add(tool, opts) {
      added.set(tool.name, { tool, secrets: opts?.secrets ?? createFakeSecrets() });
    },
    handle(name, fn) {
      handlers.set(name, fn);
    },
    async invoke(space, call) {
      const outcome = await run(self, space, call);
      self.calls.push({ space, call, outcome });
      return outcome;
    },
  };
  return self;
}

// --- all of them -----------------------------------------------------------------------------

export interface FakeServices {
  /** Has every key below provided. */
  services: Services;
  runs: FakeRuns;
  tools: FakeTools;
  approvals: FakeApprovals;
  sessions: FakeSessions;
  budget: FakeBudget;
  audit: FakeAudit;
  redact: FakeRedactor;
  intake: FakeIntake;
  /** No files until the test puts some: `roots` answers none. */
  agentFiles: FakeAgentFiles;
}

/**
 * In-memory `Runs`, `Tools`, `Approvals`, `Sessions`, `Budget`, `Intake`, `Audit`, `Redact` and `AgentFiles`.
 * `into`: provide them on existing services (a kernel's) instead of new ones. `events`: also
 * emit the kernel events the real engine emits (`run.finished`, `approval.resolved`, ...).
 */
export function createFakeServices(o: { into?: Services; events?: EventBus } = {}): FakeServices {
  const services = o.into ?? createServices();
  const threads = createThreadStore();
  const runs = createFakeRuns(threads, o.events);
  const approvals = createFakeApprovals(o.events);
  const sessions = createFakeSessions(threads, o.events);
  const budget = createFakeBudget();
  const audit = createFakeAudit();
  const redact = createFakeRedactor();
  const intake = createFakeIntake();
  const tools = createFakeTools({ services, approvals, budget, redact });
  const agentFiles = createFakeAgentFiles();
  services.provide(Runs, runs);
  services.provide(Tools, tools);
  services.provide(Approvals, approvals);
  services.provide(Sessions, sessions);
  services.provide(Budget, budget);
  services.provide(Intake, intake);
  services.provide(Audit, audit);
  services.provide(Redact, redact);
  services.provide(AgentFiles, agentFiles);
  return { services, runs, tools, approvals, sessions, budget, audit, redact, intake, agentFiles };
}
