import { MAX_TABS, TAB_LAYOUT_VERSION } from "@polvo/shared";
import { useMemo, useSyncExternalStore } from "react";

import { forgetScroll } from "../../routes/chat/scrollMemory";
import { useActiveSpaceId } from "../../state/activeSpace";
import { prune } from "./ops";
import {
  EMPTY_LAYOUT,
  leavesOf,
  migrateV1,
  normaliseLayout,
  randomIds,
  type IdSource,
  type TabLayout,
} from "./tree";

/**
 * The open tabs of a space on this device (docs/plans/multiplexing-blueprint.md, section 2.4): the
 * layout document cached in `localStorage` under `polvo.tabs.v2.<spaceId>`, with the server
 * revision it was last equal to (`rev`, null: never synced) and whether a local change has not
 * reached the server yet (`dirty`). The URL decides what is on screen; this is only a memory of what
 * to keep at hand. `sync.ts` keeps it in step with the server; nothing else writes it.
 *
 * The first read of a space with no v2 cache moves the v1 list (`polvo.tabs.v1.<spaceId>`, which
 * itself still takes the per-agent `polvo.chatTabs.*` lists) over as plain tabs. The v1 key is left
 * in place for this release, so going back to 0.5.4 finds its tabs.
 */

export const TABS_V2_PREFIX = "polvo.tabs.v2.";
const V1_PREFIX = "polvo.tabs.v1.";
const OLD_PREFIX = "polvo.chatTabs.";
const keyOf = (spaceId: string) => `${TABS_V2_PREFIX}${spaceId}`;

const v1KeyOf = (spaceId: string) => `${V1_PREFIX}${spaceId}`;

/** A space's cached layout. */
export interface LayoutState {
  layout: TabLayout;
  /** The server revision the cache was last equal to; null: never synced. */
  rev: number | null;
  /** A local change has not reached the server yet. */
  dirty: boolean;
}

/**
 * Tabs that could not be kept when a document was read (a cache or a server document the layout
 * rules repair, or a v1 list): how many open things were lost, and whether the document could not
 * be read at all. The shell says so once; nothing is dropped silently.
 */
export interface DropNotice {
  spaceId: string;
  lost: number;
  unreadable: boolean;
  /**
   * A device that never synced took the server's document in place of its own tabs (this browser's
   * v1 tabs, or tabs opened before the server answered): the chats and files of those tabs that the
   * server's document does not hold. The shell leaves out the one on screen (it comes back as a
   * tab) and says how many were not carried over.
   */
  notCarried?: readonly string[];
}

const EMPTY_STATE: LayoutState = Object.freeze({ layout: EMPTY_LAYOUT, rev: null, dirty: false });

/* ---- v1, read only ---- */

/** One v1 tab: a content id and when it was last on screen (ms). */
export interface V1Tab {
  id: string;
  at: number;
}

/** Reads a stored v1 list. Anything it cannot read is an empty list; a bad entry is skipped. */
export function parseV1(raw: string | null): V1Tab[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return [];
    const { v, tabs } = data as { v?: unknown; tabs?: unknown };
    if (v !== 1 || !Array.isArray(tabs)) return [];
    const seen = new Set<string>();
    const out: V1Tab[] = [];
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
 * The per-agent strip that came before v1 (`polvo.chatTabs.<agentId>`), moved into the v1 list of a
 * space that has none: every old list, in key order, the last 12, `at` = their place. The old keys
 * were not per space, so they land in the space open now; a chat from another space answers 404
 * here and is pruned. Returns null when there was nothing to move.
 */
export function migrateOld(storage: Storage, spaceId: string): V1Tab[] | null {
  if (storage.getItem(v1KeyOf(spaceId)) !== null) return null;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(OLD_PREFIX)) keys.push(key);
  }
  if (keys.length === 0) return null;
  keys.sort();
  const ids = [...new Set(keys.flatMap((key) => oldList(storage.getItem(key))))];
  const tabs = ids.slice(-MAX_TABS).map((id, at) => ({ id, at }));
  storage.setItem(v1KeyOf(spaceId), JSON.stringify({ v: 1, tabs }));
  for (const key of keys) storage.removeItem(key);
  return tabs;
}

