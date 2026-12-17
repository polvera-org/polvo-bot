import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLayoutStore } from "../src/layout/panes/store";
import {
  createFlight,
  hashOfLayout,
  PUSH_DEBOUNCE_MS,
  startSync,
  type Flight,
  type SyncStop,
} from "../src/layout/panes/sync";
import type { TabLayout } from "../src/layout/panes/tree";
import { counterIds } from "./panes-helpers";
import { phasedServer, type PhasedServer } from "./tab-sync-server";
import { memoryStorage, plainLayout, v2Key } from "./tabs-storage";

/*
 * The exhaustive model check of the tab sync (tab-sync-protocol, 4.2), over the REAL store and
 * startSync: every sequence of actions up to a depth (local edits to any document, including back to
 * an earlier one; debounce and retry timers; focus; pagehide; space switch; remote writes, including
 * documents equal to earlier ones; and every GET and PUT run on the server and answered separately,
 * so in any order, failed, refused, or applied with the answer lost). States are rebuilt by replaying
 * their trace (deterministic: fake timers, fixed documents and ids) and deduplicated by a key of the
 * server, the cache, the requests out and the sync's own state. From every state, the network and
 * timers are drained to quiet in FIFO and in LIFO order, and the protocol's invariants are checked.
 *
 * Every test run (CI, `pnpm test`) explores the `quick` depths: 3 for one window, 2 for two windows
 * (about 1 s). The full depths (7 for the synced start, 6 for the other one-window starts, 5 for two
 * windows; several minutes) run on demand with the big fuzz: `pnpm --filter @polvo/web
 * test:sync-model`. Run it after any change to layout/panes/sync.ts or store.ts. `MODEL_DEPTH=n`
 * sets one depth for every start.
 */

const S = "space-1";
const D = (...cs: string[]) => plainLayout(cs, 1);
const DOCS: TabLayout[] = [{ v: 2, tabs: [] }, D("a"), D("a", "b"), D("a", "b", "c"), D("bad")];
const BAD = 4;
const keys = DOCS.map((d) => JSON.stringify(d.tabs));
const idOf = (l: TabLayout | null) => (l === null ? null : keys.indexOf(JSON.stringify(l.tabs)));

interface Start {
  name: string;
  sRev: number;
  sDoc: number | null;
  /** The cache before the sync starts; undefined: none at all. */
  cache?: { doc: number; rev: number | null; dirty: boolean };
  /** Let the boot GET run and answer before exploring. */
  booted: boolean;
  docs: number[];
  remotes: number[];
  lost: boolean;
  /** `quick`: every test run (CI); `full`: the opt-in run (`test:sync-model`). */
  depth: { quick: number; full: number };
  /** Windows of one browser on the shared storage (default 1). */
  windows?: number;
}

const STARTS: Start[] = [
  {
    name: "two windows, synced (remote writes back to earlier documents)",
    sRev: 1,
    sDoc: 1,
    cache: { doc: 1, rev: 1, dirty: false },
    booted: true,
    docs: [0, 1, 2],
    remotes: [0, 1, 2],
    lost: false,
    depth: { quick: 2, full: 5 },
    windows: 2,
  },
  {
    name: "two windows, v1 tabs moved over, against a server with tabs",
    sRev: 2,
    sDoc: 2,
    cache: { doc: 1, rev: null, dirty: true },
    booted: false,
    docs: [0, 1, 2],
    remotes: [1, 2],
    lost: false,
    depth: { quick: 2, full: 5 },
    windows: 2,
  },
  {
    name: "synced steady state (lost answers)",
    sRev: 1,
    sDoc: 1,
    cache: { doc: 1, rev: 1, dirty: false },
    booted: true,
    docs: [0, 1, 2, 3],
    remotes: [0, 1, 2],
    lost: true,
    depth: { quick: 3, full: 7 },
  },
  {
    name: "synced with a refused document",
    sRev: 1,
    sDoc: 1,
    cache: { doc: 1, rev: 1, dirty: false },
    booted: true,
    docs: [0, 1, 2, BAD],
    remotes: [1, 2],
    lost: false,
    depth: { quick: 3, full: 6 },
  },
  {
    name: "fresh empty device against a server with tabs",
    sRev: 3,
    sDoc: 2,
    booted: false,
    docs: [0, 1, 2, 3],
    remotes: [1, 2],
    lost: false,
    depth: { quick: 3, full: 6 },
  },
  {
    name: "fresh empty device against an empty server",
    sRev: 0,
    sDoc: null,
    booted: false,
    docs: [0, 1, 2, 3],
    remotes: [1, 2],
    lost: false,
    depth: { quick: 3, full: 6 },
  },
  {
    name: "v1 tabs moved over, against an empty server",
    sRev: 0,
    sDoc: null,
    cache: { doc: 1, rev: null, dirty: true },
    booted: false,
    docs: [0, 1, 2, 3],
    remotes: [1, 2],
    lost: false,
    depth: { quick: 3, full: 6 },
  },
];

