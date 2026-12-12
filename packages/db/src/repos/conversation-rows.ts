import { bool, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import type { Dialect } from "../sql.js";
import { num, numN, str, strN } from "./rows.js";

/**
 * Row types and decoders of the conversation tables (threads, sessions, session_workspaces,
 * messages, runs, run_events) and the transcript sequence. Internal: the package index does not
 * re-export this file; the repositories re-export the row types.
 */

type Row = Record<string, unknown>;

const tsN = nullable(ts);
/**
 * JSON columns. Postgres `jsonb` arrives parsed (a JSON string value arrives as a JS string, so
 * it must not be parsed again); SQLite keeps JSON text.
 */
const jsonAny = {
  dec: (v: unknown, d: Dialect): unknown => (d === "pg" ? v : JSON.parse(v as string)),
};
const jsonN = {
  dec: (v: unknown, d: Dialect): unknown =>
    v === null || v === undefined ? null : jsonAny.dec(v, d),
};

/**
 * The next value of the space-wide transcript sequence (the `seq` of messages and runs, and a
 * thread's `cleared_before`). Postgres: the `transcript_seq` sequence. SQLite: the one-row
 * `transcript_seq (value)` table, which the space's writer lock keeps consistent.
 */
export async function nextSeq(db: Db): Promise<number> {
  const row =
    db.kind === "pg"
      ? await db.one<{ n: unknown }>(sql`SELECT nextval('transcript_seq') AS n`)
      : await db.one<{ n: unknown }>(
          sql`UPDATE transcript_seq SET value = value + 1 RETURNING value AS n`,
        );
  if (!row) throw new Error("transcript_seq: no value");
  return num(row.n);
}

export interface Thread {
  id: string;
  kind: string;
  agentId: string | null;
  automationId: string | null;
  title: string;
  lastMessagePreview: string;
  lastMessageAt: Date | null;
  lastActivityAt: Date;
  unreadCount: number;
  lastReadAt: Date | null;
  state: string;
  clearedBefore: number | null;
  currentSessionId: string | null;
  segmentCount: number;
  archivedAt: Date | null;
  isDefault: boolean;
  parentThreadId: string | null;
  origin: string;
  originKey: string | null;
  /**
   * Who keeps the chat from being deleted: `default` (an agent's default chat, set by the
   * database), a plugin id (a chat the plugin made and keeps, e.g. Slack's direct message), or
   * null (the owner may delete it).
   */
  protectedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function threadRow(r: Row, d: Dialect): Thread {
  return {
    id: str(r.id),
    kind: str(r.kind),
    agentId: strN(r.agent_id),
    automationId: strN(r.automation_id),
    title: str(r.title),
    lastMessagePreview: str(r.last_message_preview),
    lastMessageAt: tsN.dec(r.last_message_at, d),
    lastActivityAt: ts.dec(r.last_activity_at, d),
    unreadCount: num(r.unread_count),
    lastReadAt: tsN.dec(r.last_read_at, d),
    state: str(r.state),
    clearedBefore: numN(r.cleared_before),
    currentSessionId: strN(r.current_session_id),
    segmentCount: num(r.segment_count),
    archivedAt: tsN.dec(r.archived_at, d),
    isDefault: bool.dec(r.is_default, d),
    parentThreadId: strN(r.parent_thread_id),
    origin: str(r.origin),
    originKey: strN(r.origin_key),
    protectedBy: strN(r.protected_by),
    createdAt: ts.dec(r.created_at, d),
    updatedAt: ts.dec(r.updated_at, d),
  };
}

export interface Session {
  id: string;
  title: string;
  kind: string;
  agentId: string | null;
  workspaceId: string | null;
  harness: string | null;
  model: string | null;
  pickedBy: string | null;
  pickReason: string | null;
  conversationId: string | null;
  slug: string | null;
  branch: string | null;
  baseSha: string | null;
  tipSha: string | null;
  checkoutPath: string | null;
  changes: string;
  prUrl: string | null;
  parentSessionId: string | null;
  rootSessionId: string | null;
  depth: number;
  originKind: string;
  originRef: unknown;
  automationId: string | null;
  threadId: string | null;
  segmentIndex: number | null;
  startedReason: string | null;
  summary: string | null;
  /** Target branch of the main folder the owner picked. Null: the repository's base branch. */
  baseBranch: string | null;
  /** When the owner picked this segment's folder set. Null: the extras are the agent's folders. */
  foldersPickedAt: Date | null;
  endedAt: Date | null;
  archivedAt: Date | null;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export function sessionRow(r: Row, d: Dialect): Session {
  return {
    id: str(r.id),
    title: str(r.title),
    kind: str(r.kind),
    agentId: strN(r.agent_id),
    workspaceId: strN(r.workspace_id),
    harness: strN(r.harness),
    model: strN(r.model),
    pickedBy: strN(r.picked_by),
    pickReason: strN(r.pick_reason),
    conversationId: strN(r.conversation_id),
    slug: strN(r.slug),
    branch: strN(r.branch),
    baseSha: strN(r.base_sha),
    tipSha: strN(r.tip_sha),
    checkoutPath: strN(r.checkout_path),
    changes: str(r.changes),
    prUrl: strN(r.pr_url),
    parentSessionId: strN(r.parent_session_id),
    rootSessionId: strN(r.root_session_id),
    depth: num(r.depth),
    originKind: str(r.origin_kind),
    originRef: jsonN.dec(r.origin_ref, d),
    automationId: strN(r.automation_id),
    threadId: strN(r.thread_id),
    segmentIndex: numN(r.segment_index),
    startedReason: strN(r.started_reason),
    summary: strN(r.summary),
    baseBranch: strN(r.base_branch),
    foldersPickedAt: tsN.dec(r.folders_picked_at, d),
    endedAt: tsN.dec(r.ended_at, d),
    archivedAt: tsN.dec(r.archived_at, d),
    lastActivityAt: ts.dec(r.last_activity_at, d),
    createdAt: ts.dec(r.created_at, d),
    updatedAt: ts.dec(r.updated_at, d),
  };
}

export interface SessionWorkspace {
  sessionId: string;
  workspaceId: string;
  slug: string;
  branch: string;
  baseSha: string;
  tipSha: string | null;
  checkoutPath: string | null;
  changes: string;
  prUrl: string | null;
  /** The base this checkout was cut from. Null: the repository's base branch. */
  baseBranch: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function sessionWorkspaceRow(r: Row, d: Dialect): SessionWorkspace {
  return {
    sessionId: str(r.session_id),
    workspaceId: str(r.workspace_id),
    slug: str(r.slug),
    branch: str(r.branch),
    baseSha: str(r.base_sha),
    tipSha: strN(r.tip_sha),
    checkoutPath: strN(r.checkout_path),
    changes: str(r.changes),
    prUrl: strN(r.pr_url),
    baseBranch: strN(r.base_branch),
    createdAt: ts.dec(r.created_at, d),
    updatedAt: ts.dec(r.updated_at, d),
  };
}

export interface Message {
  id: string;
  sessionId: string;
  threadId: string | null;
  runId: string | null;
  seq: number;
  authorKind: string;
  authorRef: string | null;
  text: string;
  attachments: unknown;
  card: unknown;
  status: string;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function messageRow(r: Row, d: Dialect): Message {
  return {
    id: str(r.id),
    sessionId: str(r.session_id),
    threadId: strN(r.thread_id),
    runId: strN(r.run_id),
    seq: num(r.seq),
    authorKind: str(r.author_kind),
    authorRef: strN(r.author_ref),
    text: str(r.text),
    attachments: jsonAny.dec(r.attachments, d),
    card: jsonN.dec(r.card, d),
    status: str(r.status),
    idempotencyKey: strN(r.idempotency_key),
    createdAt: ts.dec(r.created_at, d),
    updatedAt: ts.dec(r.updated_at, d),
  };
}

export interface Run {
  id: string;
  sessionId: string;
  threadId: string | null;
  seq: number;
  agentId: string;
  harness: string;
  model: string | null;
  parentRunId: string | null;
  rootRunId: string | null;
  depth: number;
  status: string;
  endReason: string | null;
  errorMessage: string | null;
  grants: unknown;
  limits: unknown;
  permission: string | null;
  turns: number;
  costMicrousd: number;
  toolCostMicrousd: number;
  delegatedCostMicrousd: number;
  costEstimated: boolean;
  apiEquivMicrousd: number | null;
  inputTokens: number;
  outputTokens: number;
  lastSeq: number;
  report: unknown;
  pid: number | null;
  harnessCommand: string | null;
  origin: string | null;
  idempotencyKey: string | null;
  /** The memory commit made after this run that changed its agent's folder; null when none. */
  memorySha: string | null;
  /** That folder, relative to the space's memory root (the agent's slug when the run ended). */
  memoryDir: string | null;
  /** Files of `memoryDir` the commit changed. */
  memoryFiles: number | null;
  /** The commit that undid this run's memory change, once the owner undid it. */
  memoryUndoSha: string | null;
  /** Fingerprint of the agent instructions and skills dispatched for this run. */
  agentVersionHash: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function runRow(r: Row, d: Dialect): Run {
  return {
    id: str(r.id),
    sessionId: str(r.session_id),
    threadId: strN(r.thread_id),
    seq: num(r.seq),
    agentId: str(r.agent_id),
    harness: str(r.harness),
    model: strN(r.model),
    parentRunId: strN(r.parent_run_id),
    rootRunId: strN(r.root_run_id),
    depth: num(r.depth),
    status: str(r.status),
    endReason: strN(r.end_reason),
    errorMessage: strN(r.error_message),
    grants: jsonAny.dec(r.grants, d),
    limits: jsonAny.dec(r.limits, d),
    permission: strN(r.permission),
    turns: num(r.turns),
    costMicrousd: num(r.cost_microusd),
    toolCostMicrousd: num(r.tool_cost_microusd),
    delegatedCostMicrousd: num(r.delegated_cost_microusd),
    costEstimated: bool.dec(r.cost_estimated, d),
    apiEquivMicrousd: numN(r.api_equiv_microusd),
    inputTokens: num(r.input_tokens),
    outputTokens: num(r.output_tokens),
    lastSeq: num(r.last_seq),
    report: jsonN.dec(r.report, d),
    pid: numN(r.pid),
    harnessCommand: strN(r.harness_command),
    origin: strN(r.origin),
    idempotencyKey: strN(r.idempotency_key),
    memorySha: strN(r.memory_sha),
    memoryDir: strN(r.memory_dir),
    memoryFiles: numN(r.memory_files),
    memoryUndoSha: strN(r.memory_undo_sha),
    agentVersionHash: strN(r.agent_version_hash),
    startedAt: tsN.dec(r.started_at, d),
    finishedAt: tsN.dec(r.finished_at, d),
    createdAt: ts.dec(r.created_at, d),
    updatedAt: ts.dec(r.updated_at, d),
  };
}

export interface RunEventRow {
  runId: string;
  seq: number;
  type: string;
  data: unknown;
  createdAt: Date;
}

export function runEventRow(r: Row, d: Dialect): RunEventRow {
  return {
    runId: str(r.run_id),
    seq: num(r.seq),
    type: str(r.type),
    data: jsonAny.dec(r.data, d),
    createdAt: ts.dec(r.created_at, d),
  };
}
