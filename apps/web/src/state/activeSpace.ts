import { useSyncExternalStore } from "react";

/**
 * URL-independent store for the active space id. The API client reads it on every request
 * (`x-space-id`); React reads it via `useActiveSpaceId`. Persisted in localStorage (best effort).
 */
const KEY = "polvo.activeSpace";
const listeners = new Set<() => void>();

function readStored(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

let current: string | null = readStored();

export function getActiveSpaceId(): string | null {
  return current;
}

export function setActiveSpaceId(id: string | null): void {
  if (id === current) return;
  current = id;
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: in-memory only */
  }
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useActiveSpaceId(): string | null {
  return useSyncExternalStore(subscribe, getActiveSpaceId, getActiveSpaceId);
}
