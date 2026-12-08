import { isTerminalRunState, type ApiErrorBody } from "@polvo/shared";

import { allRoutes } from "./domains";
import { MockCallEvents, resetMockCalls } from "./domains/calls";
import { seed } from "./fixtures";
import { HttpError, type Method, type MockContext, type MockServices } from "./http";
import { uuid } from "./ids";
import { RunPlayer } from "./player";
import { RouteTable } from "./router";
import { MockDb } from "./store";
import { T, type RunRow, type SpaceRow } from "./types";
import type { RunEventSource } from "../api/transport";

export interface MockServerOptions {
  /** Persistence; null = memory only (tests). Defaults to localStorage when present. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Artificial latency range per request, ms. Default [80, 220]; [0, 0] in tests. */
  latency?: readonly [number, number];
  /** Run pacing multiplier. 1 = realistic, 0 = instant. */
  pace?: number;
  /**
   * Pick up runs the data holds mid-way (after a reload, or the fixtures' in-flight run).
   * Default true. Tests that look at a "working" thread pass false so it stays that way.
   */
  resume?: boolean;
}

export interface MockServer {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  openEventSource: (url: string) => RunEventSource;
  reset: () => void;
  dispose: () => void;
  readonly db: MockDb;
  readonly player: RunPlayer;
  readonly routes: RouteTable;
}

function defaultStorage(): MockServerOptions["storage"] {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** `/api/sessions?x=1` (or an absolute URL) -> path without the API prefix + query. */
function splitUrl(url: string): { path: string; query: URLSearchParams } {
  const u = new URL(url, "http://mock.local");
  const path = u.pathname.replace(/^\/api(?=\/|$)/, "") || "/";
  return { path, query: u.searchParams };
}

const json = (status: number, body: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { "content-type": "application/json" },
  });

const errorBody = (code: ApiErrorBody["error"]["code"], message: string, details?: unknown) => ({
  error: { code, message, ...(details !== undefined ? { details } : {}) },
});

/**
 * In-browser stand-in for the API: same paths, same DTOs, same error bodies. Requests go through
 * the route table; run streams through `MockEventSource`, which replays the stored events after
 * `after` and then follows the live player; a call's stream through `MockCallEvents`.
 */
export function createMockServer(opts: MockServerOptions = {}): MockServer {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const [lo, hi] = opts.latency ?? [80, 220];
  const pace = opts.pace ?? 1;
  const db = new MockDb({ storage, seed });
  const player = new RunPlayer(db, { pace });
  const routes = new RouteTable(allRoutes);
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms * pace);
    timers.add(t);
  };

  const services: MockServices = {
    db,
    player,
    now: () => new Date().toISOString(),
    uuid,
    later,
    reset: () => {
      resetMockCalls();
      player.stopAll();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      db.reset();
    },
  };

  const spaceGuard = (spaceId: string | null) => () => {
    if (!spaceId) throw new HttpError("space_forbidden", "Pick a space first (x-space-id)");
    if (!db.table<SpaceRow>(T.spaces).get(spaceId))
      throw new HttpError("space_forbidden", "Unknown space");
    return spaceId;
  };

  async function handle(url: string, init: RequestInit = {}): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase() as Method;
    const { path, query } = splitUrl(url);
    const headers = new Headers(init.headers);
    const spaceId = headers.get("x-space-id");
    if (hi > 0) await new Promise((r) => setTimeout(r, lo + Math.random() * (hi - lo)));
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const match = routes.match(method, path);
    if (match === null) return json(404, errorBody("not_found", `No route for ${method} ${path}`));
    if (match === "method_not_allowed")
      return json(405, errorBody("validation_error", `${method} not allowed on ${path}`));

    let body: unknown = undefined;
    // A recording arrives as it is: the route reads its type and size.
    if (typeof Blob !== "undefined" && init.body instanceof Blob) body = init.body;
    else if (typeof init.body === "string" && init.body !== "") {
      try {
        body = JSON.parse(init.body);
      } catch {
        return json(400, errorBody("validation_error", "Body is not JSON"));
      }
    }
    const ctx: MockContext = {
      ...services,
      method,
      path,
      params: match.params,
      query,
      body,
      spaceId,
      space: spaceGuard(spaceId),
    };
    try {
      const result = await match.route.handler(ctx);
      if (result === undefined) return json(204, undefined);
      // A file (a picture a run read) goes back as it is.
      if (result instanceof Response) return result;
      return json(match.route.status ?? 200, result);
    } catch (err) {
      if (err instanceof HttpError)
        return json(err.status, errorBody(err.code, err.message, err.details));
      console.error("[mock] handler crashed", err);
      return json(500, errorBody("internal", err instanceof Error ? err.message : "Mock error"));
    }
  }

  function openEventSource(url: string): RunEventSource {
    const { path, query } = splitUrl(url);
    const call = /^\/calls\/([^/]+)\/events$/.exec(path)?.[1];
    if (call) return new MockCallEvents(decodeURIComponent(call), query.get("space"));
    return new MockEventSource(url, db, player);
  }

  if (opts.resume ?? true) player.resumeAll();

  return {
    fetch: handle,
    openEventSource,
    reset: services.reset,
    dispose: () => {
      resetMockCalls();
      player.stopAll();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      db.flush();
    },
    db,
    player,
    routes,
  };
}

type Listener = (ev: MessageEvent<unknown>) => void;

/**
 * `/runs/:id/events?after=<seq>&space=<id>`: replays stored events with seq > after, then streams
 * live ones. An unknown run (or wrong space) fires `onerror`, like a 404 on a real EventSource.
 */
export class MockEventSource implements RunEventSource {
  onerror: ((ev: Event) => void) | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private closed = false;
  private unsubscribe: (() => void) | null = null;
  private last = 0;

  constructor(url: string, db: MockDb, player: RunPlayer) {
    const { path, query } = splitUrl(url);
    const runId = /^\/runs\/([^/]+)\/events$/.exec(path)?.[1];
    const space = query.get("space");
    this.last = Number(query.get("after") ?? 0) || 0;
    // Connect on the next tick, like a real EventSource (listeners are attached first).
    setTimeout(() => {
      if (this.closed) return;
      const run = runId ? db.table<RunRow>(T.runs).get(decodeURIComponent(runId)) : undefined;
      if (!run || (space && run.spaceId !== space)) {
        this.onerror?.(new Event("error"));
        return;
      }
      // Subscribe and replay in the same tick: nothing can slip between the two.
      this.unsubscribe = player.subscribe(run.id, (e) => this.dispatch(e));
      for (const e of player.eventsAfter(run.id, this.last)) this.dispatch(e);
      const fresh = db.table<RunRow>(T.runs).get(run.id);
      if (fresh && isTerminalRunState(fresh.status)) this.unsubscribe?.();
    }, 0);
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  close(): void {
    this.closed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private dispatch(e: { seq: number; type: string }): void {
    if (this.closed || e.seq <= this.last) return;
    this.last = e.seq;
    const ev = new MessageEvent(e.type, { data: JSON.stringify(e) });
    for (const l of this.listeners.get(e.type) ?? []) l(ev);
  }
}
