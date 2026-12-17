import type { TabLayoutDto } from "@polvo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../src/api/client";
import { getTabLayout, putTabLayout } from "../src/api/tabLayout";
import { SPACE } from "../src/mock/fixtures/ids";
import { closeTab, openContent } from "../src/layout/panes/ops";
import { createLayoutStore, type DropNotice } from "../src/layout/panes/store";
import {
  createFlight,
  POLL_MS,
  PUSH_DEBOUNCE_MS,
  RETRY_LADDER_MS,
  hashOfLayout,
  startSync,
  type SyncDeps,
} from "../src/layout/panes/sync";
import { leavesOf, whereIs, type TabLayout } from "../src/layout/panes/tree";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { counterIds, rng } from "./panes-helpers";
import { memoryStorage, plainLayout, saveV1, saveV2, storedV2 } from "./tabs-storage";
import { find, phasedServer, type PhasedServer } from "./tab-sync-server";
import { startMockServer } from "./helpers";

/*
 * The sync of the open tabs with the server (layout/panes/sync.ts, blueprint 2.9), on fake timers:
 * every row of the 2.9 table, the 400 ms debounce, one request in flight, the retry ladder, a 4xx
 * never retried, a `rev` that jumps, and two devices converging on the mock without echoing.
 *
 * The seeded fuzz runs 20 fixed seeds on every test run; `pnpm --filter @polvo/web
 * test:sync-model` runs 3 000 (with the full model check). Run it after any change to
 * layout/panes/sync.ts or store.ts; `FUZZ_SEEDS` and `FUZZ_STEPS` set other sizes.
 */

const S = "space-1";
const contents = (l: TabLayout) => l.tabs.map((t) => leavesOf(t.root)[0]!.c);

/** A server whose answers the test holds or lets go. */
function fakeServer(start: { rev: number; layout: TabLayout | null } = { rev: 0, layout: null }) {
  let rev = start.rev;
  let layout = start.layout;
  const puts: { layout: TabLayout; keepalive: boolean }[] = [];
  let gets = 0;
  /** Each PUT's answer: let it go (`ok`) or fail it with this error. */
  let fail: Error | null = null;
  const hold = { get: false, put: false };
  /** A held PUT already applied when it arrived (only its answer is held). */
  let applyOnArrival = false;
  const held: { kind: "get" | "put"; run: () => void }[] = [];
  const later = <T>(kind: "get" | "put", fn: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      const run = () => {
        try {
          resolve(fn());
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };
      if (hold[kind]) held.push({ kind, run });
      else queueMicrotask(run);
    });
  const dto = (): TabLayoutDto => ({ rev, updatedAt: rev ? "t" : null, layout });
  return {
    get: () => {
      gets++;
      // Read when asked, as a server does: a later write does not change this answer.
      const answer = dto();
      return later("get", () => answer);
    },
    put: (l: TabLayout, opts: { keepalive: boolean }) => {
      puts.push({ layout: l, keepalive: opts.keepalive });
      if (applyOnArrival && !fail) {
        rev++;
        layout = l;
        const answer = dto();
        return later("put", () => answer);
      }
      return later("put", () => {
        if (fail) throw fail;
        rev++;
        layout = l;
        return dto();
      });
    },
    puts,
    gets: () => gets,
    set(next: { rev: number; layout: TabLayout | null }) {
      rev = next.rev;
      layout = next.layout;
    },
    failWith(err: Error | null) {
      fail = err;
    },
    /** PUTs apply as they arrive; holding then holds only their answers. */
    applyAtArrival(on: boolean) {
      applyOnArrival = on;
    },
    /** Holds the answers of both kinds, or of one. */
    hold(on: boolean, kind?: "get" | "put") {
      if (kind !== "put") hold.get = on;
      if (kind !== "get") hold.put = on;
    },
    /** Lets the held answer at `index` (in the order still held) go. */
    releaseAt(index: number) {
      const [h] = held.splice(index, 1);
      h?.run();
    },
    /** Lets the held answers go, in the order they were asked; or only those of one kind. */
    release(kind?: "get" | "put") {
      const go = held.filter((h) => kind === undefined || h.kind === kind);
      for (const h of go) held.splice(held.indexOf(h), 1);
      for (const h of go) h.run();
    },
    get rev() {
      return rev;
    },
    get layout() {
      return layout;
    },
  };
}

type Fake = ReturnType<typeof fakeServer>;

function device(
  server: Pick<Fake, "get" | "put">,
  opts: {
    storage?: Storage;
    current?: () => boolean;
    onRefused?: (e: unknown) => void;
    refusedMemory?: SyncDeps["refusedMemory"];
  } = {},
) {
  const storage = opts.storage ?? memoryStorage();
  const store = createLayoutStore({ storage: () => storage, ids: counterIds(), events: null });
  const win = new EventTarget();
  const doc: EventTarget & { visibilityState: DocumentVisibilityState } = Object.assign(
    new EventTarget(),
    { visibilityState: "visible" as const },
  );
  let stop: (() => void) | null = null;
  // One page: its requests outlive a stop (a space switch) and a start.
  const flight = createFlight();
  const notices: DropNotice[] = [];
  store.onDropNotice((n) => notices.push(n));
  return {
    storage,
    store,
    win,
    doc,
    start() {
      stop = startSync({
        spaceId: S,
        store,
        get: server.get,
        put: server.put,
        win,
        doc,
        isCurrent: opts.current,
        onRefused: opts.onRefused,
        refusedMemory: opts.refusedMemory,
        flight,
      });
    },
    stop: () => stop?.(),
    open(content: string) {
      store.change(
        S,
        (l) => openContent(l, content, "tab", Date.now(), { ids: counterIds() }).layout,
      );
    },
    close(content: string) {
      store.change(S, (l) =>
        closeTab(l, l.tabs.find((t) => leavesOf(t.root)[0]!.c === content)!.id),
      );
    },
    contents: () => contents(store.read(S).layout),
    state: () => store.read(S),
    notices,
  };
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const failure = (status: number) => new ApiError(status, status ? "x" : "network_error", "no");

let stops: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  stops = [];
});
afterEach(() => {
  stops.forEach((s) => s());
  vi.useRealTimers();
});

function started(d: ReturnType<typeof device>) {
  d.start();
  stops.push(d.stop);
  return d;
}

describe("boot", () => {
  it("draws from the cache at once, then GETs", () => {
    const server = fakeServer();
    const d = device(server);
    saveV2(S, ["a"], { storage: d.storage, rev: 1 });
    expect(d.contents()).toEqual(["a"]);
    started(d);
    expect(server.gets()).toBe(1);
  });

  it("nothing is pushed while the first GET is out: an empty device never replaces the server's layout", async () => {
    const server = fakeServer({ rev: 3, layout: plainLayout(["s1", "s2"], 7) });
    server.hold(true);
    const d = started(device(server));
    // The shell opens the chat on screen before the server answered.
    d.open("here");
    await tick(PUSH_DEBOUNCE_MS * 5);
    expect(server.puts).toHaveLength(0);
    server.hold(false);
    server.release();
    await tick();
    // The server's document is taken whole; the keeper adds the chat on screen back (useStage).
    expect(d.contents()).toEqual(["s1", "s2"]);
    expect(d.state()).toMatchObject({ rev: 3, dirty: false });
    await tick(PUSH_DEBOUNCE_MS * 5);
    expect(server.puts).toHaveLength(0);
  });

  it("offline at boot: the cache stands, nothing is pushed, and the next pull boots", async () => {
    const server = fakeServer({ rev: 0, layout: null });
    const realGet = server.get;
    let offline = true;
    const d = started(
      device({
        get: () => (offline ? Promise.reject(failure(0)) : realGet()),
        put: server.put,
      }),
    );
    saveV2(S, ["a"], { storage: d.storage, rev: 2, dirty: true });
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(0);
    expect(d.contents()).toEqual(["a", "b"]);
    offline = false;
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    expect(server.puts).toHaveLength(1);
    expect(contents(server.layout!)).toEqual(["a", "b"]);
  });
});

