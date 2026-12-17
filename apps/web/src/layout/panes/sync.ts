import type { TabLayoutDto } from "@polvo/shared";

import { ApiError } from "../../api/client";
import type { LayoutState, LayoutStore } from "./store";
import type { TabLayout } from "./tree";

/**
 * Keeps a space's cached layout in step with the server (docs/plans/multiplexing-blueprint.md,
 * section 2.9; the protocol and its model check: tab-sync-protocol, step 9). The screen never waits
 * for it. One document per owner and space, replaced whole: the last write wins.
 *
 * Identities: the server's `rev` is the only identity of a server write (compared as a number, never
 * by contents); `store.version` is the only identity of a local state. The cache's `rev` is the
 * highest revision this browser saw committed (null: never synced; 0: the server had no readable
 * document); `dirty`: a local change not yet the server's latest.
 *
 * - Boot: `GET`. Nothing is pushed before a usable answer, so an empty device never replaces the
 *   server's layout.
 * - A `GET` answer (`answer`): `rev` null takes a server document (`replace`; what did not come over
 *   is said), unless the cache is a refused document. An answer older than the cache's `rev` is
 *   dropped. The same `rev`, clean: nothing. A newer `rev`, clean: adopt it, whatever it holds (even
 *   a document this browser sent before: another device went back to it). Dirty: push, never adopt.
 *   An empty server (`rev` 0): the cache records it (`seenEmpty`) and pushes its tabs, if any.
 * - A local change: pushed 400 ms after the last one.
 * - Every `PUT` this page has out for the space, normal or keepalive, is in its `Flight`, with the
 *   store version it carried; the flight is the page's, so a sync stopped by a space switch leaves
 *   its requests there and the next one waits for them. A push goes only when nothing is out; no
 *   `GET` goes while a `PUT` is out (it is asked once the flight is empty). `pagehide` sends a
 *   keepalive at once, unless the current version is already on its way.
 * - Overlapping `PUT`s settle as one batch, when the last answers: the highest `rev` among them is
 *   recorded (`store.synced`), and the cache stays dirty when it moved since the version that `rev`
 *   carried, or when any `PUT` of the batch failed with an unknown fate (it may land later). A batch
 *   with no success but such a failure marks a clean cache dirty (another window may have cleaned
 *   it while our write may still land).
 * - When a batch leaves the cache dirty, the window that sent it owns it: after a success it pushes
 *   at once, after a failure the ladder does (5 s, 15 s, then every 60 s).
 * - A 4xx other than 401, 403, 408 and 429 refuses that document: it is not sent again (by hash, a
 *   few at a time; the set is the page's, through `refusedMemory`, so a sync after a space switch
 *   knows it too), this device keeps its tabs, and the owner is told once while refusals are
 *   remembered (`refusedMemory` keeps them for the tab's session; a success forgets only its own
 *   document). A refused document gets one more try on a later page (the server may take it by
 *   then), never two on one page. 401 and 403 refuse no document: the cache stays dirty and goes
 *   again when a pull works. 408, 429, 5xx, a lost answer and a keepalive the browser will not send
 *   are failures with an unknown fate.
 * - Known limit: the refusal memory is per tab (`sessionStorage`). A second tab that never heard a
 *   refusal, on a device whose first-ever sync got a 400 for exactly its never-synced tabs, may take
 *   the server's tabs over them (as any never-synced device does).
 * - Focus, the window coming back into view, and every 20 s while in view: `GET`.
 * - `pagehide`: the page may be going for good, so one request that outlives it. Browsers cap a
 *   keepalive body at about 64 KB: a layout over it (the largest valid one is about 98 KB, a real
 *   one about 14 KB) fails and is only delayed, since the cache stays dirty.
 */

export const PUSH_DEBOUNCE_MS = 400;
export const POLL_MS = 20_000;
export const RETRY_LADDER_MS = [5_000, 15_000, 60_000] as const;
/** How many refused documents a sync remembers. */
const REFUSED_KEPT = 8;

type Events = Pick<Window, "addEventListener" | "removeEventListener">;
type Doc = Events & { visibilityState: DocumentVisibilityState };

