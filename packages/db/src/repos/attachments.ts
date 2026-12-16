import { ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import { int, newId, now, table } from "./rows.js";

/**
 * A chat's attachments (#717, `attachments`): the host's copy of each file delivered to a chat,
 * by its own id. The bytes live in the host's attachment store (`<dataDir>/attachments/<hex>/
 * <threadId>/<id>`); the row says what they are, who sent them and, for an agent's delivery,
 * where they came from. A row belongs to one chat: every read names the chat and the id.
 */

export type AttachmentOrigin = "upload" | "agent";
/** Where an agent's delivered file came from: its working folder, an extra folder, its memory, the shared folder. */
export type AttachmentSourceRoot = "workdir" | "folder" | "memory" | "shared";

export interface Attachment {
  id: string;
  threadId: string;
  origin: AttachmentOrigin;
  /** As shown: sanitised (`safeAttachmentName`), 1 to 200 characters. */
  name: string;
  /** Decided by the server from the bytes and the name, never a sender's word. */
  mediaType: string;
  bytes: number;
  /** sha256 hex of the bytes. */
  sha256: string;
  sourceRoot: AttachmentSourceRoot | null;
  /** Inside `sourceRoot`; agent deliveries only. */
  sourcePath: string | null;
  runId: string | null;
  messageId: string | null;
  createdAt: Date;
}

const T = table<Attachment>("attachments", {
  id: "id",
  threadId: "thread_id",
  origin: "origin",
  name: "name",
  mediaType: "media_type",
  bytes: ["bytes", int],
  sha256: "sha256",
  sourceRoot: "source_root",
  sourcePath: "source_path",
  runId: "run_id",
  messageId: "message_id",
  createdAt: ["created_at", ts],
});

export type AttachmentInput = Omit<Attachment, "id" | "createdAt" | "messageId"> & {
  /** Default: a new uuid. The store writes the bytes under this id before the row exists. */
  id?: string;
};

/**
 * Records an attachment. A run that delivers the same bytes under the same name again gets the
 * row it made the first time (`created: false`), and the caller removes its new copy.
 */
export async function insertAttachment(
  db: Db,
  input: AttachmentInput,
): Promise<{ attachment: Attachment; created: boolean }> {
  const id = input.id ?? newId();
  const made = await T.one(
    db,
    sql`INSERT INTO ${T.ref} ${T.values({ ...input, id, messageId: null, createdAt: now() }, db.kind)}
      ON CONFLICT (run_id, sha256, name) WHERE run_id IS NOT NULL DO NOTHING
      RETURNING *`,
  );
  if (made) return { attachment: made, created: true };
  const kept = await T.one(
    db,
    sql`SELECT * FROM ${T.ref} WHERE run_id = ${input.runId} AND sha256 = ${input.sha256} AND name = ${input.name}`,
  );
  if (!kept) throw new Error("insertAttachment: the row it conflicted with is gone");
  return { attachment: kept, created: false };
}

/** One attachment of this chat; null when there is none, or it belongs to another chat. */
export const getAttachment = (db: Db, threadId: string, id: string) =>
  T.one(db, sql`SELECT * FROM ${T.ref} WHERE thread_id = ${threadId} AND id = ${id}`);

/** A chat's attachments, oldest first. */
export const listThreadAttachments = (db: Db, threadId: string) =>
  T.all(db, sql`SELECT * FROM ${T.ref} WHERE thread_id = ${threadId} ORDER BY created_at, id`);