const FULL = process.env.MODEL_FULL === "1" || process.env.MODEL_DEPTH === "7";
const depthOf = (s: Start) =>
  FULL ? s.depth.full : Number(process.env.MODEL_DEPTH ?? 0) || s.depth.quick;

async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

/** A flight that also shows what it holds, for the state key. */
function tracked(f: Flight) {
  const out = new Map<number, number>();
  let batch = {
    best: null as number | null,
    bestVer: null as number | null,
    s: false,
    nf: false,
    u: false,
  };
  const flight: Flight = {
    ...f,
    add(v) {
      const id = f.add(v);
      out.set(id, v);
      return id;
    },
    noteSuccess(rev, v) {
      batch.s = true;
      if (batch.best === null || rev > batch.best) {
        batch.best = rev;
        batch.bestVer = v;
      }
      f.noteSuccess(rev, v);
    },
    noteFailure(kind) {
      batch.u = true;
      if (kind === "put") batch.nf = true;
      f.noteFailure(kind);
    },
    finish(id) {
      out.delete(id);
      const done = f.finish(id);
      if (done) batch = { best: null, bestVer: null, s: false, nf: false, u: false };
      return done;
    },
  };
  return { flight, view: () => ({ out: [...out.values()], batch }) };
}

type Tagged = { ver?: number; win?: number; seen?: boolean };

/** One window of the browser: its own store, sync and flight, over the shared storage. */
interface Win {
  store: ReturnType<typeof createLayoutStore>;
  stop: SyncStop | null;
  running: boolean;
  view: () => {
    out: number[];
    batch: { best: number | null; bestVer: number | null; s: boolean; nf: boolean; u: boolean };
  };
  win: EventTarget;
  start: () => void;
}

interface World {
  start: Start;
  server: PhasedServer;
  wins: Win[];
  /** The shared cache, read through window 0's store. */
  store: ReturnType<typeof createLayoutStore>;
  ghost: {
    seq: number;
    lastLocal: number | null;
    lastLocalSeq: number;
    editAfterBoot: boolean;
    lastRemote: number | null;
    lastRemoteSeq: number;
    remoteWasClean: boolean;
    hadLost: boolean;
    maxOrder: number;
    lastRev: number | null;
    violations: string[];
    /** A refused document still on screen, with the send order of its refusal. */
    refused: { doc: number; after: number } | null;
    /** PUTs applied since the last local edit, by window and send order (two windows crossing). */
    appliedSinceLocal: { win: number; order: number }[];
    crossed: boolean;
  };
}

/** Runs request `i` on the server, noting PUTs of two windows that land out of order (A3). */
function exec(w: World, i: number, outcome: "ok" | "fail" | "lost" = "ok"): void {
  const r = w.server.reqs[i]!;
  w.server.exec(i, outcome);
  if (r.kind !== "put" || (r.outcome !== "ok" && r.outcome !== "lost")) return;
  const win = (r as Tagged).win ?? 0;
  const g = w.ghost;
  if (g.appliedSinceLocal.some((a) => a.win !== win && a.order > r.order)) g.crossed = true;
  g.appliedSinceLocal.push({ win, order: r.order });
}

