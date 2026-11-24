import { and, asc, eq, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { messages, sessions, threads } from "../schema/tenant.js";
import type { AuthorKind, MessageStatus } from "../schema/tenant.js";
import { one, preview } from "./util.js";

/**
 * Messages: what the owner, an automation, the system or a channel said. Appending one also
 * stamps the session's activity and, in a thread, the chat-list preview and unread count.
 */

export type Message = typeof messages.$inferSelect;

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
  db: TenantDb,
  input: MessageAppend,
): Promise<{ message: Message; created: boolean }> {
  const [inserted] = await db
    .insert(messages)
    .values({
      sessionId: input.sessionId,
      threadId: sql`(select ${sessions.threadId} from ${sessions} where ${sessions.id} = ${input.sessionId})`,
      runId: input.runId ?? null,
      authorKind: input.author.kind,
      authorRef: input.author.ref ?? null,
      text: input.text,
      attachments: input.attachments ?? [],
      card: input.card ?? null,
      status: input.status ?? "sent",
      idempotencyKey: input.idempotencyKey ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (!inserted) {
    if (!input.idempotencyKey) throw new Error("insert messages returned no row");
    const existing = one(
      await db.select().from(messages).where(eq(messages.idempotencyKey, input.idempotencyKey)),
      "message by idempotency key",
    );
    return { message: existing, created: false };
  }
  await db
    .update(sessions)
    .set({ lastActivityAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(sessions.id, input.sessionId));
  if (inserted.threadId) {
    const unread = input.author.kind === "owner" ? 0 : 1;
    await db
      .update(threads)
      .set({
        lastMessagePreview: previewOf(input),
        lastMessageAt: sql`now()`,
        lastActivityAt: sql`now()`,
        unreadCount: sql`${threads.unreadCount} + ${unread}`,
        updatedAt: sql`now()`,
      })
      .where(eq(threads.id, inserted.threadId));
  }
  return { message: inserted, created: true };
}

export async function getMessage(db: TenantDb, id: string): Promise<Message | null> {
  const [row] = await db.select().from(messages).where(eq(messages.id, id));
  return row ?? null;
}

/** One session's messages in transcript order. */
export function listSessionMessages(db: TenantDb, sessionId: string): Promise<Message[]> {
  return db
    .select()
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(asc(messages.seq));
}

/** CHAT-13: messages waiting for the active run to end, oldest first. */
export function listQueuedMessages(db: TenantDb, sessionId: string): Promise<Message[]> {
  return db
    .select()
    .from(messages)
    .where(and(eq(messages.sessionId, sessionId), eq(messages.status, "queued")))
    .orderBy(asc(messages.seq));
}

/**
 * Moves a message out of `queued` (to `sent` with the run that took it, or `cancelled`).
 * Compare-and-set on `queued`: null when it was not queued.
 */
export async function settleQueuedMessage(
  db: TenantDb,
  id: string,
  to: { status: "sent"; runId: string } | { status: "cancelled" },
): Promise<Message | null> {
  const [row] = await db
    .update(messages)
    .set({
      status: to.status,
      ...(to.status === "sent" ? { runId: to.runId } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(messages.id, id), eq(messages.status, "queued")))
    .returning();
  return row ?? null;
}

/** Links a message to the run it started. */
export async function setMessageRun(db: TenantDb, id: string, runId: string): Promise<void> {
  await db.update(messages).set({ runId, updatedAt: new Date() }).where(eq(messages.id, id));
}

/** Replaces a message's card (a run card updated as the automation run moves). */
export async function setMessageCard(
  db: TenantDb,
  id: string,
  card: unknown,
): Promise<Message | null> {
  const [row] = await db
    .update(messages)
    .set({ card, updatedAt: new Date() })
    .where(eq(messages.id, id))
    .returning();
  return row ?? null;
}