export interface SyncDeps {
  spaceId: string;
  store: Pick<
    LayoutStore,
    "read" | "version" | "adopt" | "synced" | "seenEmpty" | "markDirty" | "onLocalChange"
  >;
  get: () => Promise<TabLayoutDto>;
  put: (layout: TabLayout, opts: { keepalive: boolean }) => Promise<TabLayoutDto>;
  /**
   * False once the app moved to another space: requests carry the active space, so this one waits
   * (its dirty cache is pushed when the space is opened again).
   */
  isCurrent?: () => boolean;
  /** The window's focus and `pagehide`; the document's `visibilitychange`. Defaults: the app's. */
  win?: Events | null;
  doc?: Doc | null;
  /** The server refused a document (said once while refusals are remembered, see the top). */
  onRefused?: (err: unknown) => void;
  /** This page's flight for the space; the page's own by default (tests: one per window). */
  flight?: Flight;
  /** Hashes of documents refused for what they hold, kept for the tab's session. */
  refusedMemory?: { get(): readonly string[]; set(hashes: readonly string[]): void };
}

/** A failure the server answers the same way every time, about the document: a 4xx but these. */
const refusal = (err: unknown) =>
  err instanceof ApiError &&
  err.status >= 400 &&
  err.status < 500 &&
  ![401, 403, 408, 429].includes(err.status);

/** Not allowed now (signed out, no access): nothing was stored, nothing about the document. */
const notAllowed = (err: unknown) =>
  err instanceof ApiError && (err.status === 401 || err.status === 403);

/** A refusal for what the document holds, the same on any page load: 400 and 413. */
const refusedForContent = (err: unknown) =>
  err instanceof ApiError && (err.status === 400 || err.status === 413);

const clear = (t: ReturnType<typeof setTimeout> | null) => {
  if (t !== null) clearTimeout(t);
};

/** A short hash of a document's tabs (cyrb53), to remember refused documents cheaply. */
export function hashOfLayout(layout: TabLayout): string {
  const text = JSON.stringify(layout.tabs);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Pulls on focus, on coming back into view (both eager) and every 20 s while in view; calls
 * `pageHide` on `pagehide`. Returns the stop.
 */
function watch(
  win: Events | null,
  doc: Doc | null,
  on: { pull: (eager: boolean) => void; pageHide: () => void },
): () => void {
  const visible = () => (doc ? doc.visibilityState !== "hidden" : true);
  const listeners: [Events | null, string, () => void][] = [
    [win, "focus", () => on.pull(true)],
    [win, "pagehide", on.pageHide],
    [doc, "visibilitychange", () => visible() && on.pull(true)],
  ];
  for (const [target, type, fn] of listeners) target?.addEventListener(type, fn);
  const poll = setInterval(() => visible() && on.pull(false), POLL_MS);
  return () => {
    clearInterval(poll);
    for (const [target, type, fn] of listeners) target?.removeEventListener(type, fn);
  };
}

/** Runs `run` 400 ms after the last `schedule`. */
function debouncer(run: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule() {
      clear(timer);
      timer = setTimeout(() => {
        timer = null;
        run();
      }, PUSH_DEBOUNCE_MS);
    },
    cancel() {
      clear(timer);
      timer = null;
    },
    pending: () => timer !== null,
  };
}

/** The retry ladder: `next` waits the next step and runs; `reset` after a success. */
function ladder(run: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let step = 0;
  return {
    waiting: () => timer !== null,
    next() {
      clear(timer);
      const wait = RETRY_LADDER_MS[Math.min(step, RETRY_LADDER_MS.length - 1)]!;
      step++;
      timer = setTimeout(() => {
        timer = null;
        run();
      }, wait);
    },
    reset() {
      step = 0;
      clear(timer);
      timer = null;
    },
  };
}

/** How a batch of overlapping `PUT`s went. */
export interface BatchIdle {
  hadSuccess: boolean;
  hadNormalFail: boolean;
  uncertain: boolean;
  /** The store versions the batch's PUTs carried. */
  sent: number[];
}

/** A finished batch: its highest `rev`, the store version that carried it, and how it went. */
export interface BatchDone extends BatchIdle {
  bestRev: number | null;
  bestVer: number | null;
}