describe("a GET answers", () => {
  it("cache dirty (this window's change): push the cache", async () => {
    const server = fakeServer({ rev: 5, layout: plainLayout(["s"], 3) });
    const d = device(server);
    saveV2(S, ["mine"], { storage: d.storage, rev: 4, dirty: true });
    started(d);
    await tick();
    expect(server.puts).toHaveLength(1);
    expect(contents(server.puts[0]!.layout)).toEqual(["mine"]);
    expect(d.state()).toMatchObject({ rev: 6, dirty: false });
  });

  it("clean and the server's rev differs: adopt its document", async () => {
    const server = fakeServer({ rev: 5, layout: plainLayout(["s1", "s2"], 3) });
    const d = device(server);
    saveV2(S, ["old"], { storage: d.storage, rev: 4 });
    started(d);
    await tick();
    expect(d.contents()).toEqual(["s1", "s2"]);
    expect(d.state()).toMatchObject({ rev: 5, dirty: false });
    expect(server.puts).toHaveLength(0);
  });

  it("clean and the same rev: nothing", async () => {
    const server = fakeServer({ rev: 5, layout: plainLayout(["s"], 3) });
    const d = device(server);
    saveV2(S, ["a"], { storage: d.storage, rev: 5 });
    const before = d.state();
    started(d);
    await tick();
    expect(d.state()).toBe(before);
    expect(server.puts).toHaveLength(0);
  });

  it("a server document equal to the cache never sends anything back (no ping-pong)", async () => {
    const doc = plainLayout(["a", "b"], 3);
    const server = fakeServer({ rev: 9, layout: doc });
    const d = device(server);
    saveV2(S, ["a", "b"], { storage: d.storage, rev: 2, seed: 3 });
    const layout = d.state().layout;
    started(d);
    await tick();
    await tick(POLL_MS * 3);
    expect(d.state()).toMatchObject({ rev: 9, dirty: false });
    expect(d.state().layout).toBe(layout);
    expect(server.puts).toHaveLength(0);
  });

  it("the server has no document it can read: it gets the cache", async () => {
    const server = fakeServer({ rev: 0, layout: null });
    const d = device(server);
    saveV2(S, ["a"], { storage: d.storage, rev: 3 });
    started(d);
    await tick();
    expect(server.puts).toHaveLength(1);
    expect(d.state()).toMatchObject({ rev: 1, dirty: false });
  });

  it("both empty: nothing is sent", async () => {
    const server = fakeServer({ rev: 0, layout: null });
    started(device(server));
    await tick(POLL_MS * 2);
    expect(server.puts).toHaveLength(0);
  });
});

describe("the first run after the upgrade", () => {
  it("no v2 cache, the server says rev 0: the v1 tabs move over and are pushed, in order", async () => {
    const server = fakeServer({ rev: 0, layout: null });
    const d = device(server);
    saveV1(S, ["a", "b", "c"], d.storage);
    started(d);
    await tick();
    expect(server.puts).toHaveLength(1);
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
    expect(d.state()).toMatchObject({ rev: 1, dirty: false });
    expect(d.storage.getItem(`polvo.tabs.v1.${S}`)).not.toBeNull();
  });

  it("no v2 cache, the server has a document: adopt it; this browser's v1 tabs are not merged in", async () => {
    const server = fakeServer({ rev: 2, layout: plainLayout(["s"], 4) });
    const d = device(server);
    saveV1(S, ["a", "b", "s"], d.storage);
    started(d);
    await tick();
    expect(d.contents()).toEqual(["s"]);
    expect(server.puts).toHaveLength(0);
    // Never silent: the chats it had that did not come over are said.
    expect(d.notices).toEqual([{ spaceId: S, lost: 0, unreadable: false, notCarried: ["a", "b"] }]);
  });
});

describe("a local change", () => {
  it("is written at once, dirty, and pushed 400 ms after the last change: one request for a burst", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    d.open("a");
    expect(d.state().dirty).toBe(true);
    await tick(300);
    d.open("b");
    await tick(300);
    d.open("c");
    await tick(PUSH_DEBOUNCE_MS - 1);
    expect(server.puts).toHaveLength(0);
    await tick(1);
    expect(server.puts).toHaveLength(1);
    expect(contents(server.puts[0]!.layout)).toEqual(["a", "b", "c"]);
    await tick();
    expect(d.state()).toMatchObject({ rev: 1, dirty: false });
  });

  it("one request in flight: a change during it is sent once, after it answers", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    server.hold(true);
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(1);
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS * 10);
    d.open("c");
    await tick(PUSH_DEBOUNCE_MS * 10);
    expect(server.puts).toHaveLength(1);
    server.hold(false);
    server.release();
    await tick();
    expect(server.puts).toHaveLength(2);
    expect(contents(server.puts[1]!.layout)).toEqual(["a", "b", "c"]);
    await tick();
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
    await tick(POLL_MS);
    expect(server.puts).toHaveLength(2);
  });

  it("an answer for an older document keeps the cache dirty, and the newer one goes", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    server.hold(true);
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    d.open("b");
    server.release();
    await tick();
    // `a` was stored; `b` is still to go (its debounce has not run out yet).
    expect(d.state()).toMatchObject({ rev: 1, dirty: true });
    server.hold(false);
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(2);
    await tick();
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
  });
});

describe("a push fails", () => {
  it("stays dirty and retries after 5 s, 15 s, then every 60 s; a success ends it", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    server.failWith(failure(503));
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(1);
    await tick(4_999);
    expect(server.puts).toHaveLength(1);
    await tick(1);
    expect(server.puts).toHaveLength(2);
    await tick(14_999);
    expect(server.puts).toHaveLength(2);
    await tick(1);
    expect(server.puts).toHaveLength(3);
    // The 20 s pulls answer in between (the GET works) and leave the retry to the ladder.
    expect(server.gets()).toBeGreaterThan(1);
    await tick(59_999);
    expect(server.puts).toHaveLength(3);
    await tick(1);
    expect(server.puts).toHaveLength(4);
    await tick(60_000);
    expect(server.puts).toHaveLength(5);
    expect(d.state().dirty).toBe(true);
    expect(d.contents()).toEqual(["a"]);
    server.failWith(null);
    await tick(60_000);
    expect(d.state()).toMatchObject({ dirty: false });
    const done = server.puts.length;
    await tick(5 * 60_000);
    expect(server.puts).toHaveLength(done);
  });

  it("offline (no answer at all): the ladder alone, no pull pushes", async () => {
    const server = fakeServer();
    let offline = false;
    const d = started(
      device({
        get: () => (offline ? Promise.reject(failure(0)) : server.get()),
        put: (l, o) =>
          offline
            ? (server.puts.push({ layout: l, keepalive: o.keepalive }), Promise.reject(failure(0)))
            : server.put(l, o),
      }),
    );
    await tick();
    offline = true;
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    await tick(5_000 + 15_000 + 60_000 + 60_000);
    // 1 + 5 s + 15 s + 60 s + 60 s
    expect(server.puts).toHaveLength(5);
    expect(d.contents()).toEqual(["a"]);
    offline = false;
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    expect(d.state().dirty).toBe(false);
    expect(contents(server.layout!)).toEqual(["a"]);
  });

  it("the next change retries at once (after its debounce), whatever the ladder says", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    server.failWith(failure(0));
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    server.failWith(null);
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(2);
    await tick();
    expect(d.state().dirty).toBe(false);
  });

  it("on focus: a pull, which pushes the dirty cache", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    server.failWith(failure(500));
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    server.failWith(null);
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    expect(server.puts).toHaveLength(2);
    expect(d.state().dirty).toBe(false);
  });

  it.each([408, 429])("a %s passes: the ladder tries again", async (status) => {
    const server = fakeServer();
    const refused: unknown[] = [];
    const d = started(device(server, { onRefused: (e) => refused.push(e) }));
    await tick();
    server.failWith(failure(status));
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(1);
    server.failWith(null);
    await tick(5_000);
    expect(server.puts).toHaveLength(2);
    expect(refused).toEqual([]);
    expect(d.state().dirty).toBe(false);
  });

  it("a refused document keeps this device's tabs: other devices' documents are not taken until its next change", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const refused: unknown[] = [];
    const d = device(server, { onRefused: (e) => refused.push(e) });
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    server.failWith(failure(413));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    expect(refused).toHaveLength(1);
    // Another device saves its own tabs; several pulls and a focus later, this one keeps its own.
    server.failWith(null);
    server.set({ rev: 5, layout: plainLayout(["x"], 7) });
    await tick(POLL_MS * 3);
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    expect(d.contents()).toEqual(["a", "b"]);
    expect(d.state()).toMatchObject({ rev: 1, dirty: true });
    expect(server.puts).toHaveLength(1);
    expect(refused).toHaveLength(1);
    // Its next change goes, and last write wins from there.
    d.open("c");
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
    expect(d.state()).toMatchObject({ rev: 6, dirty: false });
  });

  it.each([401, 403])(
    "a %s refuses no document: said once, no ladder, and the tabs go again at the next pull once allowed",
    async (status) => {
      const server = fakeServer();
      const refused: unknown[] = [];
      const d = started(device(server, { onRefused: (e) => refused.push(e) }));
      await tick();
      server.failWith(failure(status));
      d.open("a");
      await tick(PUSH_DEBOUNCE_MS);
      expect(server.puts).toHaveLength(1);
      // No ladder: nothing goes by itself before a pull.
      await tick(POLL_MS - PUSH_DEBOUNCE_MS - 1);
      expect(server.puts).toHaveLength(1);
      // Still not allowed at the next pull: sent again, not said again.
      await tick(1);
      await tick();
      expect(server.puts).toHaveLength(2);
      expect(refused).toHaveLength(1);
      expect(d.state().dirty).toBe(true);
      // Allowed again (signed back in): the next pull sends the same tabs, and they stand.
      server.failWith(null);
      d.win.dispatchEvent(new Event("focus"));
      await tick();
      await tick();
      expect(server.puts).toHaveLength(3);
      expect(contents(server.layout!)).toEqual(["a"]);
      expect(d.state().dirty).toBe(false);
    },
  );

  it.each([400, 413])(
    "a %s is a refusal: never retried, not by the ladder nor by a pull; a new change sends the new document",
    async (status) => {
      const server = fakeServer();
      const refused: unknown[] = [];
      const d = started(device(server, { onRefused: (e) => refused.push(e) }));
      await tick();
      server.failWith(failure(status));
      d.open("a");
      await tick(PUSH_DEBOUNCE_MS);
      expect(server.puts).toHaveLength(1);
      expect(refused).toHaveLength(1);
      await tick(10 * 60_000);
      d.win.dispatchEvent(new Event("focus"));
      await tick();
      expect(server.puts).toHaveLength(1);
      // Nothing the owner did is lost on this device.
      expect(d.contents()).toEqual(["a"]);
      expect(d.state().dirty).toBe(true);
      server.failWith(null);
      d.open("b");
      await tick(PUSH_DEBOUNCE_MS);
      expect(server.puts).toHaveLength(2);
      await tick();
      expect(d.state().dirty).toBe(false);
    },
  );
});