/* ---- reading and writing v2 ---- */

const contentsOf = (layout: TabLayout): string[] =>
  layout.tabs.flatMap((t) => leavesOf(t.root).flatMap((l) => (l.c === null ? [] : [l.c])));

/**
 * The content ids a raw document names, read loosely (best effort, bounded): what a repair can be
 * compared against. Never throws.
 */
function looseContents(raw: unknown): string[] {
  const out = new Set<string>();
  let budget = 2_000;
  const walk = (node: unknown, depth: number): void => {
    if (budget-- <= 0 || depth > 32 || typeof node !== "object" || node === null) return;
    const n = node as { t?: unknown; c?: unknown; kids?: unknown };
    if (n.t === "leaf" && typeof n.c === "string" && n.c) out.add(n.c);
    if (Array.isArray(n.kids)) for (const k of n.kids as unknown[]) walk(k, depth + 1);
  };
  try {
    const tabs = (raw as { tabs?: unknown } | null)?.tabs;
    if (Array.isArray(tabs)) {
      for (const t of tabs as unknown[]) walk((t as { root?: unknown } | null)?.root, 0);
    }
  } catch {
    // A document too strange to walk names nothing.
  }
  return [...out];
}

/** How many of `before`'s contents `after` lost. */
function lostCount(before: readonly string[], after: TabLayout): number {
  const kept = new Set(contentsOf(after));
  return before.filter((c) => !kept.has(c)).length;
}

const sameTabs = (a: TabLayout, b: TabLayout) =>
  a === b || JSON.stringify(a.tabs) === JSON.stringify(b.tabs);

const serialise = (s: LayoutState) =>
  JSON.stringify({ v: TAB_LAYOUT_VERSION, rev: s.rev, dirty: s.dirty, tabs: s.layout.tabs });

/** A stored v2 value, read: its layout repaired, and what the repair lost. */
function parseStored(raw: string): { state: LayoutState; lost: number; unreadable: boolean } {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { state: EMPTY_STATE, lost: 0, unreadable: true };
  }
  const rec = (typeof data === "object" && data !== null ? data : {}) as {
    rev?: unknown;
    dirty?: unknown;
    tabs?: unknown;
  };
  const doc = { v: TAB_LAYOUT_VERSION, tabs: rec.tabs };
  const layout = normaliseLayout(doc);
  const readable = Array.isArray(rec.tabs);
  const rev =
    typeof rec.rev === "number" && Number.isInteger(rec.rev) && rec.rev >= 0 ? rec.rev : null;
  return {
    state: { layout, rev, dirty: rec.dirty === true },
    lost: lostCount(looseContents(doc), layout),
    unreadable: !readable,
  };
}

/** The first read of a space with no v2 cache: the v1 list as plain tabs, still to be pushed. */
function fromV1(
  s: Storage | null,
  spaceId: string,
  ids: IdSource,
  notice: (n: DropNotice) => void,
): LayoutState | null {
  if (!s) return null;
  try {
    migrateOld(s, spaceId);
  } catch {
    // Storage refused the move: the v1 list is read as it is.
  }
  let raw: string | null = null;
  try {
    raw = s.getItem(v1KeyOf(spaceId));
  } catch {
    return null;
  }
  const v1 = parseV1(raw);
  if (v1.length === 0) return null;
  const layout = migrateV1(v1, ids);
  notice({
    spaceId,
    lost: lostCount(
      v1.map((t) => t.id),
      layout,
    ),
    unreadable: false,
  });
  return { layout, rev: null, dirty: true };
}

/** `get`, with a browser that throws on storage read as no storage. */
const safely = (get: () => Storage | null) => (): Storage | null => {
  try {
    return get();
  } catch {
    return null;
  }
};