/** Every `PUT` a page has out for one space, batched until the last answers (see the top). */
export interface Flight {
  add(sentVer: number): number;
  noteSuccess(rev: number, sentVer: number): void;
  noteFailure(kind: "put" | "keepalive"): void;
  /** Removes `id`; the finished batch when it was the last out (and the batch resets), else null. */
  finish(id: number): BatchDone | null;
  count(): number;
  carriesVer(ver: number): boolean;
  /** The mounted sync's settle; one at a time. */
  onIdle(fn: (summary: BatchIdle) => void): () => void;
  notifyIdle(summary: BatchIdle): void;
}

const emptyBatch = (): BatchDone => ({
  bestRev: null,
  bestVer: null,
  hadSuccess: false,
  hadNormalFail: false,
  uncertain: false,
  sent: [],
});

export function createFlight(): Flight {
  const inFlight = new Map<number, number>();
  let order = 0;
  let batch = emptyBatch();
  let idle: ((summary: BatchIdle) => void) | null = null;
  return {
    add(sentVer) {
      batch.sent.push(sentVer);
      inFlight.set(++order, sentVer);
      return order;
    },
    noteSuccess(rev, sentVer) {
      batch.hadSuccess = true;
      if (batch.bestRev === null || rev > batch.bestRev) {
        batch.bestRev = rev;
        batch.bestVer = sentVer;
      }
    },
    noteFailure(kind) {
      batch.uncertain = true;
      if (kind === "put") batch.hadNormalFail = true;
    },
    finish(id) {
      inFlight.delete(id);
      if (inFlight.size > 0) return null;
      const done = batch;
      batch = emptyBatch();
      return done;
    },
    count: () => inFlight.size,
    carriesVer: (ver) => [...inFlight.values()].includes(ver),
    onIdle(fn) {
      idle = fn;
      return () => {
        if (idle === fn) idle = null;
      };
    },
    notifyIdle(summary) {
      idle?.(summary);
    },
  };
}

/** This page's flights, per space: one window is one page. */
const pageFlights = new Map<string, Flight>();
function flightOf(spaceId: string): Flight {
  let f = pageFlights.get(spaceId);
  if (!f) pageFlights.set(spaceId, (f = createFlight()));
  return f;
}

/**
 * The documents the server refused, by hash: this sync's, and the page's through `memory` (so a sync
 * after a space switch knows what a stopped one heard). Said once while refusals are remembered.
 */
function refusals(memory: SyncDeps["refusedMemory"], onRefused: SyncDeps["onRefused"]) {
  let own: string[] = [...(memory?.get() ?? [])];
  let toldNotAllowed = false;
  const now = () => [...own, ...(memory?.get() ?? [])];
  const has = (layout: TabLayout) => {
    const all = now();
    return all.length > 0 && all.includes(hashOfLayout(layout));
  };
  // The documents this page sent: a refused one gets one more try on a later page (the server may
  // take it by then), never two on one page.
  const tried = sentOn(memory);
  return {
    now,
    has,
    /** Not to be sent: refused, and already tried on this page. */
    blocks: (layout: TabLayout) => has(layout) && tried.has(hashOfLayout(layout)),
    /** A document goes to the server. */
    sending: (layout: TabLayout) => void tried.add(hashOfLayout(layout)),
    /** A refusal of what is on screen: kept (400 and 413 for the session), said if none was. */
    add(err: unknown, layout: TabLayout): void {
      const told = refusedForContent(err) && now().length > 0;
      const hash = hashOfLayout(layout);
      own = [...own.filter((h) => h !== hash), hash].slice(-REFUSED_KEPT);
      if (refusedForContent(err)) memory?.set(own);
      if (!told) onRefused?.(err);
    },
    /** A 401 or 403: said once per sync; no document is refused. */
    notAllowed(err: unknown): void {
      if (!toldNotAllowed) onRefused?.(err);
      toldNotAllowed = true;
    },
    /** That document is plainly accepted now; the others stay refused. */
    accepted(layout: TabLayout): void {
      const hash = hashOfLayout(layout);
      if (!now().includes(hash)) return;
      own = own.filter((h) => h !== hash);
      memory?.set((memory.get() ?? []).filter((h) => h !== hash));
    },
  };
}

