import { useMemo, useSyncExternalStore } from "react";

import { forgetScroll } from "../routes/chat/scrollMemory";
import { useActiveSpaceId } from "../state/activeSpace";

/**
 * The open chats: the tabs in the shell's top bar (docs/plans/chat-shell.design.md, sections 2
 * to 4). One set per space, per browser, shared by its windows. The URL decides what is on
 * screen; this set is only a memory of which chats to keep at hand.
 */

/** Opening one more closes the one looked at longest ago (never the one being opened). */
export const MAX_TABS = 12;

/** One open chat. `at` is when it was last on screen (ms), used for eviction and Alt+. only. */
export interface Tab {
  id: string;
  at: number;
}

const PREFIX = "polvo.tabs.v1.";
const OLD_PREFIX = "polvo.chatTabs.";
const keyOf = (spaceId: string) => `${PREFIX}${spaceId}`;
const EMPTY: readonly Tab[] = Object.freeze([]);

/** Opens a chat as a tab at the end, or refreshes its `at` if it is open already. */
export function openTab(tabs: readonly Tab[], id: string, now: number): Tab[] {
  const next = tabs.some((t) => t.id === id)
    ? tabs.map((t) => (t.id === id ? { id, at: now } : t))
    : [...tabs, { id, at: now }];
  while (next.length > MAX_TABS) {
    let oldest = -1;
    next.forEach((t, i) => {
      if (t.id !== id && (oldest < 0 || t.at < next[oldest]!.at)) oldest = i;
    });
    next.splice(oldest, 1);
  }
  return next;
}

export function closeTab(tabs: readonly Tab[], id: string): Tab[] {
  return tabs.filter((t) => t.id !== id);
}

/** Moves the tab at `from` to place `to` (both clamped). The same array when nothing moves. */
export function moveTab(tabs: readonly Tab[], from: number, to: number): readonly Tab[] {
  const last = tabs.length - 1;
  const a = Math.min(Math.max(from, 0), last);
  const b = Math.min(Math.max(to, 0), last);
  if (a === b || tabs.length === 0) return tabs;
  const next = [...tabs];
  next.splice(b, 0, next.splice(a, 1)[0]!);
  return next;
}

/**
 * Puts the tabs named in `ids` in that order. The strip leaves out a chat it hides (gone, or
 * archived and off screen), so those keep their own places and the shown ones fill the rest. An id
 * that is not a tab is ignored. The same array when the order does not change.
 */
export function reorderTabs(tabs: readonly Tab[], ids: readonly string[]): readonly Tab[] {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const shown = ids.filter((id, i) => byId.has(id) && ids.indexOf(id) === i);
  const shownSet = new Set(shown);
  const queue = [...shown];
  const next = tabs.map((t) => (shownSet.has(t.id) ? byId.get(queue.shift()!)! : t));
  return next.every((t, i) => t === tabs[i]) ? tabs : next;
}

/** Keeps only `id`'s tab. */
export function closeOthers(tabs: readonly Tab[], id: string): Tab[] {
  return tabs.filter((t) => t.id === id);
}

/** The tab that takes over when `id` closes: the one to its right, else its left, else none. */
export function afterClose(tabs: readonly Pick<Tab, "id">[], id: string): string | null {
  const at = tabs.findIndex((t) => t.id === id);
  if (at < 0) return null;
  return tabs[at + 1]?.id ?? tabs[at - 1]?.id ?? null;
}

/** Drops the tabs whose chat is gone. The same array when nothing goes, so nothing is written. */
export function prune(tabs: readonly Tab[], gone: Iterable<string>): readonly Tab[] {
  const drop = new Set(gone);
  if (!tabs.some((t) => drop.has(t.id))) return tabs;
  return tabs.filter((t) => !drop.has(t.id));
}

/** Reads a stored set. Anything it cannot read is an empty set; a bad entry is skipped. */
export function parseTabs(raw: string | null): Tab[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return [];
    const { v, tabs } = data as { v?: unknown; tabs?: unknown };
    if (v !== 1 || !Array.isArray(tabs)) return [];
    const seen = new Set<string>();
    const out: Tab[] = [];
    for (const t of tabs as unknown[]) {
      if (typeof t !== "object" || t === null) continue;
      const { id, at } = t as { id?: unknown; at?: unknown };
      if (typeof id !== "string" || !id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, at: typeof at === "number" && Number.isFinite(at) ? at : 0 });
    }
    return out.slice(-MAX_TABS);
  } catch {
    return [];
  }
}

const serialise = (tabs: readonly Tab[]) => JSON.stringify({ v: 1, tabs });

function oldList(raw: string | null): string[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    // A list it cannot read is dropped with the rest.
    return [];
  }
}

/**
 * The first read for a space with no set yet takes the tabs of the per-agent strip that came
 * before (`polvo.chatTabs.<agentId>`): every old list, in key order, the last 12, `at` = their
 * place. The old keys were not per space, so they land in the space open now; a chat from
 * another space answers 404 here and is pruned. Returns null when there was nothing to move.
 */