/** Hands request `i`'s answer over; a refusal of the current version is what the sync knows (I8). */
function deliver(w: World, i: number): void {
  const r = w.server.reqs[i];
  const t: Tagged = r ? (r as Tagged) : {};
  if (r?.kind === "put" && r.outcome === "refuse" && t.ver === w.wins[t.win ?? 0]!.store.version(S))
    w.ghost.refused = { doc: idOf(r.layout)!, after: w.ghost.maxOrder };
  w.server.deliver(i);
}

async function build(start: Start, trace: readonly string[]): Promise<World> {
  vi.clearAllTimers();
  const storage = memoryStorage();
  if (start.cache) {
    storage.setItem(
      v2Key(S),
      JSON.stringify({
        v: 2,
        rev: start.cache.rev,
        dirty: start.cache.dirty,
        tabs: DOCS[start.cache.doc]!.tabs,
      }),
    );
  }
  const server = phasedServer({
    rev: start.sRev,
    layout: start.sDoc === null ? null : DOCS[start.sDoc]!,
    refuses: (l) => idOf(l) === BAD,
  });
  const wins: Win[] = [];
  for (let i = 0; i < (start.windows ?? 1); i++) {
    // The window's tab session (sessionStorage is per tab): one object for the page, kept through
    // space switches (stop, start), so a refused document gets no second try on it.
    let memory: readonly string[] = [];
    const refusedMemory = { get: () => memory, set: (h: readonly string[]) => void (memory = h) };
    const store = createLayoutStore({ storage: () => storage, ids: counterIds(), events: null });
    const { flight, view } = tracked(createFlight());
    const win = new EventTarget();
    // Hidden: the 20 s poll stays quiet; pulls come from focus only (one action, eager).
    const visibilityState: DocumentVisibilityState = "hidden";
    const doc = Object.assign(new EventTarget(), { visibilityState });
    const one: Win = {
      store,
      stop: null,
      running: false,
      view,
      win,
      start: () => {
        one.stop = startSync({
          spaceId: S,
          store,
          get: server.get,
          put: (l, o) => {
            const p = server.put(l, o);
            // The window and version this PUT carried (the sync sends the store's current one).
            Object.assign(server.reqs[server.reqs.length - 1]!, { ver: store.version(S), win: i });
            return p;
          },
          win,
          doc,
          flight,
          refusedMemory,
        });
        one.running = true;
      },
    };
    wins.push(one);
  }
  const w: World = {
    start,
    server,
    wins,
    store: wins[0]!.store,
    ghost: {
      seq: 0,
      lastLocal: null,
      lastLocalSeq: -1,
      editAfterBoot: false,
      lastRemote: null,
      lastRemoteSeq: -1,
      remoteWasClean: false,
      hadLost: false,
      maxOrder: 0,
      lastRev: null,
      violations: [],
      refused: null,
      appliedSinceLocal: [],
      crossed: false,
    },
  };
  for (const one of wins) {
    one.start();
    await flush();
  }
  if (start.booted) {
    while (server.reqs.length) {
      exec(w, 0);
      deliver(w, 0);
      await flush();
    }
  }
  for (const a of trace) await act(w, a);
  return w;
}

const nth = (w: World, kind: "get" | "put", i: number) => {
  let n = -1;
  return w.server.reqs.findIndex((r) => r.kind === kind && ++n === i);
};

/** Watches what happened since the last look: the cache's rev (I1), the PUTs that went out (I7, I8). */
function watchPuts(w: World): void {
  // I1: an older snapshot never replaces what this browser knows; rev only goes back to 0 (an
  // empty or unreadable server, `seenEmpty`).
  const rev = w.store.read(S).rev;
  const was = w.ghost.lastRev;
  if (was !== null && rev !== null && rev < was && rev !== 0)
    w.ghost.violations.push(`I1 the cache went back from rev ${was} to ${rev}`);
  w.ghost.lastRev = rev;
  for (const r of w.server.reqs) {
    if (r.kind !== "put" || (r as Tagged).seen) continue;
    (r as Tagged).seen = true;
    w.ghost.maxOrder = Math.max(w.ghost.maxOrder, r.order);
    const from = w.wins[(r as Tagged).win ?? 0]!;
    if (from.running && !from.stop!.debug().booted)
      w.ghost.violations.push("I7 a PUT before the boot answer");
    const ref = w.ghost.refused;
    if (ref && idOf(r.layout) === ref.doc && r.order > ref.after)
      w.ghost.violations.push("I8 a refused document was sent again");
  }
}

