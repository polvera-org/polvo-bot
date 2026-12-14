import { useLocation, useNavigationType } from "react-router";

/**
 * Which entry sits behind which, by React Router `location.key`. The history API cannot say what
 * is behind the current entry; "up" (`useGoBack`) needs it to choose between popping and
 * replacing.
 *
 * PUSH links the new entry to the one it was pushed from. REPLACE takes the link of the entry it
 * replaces. POP lands on an entry that is already known; an unknown key (a reload, a deep link)
 * is the first entry of a visit and has nothing behind it.
 */
export type NavType = "PUSH" | "REPLACE" | "POP";

interface Entry {
  path: string;
  prev: string | null;
}

const entries = new Map<string, Entry>();
let current: string | null = null;

/** Record one navigation. Called once per location change, by `useRecordNav`. */
export function recordNav(key: string, path: string, type: NavType): void {
  if (key === current) return; // a re-render of the same entry
  const before = current;
  if (type === "POP") {
    entries.set(key, { path, prev: entries.get(key)?.prev ?? null });
  } else if (type === "PUSH") {
    entries.set(key, { path, prev: before });
  } else {
    entries.set(key, { path, prev: before === null ? null : (entries.get(before)?.prev ?? null) });
  }
  current = key;
}

/** The path of the entry behind `key`, or null when it is the first of the visit. */
export function entryBehind(key: string): string | null {
  const prev = entries.get(key)?.prev;
  return prev == null ? null : (entries.get(prev)?.path ?? null);
}

/** Forget everything (tests). */
export function resetNavLedger(): void {
  entries.clear();
  current = null;
}

/** Keeps the ledger up to date. Called once, by the app frame. */
export function useRecordNav(): void {
  const { key, pathname } = useLocation();
  recordNav(key, pathname, useNavigationType());
}