describe("rev", () => {
  it("a jump is not a conflict: GET says 0 while the row is at 1, the PUT answers 2, and that stands", async () => {
    // The server's stored document no longer passes its schema: it reads as no layout at rev 0,
    // while its row is at rev 1.
    const server = fakeServer({ rev: 0, layout: null });
    const realPut = server.put;
    server.put = (l, o) => {
      server.set({ rev: Math.max(server.rev, 1), layout: server.layout });
      return realPut(l, o);
    };
    const d = device(server);
    saveV2(S, ["a"], { storage: d.storage, rev: null, dirty: true });
    started(d);
    await tick();
    expect(server.puts).toHaveLength(1);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
    expect(d.contents()).toEqual(["a"]);
    await tick(POLL_MS * 3);
    expect(server.puts).toHaveLength(1);
    expect(d.contents()).toEqual(["a"]);
  });

  it("a GET sent before a push and answered after it is not taken (its document is older)", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const d = device(server);
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    // A pull goes out and is held; a change is pushed and answered; then the pull answers with
    // the document from before the push.
    server.hold(true, "get");
    d.win.dispatchEvent(new Event("focus"));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
    server.release();
    await tick();
    expect(d.contents()).toEqual(["a", "b"]);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
  });
});

describe("pulls", () => {
  it("every 20 s while in view, never while hidden; focus and coming back into view pull at once", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    expect(server.gets()).toBe(1);
    await tick(POLL_MS);
    expect(server.gets()).toBe(2);
    d.doc.visibilityState = "hidden";
    await tick(POLL_MS * 3);
    expect(server.gets()).toBe(2);
    d.doc.visibilityState = "visible";
    d.doc.dispatchEvent(new Event("visibilitychange"));
    await tick();
    expect(server.gets()).toBe(3);
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    expect(server.gets()).toBe(4);
  });

  it("one GET at a time", async () => {
    const server = fakeServer();
    server.hold(true);
    const d = started(device(server));
    d.win.dispatchEvent(new Event("focus"));
    d.win.dispatchEvent(new Event("focus"));
    await tick(POLL_MS * 2);
    expect(server.gets()).toBe(1);
  });

  it("stopped: no more requests", async () => {
    const server = fakeServer();
    const d = device(server);
    d.start();
    await tick();
    d.stop();
    d.open("a");
    await tick(POLL_MS * 3);
    expect(server.gets()).toBe(1);
    expect(server.puts).toHaveLength(0);
  });

  it("another space opened (requests would carry it): nothing is sent for this one", async () => {
    const server = fakeServer();
    let current = true;
    const d = started(device(server, { current: () => current }));
    await tick();
    current = false;
    d.open("a");
    await tick(POLL_MS * 3);
    expect(server.gets()).toBe(1);
    expect(server.puts).toHaveLength(0);
  });
});

describe("pagehide", () => {
  it("dirty: one PUT with keepalive; clean: none", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    d.win.dispatchEvent(new Event("pagehide"));
    expect(server.puts).toHaveLength(0);
    d.open("a");
    d.win.dispatchEvent(new Event("pagehide"));
    expect(server.puts).toEqual([expect.objectContaining({ keepalive: true })]);
    await tick();
    expect(d.state().dirty).toBe(false);
  });
});

describe("keepalive and pushes share one registry of requests out", () => {
  async function inStep() {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const d = device(server);
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    return { server, d };
  }

  it("a push waits for a keepalive that is out, then carries the newer document", async () => {
    const { server, d } = await inStep();
    server.hold(true, "put");
    d.open("b");
    d.win.dispatchEvent(new Event("pagehide"));
    expect(server.puts).toEqual([expect.objectContaining({ keepalive: true })]);
    d.open("c");
    await tick(PUSH_DEBOUNCE_MS * 3);
    expect(server.puts).toHaveLength(1);
    server.hold(false);
    server.release("put");
    await tick();
    await tick();
    expect(server.puts).toHaveLength(2);
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
    expect(d.state()).toMatchObject({ dirty: false, rev: 3 });
  });

  it("a keepalive answered after a newer push: the server ends on the newer document and the device is clean", async () => {
    const { server, d } = await inStep();
    server.hold(true, "put");
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    // A push of `b` is out; the owner adds `c` and the page hides: a keepalive carries `c`.
    d.open("c");
    d.win.dispatchEvent(new Event("pagehide"));
    expect(server.puts.map((p) => [contents(p.layout), p.keepalive])).toEqual([
      [["a", "b"], false],
      [["a", "b", "c"], true],
    ]);
    // The keepalive lands first, then the older push lands over it.
    server.releaseAt(1);
    await tick();
    server.releaseAt(0);
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b"]);
    await tick(PUSH_DEBOUNCE_MS);
    // The device sees the older write landed last and sends the newest again.
    expect(server.puts).toHaveLength(3);
    expect(contents(server.puts[2]!.layout)).toEqual(["a", "b", "c"]);
    server.hold(false);
    server.release();
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
    expect(d.state()).toMatchObject({ dirty: false });
    expect(d.state().rev).toBe(server.rev);
  });

  it("answers back in the reverse of the order the server applied them: only the last write counts, nothing more is sent", async () => {
    const { server, d } = await inStep();
    server.applyAtArrival(true);
    server.hold(true, "put");
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    d.open("c");
    d.win.dispatchEvent(new Event("pagehide"));
    // The server applied `b` (rev 2), then `c` (rev 3); the answer for `c` comes back first.
    expect(server.rev).toBe(3);
    server.releaseAt(1);
    await tick();
    server.releaseAt(0);
    await tick();
    server.hold(false);
    await tick(POLL_MS);
    expect(server.puts).toHaveLength(2);
    expect(d.state()).toMatchObject({ rev: 3, dirty: false });
    expect(d.contents()).toEqual(["a", "b", "c"]);
  });

  it("a space switch mid-push: the sync that comes back waits for the page's PUT that is still out", async () => {
    const { server, d } = await inStep();
    server.hold(true, "put");
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(1);
    d.stop();
    d.start();
    d.open("c");
    await tick(POLL_MS);
    // One PUT at a time for the page, across the switch.
    expect(server.puts).toHaveLength(1);
    server.hold(false);
    server.release();
    await tick();
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(server.puts).toHaveLength(2);
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
    expect(d.state()).toMatchObject({ dirty: false });
  });

  it("a late answer lands after the newest document, sent by another window: the window that hears it sends the newest again at once", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const storage = memoryStorage();
    saveV2(S, ["a"], { storage, rev: 1, seed: 1 });
    const one = started(device(server, { storage }));
    const two = started(device(server, { storage }));
    await tick();
    // Window two pushes `b`; its PUT is held, and it switches to another space.
    server.hold(true, "put");
    two.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    two.stop();
    // Window one adds `c`; its push lands and is answered.
    one.open("c");
    await tick(PUSH_DEBOUNCE_MS);
    server.releaseAt(1);
    await tick();
    expect(storedV2(S, storage)).toMatchObject({ rev: 2, dirty: false });
    // Window two comes back (clean cache), then its old `b` lands over `c`.
    two.start();
    await tick();
    server.releaseAt(0);
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b"]);
    // Before the next 20 s pull: the newest document goes back.
    server.hold(false);
    server.release();
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
    expect(storedV2(S, storage)).toMatchObject({ dirty: false });
  });

  it("pagehide again and again sends one keepalive for one document", async () => {
    const { server, d } = await inStep();
    server.hold(true, "put");
    d.open("b");
    for (let i = 0; i < 3; i++) d.win.dispatchEvent(new Event("pagehide"));
    expect(server.puts).toHaveLength(1);
    // Nor a push of the same document while it is out.
    await tick(PUSH_DEBOUNCE_MS * 3);
    expect(server.puts).toHaveLength(1);
  });

  it("a keepalive the browser will not send (too large): the page that stays pushes it; else the next visit does", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const tooBig = (l: TabLayout, o: { keepalive: boolean }) => {
      if (o.keepalive) throw new TypeError("keepalive body too large");
      return server.put(l, o);
    };
    const storage = memoryStorage();
    saveV2(S, ["a"], { storage, rev: 1, seed: 1 });
    const first = device({ get: server.get, put: tooBig }, { storage });
    first.start();
    await tick();
    server.hold(true, "put");
    first.open("b");
    first.win.dispatchEvent(new Event("pagehide"));
    // The page goes before anything else is sent.
    first.stop();
    server.hold(false);
    await tick(PUSH_DEBOUNCE_MS * 3);
    expect(server.puts).toHaveLength(0);
    expect(storedV2(S, storage)).toMatchObject({ dirty: true });
    // The next visit pushes it.
    const next = started(device(server, { storage }));
    await tick();
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b"]);
    expect(next.state()).toMatchObject({ dirty: false });
  });

  it("a keepalive the browser will not send, on a page that stays: a normal push carries it", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const tooBig = (l: TabLayout, o: { keepalive: boolean }) => {
      if (o.keepalive) throw new TypeError("keepalive body too large");
      return server.put(l, o);
    };
    const d = device({ get: server.get, put: tooBig });
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    d.open("b");
    d.win.dispatchEvent(new Event("pagehide"));
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(server.puts).toEqual([expect.objectContaining({ keepalive: false })]);
    expect(d.state()).toMatchObject({ dirty: false });
  });
});

