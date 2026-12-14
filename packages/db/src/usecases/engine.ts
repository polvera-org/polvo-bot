/**
 * Multi-statement and transactional operations for `packages/engine`: one named function
 * per former handle-holding block, each on one transaction (`inSpaceTx`). Encryption stays in
 * the engine: it reaches these through callbacks that run inside the transaction, so a throw
 * from one rolls the transaction back.
 */
import { ts } from "../codec.js";
import type { SpaceRef } from "../db.js";
import { getAgent } from "../repos/agents.js";
import type { Agent } from "../repos/agents.js";
import type { Message, Run, Session, Thread } from "../repos/conversation-rows.js";
import {
  createCredential,
  getCredential,
  getCredentialSecret,
  lockCredential,
  touchCredentialUsed,
  updateCredential,
  upsertSlotCredential,
} from "../repos/credentials.js";
import type {
  CredentialCreate,
  CredentialMeta,
  CredentialPatch,
  CredentialSecret,
} from "../repos/credentials.js";
import { writeAudit } from "../repos/audit.js";
import type { AuditInput } from "../repos/audit.js";
import { appendMessage, listSessionMessages } from "../repos/messages.js";
import { listSessionRuns } from "../repos/runs.js";
import {
  deleteSessionWorkspace,
  getSession,
  getSessionWorkspace,
  listChildSessions,
  listSessionTree,
  moveSessionWorkspaces,
  updateSession,
} from "../repos/sessions.js";
import {
  activeRunOfSessions,
  countOpenChildrenOf,
  createThread,
  deleteChats,
  deleteSessionTree,
  ensureCurrentSegment,
  getThread,
  listChatSessions,
  listChatTree,
  moveQueuedMessages,
  startSegment,
} from "../repos/threads.js";
import type { DeletedChats, SegmentStart } from "../repos/threads.js";
import { getWorkspace } from "../repos/workspaces.js";
import { BUSY_CHILD_STATES } from "../types.js";
import type { ChildState, SessionChanges, ThreadOrigin } from "../types.js";
import type { Workspace } from "../repos/workspaces.js";
import { isUniqueViolation } from "../errors.js";
import { PROPOSAL_LIVE_UQ } from "../repos/proposals.js";
import { num } from "../repos/rows.js";
import { inSpaceTx, onSpace } from "../scope.js";
import { sql } from "../sql.js";
import { countAwaitingOwner } from "./awaiting-owner.js";

// ── Credentials ────────────────────────────────────────────────────────────

/** Seals a secret onto a credential row id: the encrypted bag and the fields it describes. */
export type CredentialSeal = (id: string) => CredentialPatch;

/**
 * Reads a credential's encrypted bag and metadata, stamps `last_used_at` and calls `open`, all in
 * one transaction: a throwing `open` (a failed decrypt) rolls the stamp back. Null: no such row.
 */
export function openCredential<T>(
  space: SpaceRef,
  id: string,
  open: (row: CredentialSecret, meta: CredentialMeta | null) => T,
): Promise<T | null> {
  return inSpaceTx(space, async (db) => {
    const row = await getCredentialSecret(db, id);
    if (!row) return null;
    const meta = await getCredential(db, id);
    await touchCredentialUsed(db, id);
    return open(row, meta);
  });
}

/** A credential row with a placeholder bag, then `seal`'s bag bound to its id, in one transaction. */
export function createSealedCredential(
  space: SpaceRef,
  input: CredentialCreate,
  seal: CredentialSeal,
): Promise<CredentialMeta> {
  return inSpaceTx(space, async (db) => {
    const row = await createCredential(db, input);
    const sealed = await updateCredential(db, row.id, seal(row.id));
    if (!sealed) throw new Error("credential vanished during create");
    return sealed;
  });
}

/**
 * A plugin slot's credential (PLG-9), created or replaced, then sealed, in one transaction. The
 * upsert takes the row lock, so two saves of one slot serialize.
 */
export function upsertSealedSlotCredential(
  space: SpaceRef,
  input: CredentialCreate & { pluginId: string; slot: string },
  seal: CredentialSeal,
): Promise<CredentialMeta> {
  return inSpaceTx(space, async (db) => {
    const row = await upsertSlotCredential(db, input);
    const sealed = await updateCredential(db, row.id, seal(row.id));
    if (!sealed) throw new Error("credential vanished during save");
    return sealed;
  });
}

