/**
 * URLs and tab ids of the Folders place. Frozen API: later steps import these and nothing else
 * builds or parses a folder file URL.
 *
 * A file's URL is `/folders/<workspaceId>/<path>`, each path segment through
 * `encodeURIComponent`. Its tab id is `file:<workspaceId>:<path>` (a chat tab id is a bare uuid).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAB_PREFIX = "file:";

export interface FileRef {
  workspaceId: string;
  /** Folder-relative path, "/"-separated, never empty. */
  path: string;
}

export function fileUrl(workspaceId: string, path: string): string {
  const tail = path
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  return `/folders/${encodeURIComponent(workspaceId)}/${tail}`;
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The inverse of `fileUrl`; null for any other path, an empty file path included. */
export function parseFileUrl(pathname: string): FileRef | null {
  const [, root, id, ...rest] = pathname.split("/");
  if (root !== "folders" || !id || rest.length === 0) return null;
  const workspaceId = decode(id);
  if (!workspaceId) return null;
  const segments = rest.map(decode);
  if (segments.some((s) => s === null || s === "")) return null;
  return { workspaceId, path: segments.join("/") };
}

export function fileTabId(workspaceId: string, path: string): string {
  return `${TAB_PREFIX}${workspaceId}:${path}`;
}

/** The inverse of `fileTabId`; null for a chat tab id (a bare uuid) or anything else. */
export function parseFileTabId(id: string): FileRef | null {
  if (!id.startsWith(TAB_PREFIX)) return null;
  const body = id.slice(TAB_PREFIX.length);
  const workspaceId = body.slice(0, 36);
  const path = body.slice(37);
  if (!UUID.test(workspaceId) || body[36] !== ":" || path === "") return null;
  return { workspaceId, path };
}

export function isFileTabId(id: string): boolean {
  return parseFileTabId(id) !== null;
}