async function act(w: World, a: string): Promise<void> {
  const [head, at] = a.split("@") as [string, string | undefined];
  const [name, arg] = head.split(":") as [string, string | undefined];
  const n = arg === undefined ? 0 : Number(arg);
  const one = w.wins[at === undefined ? 0 : Number(at)]!;
  const g = w.ghost;
  switch (name) {
    case "edit": {
      g.seq++;
      g.lastLocal = n;
      g.lastLocalSeq = g.seq;
      g.appliedSinceLocal = [];
      g.crossed = false;
      if (one.stop?.debug().booted) g.editAfterBoot = true;
      one.store.change(S, () => DOCS[n]!);
      break;
    }
    case "debounce":
      vi.advanceTimersByTime(PUSH_DEBOUNCE_MS);
      break;
    case "retry":
      for (let k = 0; k < 3 && one.stop?.debug().retrying; k++) vi.advanceTimersToNextTimer();
      break;
    case "focus":
      one.win.dispatchEvent(new Event("focus"));
      break;
    case "pagehide":
      one.win.dispatchEvent(new Event("pagehide"));
      break;
    case "stop":
      one.stop?.();
      one.running = false;
      break;
    case "start":
      one.start();
      break;
    case "remote": {
      g.seq++;
      g.lastRemote = n;
      g.lastRemoteSeq = g.seq;
      const st = w.store.read(S);
      g.remoteWasClean =
        !st.dirty && w.wins.every((x) => x.view().out.length === 0 && !x.stop!.debug().debounce);
      w.server.remote(DOCS[n]!);
      break;
    }
    case "getExec":
      exec(w, nth(w, "get", n));
      break;
    case "getDeliver":
      deliver(w, nth(w, "get", n));
      break;
    case "getFail": {
      const i = nth(w, "get", n);
      w.server.reqs[i]!.outcome = "fail";
      w.server.deliver(i);
      break;
    }
    case "putOk":
    case "putFail":
    case "putLost": {
      const i = nth(w, "put", n);
      const r = w.server.reqs[i]!;
      exec(w, i, name === "putOk" ? "ok" : name === "putFail" ? "fail" : "lost");
      if (r.outcome === "lost") g.hadLost = true;
      break;
    }
    case "putDeliver":
      deliver(w, nth(w, "put", n));
      break;
  }
  await flush();
  watchPuts(w);
}

function actions(w: World): string[] {
  const out: string[] = [];
  const cur = idOf(w.store.read(S).layout);
  w.wins.forEach((one, i) => {
    const at = w.wins.length > 1 ? `@${i}` : "";
    const debug = one.stop!.debug();
    if (one.running) {
      for (const d of w.start.docs) if (d !== cur) out.push(`edit:${d}${at}`);
      out.push(`focus${at}`, `pagehide${at}`, `stop${at}`);
    } else out.push(`start${at}`);
    if (one.running && debug.debounce) out.push(`debounce${at}`);
    if (one.running && debug.retrying) out.push(`retry${at}`);
  });
  for (const d of w.start.remotes) if (d !== idOf(w.server.state.layout)) out.push(`remote:${d}`);
  let gi = 0;
  let pi = 0;
  for (const r of w.server.reqs) {
    if (r.kind === "get") {
      if (r.phase === "req") out.push(`getExec:${gi}`);
      else out.push(`getDeliver:${gi}`, `getFail:${gi}`);
      gi++;
    } else {
      if (r.phase === "req") {
        out.push(`putOk:${pi}`);
        if (idOf(r.layout) !== BAD) {
          out.push(`putFail:${pi}`);
          if (w.start.lost) out.push(`putLost:${pi}`);
        }
      } else out.push(`putDeliver:${pi}`);
      pi++;
    }
  }
  return out;
}

