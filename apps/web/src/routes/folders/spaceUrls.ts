/**
 * URLs and tab ids of the space's own files (shared knowledge and agents' memory). Frozen API:
 * later steps import these and nothing else builds or parses a space file URL.
 *
 * A file's URL is `/folders/space/<handle>/<path>`, each segment through `encodeURIComponent`;
 * `path` is `<handle>/<file path>`, as the API takes it. Its tab id is `space:<path>`.
 */

const TAB_PREFIX = "space:";
const BASE = "/folders/space";

export function spaceFileUrl(path: string): string {
  return `${BASE}/${path
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/")}`;
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The inverse of `spaceFileUrl`: `<handle>/<file path>`; null for any other path or a bare handle. */
export function parseSpaceFileUrl(pathname: string): string | null {
  const [, root, space, ...rest] = pathname.split("/");
  if (root !== "folders" || space !== "space" || rest.length < 2) return null;
  const segments = rest.map(decode);
  if (segments.some((s) => s === null || s === "")) return null;
  return segments.join("/");
}

export function spaceTabId(path: string): string {
  return `${TAB_PREFIX}${path}`;
}

/** The inverse of `spaceTabId`; null for a chat or folder-file tab id. */
export function parseSpaceTabId(id: string): string | null {
  if (!id.startsWith(TAB_PREFIX)) return null;
  const path = id.slice(TAB_PREFIX.length);
  return path.includes("/") ? path : null;
}

export function isSpaceTabId(id: string): boolean {
  return parseSpaceTabId(id) !== null;
}
