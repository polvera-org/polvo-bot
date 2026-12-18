/**
 * URLs and content ids of a chat's change to one file (multiplexing blueprint 2.1, step 13). Nothing
 * else builds or parses one.
 *
 * A change's content id is `change:<threadId>:<folder>:<path>`, `<folder>` a workspace uuid or `-`
 * for the chat's default folder. Its URL is `/folders/chat/<threadId>/changes/<folder>/<path>`,
 * each path segment through `encodeURIComponent`: it lives under `/folders/` because the server
 * serves the app for a path with a file extension only there (#719).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = "change:";

/** `<folder>` for the chat's default folder. */
export const DEFAULT_FOLDER = "-";

export interface ChangeRef {
  threadId: string;
  /** A workspace uuid, or `DEFAULT_FOLDER`. */
  folder: string;
  /** Folder-relative path, "/"-separated, never empty. */
  path: string;
}

const validFolder = (folder: string) => folder === DEFAULT_FOLDER || UUID.test(folder);

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The content id of a change. */
export function changeContentId({ threadId, folder, path }: ChangeRef): string {
  return `${PREFIX}${threadId}:${folder}:${path}`;
}

/** The inverse of `changeContentId`; null for any other string. */
export function parseChangeContentId(id: string): ChangeRef | null {
  if (!id.startsWith(PREFIX)) return null;
  const body = id.slice(PREFIX.length);
  const threadId = body.slice(0, 36);
  if (!UUID.test(threadId) || body[36] !== ":") return null;
  const rest = body.slice(37);
  const at = rest.indexOf(":");
  if (at < 0) return null;
  const folder = rest.slice(0, at);
  const path = rest.slice(at + 1);
  if (!validFolder(folder) || path === "") return null;
  return { threadId, folder, path };
}

export const isChangeContentId = (id: string): boolean => parseChangeContentId(id) !== null;

export function changeUrl({ threadId, folder, path }: ChangeRef): string {
  const tail = path
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  return `/folders/chat/${encodeURIComponent(threadId)}/changes/${encodeURIComponent(folder)}/${tail}`;
}

/** The inverse of `changeUrl`; null for any other path, a `.` or `..` or empty segment included. */
export function parseChangeUrl(pathname: string): ChangeRef | null {
  const [, root, chat, id, changes, folderSeg, ...rest] = pathname.split("/");
  if (root !== "folders" || chat !== "chat" || changes !== "changes") return null;
  if (!id || !folderSeg || rest.length === 0) return null;
  const threadId = decode(id);
  const folder = decode(folderSeg);
  if (!threadId || !UUID.test(threadId) || folder === null || !validFolder(folder)) return null;
  const segments = rest.map(decode);
  if (segments.some((s) => s === null || s === "" || s === "." || s === "..")) return null;
  return { threadId, folder, path: segments.join("/") };
}