function keyOf(w: World): string {
  const st = w.store.read(S);
  const g = w.ghost;
  return JSON.stringify([
    w.server.state.rev,
    idOf(w.server.state.layout),
    w.server.state.unreadable,
    idOf(st.layout),
    st.rev,
    st.dirty,
    w.wins.map((one) => {
      const ver = one.store.version(S);
      const debug = one.stop!.debug();
      const v = one.view();
      return [
        one.running,
        {
          ...debug,
          refused: debug.refused.map((h) => DOCS.findIndex((d) => hashOfLayout(d) === h)),
        },
        v.out.map((x) => x === ver),
        [
          v.batch.best,
          v.batch.bestVer === null ? null : v.batch.bestVer === ver,
          v.batch.s,
          v.batch.nf,
          v.batch.u,
        ],
      ];
    }),
    w.server.reqs.map((r) => [
      r.kind,
      (r as Tagged).win,
      idOf(r.layout),
      r.keepalive,
      r.phase,
      r.outcome,
      r.dto?.rev,
      idOf(r.dto?.layout ?? null),
    ]),
    g.lastLocal,
    g.lastRemote,
    g.lastLocalSeq > g.lastRemoteSeq,
    g.remoteWasClean,
    g.editAfterBoot,
    g.hadLost,
    g.refused?.doc ?? null,
    g.crossed,
    g.violations.length,
  ]);
}

/** Drains the network and timers to quiet, then checks the invariants (tab-sync-protocol, 3.1). */
async function drainAndCheck(
  start: Start,
  trace: readonly string[],
  lifo: boolean,
): Promise<string[]> {
  const w = await build(start, trace);
  const s = w.server;
  for (const one of w.wins) {
    if (one.running) continue;
    one.start();
    await flush();
  }
  // A loop of pushes never comes to rest: stop draining it and say so (fast, not a timeout).
  const startOrder = w.ghost.maxOrder;
  const looping = () => w.ghost.maxOrder - startOrder > 30;
  const busy = () =>
    w.wins.some(
      (one) =>
        one.view().out.length > 0 || one.stop!.debug().debounce || one.stop!.debug().retrying,
    );
  for (let round = 0; round < 12 && !looping(); round++) {
    while (s.reqs.length > 0 && !looping()) {
      const order = s.reqs.map((_, i) => i);
      if (lifo) order.reverse();
      for (const i of order) if (s.reqs[i]!.phase === "req") exec(w, i);
      deliver(w, lifo ? s.reqs.length - 1 : 0);
      await flush();
      watchPuts(w);
    }
    for (const [i, one] of w.wins.entries()) {
      const at = w.wins.length > 1 ? `@${i}` : "";
      if (one.stop!.debug().debounce) await act(w, `debounce${at}`);
      if (one.stop!.debug().retrying) await act(w, `retry${at}`);
    }
    if (!busy() && s.reqs.length === 0) {
      for (const [i] of w.wins.entries()) await act(w, `focus${w.wins.length > 1 ? `@${i}` : ""}`);
      while (s.reqs.length > 0 && !looping()) {
        if (s.reqs[0]!.phase === "req") exec(w, 0);
        deliver(w, 0);
        await flush();
        watchPuts(w);
      }
    }
  }
  if (looping()) {
    for (const one of w.wins) one.stop?.();
    return [...w.ghost.violations, "never came to rest (a loop of pushes)"];
  }
  const errors = [...w.ghost.violations];
  const st = w.store.read(S);
  const cDoc = idOf(st.layout);
  const sDoc = idOf(s.state.layout);
  const refusedHere =
    cDoc === BAD && w.wins[0]!.stop!.debug().refused.includes(hashOfLayout(DOCS[BAD]!));
  const g = w.ghost;
  if (busy() || s.reqs.length > 0) errors.push("never came to rest (a loop of pushes)");
  if (st.dirty && !refusedHere) errors.push("I3 dirty at quiet");
  const same = sDoc === null ? cDoc === 0 : sDoc === cDoc;
  if (!refusedHere && !same) errors.push(`convergence: cache ${cDoc} server ${sDoc}`);
  // Two windows whose writes crossed while a pull landed in the gap end on either document, as
  // two devices would (protocol A3): the newest local change is not promised then.
  if (
    g.lastLocal !== null &&
    g.lastLocalSeq > g.lastRemoteSeq &&
    g.editAfterBoot &&
    !refusedHere &&
    !g.crossed
  ) {
    const want = g.lastLocal;
    const serverHas = sDoc === null ? want === 0 : sDoc === want;
    if (cDoc !== want || !serverHas)
      errors.push(`I2 lost local edit: want ${want} cache ${cDoc} server ${sDoc}`);
  }
  const applied = s.state.applied;
  if (
    !refusedHere &&
    w.wins.length === 1 &&
    s.state.lastWriter === "local" &&
    applied.length > 0 &&
    applied[applied.length - 1]! < Math.max(...applied) &&
    !same
  )
    errors.push("I4 an older PUT landed last");
  const rev = s.state.rev;
  const before = w.store.read(S);
  for (let k = 0; k < 2; k++) {
    for (const one of w.wins) one.win.dispatchEvent(new Event("focus"));
    await flush();
    while (s.reqs.length > 0) {
      if (s.reqs[0]!.phase === "req") s.exec(0);
      s.deliver(0);
      await flush();
    }
  }
  if (s.state.rev !== rev) errors.push("I5 a PUT once quiet");
  if (w.store.read(S) !== before) errors.push("I5 the cache moved once quiet");
  if (
    !refusedHere &&
    g.lastRemote !== null &&
    g.lastRemoteSeq > g.lastLocalSeq &&
    g.remoteWasClean &&
    !g.hadLost
  ) {
    if (sDoc !== g.lastRemote || cDoc !== g.lastRemote)
      errors.push(
        `I6 undid another device's change: want ${g.lastRemote} cache ${cDoc} server ${sDoc}`,
      );
  }
  for (const one of w.wins) one.stop?.();
  return errors;
}