describe("a refused document", () => {
  it("an accepted document is no longer refused: after an edit there and back, it goes again", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const storage = memoryStorage();
    // The page before had [a, b] refused; this page starts with it, dirty, and gives it one more try.
    saveV2(S, ["a", "b"], { storage, rev: 1, seed: 1, dirty: true });
    const ab = plainLayout(["a", "b"], 1);
    let kept: readonly string[] = [hashOfLayout(ab)];
    const refusedMemory = { get: () => kept, set: (k: readonly string[]) => void (kept = k) };
    const d = started(device(server, { storage, refusedMemory }));
    await tick();
    await tick();
    expect(server.puts).toHaveLength(1);
    expect(kept).toEqual([]);
    // Away from [a, b] and back to the very same document: sent each time, not blocked.
    d.store.change(S, (l) => closeTab(l, l.tabs[1]!.id));
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    d.store.change(S, () => ab);
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(server.puts).toHaveLength(3);
    expect(contents(server.layout!)).toEqual(["a", "b"]);
    expect(d.state().dirty).toBe(false);
  });

  it("a device that never synced keeps its refused tabs when another device saves later", async () => {
    const server = fakeServer({ rev: 0, layout: null });
    const d = device(server);
    saveV2(S, ["mine"], { storage: d.storage, rev: null, dirty: true });
    server.failWith(failure(413));
    started(d);
    await tick();
    expect(server.puts).toHaveLength(1);
    server.failWith(null);
    server.set({ rev: 5, layout: plainLayout(["theirs"], 7) });
    await tick(POLL_MS * 2);
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    expect(d.contents()).toEqual(["mine"]);
    // The empty server was seen at boot: rev 0, so the refused tabs are never "never synced".
    expect(d.state()).toMatchObject({ rev: 0, dirty: true });
    d.open("more");
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(contents(server.layout!)).toEqual(["mine", "more"]);
  });

  it("a 400 or 413 is remembered for the session: after a reload it is neither sent nor said again", async () => {
    let kept: readonly string[] = [];
    const refusedMemory = { get: () => kept, set: (k: readonly string[]) => void (kept = k) };
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const storage = memoryStorage();
    saveV2(S, ["a"], { storage, rev: 1, seed: 1 });
    const said: unknown[] = [];
    const first = device(server, { storage, refusedMemory, onRefused: (e) => said.push(e) });
    first.start();
    await tick();
    server.failWith(failure(413));
    first.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    expect(said).toHaveLength(1);
    expect(kept).not.toEqual([]);
    first.stop();
    server.failWith(null);
    const again = started(
      device(server, { storage, refusedMemory, onRefused: (e) => said.push(e) }),
    );
    await tick(POLL_MS * 2);
    expect(server.puts).toHaveLength(1);
    expect(said).toHaveLength(1);
    expect(again.contents()).toEqual(["a", "b"]);
  });

  it("said once while refusals are remembered; a success forgets only its own document", async () => {
    let kept: readonly string[] = [];
    const refusedMemory = { get: () => kept, set: (k: readonly string[]) => void (kept = k) };
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const said: unknown[] = [];
    const d = device(server, { refusedMemory, onRefused: (e) => said.push(e) });
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    server.failWith(failure(413));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    d.open("c");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(2);
    expect(said).toHaveLength(1);
    expect(kept).toHaveLength(2);
    // The server takes the next one: the two refused documents stay refused, nothing said again.
    server.failWith(null);
    d.open("d");
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(kept).toHaveLength(2);
    server.failWith(failure(413));
    d.open("e");
    await tick(PUSH_DEBOUNCE_MS);
    expect(said).toHaveLength(1);
    expect(kept).toHaveLength(3);
  });

  it("a refusal heard by a sync a space switch stopped counts for the next one", async () => {
    let kept: readonly string[] = [];
    const refusedMemory = { get: () => kept, set: (k: readonly string[]) => void (kept = k) };
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const d = device(server, { refusedMemory });
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    server.hold(true, "put");
    server.failWith(failure(413));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    d.stop();
    d.start();
    server.hold(false);
    server.release();
    await tick();
    await tick(POLL_MS);
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    expect(server.puts).toHaveLength(1);
    expect(d.contents()).toEqual(["a", "b"]);
  });

  it("a refusal of a version no longer on screen is not said, and the newer document goes", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const said: unknown[] = [];
    const d = device(server, { onRefused: (e) => said.push(e) });
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    server.hold(true, "put");
    server.failWith(failure(413));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    // The owner changes the tabs again before the refusal comes back.
    d.open("c");
    server.release();
    await tick();
    expect(said).toEqual([]);
    server.hold(false);
    server.failWith(null);
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
  });

  it.each([
    ["still refuses", true],
    ["now takes it", false],
  ] as const)("a reload gives a refused document one more try: the server %s", async (_, still) => {
    const server = fakeServer({ rev: 4, layout: plainLayout(["theirs"], 7) });
    const storage = memoryStorage();
    saveV2(S, ["mine"], { storage, rev: null, dirty: true });
    const mine = plainLayout(["mine"], 1);
    // The tab's session kept the refusal from the page before.
    let kept: readonly string[] = [hashOfLayout(mine)];
    const refusedMemory = { get: () => kept, set: (k: readonly string[]) => void (kept = k) };
    const said: unknown[] = [];
    if (still) server.failWith(failure(413));
    const d = started(device(server, { storage, refusedMemory, onRefused: (e) => said.push(e) }));
    await tick();
    await tick();
    for (let k = 0; k < 3; k++) {
      await tick(POLL_MS);
      d.win.dispatchEvent(new Event("focus"));
      await tick();
    }
    // One try on this page, never a loop, never said again.
    expect(server.puts).toHaveLength(1);
    expect(said).toEqual([]);
    expect(d.contents()).toEqual(["mine"]);
    if (still) {
      expect(d.state()).toMatchObject({ rev: null, dirty: true });
      expect(kept).toEqual([hashOfLayout(mine)]);
    } else {
      expect(d.state()).toMatchObject({ rev: 5, dirty: false });
      expect(contents(server.layout!)).toEqual(["mine"]);
      expect(kept).toEqual([]);
    }
  });

  it.each([400, 403])(
    "after a %s, a change made while that PUT was out goes at once, and a lasting refusal does not loop",
    async (status) => {
      const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
      const d = device(server);
      saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
      started(d);
      await tick();
      server.hold(true, "put");
      server.failWith(failure(status));
      d.open("b");
      await tick(PUSH_DEBOUNCE_MS);
      // A change while the refused PUT is out; its debounce runs out while the flight is busy.
      d.open("c");
      await tick(PUSH_DEBOUNCE_MS);
      expect(server.puts).toHaveLength(1);
      server.hold(false);
      server.release();
      await tick();
      await tick();
      // Not waiting for the next pull: the newer document went at once.
      expect(server.puts).toHaveLength(2);
      expect(contents(server.puts[1]!.layout)).toEqual(["a", "b", "c"]);
      // Refused again: nothing more until a pull (or a change).
      await tick(POLL_MS - 1_000);
      expect(server.puts).toHaveLength(2);
    },
  );

  it("a 401 is not remembered beyond the page", async () => {
    let kept: readonly string[] = [];
    const refusedMemory = { get: () => kept, set: (k: readonly string[]) => void (kept = k) };
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const d = device(server, { refusedMemory });
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    server.failWith(failure(401));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    expect(kept).toEqual([]);
  });
});