/** What `updateSealedCredential`'s plan writes. */
export interface CredentialUpdatePlan {
  patch: CredentialPatch;
  /** Replaces the secret. */
  seal?: CredentialSeal | undefined;
  /** Appended with the update, so the change and its record commit or roll back together. */
  audit?: AuditInput | undefined;
}

/**
 * Patches a credential in one transaction. `plan` sees the row locked as the write will find it
 * (it may throw to refuse), so a change built on it loses nothing another write saved meanwhile.
 * It returns the plain patch, a `seal` to replace the secret, and an audit row. Null: no such row.
 */
export function updateSealedCredential(
  space: SpaceRef,
  id: string,
  plan: (current: CredentialMeta) => CredentialUpdatePlan,
): Promise<CredentialMeta | null> {
  return inSpaceTx(space, async (db) => {
    const current = await lockCredential(db, id);
    if (!current) return null;
    const { patch, seal, audit } = plan(current);
    let row: CredentialMeta | null =
      Object.keys(patch).length > 0 ? await updateCredential(db, id, patch) : current;
    // A fresh IV every time the secret is written, even when it did not change.
    if (seal) row = await updateCredential(db, id, seal(id));
    if (audit) await writeAudit(db, audit);
    return row;
  });
}

// ── Threads ────────────────────────────────────────────────────────────────

/** What `createChatThread`'s guard sees before anything is written. */
export interface ChatThreadFacts {
  agent: Agent | null;
  /** Null when no workspace was asked for, or it does not exist. */
  workspace: Workspace | null;
  /** Null when no lead chat was asked for, or it does not exist. */
  parent: Thread | null;
}

/**
 * A new chat and its first segment, in one transaction. `guard` runs first, on what the chat
 * would hang on; it throws to refuse, and then nothing is written.
 */
export function createChatThread(
  space: SpaceRef,
  input: {
    agentId: string;
    title: string;
    origin: ThreadOrigin;
    originKey: string | null;
    parentThreadId: string | null;
    /** The plugin id that keeps the chat from being deleted. */
    protectedBy?: string | null | undefined;
    workspaceId?: string | null | undefined;
  },
  guard: (facts: ChatThreadFacts) => void,
): Promise<{ thread: Thread; segment: Session }> {
  return inSpaceTx(space, async (db) => {
    const { workspaceId, ...create } = input;
    guard({
      agent: await getAgent(db, input.agentId),
      workspace: workspaceId ? await getWorkspace(db, workspaceId) : null,
      parent: input.parentThreadId ? await getThread(db, input.parentThreadId) : null,
    });
    const thread = await createThread(db, create);
    const segment = await ensureCurrentSegment(
      db,
      thread.id,
      workspaceId !== undefined ? { workspaceId } : {},
    );
    return { thread, segment };
  });
}

/** What `deleteChatThread`'s guard sees before anything is deleted. */
export interface ChatDeleteFacts {
  thread: Thread;
  /** The chat and the chats a lead's `spawn` started under it, at any depth, parents first. */
  tree: Thread[];
  /** A queued or running run in any session of the tree, or null. */
  activeRunId: string | null;
  /** `children` rows of the tree that are not closed. */
  openChildren: number;
}

/** What a deleted chat left on disk to remove: its sessions' folders and its run ids. */
export interface DeletedChat extends DeletedChats {
  tree: Thread[];
  /** Segments and helper sessions, as they were before the delete (checkout paths included). */
  sessions: Session[];
}

/**
 * Deletes a chat, the chats started under it and everything that hangs on them, in one
 * transaction (`deleteChats`). `guard` runs first, on the facts read in the transaction; it
 * throws to refuse, and then nothing is deleted. Null: no such chat.
 */
export function deleteChatThread(
  space: SpaceRef,
  threadId: string,
  guard: (facts: ChatDeleteFacts) => void,
): Promise<DeletedChat | null> {
  return inSpaceTx(space, async (db) => {
    const tree = await listChatTree(db, threadId);
    const thread = tree[0];
    if (!thread) return null;
    const ids = tree.map((t) => t.id);
    const sessions = await listChatSessions(db, ids);
    guard({
      thread,
      tree,
      activeRunId: await activeRunOfSessions(
        db,
        sessions.map((s) => s.id),
      ),
      openChildren: await countOpenChildrenOf(db, ids),
    });
    const removed = await deleteChats(db, tree, sessions);
    return { ...removed, tree, sessions };
  });
}

// ── Calls ──────────────────────────────────────────────────────────────────