async function explore(
  start: Start,
  depth: number,
): Promise<{ states: number; violations: string[] }> {
  const seen = new Set<string>();
  let queue: { trace: string[]; acts: string[] }[] = [];
  const root = await build(start, []);
  seen.add(keyOf(root));
  queue.push({ trace: [], acts: actions(root) });
  for (const one of root.wins) one.stop?.();
  const violations: string[] = [];
  let states = 0;
  for (let level = 0; level <= depth && queue.length; level++) {
    const next: typeof queue = [];
    for (const node of queue) {
      states++;
      for (const lifo of [false, true]) {
        const errs = await drainAndCheck(start, node.trace, lifo);
        if (errs.length && violations.length < 5)
          violations.push(
            `${errs.join("; ")} after ${node.trace.join(" ") || "(start)"} [${lifo ? "LIFO" : "FIFO"}]`,
          );
      }
      if (level === depth) continue;
      for (const a of node.acts) {
        const trace = [...node.trace, a];
        const w = await build(start, trace);
        const k = keyOf(w);
        if (!seen.has(k)) {
          seen.add(k);
          next.push({ trace, acts: actions(w) });
        }
        for (const one of w.wins) one.stop?.();
      }
    }
    queue = next;
  }
  return { states, violations };
}

describe("exhaustive model check of the tab sync (real startSync)", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const start of STARTS) {
    it(`${start.name}: every state to depth ${depthOf(start)} keeps the invariants`, async () => {
      const t0 = performance.now();
      const res = await explore(start, depthOf(start));
      if (process.env.MODEL_REPORT)
        console.log(
          `model [${start.name}] depth ${depthOf(start)}: ${res.states} states, ${Math.round(performance.now() - t0)} ms`,
        );
      expect(res.violations).toEqual([]);
      expect(res.states).toBeGreaterThan(10);
    }, 1_800_000);
  }
});