/**
 * What the server's answers do to the cache: `synced` (a PUT committed at `rev`) and `seenEmpty`
 * (an empty server), over the store's own read, write and version.
 */
function revisions(
  read: (spaceId: string) => LayoutState,
  write: (spaceId: string, state: LayoutState) => void,
  version: (spaceId: string) => number,
) {
  return {
    synced: (
      spaceId: string,
      sentVersion: number,
      rev: number,
      opts: { keepDirty?: boolean } = {},
    ) => {
      const current = version(spaceId);
      const now = read(spaceId);
      if (now.rev !== null && rev <= now.rev) return;
      write(spaceId, {
        layout: now.layout,
        rev,
        dirty: opts.keepDirty === true || current !== sentVersion,
      });
    },
    seenEmpty: (spaceId: string, opts: { claim?: boolean } = {}) => {
      const now = read(spaceId);
      const dirty = now.dirty || (opts.claim === true && now.layout.tabs.length > 0);
      if (now.rev === 0 && now.dirty === dirty) return;
      write(spaceId, { layout: now.layout, rev: 0, dirty });
    },
  };
}

export interface LayoutStore {
  /** A space's cached layout. The same object while storage holds the same value. */
  read(spaceId: string): LayoutState;
  /**
   * A local change: `fn` over the cached layout, written at once with `dirty` (not in an effect),
   * so the next render and the next screen read it. Nothing is written when `fn` returns the same
   * layout. Tells `onLocalChange` listeners (the sync) of this window only.
   */
  change(spaceId: string, fn: (layout: TabLayout) => TabLayout): boolean;
  /** Marks the cache as not on the server yet, without changing it (the server lost its copy). */
  markDirty(spaceId: string): void;
  /**
   * Takes a document from the server as the cache, at `rev`, not dirty. A document equal to the
   * cache only moves `rev` (no change seen by the screen). `replacing`: the cache was never synced
   * and its own tabs give way; those the document lacks are said (`DropNotice.notCarried`).
   */
  adopt(spaceId: string, raw: unknown, rev: number, opts?: { replacing?: boolean }): void;
  /**
   * Monotonic per-space count of what this store saw (in memory, from 0): moved by every write
   * here (`change`, `markDirty`, `adopt`, `synced`, `seenEmpty`) and by a read that finds another
   * window's write. It reads first, so another window's write moves it before it answers. The
   * identity of a local state: never compared by document contents.
   */
  version(spaceId: string): number;
  /**
   * A fresh `{ rev: 0, layout: null }` from the server: `rev` becomes 0 (synced with an empty server,
   * not "never synced"; also after a reset or an unreadable row). `claim` with tabs also marks the
   * cache dirty. Nothing is written when it is already so.
   */
  seenEmpty(spaceId: string, opts?: { claim?: boolean }): void;
  /**
   * A `PUT` carrying the state at `sentVersion` was committed at `rev`. A `rev` not newer than the
   * cache's is ignored (the server already moved past it). Else the cache takes `rev`, and stays
   * dirty when `keepDirty` or when it changed since `sentVersion`.
   */
  synced(spaceId: string, sentVersion: number, rev: number, opts?: { keepDirty?: boolean }): void;
  subscribe(cb: () => void): () => void;
  onLocalChange(cb: (spaceId: string) => void): () => void;
  onDropNotice(cb: (notice: DropNotice) => void): () => void;
  /** Bumped when the cache changed from elsewhere: another window, or a document from the server. */
  remoteRev(): number;
}

