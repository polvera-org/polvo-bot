import { useCallback, useState } from "react";

/**
 * Which tree rows are open, per space, in this browser only (like tabs). A folder's root row is
 * keyed by its id; a folder inside it by `<id>:<path>`. `polvo.folders.v1.<spaceId>` holds the
 * list; bad JSON means nothing is open, and at most `OPEN_CAP` keys are kept.
 */

export const OPEN_CAP = 500;

export const treeStorageKey = (spaceId: string) => `polvo.folders.v1.${spaceId}`;

export const rootKey = (workspaceId: string) => workspaceId;
export const folderKey = (workspaceId: string, path: string) =>
  path === "" ? workspaceId : `${workspaceId}:${path}`;

export function loadOpen(spaceId: string | null): Set<string> {
  if (!spaceId) return new Set();
  try {
    const raw = window.localStorage.getItem(treeStorageKey(spaceId));
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string").slice(0, OPEN_CAP));
  } catch {
    return new Set();
  }
}

export function saveOpen(spaceId: string | null, open: ReadonlySet<string>): void {
  if (!spaceId) return;
  try {
    window.localStorage.setItem(
      treeStorageKey(spaceId),
      JSON.stringify([...open].slice(-OPEN_CAP)),
    );
  } catch {
    /* best effort */
  }
}

/** `a/b/c.md` → `["a", "a/b"]`: the folders that hold it. */
export const ancestorsOf = (path: string): string[] => {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
};

/** The keys that must be open for a file of a folder to show: the root and each folder above it. */
export function keysForFile(workspaceId: string, path: string): string[] {
  return [rootKey(workspaceId), ...ancestorsOf(path).map((p) => folderKey(workspaceId, p))];
}

export interface TreeState {
  open: ReadonlySet<string>;
  toggle: (key: string) => void;
  /** Open every key (no-op for those already open). */
  reveal: (keys: readonly string[]) => void;
}

interface Held {
  spaceId: string | null;
  open: ReadonlySet<string>;
}

/** The open rows of the space, kept in localStorage. Follows the active space. */
export function useTreeState(spaceId: string | null): TreeState {
  const [held, setHeld] = useState<Held>(() => ({ spaceId, open: loadOpen(spaceId) }));
  // another space: read its rows (state adjusted while rendering, not in an effect)
  let current = held;
  if (held.spaceId !== spaceId) {
    current = { spaceId, open: loadOpen(spaceId) };
    setHeld(current);
  }
  const open = current.open;

  const commit = useCallback((fn: (prev: ReadonlySet<string>) => ReadonlySet<string> | null) => {
    setHeld((prev) => {
      const next = fn(prev.open);
      if (!next) return prev;
      saveOpen(prev.spaceId, next);
      return { spaceId: prev.spaceId, open: next };
    });
  }, []);
  const toggle = useCallback(
    (key: string) =>
      commit((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    [commit],
  );
  const reveal = useCallback(
    (keys: readonly string[]) =>
      commit((prev) => (keys.every((k) => prev.has(k)) ? null : new Set([...prev, ...keys]))),
    [commit],
  );
  return { open, toggle, reveal };
}
