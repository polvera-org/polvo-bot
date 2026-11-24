import { randomUUID } from "node:crypto";

import { json } from "../codec.js";
import type { Db } from "../db.js";
import type { AuthorKind, MessageStatus } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { messageRow, nextSeq, now } from "./conversation-rows.js";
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
async function appendMessageImpl(
  db: Db,
  input: MessageAppend,
): Promise<{ message: Message; created: boolean }> {
  const at = now(db.kind);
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
  if (message.threadId) {
    const unread = input.author.kind === "owner" ? 0 : 1;
    await db.run(sql`
      UPDATE threads SET last_message_preview = ${previewOf(input)}, last_message_at = ${at},
        last_activity_at = ${at}, unread_count = unread_count + ${unread}, updated_at = ${at}
      WHERE id = ${message.threadId}`);
  }
  return { message, created: true };
}

async function getMessageImpl(db: Db, id: string): Promise<Message | null> {
  const row = await db.one(sql`SELECT * FROM messages WHERE id = ${id}`);
  return row ? messageRow(row, db.kind) : null;
}

/** One session's messages in transcript order. */
async function listSessionMessagesImpl(db: Db, sessionId: string): Promise<Message[]> {
  const rows = await db.all(
    sql`SELECT * FROM messages WHERE session_id = ${sessionId} ORDER BY seq`,
  );
  return rows.map((r) => messageRow(r, db.kind));
}

/** CHAT-13: messages waiting for the active run to end, oldest first. */
async function listQueuedMessagesImpl(db: Db, sessionId: string): Promise<Message[]> {
  const rows = await db.all(
    sql`SELECT * FROM messages WHERE session_id = ${sessionId} AND status = 'queued' ORDER BY seq`,
  );
  return rows.map((r) => messageRow(r, db.kind));
}

/**
 * Moves a message out of `queued` (to `sent` with the run that took it, or `cancelled`).
 * Compare-and-set on `queued`: null when it was not queued.
 */
async function settleQueuedMessageImpl(
  db: Db,
  id: string,
  to: { status: "sent"; runId: string } | { status: "cancelled" },
): Promise<Message | null> {
  const run = to.status === "sent" ? sql`, run_id = ${to.runId}` : sql``;
  const row = await db.one(sql`
    UPDATE messages SET status = ${to.status}${run}, updated_at = ${now(db.kind)}
    WHERE id = ${id} AND status = 'queued'
    RETURNING *`);
  return row ? messageRow(row, db.kind) : null;
}

/** Links a message to the run it started. */
async function setMessageRunImpl(db: Db, id: string, runId: string): Promise<void> {
  await db.run(
    sql`UPDATE messages SET run_id = ${runId}, updated_at = ${now(db.kind)} WHERE id = ${id}`,
  );
}

/** Replaces a message's card (a run card updated as the automation run moves). */
async function setMessageCardImpl(db: Db, id: string, card: unknown): Promise<Message | null> {
  const row = await db.one(sql`
    UPDATE messages SET card = ${card == null ? null : js.enc(card, db.kind)}, updated_at = ${now(db.kind)}
    WHERE id = ${id}
    RETURNING *`);
  return row ? messageRow(row, db.kind) : null;
}

export const appendMessage = spaceFn(appendMessageImpl);
export const getMessage = spaceFn(getMessageImpl);
export const listSessionMessages = spaceFn(listSessionMessagesImpl);
export const listQueuedMessages = spaceFn(listQueuedMessagesImpl);
export const settleQueuedMessage = spaceFn(settleQueuedMessageImpl);
export const setMessageRun = spaceFn(setMessageRunImpl);
export const setMessageCard = spaceFn(setMessageCardImpl);