export interface StoreOptions {
  /** Where the cache lives; null or throwing: in memory for the visit (a private window). */
  storage: () => Storage | null;
  ids?: IdSource;
  /** Listens for other windows' writes (`storage` events); the app's window by default. */
  events?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

export function createLayoutStore(opts: StoreOptions): LayoutStore {
  const ids = opts.ids ?? randomIds;
  const listeners = new Set<() => void>();
  const localListeners = new Set<(spaceId: string) => void>();
  const noticeListeners = new Set<(n: DropNotice) => void>();
  /** Notices raised before the shell listened: given to the first listener. */
  const pending: DropNotice[] = [];
  /**
   * The parsed value per key, with the raw string it was parsed from: a snapshot stays the same
   * object while storage holds the same string. Where storage throws, this is the cache.
   */
  const cache = new Map<string, { raw: string | null; state: LayoutState }>();
  let remote = 0;
  /** Stored values whose repair was already said. */
  const noticed = new Map<string, string>();

  const notify = () => listeners.forEach((l) => l());
  const notice = (n: DropNotice) => {
    if (n.lost === 0 && !n.unreadable && !n.notCarried?.length) return;
    // Delivered after the read that found it: a read can happen while React renders.
    queueMicrotask(() => {
      if (noticeListeners.size === 0) pending.push(n);
      noticeListeners.forEach((l) => l(n));
    });
  };

  const storage = safely(opts.storage);

  function storedRaw(key: string): string | null | undefined {
    try {
      const s = storage();
      return s ? s.getItem(key) : undefined;
    } catch {
      return undefined;
    }
  }

  function put(key: string, state: LayoutState): void {
    let raw: string | null | undefined = serialise(state);
    try {
      const s = storage();
      if (!s) throw new Error("no storage");
      s.setItem(key, raw);
    } catch {
      // Storage off or full: the layout lives in memory for this visit.
      raw = storedRaw(key);
    }
    cache.set(key, { raw: raw ?? null, state });
  }

  function read(spaceId: string): LayoutState {
    const key = keyOf(spaceId);
    const raw = storedRaw(key);
    const hit = cache.get(key);
    if (raw === undefined) return hit?.state ?? EMPTY_STATE;
    if (hit && hit.raw === raw) return hit.state;
    if (raw === null) {
      // Another window's write took the value away: the local state changed.
      if (hit) bump(spaceId);
      const moved = fromV1(storage(), spaceId, ids, notice);
      if (moved) {
        put(key, moved);
        return cache.get(key)!.state;
      }
      cache.set(key, { raw, state: EMPTY_STATE });
      return EMPTY_STATE;
    }
    const parsed = parseStored(raw);
    // A value is said once, however often it is read again (the last value per space is kept).
    if (noticed.get(spaceId) !== raw) {
      noticed.set(spaceId, raw);
      notice({ spaceId, lost: parsed.lost, unreadable: parsed.unreadable });
    }
    let state = parsed.state;
    // Only `rev` or `dirty` moved: the screen keeps the same layout object (nothing redraws), and
    // the local state is the same one (another window recording its PUT's answer is not a change
    // here; counting it would make two windows push each other's answers back and forth).
    if (hit && sameTabs(hit.state.layout, state.layout))
      state = { ...state, layout: hit.state.layout };
    else if (hit) bump(spaceId);
    cache.set(key, { raw, state });
    return state;
  }

  const versions = new Map<string, number>();
  const bump = (spaceId: string) => versions.set(spaceId, (versions.get(spaceId) ?? 0) + 1);
  function version(spaceId: string): number {
    read(spaceId);
    return versions.get(spaceId) ?? 0;
  }

  function write(spaceId: string, state: LayoutState): void {
    bump(spaceId);
    put(keyOf(spaceId), state);
    notify();
  }

  function change(spaceId: string, fn: (layout: TabLayout) => TabLayout): boolean {
    const before = read(spaceId);
    const after = fn(before.layout);
    if (after === before.layout) return false;
    write(spaceId, { layout: after, rev: before.rev, dirty: true });
    // A chat whose tab closed forgets where it was scrolled to.
    const kept = new Set(contentsOf(after));
    for (const c of contentsOf(before.layout)) if (!kept.has(c)) forgetScroll(c);
    localListeners.forEach((l) => l(spaceId));
    return true;
  }

  function markDirty(spaceId: string): void {
    const s = read(spaceId);
    if (!s.dirty) write(spaceId, { ...s, dirty: true });
  }

  function adopt(
    spaceId: string,
    raw: unknown,
    rev: number,
    opts: { replacing?: boolean } = {},
  ): void {
    const before = read(spaceId);
    const layout = normaliseLayout(raw);
    notice({ spaceId, lost: lostCount(looseContents(raw), layout), unreadable: false });
    if (opts.replacing) {
      const kept = new Set(contentsOf(layout));
      const notCarried = contentsOf(before.layout).filter((c) => !kept.has(c));
      notice({ spaceId, lost: 0, unreadable: false, notCarried });
    }
    if (sameTabs(before.layout, layout)) {
      if (before.rev !== rev || before.dirty)
        write(spaceId, { layout: before.layout, rev, dirty: false });
      return;
    }
    remote++;
    write(spaceId, { layout, rev, dirty: false });
  }

  const { synced, seenEmpty } = revisions(read, write, version);

  function onStorage(e: StorageEvent): void {
    if (e.key !== null && !e.key.startsWith(TABS_V2_PREFIX)) return;
    remote++;
    notify();
  }

  const events =
    opts.events === undefined ? (typeof window === "undefined" ? null : window) : opts.events;

  return {
    read,
    change,
    markDirty,
    adopt,
    synced,
    version,
    seenEmpty,
    subscribe(cb) {
      if (listeners.size === 0) events?.addEventListener("storage", onStorage as EventListener);
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0) {
          events?.removeEventListener("storage", onStorage as EventListener);
        }
      };
    },
    onLocalChange(cb) {
      localListeners.add(cb);
      return () => localListeners.delete(cb);
    },
    onDropNotice(cb) {
      noticeListeners.add(cb);
      for (const n of pending.splice(0)) cb(n);
      return () => noticeListeners.delete(cb);
    },
    remoteRev: () => remote,
  };
}