describe("pagehide while a push is out", () => {
  it("the same document on its way: no second PUT; a newer one: the keepalive carries it", async () => {
    const server = fakeServer();
    const d = started(device(server));
    await tick();
    server.hold(true, "put");
    d.open("a");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(1);
    d.win.dispatchEvent(new Event("pagehide"));
    expect(server.puts).toHaveLength(1);
    d.open("b");
    d.win.dispatchEvent(new Event("pagehide"));
    expect(server.puts).toHaveLength(2);
    expect(server.puts[1]).toMatchObject({ keepalive: true });
    expect(contents(server.puts[1]!.layout)).toEqual(["a", "b"]);
  });
});

describe("a GET answer older than what this device knows is never taken", () => {
  /** Server and device both at rev 1 with ['a']. */
  async function inStep() {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const d = device(server);
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    return { server, d };
  }

  it("sent while a push is out, answered after it succeeded (the closed tab does not come back)", async () => {
    const { server, d } = await inStep();
    server.hold(true, "put");
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    // The pull goes out while the push is out; it reads the server before the push lands.
    server.hold(true, "get");
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    server.release("put");
    await tick();
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
    server.hold(false);
    server.release("get");
    await tick();
    expect(d.contents()).toEqual(["a", "b"]);
    expect(d.state().rev).toBe(2);
    // The owner's next change keeps `b` on the server.
    d.open("c");
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(contents(server.layout!)).toEqual(["a", "b", "c"]);
  });

  it("sent while a push is out, answered after it failed", async () => {
    const { server, d } = await inStep();
    server.hold(true, "put");
    server.failWith(failure(503));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    server.hold(true, "get");
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    server.release("put");
    await tick();
    server.failWith(null);
    server.release("get");
    server.hold(false);
    await tick();
    expect(d.contents()).toEqual(["a", "b"]);
    await tick(5_000);
    expect(contents(server.layout!)).toEqual(["a", "b"]);
    expect(d.state()).toMatchObject({ dirty: false });
  });

  it("a GET answer that comes while a push is out is not used: the pull is asked again after it", async () => {
    const { server, d } = await inStep();
    // A pull goes out, then a push starts before it answers.
    server.hold(true);
    d.win.dispatchEvent(new Event("focus"));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.gets()).toBe(2);
    expect(server.puts).toHaveLength(1);
    // The pull answers first (the push is still out): not used, asked again once it ends.
    server.releaseAt(0);
    await tick();
    expect(server.gets()).toBe(2);
    server.hold(false);
    server.release();
    await tick();
    await tick();
    expect(server.gets()).toBe(3);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
  });

  it("no GET goes while a push is out: the pull is asked once it ends, and the ladder keeps the retry", async () => {
    const { server, d } = await inStep();
    server.hold(true, "put");
    server.failWith(failure(503));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    // The 20 s pull comes while the push is out: held back, not sent.
    await tick(POLL_MS - PUSH_DEBOUNCE_MS);
    expect(server.gets()).toBe(1);
    server.hold(false);
    server.release("put");
    await tick();
    await tick();
    // Asked once the push ended (failed); not pushed at once: the ladder decides.
    expect(server.gets()).toBe(2);
    expect(server.puts).toHaveLength(1);
    expect(d.contents()).toEqual(["a", "b"]);
    server.failWith(null);
    await tick(5_000);
    expect(server.puts).toHaveLength(2);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
  });

  it("sent before a local change, answered after it", async () => {
    const { server, d } = await inStep();
    // Meanwhile another device saved ['x'] at rev 2; the pull reads it.
    server.set({ rev: 2, layout: plainLayout(["x"], 7) });
    server.hold(true, "get");
    d.win.dispatchEvent(new Event("focus"));
    d.close("a");
    d.open("b");
    server.release("get");
    server.hold(false);
    await tick();
    // The owner's change stands and is the later write.
    expect(d.contents()).toEqual(["b"]);
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(contents(server.layout!)).toEqual(["b"]);
  });

  it("sent while a retry is out, answered after the retry succeeded", async () => {
    const { server, d } = await inStep();
    server.failWith(failure(503));
    d.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    server.failWith(null);
    server.hold(true, "put");
    await tick(5_000);
    expect(server.puts).toHaveLength(2);
    server.hold(true, "get");
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    server.release("put");
    await tick();
    server.release("get");
    server.hold(false);
    await tick();
    expect(d.contents()).toEqual(["a", "b"]);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
  });

  it("sent before another window's push landed in the shared cache", async () => {
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const storage = memoryStorage();
    saveV2(S, ["a"], { storage, rev: 1, seed: 1 });
    const one = started(device(server, { storage }));
    const two = started(device(server, { storage }));
    await tick();
    server.hold(true, "get");
    two.win.dispatchEvent(new Event("focus"));
    await tick();
    one.open("b");
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect(storedV2(S, storage)).toMatchObject({ rev: 2, dirty: false });
    server.release("get");
    server.hold(false);
    await tick();
    expect(two.contents()).toEqual(["a", "b"]);
    expect(storedV2(S, storage)?.rev).toBe(2);
  });

  it("answered after another space was opened: nothing taken, nothing sent", async () => {
    let current = true;
    const server = fakeServer({ rev: 1, layout: plainLayout(["a"], 1) });
    const d = device(server, { current: () => current });
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    server.set({ rev: 3, layout: plainLayout(["x"], 7) });
    server.hold(true, "get");
    d.win.dispatchEvent(new Event("focus"));
    current = false;
    server.release("get");
    await tick();
    expect(d.contents()).toEqual(["a"]);
    expect(server.puts).toHaveLength(0);
  });

  it("a fresh answer after a dropped one is still taken (the pull is asked again)", async () => {
    const { server, d } = await inStep();
    server.set({ rev: 4, layout: plainLayout(["x"], 7) });
    server.hold(true, "get");
    d.win.dispatchEvent(new Event("focus"));
    // Another window wrote the same tabs (only the stored value changed): the answer is dropped.
    saveV2(S, ["a"], { storage: d.storage, rev: 1, seed: 2 });
    server.hold(false);
    server.release("get");
    await tick();
    await tick();
    expect(d.contents()).toEqual(["x"]);
    expect(d.state().rev).toBe(4);
  });
});

describe("two windows of one browser", () => {
  it("only the window that made the change pushes: one change, one request", async () => {
    const server = fakeServer();
    const storage = memoryStorage();
    const a = started(device(server, { storage }));
    const b = started(device(server, { storage }));
    await tick();
    server.hold(true, "put");
    a.open("x");
    await tick(PUSH_DEBOUNCE_MS);
    expect(server.puts).toHaveLength(1);
    // While the first window's push is out, the second sees the dirty cache and pulls.
    expect(storedV2(S, storage)?.dirty).toBe(true);
    b.win.dispatchEvent(new Event("focus"));
    await tick();
    await tick(POLL_MS);
    expect(server.puts).toHaveLength(1);
    server.hold(false);
    server.release();
    await tick();
    await tick(POLL_MS);
    expect(server.puts).toHaveLength(1);
    expect(storedV2(S, storage)).toMatchObject({ rev: 1, dirty: false });
  });
});

