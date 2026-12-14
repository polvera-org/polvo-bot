import { randomUUID } from "node:crypto";

import { json } from "../codec.js";
import type { Db } from "../db.js";
import type { AuthorKind, MessageStatus } from "../types.js";
import { sql } from "../sql.js";
import { messageRow, nextSeq } from "./conversation-rows.js";
import { stamp } from "./rows.js";
import type { Message } from "./conversation-rows.js";
import { one, preview } from "./util.js";

/**
 * Messages: what the owner, an automation, the system or a channel said. Appending one also
 * stamps the session's activity and, in a thread, the chat-list preview and unread count.
 */

export type { Message } from "./conversation-rows.js";

export interface MessageAppend {
  sessionId: string;
  runId?: string | null;
  author: { kind: AuthorKind; ref?: string | null };
  text: string;
  attachments?: unknown[];
  card?: unknown;
  status?: MessageStatus;
  idempotencyKey?: string | null;
  /**
   * A record the chat list must not show: the thread's preview, last-message time and unread
   * count stay as they were (the session's activity is still stamped).
   */
  silent?: boolean;
}

const js = json<unknown>();

/** Text for the chat list: the message text, else the card's title, else its kind. */
function previewOf(input: MessageAppend): string {
  if (input.text.trim() !== "") return preview(input.text);
  const card = input.card as { title?: unknown; kind?: unknown } | null | undefined;
  if (card && typeof card.title === "string") return preview(card.title);
  if (card && typeof card.kind === "string") return `[${card.kind}]`;
  return "";
}

/**
 * Appends a message. `thread_id` is copied from the session. With an `idempotencyKey`, a
 * repeat returns the first message and `created: false` (no error, so it is safe inside a
 * transaction). Messages from anyone but the owner count as unread in the thread.
 */
export async function appendMessage(
  db: Db,
  input: MessageAppend,
): Promise<{ message: Message; created: boolean }> {
  const at = stamp(db.kind);
  const seq = await nextSeq(db);
  const inserted = await db.one(sql`
    INSERT INTO messages (id, session_id, thread_id, run_id, seq, author_kind, author_ref, text,
      attachments, card, status, idempotency_key, created_at, updated_at)
    VALUES (${randomUUID()}, ${input.sessionId},
      (SELECT thread_id FROM sessions WHERE id = ${input.sessionId}),
      ${input.runId ?? null}, ${seq}, ${input.author.kind}, ${input.author.ref ?? null}, ${input.text},
      ${js.enc(input.attachments ?? [], db.kind)},
      ${input.card == null ? null : js.enc(input.card, db.kind)},
      ${input.status ?? "sent"}, ${input.idempotencyKey ?? null}, ${at}, ${at})
    ON CONFLICT DO NOTHING
    RETURNING *`);
  if (!inserted) {
    if (!input.idempotencyKey) throw new Error("insert messages returned no row");
    const existing = one(
      await db.all(sql`SELECT * FROM messages WHERE idempotency_key = ${input.idempotencyKey}`),
      "message by idempotency key",
    );
    return { message: messageRow(existing, db.kind), created: false };
  }
  const message = messageRow(inserted, db.kind);
  await db.run(
    sql`UPDATE sessions SET last_activity_at = ${at}, updated_at = ${at} WHERE id = ${input.sessionId}`,
  );
  if (message.threadId && !input.silent) {
    const unread = input.author.kind === "owner" ? 0 : 1;
    await db.run(sql`
      UPDATE threads SET last_message_preview = ${previewOf(input)}, last_message_at = ${at},
        last_activity_at = ${at}, unread_count = unread_count + ${unread}, updated_at = ${at}
      WHERE id = ${message.threadId}`);
  }
  return { message, created: true };
}

export async function getMessage(db: Db, id: string): Promise<Message | null> {
  const row = await db.one(sql`SELECT * FROM messages WHERE id = ${id}`);
  return row ? messageRow(row, db.kind) : null;
}

