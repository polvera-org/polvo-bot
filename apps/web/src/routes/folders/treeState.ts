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

/** Where a tree keeps its open rows, and which are open before anything is saved. */
export interface TreeStateOptions {
  storageKey?: (spaceId: string) => string;
  initial?: readonly string[];
}

export function loadOpen(spaceId: string | null, o: TreeStateOptions = {}): Set<string> {
  const first = () => new Set(o.initial ?? []);
  if (!spaceId) return first();
  try {
    const raw = window.localStorage.getItem((o.storageKey ?? treeStorageKey)(spaceId));
    if (raw === null) return first();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string").slice(0, OPEN_CAP));
  } catch {
    return new Set();
  }
}

export function saveOpen(
  spaceId: string | null,
  open: ReadonlySet<string>,
  o: TreeStateOptions = {},
): void {
  if (!spaceId) return;
  try {
    window.localStorage.setItem(
      (o.storageKey ?? treeStorageKey)(spaceId),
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
export function useTreeState(spaceId: string | null, options: TreeStateOptions = {}): TreeState {
  // the options are fixed for a tree's life: read once, kept in a ref-like state
  const [opts] = useState(options);
  const [held, setHeld] = useState<Held>(() => ({ spaceId, open: loadOpen(spaceId, opts) }));
  // another space: read its rows (state adjusted while rendering, not in an effect)
  let current = held;
  if (held.spaceId !== spaceId) {
    current = { spaceId, open: loadOpen(spaceId, opts) };
    setHeld(current);
  }
  const open = current.open;

  const commit = useCallback(
    (fn: (prev: ReadonlySet<string>) => ReadonlySet<string> | null) => {
      setHeld((prev) => {
        const next = fn(prev.open);
        if (!next) return prev;
        saveOpen(prev.spaceId, next, opts);
        return { spaceId: prev.spaceId, open: next };
      });
    },
    [opts],
  );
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