describe("two devices on the mock server", () => {
  function mockDevice() {
    return device({
      get: () => getTabLayout(),
      put: (layout, opts) => putTabLayout({ layout }, opts),
    });
  }

  it("converge by the 20 s pull, last write wins, and stop writing once in step", async () => {
    startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const one = started(mockDevice());
    const two = started(mockDevice());
    await tick();
    one.open("chat-a");
    one.open("chat-b");
    await tick(PUSH_DEBOUNCE_MS);
    await tick();
    expect((await getTabLayout()).rev).toBe(1);
    await tick(POLL_MS);
    expect(two.contents()).toEqual(["chat-a", "chat-b"]);
    // The second device closes one; the first follows at its next pull.
    two.close("chat-a");
    await tick(PUSH_DEBOUNCE_MS);
    await tick(POLL_MS);
    expect(one.contents()).toEqual(["chat-b"]);
    // Both act within one pull: the later write wins on both.
    one.open("from-one");
    await tick(PUSH_DEBOUNCE_MS);
    two.open("from-two");
    await tick(PUSH_DEBOUNCE_MS);
    await tick(POLL_MS);
    expect(one.contents()).toEqual(two.contents());
    expect(two.contents()).toContain("from-two");
    // In step: several pulls later, no more writes.
    const rev = (await getTabLayout()).rev;
    await tick(POLL_MS * 5);
    expect((await getTabLayout()).rev).toBe(rev);
    // One request per burst of changes: a+b, the close, from-one, from-two.
    expect(rev).toBe(4);
  });
});

/* ---- the fuzz: every request this window has out, in any order ---- */

type How = "ok" | "fail" | "lost" | "refuse";