/** The app's store, over this browser's `localStorage`. */
export const layoutStore = createLayoutStore({ storage: () => localStorage });

export interface OpenLayout {
  spaceId: string | null;
  /** The layout of the active space. The same object while nothing changed. */
  layout: TabLayout;
  /** Changes when the layout changed from elsewhere (another window, the server). */
  remoteRev: number;
  /** A local change of the active space's layout (see `LayoutStore.change`). */
  change: (fn: (layout: TabLayout) => TabLayout) => void;
  /** Closes the pane that holds `content`, and its tab when it was the last (a deleted chat). */
  closeContent: (content: string) => void;
  /** Closes the pane of every content `match` holds true for (a deleted folder's files). */
  closeContents: (match: (content: string) => boolean) => void;
}

const subscribe = (cb: () => void) => layoutStore.subscribe(cb);
const getRemoteRev = () => layoutStore.remoteRev();

/**
 * The layout of the active space. Every mutator reads the cache and writes it back at once, so a
 * close followed by a navigation in the same handler sees the closed layout.
 */
export function useLayoutStore(): OpenLayout {
  const spaceId = useActiveSpaceId();
  const read = () => (spaceId ? layoutStore.read(spaceId).layout : EMPTY_LAYOUT);
  const layout = useSyncExternalStore(subscribe, read, read);
  const remoteRev = useSyncExternalStore(subscribe, getRemoteRev, getRemoteRev);
  const actions = useMemo(() => {
    const change = (fn: (layout: TabLayout) => TabLayout) => {
      if (spaceId) layoutStore.change(spaceId, fn);
    };
    const closeContents = (match: (content: string) => boolean) =>
      change((l) => prune(l, contentsOf(l).filter(match)));
    return { change, closeContents, closeContent: (c: string) => closeContents((x) => x === c) };
  }, [spaceId]);
  return { spaceId, layout, remoteRev, ...actions };
}
