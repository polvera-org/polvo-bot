// Socket Mode: one outbound WebSocket per space, no public URL. Ported from the `run()` loop of
// `cib:packages/slack/src/hub.ts`, with what that loop lacked: a clean stop, a state the health
// check can read, Slack's `disconnect` hints, and no retry storm on a refused token.
//
// Protocol (https://api.slack.com/apis/socket-mode): `apps.connections.open` with the app-level
// token returns a one-use `wss://` URL. Slack sends `hello` once connected, then envelopes
// `{ envelope_id, type, payload }`. Every envelope is acknowledged at once with
// `{ envelope_id }`; an unacknowledged one is sent again. `{ type: "disconnect", reason }` asks the
// client to reconnect (`warning`, `refresh_requested`) or says socket mode is off
// (`link_disabled`).
import { isAuthError, SlackApiError } from "./api.js";

/** The part of the WHATWG WebSocket the hub uses. Node 22 has it as a global. */
export interface SocketLike {
  addEventListener(type: "open" | "message" | "close" | "error", fn: (e: unknown) => void): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}
export type SocketFactory = (url: string) => SocketLike;

export type HubState =
  | { kind: "idle" }
  | { kind: "connecting"; attempt: number }
  | { kind: "connected"; since: string }
  | { kind: "reconnecting"; attempt: number; reason: string; retryAt: string }
  /** The token was refused; the hub waits for the owner (a settings save restarts it). */
  | { kind: "refused"; reason: string }
  | { kind: "stopped" };

export interface SlackEnvelope {
  envelopeId: string | null;
  type: string;
  payload: Record<string, unknown> | null;
  /** On `disconnect`. */
  reason: string | null;
}

export interface HubOptions {
  /** Calls `apps.connections.open` and returns the URL. Throws `SlackApiError` on refusal. */
  openUrl: () => Promise<string>;
  socket: SocketFactory;
  /** Each events_api envelope's payload, after it was acknowledged. Errors are caught. */
  onEvents: (payload: Record<string, unknown>) => void | Promise<void>;
  onState?: (s: HubState) => void;
  log: { info(o: object, msg: string): void; warn(o: object, msg: string): void };
  /** Backoff after a drop or a failed connect: base doubles up to max. */
  backoffMs?: number;
  maxBackoffMs?: number;
  /** A connection that sends no `hello` within this is dropped and retried. */
  helloTimeoutMs?: number;
}

export interface Hub {
  start(): void;
  /** Closes the socket and cancels any pending reconnect. Safe to call twice. */
  stop(): Promise<void>;
  state(): HubState;
}

const now = () => new Date().toISOString();

function parseEnvelope(data: unknown): SlackEnvelope | null {
  if (typeof data !== "string") return null;
  try {
    const v = JSON.parse(data) as Record<string, unknown>;
    if (!v || typeof v !== "object" || typeof v.type !== "string") return null;
    return {
      envelopeId: typeof v.envelope_id === "string" ? v.envelope_id : null,
      type: v.type,
      payload:
        v.payload && typeof v.payload === "object" ? (v.payload as Record<string, unknown>) : null,
      reason: typeof v.reason === "string" ? v.reason : null,
    };
  } catch {
    // ignore: a frame that is not JSON is no envelope
    return null;
  }
}