/** What `deleteCallSession`'s guard sees before anything is deleted. */
export interface CallDeleteFacts {
  call: Session;
  /** The call session first, then every session handed off from it, at any depth. */
  sessions: Session[];
  /** A queued or running run in any of them, or null. */
  activeRunId: string | null;
}

/** What a deleted call left on disk to remove: its sessions' folders and its run ids. */
export interface DeletedCall extends DeletedChats {
  /** The call session and the sessions under it, as they were before the delete. */
  sessions: Session[];
}

/**
 * Deletes a voice call (a session of kind `call`) and the sessions handed off from it (their
 * `root_session_id` names it), in one transaction (`deleteSessionTree`): the walk chat deletion
 * does from a chat's segments, started from the call. `guard` runs first, on the facts read in
 * the transaction; it throws to refuse, and then nothing is deleted. Null: no such call.
 */
export function deleteCallSession(
  space: SpaceRef,
  sessionId: string,
  guard: (facts: CallDeleteFacts) => void,
): Promise<DeletedCall | null> {
  return inSpaceTx(space, async (db) => {
    const sessions = await listSessionTree(db, sessionId);
    const call = sessions[0];
    if (!call || call.kind !== "call") return null;
    guard({
      call,
      sessions,
      activeRunId: await activeRunOfSessions(
        db,
        sessions.map((s) => s.id),
      ),
    });
    const removed = await deleteSessionTree(db, sessions, `call:${call.id}`);
    return { ...removed, sessions };
  });
}

/** A session handed off from a call, with its latest run (null before its first run exists). */
export interface CallChild {
  session: Session;
  run: Run | null;
}

/** One call: its session, its transcript and the work handed off from it. */
export interface CallDetail {
  session: Session;
  /** The call's messages in transcript order. */
  messages: Message[];
  /** The sessions started from the call (`parent_session_id`), oldest first. */
  children: CallChild[];
}

/** A call with its messages and its child sessions with their runs. Null: no such call. */
export function readCallSession(space: SpaceRef, sessionId: string): Promise<CallDetail | null> {
  return onSpace(space, async (db) => {
    const session = await getSession(db, sessionId);
    if (!session || session.kind !== "call") return null;
    const messages = await listSessionMessages(db, session.id);
    const children: CallChild[] = [];
    for (const child of await listChildSessions(db, session.id)) {
      const runs = await listSessionRuns(db, child.id);
      children.push({ session: child, run: runs.at(-1) ?? null });
    }
    return { session, messages, children };
  });
}

/**
 * Records a compaction that kept the session (a native manual `/compact`): a silent `system`
 * message carrying the card, in the transcript where the divider belongs. Messages queued
 * while it ran are given fresh seqs after it, so they stay strictly below the divider.
 */
export function recordNativeCompaction(
  space: SpaceRef,
  sessionId: string,
  card: Record<string, unknown>,
): Promise<Message> {
  return inSpaceTx(space, async (db) => {
    const { message } = await appendMessage(db, {
      sessionId,
      author: { kind: "system", ref: null },
      text: "",
      card,
      silent: true,
    });
    await moveQueuedMessages(db, sessionId, sessionId);
    return message;
  });
}

/**
 * Starts a thread's next segment in one transaction and settles its folders. The ended
 * segment (`fromSessionId`, re-read here: its folder fields may have changed just before) hands
 * over its extra folders always, and its default checkout when `carry`. Without `carry`, a new
 * default that was an extra folder of the last segment becomes the default checkout, work
 * included, so the folder is never there twice. Null: no such thread.
 */
export function startSegmentWithFolders(
  space: SpaceRef,
  threadId: string,
  start: SegmentStart,
  o: { fromSessionId: string | null; carry: boolean },
): Promise<Session | null> {
  return inSpaceTx(space, async (db) => {
    const from = o.fromSessionId ? await getSession(db, o.fromSessionId) : null;
    const created = await startSegment(db, threadId, start);
    if (!created) return null;
    if (from) await moveSessionWorkspaces(db, from.id, created.id);
    if (!o.carry && created.workspaceId) {
      const extra = await getSessionWorkspace(db, created.id, created.workspaceId);
      if (extra) {
        await deleteSessionWorkspace(db, created.id, created.workspaceId);
        if (extra.checkoutPath)
          return (
            (await updateSession(db, created.id, {
              slug: extra.slug,
              branch: extra.branch,
              baseSha: extra.baseSha,
              tipSha: extra.tipSha,
              checkoutPath: extra.checkoutPath,
              changes: extra.changes as SessionChanges,
            })) ?? created
          );
      }
    }
    if (!o.carry || !from?.checkoutPath) return created;
    const moved = await updateSession(db, created.id, {
      slug: from.slug,
      branch: from.branch,
      baseSha: from.baseSha,
      tipSha: from.tipSha,
      checkoutPath: from.checkoutPath,
      changes: from.changes as SessionChanges,
    });
    // One folder, one owner: the ended segment keeps its branch name for the record, not the path.
    await updateSession(db, from.id, { checkoutPath: null });
    return moved ?? created;
  });
}