/** The message with this idempotency key (unique per space), or null. */
export async function getMessageByKey(db: Db, key: string): Promise<Message | null> {
  const row = await db.one(sql`SELECT * FROM messages WHERE idempotency_key = ${key}`);
  return row ? messageRow(row, db.kind) : null;
}

/** One session's messages in transcript order. */
export async function listSessionMessages(db: Db, sessionId: string): Promise<Message[]> {
  const rows = await db.all(
    sql`SELECT * FROM messages WHERE session_id = ${sessionId} ORDER BY seq`,
  );
  return rows.map((r) => messageRow(r, db.kind));
}

/** Newest messages within the selected thread or standalone session. */
export async function listDiagnosticMessages(
  db: Db,
  scope: { threadId: string } | { sessionId: string },
  { beforeSeq, limit }: { beforeSeq?: number; limit: number },
): Promise<Message[]> {
  const selected = "threadId" in scope ? sql`thread_id = ${scope.threadId}` : sql`session_id = ${scope.sessionId}`;
  const before = beforeSeq === undefined ? sql`` : sql`AND seq < ${beforeSeq}`;
  const rows = await db.all(sql`SELECT * FROM messages WHERE ${selected} ${before} ORDER BY seq DESC LIMIT ${limit}`);
  return rows.map((r) => messageRow(r, db.kind));
}

/** CHAT-13: messages waiting for the active run to end, oldest first. */
export async function listQueuedMessages(db: Db, sessionId: string): Promise<Message[]> {
  const rows = await db.all(
    sql`SELECT * FROM messages WHERE session_id = ${sessionId} AND status = 'queued' ORDER BY seq`,
  );
  return rows.map((r) => messageRow(r, db.kind));
}

/**
 * Moves a message out of `queued` (to `sent` with the run that took it, or `cancelled`).
 * Compare-and-set on `queued`: null when it was not queued.
 */
export async function settleQueuedMessage(
  db: Db,
  id: string,
  to: { status: "sent"; runId: string } | { status: "cancelled" },
): Promise<Message | null> {
  const run = to.status === "sent" ? sql`, run_id = ${to.runId}` : sql``;
  const row = await db.one(sql`
    UPDATE messages SET status = ${to.status}${run}, updated_at = ${stamp(db.kind)}
    WHERE id = ${id} AND status = 'queued'
    RETURNING *`);
  return row ? messageRow(row, db.kind) : null;
}

/** Links a message to the run it started. */
export async function setMessageRun(db: Db, id: string, runId: string): Promise<void> {
  await db.run(
    sql`UPDATE messages SET run_id = ${runId}, updated_at = ${stamp(db.kind)} WHERE id = ${id}`,
  );
}

/** Replaces a message's card (a run card updated as the automation run moves). */
export async function setMessageCard(db: Db, id: string, card: unknown): Promise<Message | null> {
  const row = await db.one(sql`
    UPDATE messages SET card = ${card == null ? null : js.enc(card, db.kind)}, updated_at = ${stamp(db.kind)}
    WHERE id = ${id}
    RETURNING *`);
  return row ? messageRow(row, db.kind) : null;
}

/**
 * A thread's messages with a `call` card not carried to the agent yet (voice calls plan §7: the
 * engine puts each transcript in front of the owner's next message, once), oldest first, across
 * every segment. JSON access differs: `->>` on Postgres jsonb, `json_extract` on SQLite (where a
 * JSON `false` reads as 0).
 */
export async function listUncarriedCallMessages(db: Db, threadId: string): Promise<Message[]> {
  const uncarried =
    db.kind === "pg"
      ? sql`card->>'kind' = 'call' AND card->>'carried' = 'false'`
      : sql`json_extract(card, '$.kind') = 'call' AND json_extract(card, '$.carried') = 0`;
  const rows = await db.all(sql`
    SELECT * FROM messages
    WHERE thread_id = ${threadId} AND card IS NOT NULL AND status = 'sent' AND ${uncarried}
    ORDER BY seq`);
  return rows.map((r) => messageRow(r, db.kind));
}