/** Per page (the memory object stands for the page's tab session), the documents it sent. */
const sentByPage = new WeakMap<object, Set<string>>();
function sentOn(memory: object | undefined): Set<string> {
  if (!memory) return new Set();
  let set = sentByPage.get(memory);
  if (!set) sentByPage.set(memory, (set = new Set()));
  return set;
}

/**
 * What a batch that left the cache dirty (and this window owning it) leads to: after a success, push
 * at once; after a failure of unknown fate, the ladder; refused or not allowed (nothing unknown), a
 * change made while it was out goes now; not a version the batch carried, so a lasting 401 cannot
 * loop.
 */
function afterBatch(done: BatchIdle, versionNow: number): "push" | "retry" | null {
  if (done.hadSuccess) return "push";
  if (done.hadNormalFail || done.uncertain) return "retry";
  return done.sent.includes(versionNow) ? null : "push";
}

type Decision = "drop" | "none" | "push" | "replace" | "adopt";

/** What a `GET` answer with a document means for the cache (the table of the protocol, 1.2). */
function decide(state: LayoutState, rev: number, refusedHere: boolean): Decision {
  // Never synced, its tabs refused: keep them, and push (once per page, see `refusals`).
  if (state.rev === null) return refusedHere ? "push" : "replace";
  if (rev < state.rev) return "drop";
  if (state.dirty) return "push";
  return rev === state.rev ? "none" : "adopt";
}

/** What a sync holds, for tests that explore every state of it. */
export interface SyncDebug {
  stopped: boolean;
  booted: boolean;
  owned: boolean;
  getting: boolean;
  pendingPull: boolean | null;
  debounce: boolean;
  retrying: boolean;
  refused: readonly string[];
}

export type SyncStop = (() => void) & { debug(): SyncDebug };