/** A server that holds every request until the fuzz says what happens to it. */
function fuzzServer(start: TabLayout) {
  let rev = 1;
  let layout: TabLayout | null = start;
  let auto = false;
  const held: { kind: "get" | "put"; key: string | null; settle: (how: How) => void }[] = [];
  const gettingByWindow = new Map<number, number>();
  let maxGets = 0;
  let puts = 0;
  /** Who wrote last: a window's PUT or the other device. */
  let lastWriter: "window" | "remote" = "window";
  const refusedKeys = new Set<string>();
  /** Per window: the newest `PUT` (by send order) that reached the server, and the last one. */
  const arrivals = new Map<number, { max: number; last: number }>();
  let sendOrder = 0;
  let olderAfterNewer = 0;
  /** Two windows' PUTs landed out of order since the last `markLocal` (protocol A3). */
  let crossWindow = false;
  /** Documents windows pushed that the server applied. */
  const pushed: TabLayout[] = [];
  /** The PUT that reached the server last (null after another device wrote). */
  let lastArrival: { win: number; order: number } | null = null;
  const dto = (): TabLayoutDto => ({ rev, updatedAt: "t", layout });
  function hold<T>(kind: "get" | "put", key: string | null, run: (how: How) => T) {
    return new Promise<T>((resolve, reject) => {
      const settle = (how: How) => {
        try {
          resolve(run(how));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };
      if (auto) queueMicrotask(() => settle("ok"));
      else held.push({ kind, key, settle });
    });
  }
  return {
    get(win: number, atSend: boolean): Promise<TabLayoutDto> {
      const n = (gettingByWindow.get(win) ?? 0) + 1;
      gettingByWindow.set(win, n);
      maxGets = Math.max(maxGets, n);
      const early = dto();
      return hold("get", null, (how) => {
        gettingByWindow.set(win, (gettingByWindow.get(win) ?? 1) - 1);
        if (how !== "ok") throw failure(0);
        return atSend ? early : dto();
      });
    },
    put(l: TabLayout, o: { keepalive: boolean }, tooBig: boolean, win = 0): Promise<TabLayoutDto> {
      puts++;
      const order = ++sendOrder;
      const key = JSON.stringify(l.tabs);
      // A browser refuses a keepalive body over its cap: the fetch rejects.
      if (o.keepalive && tooBig) return Promise.reject(new TypeError("keepalive body too large"));
      return hold("put", key, (how) => {
        if (how === "refuse") {
          refusedKeys.add(key);
          throw failure(413);
        }
        if (how === "fail") throw failure(503);
        rev++;
        layout = l;
        lastWriter = "window";
        pushed.push(l);
        // Another window's newer PUT already landed: the two windows crossed (protocol A3).
        for (const [other, a] of arrivals) if (other !== win && a.max > order) crossWindow = true;
        const seen = arrivals.get(win) ?? { max: 0, last: 0 };
        if (order < seen.max) olderAfterNewer++;
        arrivals.set(win, { max: Math.max(seen.max, order), last: order });
        lastArrival = { win, order };
        if (how === "lost") throw failure(0);
        return dto();
      });
    },
    /** A local change: a later crossing of windows is about it. */
    markLocal() {
      crossWindow = false;
    },
    remote(next: TabLayout) {
      rev++;
      layout = next;
      lastWriter = "remote";
      lastArrival = null;
    },
    held,
    goAuto() {
      auto = true;
    },
    get state() {
      return {
        rev,
        layout,
        lastWriter,
        maxGets,
        puts,
        refusedKeys,
        arrivals,
        olderAfterNewer,
        lastArrival,
        pushed,
        crossWindow,
      };
    },
  };
}

interface FuzzResult {
  seed: number;
  problems: string[];
  /** PUTs that reached the server after a newer one of the same window (corrected or not). */
  olderAfterNewer: number;
}

async function fuzzOnce(seed: number, steps: number): Promise<FuzzResult> {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const problems: string[] = [];
  const pool = ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"];
  const startDoc = plainLayout(["c0"], 1);
  const server = fuzzServer(startDoc);
  const storage = memoryStorage();
  saveV2(S, ["c0"], { storage, rev: 1, seed: 1 });
  const twoWindows = r() < 0.5;
  const mayRefuse = r() < 0.3;
  const tooBig = r() < 0.2;
  /** Each start of a window's sync is its own instance (a space switch starts a new one). */
  const gen = [0, 0];
  const wins = Array.from({ length: twoWindows ? 2 : 1 }, (_, i) =>
    device(
      {
        get: () => server.get(i * 1000 + gen[i]!, r() < 0.5),
        put: (l, o) => server.put(l, o, tooBig, i),
      },
      { storage },
    ),
  );
  const running = wins.map(() => true);
  wins.forEach((w) => w.start());
  await tick();
  let lastLocal: string | null = null;
  let lastLocalStep = -1;
  let lastRemoteStep = -1;
  const cacheKey = () => JSON.stringify(wins[0]!.store.read(S).layout.tabs);

  /**
   * Quiesce, then check: every held answer goes (in a random order, round after round, as new
   * requests come), the windows come back into view and running, pulls and the ladder get their
   * time. Then nothing may be dirty (but a refused document), the cache is the server's, and with no
   * other device writing after the last local change, both are that change.
   */
  async function checkpoint(tag: string | number): Promise<void> {
    wins.forEach((w, i) => {
      if (!running[i]) {
        gen[i]!++;
        w.start();
      }
      running[i] = true;
      w.doc.visibilityState = "visible";
    });
    const drain = async () => {
      while (server.held.length) {
        server.held.splice(Math.floor(r() * server.held.length), 1)[0]!.settle("ok");
        await tick();
      }
    };
    for (let round = 0; round < 6; round++) {
      await drain();
      wins.forEach((w) => w.win.dispatchEvent(new Event("focus")));
      await tick();
      await tick(round < 3 ? PUSH_DEBOUNCE_MS : 70_000);
    }
    // The 20 s pulls keep coming: let the last ones and any push they start answer.
    for (let k = 0; k < 3; k++) {
      await drain();
      await tick(PUSH_DEBOUNCE_MS);
    }
    await drain();
    const end = server.state;
    const state = wins[0]!.store.read(S);
    const key = JSON.stringify(state.layout.tabs);
    const serverKey = JSON.stringify(end.layout?.tabs ?? null);
    const refusedEnd = end.refusedKeys.has(key);
    const say = (what: string) => problems.push(`${tag}: ${what}`);
    if (end.maxGets > 1) say(`${end.maxGets} GETs out at once in one sync`);
    // The PUT that reached the server last may be older than one its window landed before it
    // only when it carries the newest document anyway (the owner went back to the same tabs).
    const last = end.lastArrival;
    if (last && last.order < (end.arrivals.get(last.win)?.max ?? 0) && serverKey !== key)
      say(`an older PUT of window ${last.win} arrived last over a newer one`);
    if (state.dirty && !refusedEnd) say("dirty");
    if (!refusedEnd && key !== serverKey) say("the cache and the server differ");
    // Two windows of one browser racing writes while a pull lands in the gap (protocol A3) end on
    // either document, as two devices would: the newest local change is not promised then.
    if (lastLocal !== null && lastRemoteStep < lastLocalStep && !end.crossWindow) {
      if (key !== lastLocal) say("the last local change was lost");
      if (!refusedEnd && serverKey !== lastLocal)
        say("the server does not end on the newest local document");
    }
  }

  for (let step = 0; step < steps; step++) {
    const roll = r() * 100;
    const wi = Math.floor(r() * wins.length);
    const w = wins[wi]!;
    if (roll < 25) {
      if (!running[wi]) continue;
      const c = pick(pool);
      w.store.change(S, (l) => {
        const at = whereIs(l, c);
        return at
          ? closeTab(l, at.tab.id)
          : openContent(l, c, "tab", Date.now(), { ids: counterIds() }).layout;
      });
      lastLocal = cacheKey();
      lastLocalStep = step;
      server.markLocal();
    } else if (roll < 45) {
      if (server.held.length)
        server.held.splice(Math.floor(r() * server.held.length), 1)[0]!.settle("ok");
    } else if (roll < 51) {
      if (server.held.length)
        server.held.splice(Math.floor(r() * server.held.length), 1)[0]!.settle("fail");
    } else if (roll < 54) {
      const i = server.held.findIndex((h) => h.kind === "put");
      if (i >= 0) server.held.splice(i, 1)[0]!.settle(mayRefuse && r() < 0.3 ? "refuse" : "lost");
    } else if (roll < 62) {
      if (running[wi]) w.win.dispatchEvent(new Event("pagehide"));
    } else if (roll < 64) {
      for (let k = 0, n = 1 + Math.floor(r() * 4); k < n; k++)
        w.win.dispatchEvent(new Event("focus"));
    } else if (roll < 67) {
      w.doc.visibilityState = w.doc.visibilityState === "hidden" ? "visible" : "hidden";
      w.doc.dispatchEvent(new Event("visibilitychange"));
    } else if (roll < 71) {
      // Half the time another device writes a document this browser pushed before (it went back
      // to it): never undone, never mistaken for this browser's own late write.
      const earlier = server.state.pushed;
      server.remote(
        earlier.length > 0 && r() < 0.5
          ? earlier[Math.floor(r() * earlier.length)]!
          : plainLayout(
              [pick(pool), pick(pool)].filter((c, i, a) => a.indexOf(c) === i),
              100 + step,
            ),
      );
      lastRemoteStep = step;
    } else if (roll < 75) {
      // Past a debounce or not: most of what races happens within a second.
      await tick(Math.floor(r() * 1_000));
    } else if (roll < 80) {
      await tick(Math.floor(r() * 25_000));
    } else if (roll < 83) {
      await checkpoint(step);
    } else if (roll < 85) {
      // The page hides while the owner works and comes back (back-forward cache): a change, the
      // keepalive, another change, its push, then the answers newest first.
      if (!running[wi]) continue;
      const toggle = () => {
        const c = pick(pool);
        w.store.change(S, (l) => {
          const at = whereIs(l, c);
          return at
            ? closeTab(l, at.tab.id)
            : openContent(l, c, "tab", Date.now(), { ids: counterIds() }).layout;
        });
        lastLocal = cacheKey();
        lastLocalStep = step;
        server.markLocal();
      };
      toggle();
      w.win.dispatchEvent(new Event("pagehide"));
      toggle();
      await tick(PUSH_DEBOUNCE_MS);
      for (let i = server.held.length - 1; i >= 0; i--) {
        if (server.held[i]!.kind === "put") {
          server.held.splice(i, 1)[0]!.settle("ok");
          await tick();
        }
      }
    } else if (roll < 86) {
      // Long idle, then wake.
      w.doc.visibilityState = "hidden";
      await tick(15 * 60_000);
      w.doc.visibilityState = "visible";
      w.doc.dispatchEvent(new Event("visibilitychange"));
    } else if (roll < 90) {
      // Another space opened, or this one opened again (mid-push included).
      if (running[wi]) w.stop();
      else {
        gen[wi]!++;
        w.start();
      }
      running[wi] = !running[wi];
    }
    await tick();
  }

  await checkpoint("end");
  // In step: more pulls change nothing and send nothing.
  server.goAuto();
  const puts = server.state.puts;
  const settled = wins[0]!.store.read(S);
  for (let k = 0; k < 3; k++) {
    wins.forEach((w) => w.win.dispatchEvent(new Event("focus")));
    await tick(POLL_MS);
  }
  if (server.state.puts !== puts) problems.push(`${server.state.puts - puts} PUTs once in step`);
  if (wins[0]!.store.read(S) !== settled) problems.push("the cache moved once in step");
  wins.forEach((w) => w.stop());
  return { seed, problems, olderAfterNewer: server.state.olderAfterNewer };
}

describe("fuzz: requests out in any order", () => {
  it("fixed seeds: nothing lost to an older snapshot, the server ends on the newest document, nothing dirty, no ping-pong", async () => {
    const failed: FuzzResult[] = [];
    let crossed = 0;
    // 20 run every time; `test:sync-model` runs 3 000 (FUZZ_SEEDS, FUZZ_STEPS for other sizes).
    const seeds = Number(process.env.FUZZ_SEEDS ?? 20);
    for (let seed = 1; seed <= seeds; seed++) {
      const res = await fuzzOnce(seed, Number(process.env.FUZZ_STEPS ?? 60));
      if (res.problems.length) failed.push(res);
      if (res.olderAfterNewer > 0) crossed++;
    }
    if (process.env.FUZZ_SEEDS)
      console.log(`fuzz: ${failed.length} failing, ${crossed} with crossed PUTs, of ${seeds}`);
    expect(failed.map((f) => `seed ${f.seed}: ${f.problems.join("; ")}`)).toEqual([]);
  }, 600_000);
});

/* ---- the protocol's named regressions (tab-sync-protocol, 4.1) ---- */

describe("protocol regressions (rev and version, no content identity)", () => {
  const D = (...cs: string[]) => plainLayout(cs, 1);
  const putOf = (server: PhasedServer, cs: string[]) =>
    find(
      server,
      (r) => r.kind === "put" && JSON.stringify(r.layout!.tabs) === JSON.stringify(D(...cs).tabs),
    );
  const getIdx = (server: PhasedServer) => find(server, (r) => r.kind === "get");
  /** Runs and answers every request out, oldest first, until none is left. */
  async function settleAll(server: PhasedServer) {
    for (let k = 0; k < 20 && server.reqs.length; k++) {
      server.exec(0);
      server.deliver(0);
      await tick();
    }
  }
  async function synced(cs: string[]) {
    const server = phasedServer({ rev: 1, layout: D(...cs) });
    const d = device(server);
    saveV2(S, cs, { storage: d.storage, rev: 1, seed: 1 });
    started(d);
    await tick();
    await settleAll(server);
    return { server, d };
  }
  const putsSent = (server: PhasedServer) => server.state.applied.length;

  it("round 1: a GET sent before a PUT and answered after it is dropped; the closed tab stays closed", async () => {
    const { server, d } = await synced(["a", "b"]);
    // A pull goes out and reads the server at rev 1 ([a, b]); then the owner closes b.
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    server.exec(getIdx(server));
    d.store.change(S, () => D("a"));
    await tick(PUSH_DEBOUNCE_MS);
    const put = putOf(server, ["a"]);
    server.exec(put);
    server.deliver(put);
    await tick();
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
    // The old snapshot answers now.
    server.deliver(getIdx(server));
    await tick();
    await settleAll(server);
    expect(d.contents()).toEqual(["a"]);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
    expect(putsSent(server)).toBe(1);
    d.store.change(S, () => D("a", "c"));
    await tick(PUSH_DEBOUNCE_MS);
    await settleAll(server);
    expect(contents(server.state.layout!)).toEqual(["a", "c"]);
  });

  async function keepaliveOvertaken(answerOrder: "keepalive-first" | "put-first", lose: boolean) {
    const { server, d } = await synced(["a"]);
    d.store.change(S, () => D("a", "b"));
    await tick(PUSH_DEBOUNCE_MS);
    d.store.change(S, () => D("a", "b", "c"));
    d.win.dispatchEvent(new Event("pagehide"));
    const put1 = putOf(server, ["a", "b"]);
    const put2 = putOf(server, ["a", "b", "c"]);
    expect(server.reqs[put2]!.keepalive).toBe(true);
    // The keepalive lands first (rev 2), the older push second (rev 3).
    server.exec(put2);
    server.exec(put1, lose ? "lost" : "ok");
    expect(contents(server.state.layout!)).toEqual(["a", "b"]);
    const o1 = server.reqs[put1]!.order;
    const o2 = server.reqs[put2]!.order;
    const byOrder = (o: number) => server.reqs.findIndex((r) => r.order === o);
    const [first, second] = answerOrder === "keepalive-first" ? [o2, o1] : [o1, o2];
    server.deliver(byOrder(first));
    await tick();
    // The batch is still open: nothing is marked clean yet.
    expect(d.state().dirty).toBe(true);
    server.deliver(byOrder(second));
    await tick();
    await settleAll(server);
    await tick(RETRY_LADDER_MS[0]);
    await settleAll(server);
    return { server, d };
  }

  it.each(["keepalive-first", "put-first"] as const)(
    "round 2: a keepalive overtaken by an older push (answers %s): the newest goes again at rev 4, clean",
    async (order) => {
      const { server, d } = await keepaliveOvertaken(order, false);
      expect(contents(server.state.layout!)).toEqual(["a", "b", "c"]);
      expect(server.state.rev).toBe(4);
      expect(d.state()).toMatchObject({ rev: 4, dirty: false });
    },
  );

  it("round 2: the older push's answer is lost: dirty is kept, the newest goes again at rev 4, clean", async () => {
    const { server, d } = await keepaliveOvertaken("keepalive-first", true);
    expect(contents(server.state.layout!)).toEqual(["a", "b", "c"]);
    expect(server.state.rev).toBe(4);
    expect(d.state()).toMatchObject({ rev: 4, dirty: false });
  });

  it("round 3: another device goes back to a document this browser sent before: taken, never undone", async () => {
    const { server, d } = await synced(["1", "2"]);
    d.store.change(S, () => D("1", "2", "3"));
    await tick(PUSH_DEBOUNCE_MS);
    await settleAll(server);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
    const sent = putsSent(server);
    // The phone took [1, 2, 3] and closed 3: the very document [1, 2] again, same ids.
    server.remote(D("1", "2"));
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    await settleAll(server);
    expect(d.contents()).toEqual(["1", "2"]);
    expect(d.state()).toMatchObject({ rev: 3, dirty: false });
    for (let k = 0; k < 3; k++) {
      await tick(POLL_MS);
      await settleAll(server);
    }
    expect(putsSent(server)).toBe(sent);
    expect(contents(server.state.layout!)).toEqual(["1", "2"]);
    expect(d.contents()).toEqual(["1", "2"]);
  });

  it("A, B, A while a push is out: the answer of the first B does not clear the second", async () => {
    const { server, d } = await synced(["a"]);
    const ab = D("a", "b");
    d.store.change(S, () => ab);
    await tick(PUSH_DEBOUNCE_MS);
    const put1 = putOf(server, ["a", "b"]);
    d.store.change(S, () => D("a"));
    server.exec(put1);
    server.remote(D("a"));
    d.store.change(S, () => ab);
    server.deliver(put1);
    await tick();
    // The cache holds the very document that was sent, but it changed twice since.
    expect(d.state()).toMatchObject({ rev: 2, dirty: true });
    await tick(PUSH_DEBOUNCE_MS);
    await settleAll(server);
    expect(contents(server.state.layout!)).toEqual(["a", "b"]);
    expect(server.state.rev).toBe(4);
    expect(d.state()).toMatchObject({ rev: 4, dirty: false });
  });

  it("a lost answer after another window cleaned the cache: dirty again, and the newest goes back", async () => {
    const server = phasedServer({ rev: 1, layout: D("a") });
    const storage = memoryStorage();
    saveV2(S, ["a"], { storage, rev: 1, seed: 1 });
    const one = started(device(server, { storage }));
    const two = started(device(server, { storage }));
    await tick();
    await settleAll(server);
    // Window one pushes [a, b]; it is still on its way.
    one.store.change(S, () => D("a", "b"));
    await tick(PUSH_DEBOUNCE_MS);
    const late = putOf(server, ["a", "b"]);
    // Window two adds c; its push lands and is answered: the shared cache is clean.
    two.store.change(S, () => D("a", "b", "c"));
    await tick(PUSH_DEBOUNCE_MS);
    const newer = putOf(server, ["a", "b", "c"]);
    server.exec(newer);
    server.deliver(newer);
    await tick();
    expect(storedV2(S, storage)).toMatchObject({ rev: 2, dirty: false });
    // Window one's old write lands after it, and its answer is lost.
    const i = server.reqs.findIndex((r) => r.order === server.reqs[late]?.order);
    server.exec(i, "lost");
    server.deliver(i);
    await tick();
    expect(contents(server.state.layout!)).toEqual(["a", "b"]);
    // Its fate unknown, window one marks the cache dirty: no pull may take [a, b] now.
    expect(storedV2(S, storage)?.dirty).toBe(true);
    await tick(RETRY_LADDER_MS[0]);
    await settleAll(server);
    two.win.dispatchEvent(new Event("focus"));
    await tick();
    await settleAll(server);
    expect(contents(server.state.layout!)).toEqual(["a", "b", "c"]);
    expect(storedV2(S, storage)).toMatchObject({ dirty: false });
    expect(two.contents()).toEqual(["a", "b", "c"]);
  });

  it("rev 0 after an empty server: an edit made before the push is pushed, not replaced", async () => {
    const server = phasedServer({ rev: 0, layout: null });
    const d = started(device(server));
    await tick();
    await settleAll(server);
    expect(d.state()).toMatchObject({ rev: 0, dirty: false });
    d.store.change(S, () => D("a"));
    server.remote(D("p1"));
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    await settleAll(server);
    await tick(PUSH_DEBOUNCE_MS);
    await settleAll(server);
    expect(contents(server.state.layout!)).toEqual(["a"]);
    expect(server.state.rev).toBe(2);
    expect(d.state()).toMatchObject({ rev: 2, dirty: false });
  });

  it.each([
    ["a reset database", false, 1],
    ["an unreadable row at rev 3", true, 4],
  ] as const)(
    "rev 0 after %s: the cache claims, and ends clean at the PUT's rev",
    async (_, unreadable, end) => {
      const server = phasedServer({
        rev: unreadable ? 3 : 0,
        layout: unreadable ? D("old") : null,
        unreadable,
      });
      const d = device(server);
      saveV2(S, ["a"], { storage: d.storage, rev: 3, seed: 1 });
      started(d);
      await tick();
      await settleAll(server);
      expect(contents(server.state.layout!)).toEqual(["a"]);
      expect(d.state()).toMatchObject({ rev: end, dirty: false });
    },
  );

  it("a stale empty answer, read before this browser's own write, never resets rev 0", async () => {
    const server = phasedServer({ rev: 0, layout: null });
    const d = started(device(server));
    await tick();
    await settleAll(server);
    d.win.dispatchEvent(new Event("focus"));
    await tick();
    server.exec(getIdx(server));
    d.store.change(S, () => D("a"));
    await tick(PUSH_DEBOUNCE_MS);
    const put = putOf(server, ["a"]);
    server.exec(put);
    server.deliver(put);
    await tick();
    expect(d.state()).toMatchObject({ rev: 1, dirty: false });
    server.deliver(getIdx(server));
    await tick();
    await settleAll(server);
    expect(d.state()).toMatchObject({ rev: 1, dirty: false });
    expect(server.state.applied).toHaveLength(1);
  });
});

/* ---- two tabs of one browser on a slow network (a ring found in review, step 9 round 4) ---- */

describe("two tabs editing within one round trip", () => {
  it("do not push each other's answers back and forth: a few PUTs, then quiet and clean", async () => {
    const rtt = 800;
    let rev = 1;
    let layout: TabLayout | null = plainLayout(["c0"], 0);
    let puts = 0;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const get = async () => {
      const d: TabLayoutDto = { rev, updatedAt: "t", layout };
      await wait(rtt);
      return d;
    };
    const put = async (l: TabLayout) => {
      await wait(rtt / 2);
      puts++;
      rev++;
      layout = l;
      const d: TabLayoutDto = { rev, updatedAt: "t", layout };
      await wait(rtt / 2);
      return d;
    };
    const storage = memoryStorage();
    createLayoutStore({ storage: () => storage, ids: counterIds(), events: null }).adopt(
      S,
      plainLayout(["c0"], 0),
      1,
    );
    const tab = () => {
      const store = createLayoutStore({ storage: () => storage, ids: counterIds(), events: null });
      const stop = startSync({
        spaceId: S,
        store,
        get,
        put,
        win: new EventTarget(),
        doc: null,
        flight: createFlight(),
      });
      stops.push(stop);
      return store;
    };
    const a = tab();
    const b = tab();
    await tick(1000);
    b.change(S, () => plainLayout(["c1"], 1));
    await tick(450);
    a.change(S, () => plainLayout(["c1", "c2"], 2));
    await tick(120_000);
    if (process.env.RING_REPORT) console.log(`ring: ${puts} PUTs in 120 s`);
    expect(puts).toBeLessThanOrEqual(4);
    expect(a.read(S).dirty).toBe(false);
    expect(b.read(S).dirty).toBe(false);
    expect(layout && contents(layout)).toEqual(["c1", "c2"]);
  });
});