export function migrateOld(storage: Storage, spaceId: string): Tab[] | null {
  if (storage.getItem(keyOf(spaceId)) !== null) return null;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(OLD_PREFIX)) keys.push(key);
  }
  if (keys.length === 0) return null;
  keys.sort();
  const ids = [...new Set(keys.flatMap((key) => oldList(storage.getItem(key))))];
  const tabs = ids.slice(-MAX_TABS).map((id, at) => ({ id, at }));
  storage.setItem(keyOf(spaceId), serialise(tabs));
  for (const key of keys) storage.removeItem(key);
  return tabs;
}

/* ---- the store: read with useSyncExternalStore, the pattern of state/activeSpace.ts ---- */

const listeners = new Set<() => void>();
/**
 * The parsed set per key, with the raw string it was parsed from: a snapshot stays the same array
 * while storage holds the same string. Where storage throws (a private window), this is the set,
 * for the visit.
 */
const cache = new Map<string, { raw: string | null; tabs: readonly Tab[] }>();
/** Bumped only when another window changed a set (the `storage` event). */
let remoteRev = 0;

function storedRaw(key: string): string | null | undefined {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

export function readTabs(spaceId: string): readonly Tab[] {
  const key = keyOf(spaceId);
  const raw = storedRaw(key);
  const hit = cache.get(key);
  if (raw === undefined) return hit?.tabs ?? EMPTY;
  if (hit && hit.raw === raw) return hit.tabs;
  let tabs: readonly Tab[] = parseTabs(raw);
  let settled = raw;
  if (raw === null) {
    try {
      const moved = migrateOld(localStorage, spaceId);
      if (moved) {
        tabs = moved;
        settled = storedRaw(key) ?? null;
      }
    } catch {
      // Storage refused the move: start empty.
    }
  }
  if (tabs.length === 0) tabs = EMPTY;
  cache.set(key, { raw: settled, tabs });
  return tabs;
}

/** Saves a set at once (not in an effect): the next render, and the next screen, read it. */
function writeTabs(spaceId: string, tabs: readonly Tab[]): void {
  const key = keyOf(spaceId);
  let raw: string | null | undefined = serialise(tabs);
  try {
    localStorage.setItem(key, raw);
  } catch {
    // Storage off or full: the set lives in memory for this visit.
    raw = storedRaw(key);
  }
  cache.set(key, { raw: raw ?? null, tabs });
  listeners.forEach((l) => l());
}

function onStorage(e: StorageEvent): void {
  if (e.key !== null && !e.key.startsWith(PREFIX)) return;
  remoteRev++;
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

const getRemoteRev = () => remoteRev;

/** A chat whose tab closed forgets where it was scrolled to. */
function closed(before: readonly Tab[], after: readonly Tab[]): void {
  const kept = new Set(after.map((t) => t.id));
  for (const t of before) if (!kept.has(t.id)) forgetScroll(t.id);
}

export interface OpenTabs {
  spaceId: string | null;
  /** Strip order. The same array while nothing changed. */
  tabs: readonly Tab[];
  /** Changes when another window changed the set. */
  remoteRev: number;
  /**
   * Opens or focuses a chat's tab (its `at` becomes now). `touch: false` only adds it when it is
   * missing: answering another window's change must not write back, or two windows would echo.
   */
  open: (id: string, touch?: boolean) => void;
  close: (id: string) => void;
  closeOthers: (id: string) => void;
  /** Puts the tabs named in `ids` in that order (a drag in the strip). */
  reorder: (ids: readonly string[]) => void;
  closeAll: () => void;
  prune: (gone: Iterable<string>) => void;
}

/**
 * The open tabs of the active space. Every mutator reads the stored set and writes it back at
 * once, so a close followed by a navigation in the same handler sees the closed set.
 */
export function useOpenTabs(): OpenTabs {
  const spaceId = useActiveSpaceId();
  const read = () => (spaceId ? readTabs(spaceId) : EMPTY);
  const tabs = useSyncExternalStore(subscribe, read, read);
  const rev = useSyncExternalStore(subscribe, getRemoteRev, getRemoteRev);
  const actions = useMemo(() => {
    const change = (fn: (tabs: readonly Tab[]) => readonly Tab[]) => {
      if (!spaceId) return;
      const before = readTabs(spaceId);
      const after = fn(before);
      if (after === before) return;
      writeTabs(spaceId, after);
      closed(before, after);
    };
    return {
      open: (id: string, touch = true) =>
        change((t) => (!touch && t.some((x) => x.id === id) ? t : openTab(t, id, Date.now()))),
      close: (id: string) => change((t) => (t.some((x) => x.id === id) ? closeTab(t, id) : t)),
      closeOthers: (id: string) => change((t) => closeOthers(t, id)),
      reorder: (ids: readonly string[]) => change((t) => reorderTabs(t, ids)),
      closeAll: () => change((t) => (t.length > 0 ? [] : t)),
      prune: (gone: Iterable<string>) => change((t) => prune(t, gone)),
    };
  }, [spaceId]);
  return { spaceId, tabs, remoteRev: rev, ...actions };
}