export function createHub(o: HubOptions): Hub {
  const base = o.backoffMs ?? 1_000;
  const max = o.maxBackoffMs ?? 30_000;
  const helloTimeoutMs = o.helloTimeoutMs ?? 30_000;
  let current: HubState = { kind: "idle" };
  let socket: SocketLike | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let helloTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let stopped = false;
  /** Bumped per connection, so events of an old socket are ignored. */
  let generation = 0;
  let closed: (() => void) | null = null;

  const set = (s: HubState) => {
    current = s;
    try {
      o.onState?.(s);
    } catch (err) {
      // A state listener never breaks the hub.
      o.log.warn({ err }, "slack hub state listener failed");
    }
  };

  const clearTimers = () => {
    if (timer) clearTimeout(timer);
    if (helloTimer) clearTimeout(helloTimer);
    timer = helloTimer = null;
  };

  function retry(reason: string, immediate = false) {
    if (stopped) return;
    clearTimers();
    attempt += 1;
    const delay = immediate ? 0 : Math.min(max, base * 2 ** (attempt - 1));
    set({
      kind: "reconnecting",
      attempt,
      reason,
      retryAt: new Date(Date.now() + delay).toISOString(),
    });
    timer = setTimeout(() => void connect(), delay);
  }

  function refuse(reason: string) {
    clearTimers();
    o.log.warn({ reason }, "slack refused the connection; waiting for new settings");
    set({ kind: "refused", reason });
  }

  async function connect(): Promise<void> {
    if (stopped) return;
    timer = null;
    const gen = ++generation;
    set({ kind: "connecting", attempt });
    let url: string;
    try {
      url = await o.openUrl();
    } catch (err) {
      if (stopped || gen !== generation) return;
      if (isAuthError(err)) return refuse(err.slackError);
      const code = err instanceof SlackApiError ? err.slackError : "error";
      o.log.warn({ error: code }, "slack connect failed");
      return retry(code);
    }
    if (stopped || gen !== generation) return;

    let ws: SocketLike;
    try {
      ws = o.socket(url);
    } catch (err) {
      o.log.warn({ err }, "slack socket could not be opened; reconnecting");
      return retry("socket");
    }
    socket = ws;
    // The URL carries a one-use ticket: it is never logged.
    helloTimer = setTimeout(() => {
      if (gen !== generation) return;
      o.log.warn({}, "slack sent no hello; reconnecting");
      drop(ws);
      retry("no_hello");
    }, helloTimeoutMs);

    let ended = false;
    const end = (why: string, immediate: boolean) => {
      if (ended) return;
      ended = true;
      if (socket === ws) socket = null;
      closed?.();
      if (stopped || gen !== generation) return;
      o.log.warn({ reason: why }, "slack socket closed; reconnecting");
      retry(why, immediate);
    };

    ws.addEventListener("message", (e) => {
      if (gen !== generation) return;
      const env = parseEnvelope((e as { data?: unknown }).data);
      if (!env) return;
      // Acknowledge first, whatever happens next (Slack resends what is not acknowledged).
      if (env.envelopeId) {
        try {
          ws.send(JSON.stringify({ envelope_id: env.envelopeId }));
        } catch {
          // ignore: a socket that cannot send is closing, and the close handler reconnects
        }
      }
      if (env.type === "hello") {
        if (helloTimer) clearTimeout(helloTimer);
        helloTimer = null;
        attempt = 0;
        o.log.info({}, "slack socket connected");
        set({ kind: "connected", since: now() });
        return;
      }
      if (env.type === "disconnect") {
        const reason = env.reason ?? "unknown";
        if (reason === "link_disabled") {
          ended = true;
          if (socket === ws) socket = null;
          drop(ws);
          return refuse("link_disabled");
        }
        // A planned refresh: reconnect at once, without backoff.
        drop(ws);
        end(`disconnect:${reason}`, true);
        return;
      }
      if (env.type === "events_api" && env.payload) {
        const payload = env.payload;
        void Promise.resolve()
          .then(() => o.onEvents(payload))
          .catch((err) => o.log.warn({ err }, "slack event handler failed"));
      }
    });
    ws.addEventListener("close", () => end("closed", false));
    ws.addEventListener("error", () => {
      // A close event follows an error; reconnecting happens there.
    });
  }

  function drop(ws: SocketLike) {
    try {
      ws.close();
    } catch {
      // ignore: already closed
    }
  }

  return {
    start() {
      if (stopped || current.kind !== "idle") return;
      void connect();
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      generation += 1;
      clearTimers();
      const ws = socket;
      socket = null;
      if (ws) {
        const done = new Promise<void>((r) => {
          closed = r;
          setTimeout(r, 1_000).unref?.();
        });
        drop(ws);
        await done;
      }
      set({ kind: "stopped" });
    },
    state: () => current,
  };
}