/** Starts syncing one space. Returns the stop. */
export function startSync(deps: SyncDeps): SyncStop {
  const { spaceId, store } = deps;
  const win = deps.win === undefined ? (typeof window === "undefined" ? null : window) : deps.win;
  const doc =
    deps.doc === undefined ? (typeof document === "undefined" ? null : document) : deps.doc;
  const current = () => deps.isCurrent?.() ?? true;
  const flight = deps.flight ?? flightOf(spaceId);

  /**
   * `booted`: the first usable `GET` answered (pushing is safe). `owned`: this window pushes the
   * dirty cache (its change, its claim, or its batch left it dirty). `pendingPull`: a pull asked
   * while a `PUT` was out (`true`: eager), sent once the flight is empty.
   */
  const st = {
    stopped: false,
    booted: false,
    owned: store.read(spaceId).dirty,
    getting: false,
    pendingPull: null as boolean | null,
  };
  const refused = refusals(deps.refusedMemory, deps.onRefused);
  const debounce = debouncer(() => push());
  const retry = ladder(() => push());

  function push(): void {
    if (st.stopped || !st.booted || !current() || flight.count() > 0) return;
    const state = store.read(spaceId);
    if (!state.dirty || !st.owned || refused.blocks(state.layout)) return;
    debounce.cancel();
    send(state.layout, store.version(spaceId), "put");
  }

  /** Sends a `PUT` in the flight; the last answer of its batch settles (see the top). */
  function send(layout: TabLayout, sentVer: number, kind: "put" | "keepalive"): void {
    const id = flight.add(sentVer);
    refused.sending(layout);
    // Run at once; a browser that refuses a keepalive outright (a body over its cap) rejects.
    new Promise<TabLayoutDto>((resolve) =>
      resolve(deps.put(layout, { keepalive: kind === "keepalive" })),
    )
      .then((dto) => {
        flight.noteSuccess(dto.rev, sentVer);
        if (kind === "put") retry.reset();
        // An older document's success says nothing about a refused newer one.
        refused.accepted(layout);
      })
      .catch((err: unknown) => {
        if (refusal(err)) {
          // Only a refusal of the state on screen now counts.
          if (sentVer === store.version(spaceId)) refused.add(err, layout);
        } else if (notAllowed(err)) refused.notAllowed(err);
        else flight.noteFailure(kind);
      })
      .finally(() => {
        const done = flight.finish(id);
        if (!done) return;
        // Recorded whatever sync is mounted now (even none, after a space switch).
        if (done.bestRev !== null) {
          store.synced(spaceId, done.bestVer!, done.bestRev, { keepDirty: done.uncertain });
        } else if (done.uncertain && !store.read(spaceId).dirty) store.markDirty(spaceId);
        flight.notifyIdle(done);
      });
  }

  /** The flight is empty: the window that sent the batch owns what it left dirty. */
  function settle(done: BatchIdle): void {
    const state = store.read(spaceId);
    if (!state.dirty) st.owned = false;
    else if (done.hadSuccess || done.uncertain) st.owned = true;
    const busy = st.stopped || !st.owned || refused.blocks(state.layout) || debounce.pending();
    const next = state.dirty && !busy ? afterBatch(done, store.version(spaceId)) : null;
    if (next === "push") push();
    else if (next === "retry") retry.next();
    if (!st.stopped && st.pendingPull !== null && flight.count() === 0) {
      const eager = st.pendingPull;
      st.pendingPull = null;
      pull(eager);
    }
  }

  const may = (eager: boolean) => st.owned && (eager || !retry.waiting());

  function answer(dto: TabLayoutDto, sentRev: number | null, eager: boolean): void {
    if (st.stopped || !current()) return;
    if (flight.count() > 0) {
      st.pendingPull = eager || st.pendingPull === true;
      return;
    }
    const state = store.read(spaceId);
    if (dto.layout === null) {
      // Read before this browser's own write moved `rev`: ask again.
      if (sentRev !== state.rev) return pull(eager);
      st.booted = true;
      const claim = !state.dirty && state.layout.tabs.length > 0;
      store.seenEmpty(spaceId, { claim });
      if (claim) st.owned = true;
      if (store.read(spaceId).dirty && may(eager)) push();
      return;
    }
    const what = decide(state, dto.rev, refused.has(state.layout));
    if (what === "drop") {
      if (sentRev !== state.rev) pull(eager);
      return;
    }
    st.booted = true;
    if (what === "push") {
      if (may(eager)) push();
    } else if (what === "replace") {
      // Never synced: the server's document wins, and what this device had that it lacks is said.
      store.adopt(spaceId, dto.layout, dto.rev, { replacing: true });
      st.owned = false;
      debounce.cancel();
      retry.reset();
    } else if (what === "adopt") {
      store.adopt(spaceId, dto.layout, dto.rev);
      st.owned = false;
    }
  }

  function pull(eager: boolean): void {
    if (st.stopped || !current()) return;
    if (flight.count() > 0) {
      st.pendingPull = eager || st.pendingPull === true;
      return;
    }
    if (st.getting) return;
    st.getting = true;
    const sentRev = store.read(spaceId).rev;
    deps.get().then(
      (dto) => {
        st.getting = false;
        answer(dto, sentRev, eager);
      },
      () => {
        // Offline or the server is down: the cache stands, and the next pull tries again.
        st.getting = false;
      },
    );
  }

  const offLocal = store.onLocalChange((id) => {
    if (id !== spaceId) return;
    st.owned = true;
    debounce.schedule();
  });

  const onPageHide = () => {
    if (st.stopped || !st.booted || !st.owned || !current()) return;
    const state = store.read(spaceId);
    const ver = store.version(spaceId);
    // Nothing to send, a refused document, or this very state already on its way.
    if (!state.dirty || refused.blocks(state.layout) || flight.carriesVer(ver)) return;
    send(state.layout, ver, "keepalive");
  };

  const unwatch = watch(win, doc, { pull, pageHide: onPageHide });
  const offIdle = flight.onIdle(settle);
  pull(true);

  const stop = () => {
    st.stopped = true;
    debounce.cancel();
    retry.reset();
    offLocal();
    offIdle();
    unwatch();
  };
  return Object.assign(stop, {
    debug: (): SyncDebug => ({
      ...st,
      debounce: debounce.pending(),
      retrying: retry.waiting(),
      refused: [...new Set(refused.now())],
    }),
  });
}