// ── Work status ────────────────────────────────────────────────────────────

/** What the `work_status` tool reads (daily loop design 2.1). Every count is space-wide. */
export interface WorkCounts {
  /** Runs with a slot (`running`), of any agent and origin. */
  runsActive: number;
  /** Runs waiting for a slot (`queued`). */
  runsQueued: number;
  /** Open children, chat not archived, in `queued`, `running` or `waiting`. */
  childrenWorking: number;
  /** Open children, chat not archived, in `failed`, `conflicts` or `stopped`. */
  childrenStuck: number;
  /** Children created at or after `since`, closed ones included. */
  childrenStartedToday: number;
  /**
   * Open review items, approvals still pending and not past their time, pull request proposals
   * waiting on an approval, and open pull requests the space's agents opened (a `pr_open` child, a
   * chat's `session_work` row the work watcher still reads: of a folder the chat still has, read
   * within a day; a published proposal, the GitHub plugin's tracked pull requests by its own
   * account from a branch Polvo named, in a repository it still polls), drafts left out. Merged or
   * closed from any record is final. Each thing once, a proposal's approval card with its proposal
   * (`countAwaitingOwner`).
   */
  awaitingOwner: number;
}

const WORKING: readonly ChildState[] = BUSY_CHILD_STATES;
const STUCK: readonly ChildState[] = ["failed", "conflicts", "stopped"];

/**
 * The counts behind `work_status`. `since` is the local midnight the caller computed;
 * `exceptRunId` leaves out the calling run (an agent asking from its own run is not "busy" by
 * asking). A pure read.
 */
export function readWorkCounts(
  space: SpaceRef,
  o: { since: Date; exceptRunId?: string | null },
): Promise<WorkCounts> {
  return onSpace(space, async (db) => {
    const notMine = o.exceptRunId ? sql`AND id <> ${o.exceptRunId}` : sql``;
    // The IN list as `runs_one_active_uq`'s WHERE has it, so SQLite can use that partial index.
    const runs = await db.one<{ active: unknown; queued: unknown }>(sql`
      SELECT
        coalesce(sum(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0) AS active,
        coalesce(sum(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0) AS queued
      FROM runs WHERE status IN ('queued', 'running') ${notMine}`);
    const kids = await db.one<{ working: unknown; stuck: unknown; started: unknown }>(sql`
      SELECT
        coalesce(sum(CASE WHEN c.closed_at IS NULL AND t.archived_at IS NULL
          AND c.state IN ${sql.in([...WORKING])} THEN 1 ELSE 0 END), 0) AS working,
        coalesce(sum(CASE WHEN c.closed_at IS NULL AND t.archived_at IS NULL
          AND c.state IN ${sql.in([...STUCK])} THEN 1 ELSE 0 END), 0) AS stuck,
        coalesce(sum(CASE WHEN c.created_at >= ${ts.enc(o.since, db.kind)}
          THEN 1 ELSE 0 END), 0) AS started
      FROM children c LEFT JOIN threads t ON t.id = c.child_thread_id`);
    const awaitingOwner = await countAwaitingOwner(db);
    return {
      runsActive: num(runs?.active ?? 0),
      runsQueued: num(runs?.queued ?? 0),
      childrenWorking: num(kids?.working ?? 0),
      childrenStuck: num(kids?.stuck ?? 0),
      childrenStartedToday: num(kids?.started ?? 0),
      awaitingOwner,
    };
  });
}

// ── Proposals ──────────────────────────────────────────────────────────────

/**
 * True when a write lost the race for a chat's live proposal row (`PROPOSAL_LIVE_UQ`). Postgres
 * names the index; SQLite names the columns (`pr_proposals.source_thread_id, …`).
 */
export function isLiveProposalConflict(err: unknown): boolean {
  return (
    isUniqueViolation(err, PROPOSAL_LIVE_UQ) ||
    isUniqueViolation(err, "pr_proposals.source_thread_id, pr_proposals.workspace_id")
  );
}
