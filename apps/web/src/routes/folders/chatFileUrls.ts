/**
 * URLs of the files delivered to a chat (#717), shown in the Folders place. Nothing else builds or
 * parses one. A file's URL is `/folders/chat/<threadId>/<attachmentId>`: two uuids.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ChatFileRef {
  threadId: string;
  attachmentId: string;
}

export function chatFileUrl(threadId: string, attachmentId: string): string {
  return `/folders/chat/${encodeURIComponent(threadId)}/${encodeURIComponent(attachmentId)}`;
}

/** The inverse of `chatFileUrl`; null for any other path. */
export function parseChatFileUrl(pathname: string): ChatFileRef | null {
  const parts = pathname.split("/");
  if (parts.length !== 5) return null;
  const [, root, chat, threadId, attachmentId] = parts;
  if (root !== "folders" || chat !== "chat") return null;
  if (!UUID.test(threadId ?? "") || !UUID.test(attachmentId ?? "")) return null;
  return { threadId: threadId!, attachmentId: attachmentId! };
}

/** Whether a path is in the chat files' part of Folders (a file or not). */
export const isChatFilesPath = (pathname: string): boolean =>
  /^\/folders\/chat(\/|$)/.test(pathname);
